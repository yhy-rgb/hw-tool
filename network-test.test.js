const assert = require('node:assert/strict');
const test = require('node:test');
const childProcess = require('node:child_process');

function runWithOutput(output, execError = null) {
    const originalExecFile = childProcess.execFile;
    let invoked;
    childProcess.execFile = (file, args, options, callback) => {
        invoked = { file, args, options };
        callback(execError, { stdout: JSON.stringify(output), stderr: '' });
    };
    delete require.cache[require.resolve('./network-test')];
    const { runNetworkTest } = require('./network-test');
    return runNetworkTest().then(result => {
        childProcess.execFile = originalExecFile;
        return { result, invoked };
    }, error => {
        childProcess.execFile = originalExecFile;
        throw error;
    });
}

test('bundled speedtest-go measures only a Chinese server', async () => {
    const { result, invoked } = await runWithOutput({
        servers: [{
            name: 'Shanghai', country: 'China', cc: 'CN', sponsor: 'Example',
            dl_speed: 12500000, ul_speed: 2500000,
            latency: 12000000, jitter: 2000000
        }]
    });
    assert.match(invoked.file, /speedtest-go/);
    assert.ok(invoked.args.includes('--filter-cc=CN'));
    assert.equal(result.downloadMbps, 100);
    assert.equal(result.uploadMbps, 20);
    assert.equal(result.idleLatencyMs, 12);
    assert.equal(result.jitterMs, 2);
    assert.equal(result.status, 'complete');
});

test('keeps a valid zero jitter measurement', async () => {
    const { result } = await runWithOutput({ servers: [{
        cc: 'CN', country: 'China', dl_speed: 12500000, ul_speed: 2500000,
        latency: 12000000, jitter: 0
    }] });
    assert.equal(result.jitterMs, 0);
    assert.equal(result.status, 'complete');
});

test('remeasures invalid jitter with idle samples from the same domestic node', async t => {
    const { performance } = require('node:perf_hooks');
    let clock = 0;
    const durations = [80, 10, 20, 30, 40, 50, 60]; // first response warms up the connection
    t.mock.method(performance, 'now', () => clock);
    t.mock.method(globalThis, 'fetch', async (url, options) => {
        const target = new URL(url);
        assert.equal(target.origin, 'http://domestic.example:8080');
        assert.equal(target.pathname, '/speedtest/latency.txt');
        assert.equal(options.redirect, 'manual');
        assert.ok(durations.length > 0);
        clock += durations.shift();
        return new Response('test=test\n');
    });
    const { result } = await runWithOutput({ servers: [{
        cc: 'CN', country: 'China', host: 'domestic.example:8080',
        url: 'http://domestic.example:8080/speedtest/upload.php',
        dl_speed: 12500000, ul_speed: 2500000,
        latency: 510000000, jitter: -9223372036854775808
    }] });
    assert.equal(result.status, 'complete');
    assert.equal(result.idleLatencyMs, 35);
    assert.equal(result.jitterMs, 17.08);
    assert.equal(result.latencyMethod, 'http-samples');
    assert.equal(result.latencySampleCount, 6);
});

test('retains bandwidth and reports incomplete jitter when a node returns an invalid ping response', async t => {
    t.mock.method(globalThis, 'fetch', async () => new Response('<html>login</html>'));
    const { result } = await runWithOutput({ servers: [{
        cc: 'CN', country: 'China', host: 'domestic.example:8080',
        url: 'http://domestic.example:8080/speedtest/upload.php',
        dl_speed: 12500000, ul_speed: 2500000, latency: 510000000, jitter: null
    }] });
    assert.equal(result.status, 'partial');
    assert.equal(result.downloadMbps, 100);
    assert.equal(result.uploadMbps, 20);
    assert.equal(result.idleLatencyMs, 510);
    assert.equal(result.jitterMs, null);
    assert.match(result.error, /抖动.*采样/);
});

test('rejects a foreign server even if the CLI returns one', async () => {
    const { result } = await runWithOutput({
        servers: [{ cc: 'US', dl_speed: 12500000, ul_speed: 2500000 }]
    });
    assert.equal(result.status, 'failed');
    assert.equal(result.downloadMbps, null);
    assert.match(result.error, /国内/);
});

test('rejects inconsistent country metadata', async () => {
    const { result } = await runWithOutput({
        servers: [{ cc: 'CN', country: 'Pakistan', dl_speed: 12500000, ul_speed: 2500000 }]
    });
    assert.equal(result.status, 'failed');
    assert.match(result.error, /国内/);
});

test('limits a stalled domestic speed test to 75 seconds', async () => {
    const { invoked } = await runWithOutput({
        servers: [{ cc: 'CN', country: 'China', dl_speed: 1000000, ul_speed: 1000000 }]
    });
    assert.equal(invoked.options.timeout, 75000);
});

test('reports a stalled domestic node as a timeout', async () => {
    const timeout = new Error('Command failed');
    timeout.killed = true;
    const { result } = await runWithOutput({}, timeout);
    assert.equal(result.status, 'failed');
    assert.match(result.error, /国内测速节点响应超时/);
});

test('does not send fallback upload data to a host different from the selected domestic node', async () => {
    const { result } = await runWithOutput({ servers: [{
        cc: 'CN', country: 'China', host: 'domestic.example:8080',
        url: 'http://different.example:8080/speedtest/upload.php',
        dl_speed: 12500000, ul_speed: -1
    }] });
    assert.equal(result.status, 'partial');
    assert.equal(result.downloadMbps, 100);
    assert.equal(result.uploadMbps, null);
    assert.match(result.error, /地址.*不一致/);
});

test('automatically remeasures missing upload bandwidth against the same domestic node', async () => {
    const http = require('node:http');
    const server = http.createServer((req, res) => {
        let size = 0;
        req.on('data', chunk => { size += chunk.length; });
        req.on('end', () => setTimeout(() => res.end(`size=${size}\n`), 100));
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const host = `127.0.0.1:${server.address().port}`;
    try {
        const { result } = await runWithOutput({ servers: [{
            name: 'Kunshan', cc: 'CN', country: 'China', sponsor: 'Test node',
            host, url: `http://${host}/speedtest/upload.php`,
            dl_speed: 12500000, ul_speed: -1, latency: 12000000, jitter: 2000000
        }] });
        assert.equal(result.status, 'complete');
        assert.equal(result.downloadMbps, 100);
        assert.ok(result.uploadMbps > 0);
        assert.equal(result.uploadMethod, 'confirmed-http');
        assert.equal(result.error, undefined);
    } finally {
        server.closeAllConnections();
        await new Promise(resolve => server.close(resolve));
    }
});
