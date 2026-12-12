const assert = require('node:assert/strict');
const test = require('node:test');
const childProcess = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const sea = require('node:sea');

function replaceExecFile(t, implementation) {
    const original = childProcess.execFile;
    // 不继承 execFile 原生的 promisify.custom，否则 promisify 会绕过测试替身。
    childProcess.execFile = implementation;
    t.after(() => { childProcess.execFile = original; });
}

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

test('source runs find the speedtest component in the project dist folder', async t => {
    const localComponent = path.join(__dirname, 'dist', process.platform === 'win32' ? 'speedtest-go.exe' : 'speedtest-go');
    t.mock.method(sea, 'isSea', () => false);
    t.mock.method(fs, 'existsSync', file => file === localComponent);
    const { result, invoked } = await runWithOutput({servers:[{
        cc:'CN', country:'China', dl_speed:12500000, ul_speed:2500000,
        latency:12000000, jitter:2000000
    }]});
    assert.equal(invoked.file, localComponent);
    assert.equal(result.status, 'complete');
});

test('installed SEA applications use their bundled component instead of a project copy', async t => {
    t.mock.method(sea, 'isSea', () => true);
    t.mock.method(fs, 'existsSync', () => true);
    const { invoked } = await runWithOutput({servers:[{cc:'CN',country:'China',dl_speed:1,ul_speed:1,latency:0,jitter:0}]});
    assert.equal(invoked.file, path.join(path.dirname(process.execPath), process.platform === 'win32' ? 'speedtest-go.exe' : 'speedtest-go'));
});

test('missing source-run component reports its local path', async t => {
    t.mock.method(sea, 'isSea', () => false);
    t.mock.method(fs, 'existsSync', () => false);
    const missing = new Error('not found'); missing.code = 'ENOENT';
    const { result } = await runWithOutput({}, missing);
    assert.equal(result.status, 'failed');
    assert.match(result.error, /dist/);
    assert.match(result.error, /speedtest-go/);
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

test('retries a latency connection failure using TCP ping within the original time budget', async t => {
    const { performance } = require('node:perf_hooks');
    let clock = 0;
    const attempts = [];
    t.mock.method(performance, 'now', () => clock);
    replaceExecFile(t, (file, args, options, callback) => {
        attempts.push({args,options});
        if (attempts.length === 1) {
            clock = 40000;
            const error = new Error('Command failed');
            error.stderr = 'Fatal: latency: --, err: server connect timeout';
            return callback(error);
        }
        callback(null, {stdout:JSON.stringify({servers:[{cc:'CN',country:'China',dl_speed:12500000,ul_speed:2500000,latency:12000000,jitter:2000000}]}),stderr:''});
    });
    delete require.cache[require.resolve('./network-test')];
    const result = await require('./network-test').runNetworkTest();
    assert.equal(result.status, 'complete');
    assert.equal(result.downloadMbps, 100);
    assert.equal(result.uploadMbps, 20);
    assert.equal(attempts.length, 2);
    assert.ok(attempts.every(attempt => attempt.args.includes('--filter-cc=CN')));
    assert.ok(attempts[1].args.includes('--ping-mode=tcp'));
    assert.ok(attempts[1].options.timeout <= 35000);
});

test('does not retry when a latency failure has exhausted the overall deadline', async t => {
    const { performance } = require('node:perf_hooks');
    let clock = 0;
    let attempts = 0;
    t.mock.method(performance, 'now', () => clock);
    replaceExecFile(t, (file, args, options, callback) => {
        attempts++; clock = 75000;
        const error = new Error('Fatal: latency: --, err: server connect timeout');
        callback(error);
    });
    delete require.cache[require.resolve('./network-test')];
    const result = await require('./network-test').runNetworkTest();
    assert.equal(attempts, 1);
    assert.equal(result.status, 'failed');
    assert.match(result.error, /国内测速节点.*连接超时/);
});

test('stops after one failed retry and gives a readable connection error', async t => {
    let attempts = 0;
    replaceExecFile(t, (file, args, options, callback) => {
        attempts++;
        callback(new Error('Fatal: latency: --, err: server connect timeout'));
    });
    delete require.cache[require.resolve('./network-test')];
    const result = await require('./network-test').runNetworkTest();
    assert.equal(attempts, 2);
    assert.equal(result.status, 'failed');
    assert.equal(result.downloadMbps, null);
    assert.match(result.error, /国内测速节点.*连接超时/);
    assert.doesNotMatch(result.error, /Fatal:/);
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
