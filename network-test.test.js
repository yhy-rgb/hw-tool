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
