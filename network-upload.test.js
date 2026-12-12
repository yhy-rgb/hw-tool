const assert = require('node:assert/strict');
const test = require('node:test');
const http = require('node:http');
const { measureConfirmedUpload } = require('./network-upload');

async function withServer(handler, check) {
    const server = http.createServer(handler);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    try {
        return await check(`http://127.0.0.1:${server.address().port}/speedtest/upload.php`);
    } finally {
        server.closeAllConnections();
        await new Promise(resolve => server.close(resolve));
    }
}

test('measures uploads using bytes acknowledged by the receiving server', async () => {
    let received = 0;
    let largestRequest = 0;
    await withServer((req, res) => {
        let size = 0;
        req.on('data', chunk => { size += chunk.length; });
        req.on('end', () => {
            received += size;
            largestRequest = Math.max(largestRequest, size);
            res.end(`size=${size}\n`);
        });
    }, async url => {
        // 首次 fetch 初始化和 CI 调度可能超过 250ms，给真实 HTTP 采样留出余量。
        const result = await measureConfirmedUpload(url, { durationMs: 2000 });
        assert.ok(result.mbps > 0);
        assert.ok(result.confirmedBytes > 0 && result.confirmedBytes <= received);
        assert.ok(largestRequest <= 256 * 1024);
        assert.ok(result.samples >= 3);
    });
});

test('does not mistake a success page or a partial acknowledgement for uploaded bytes', async () => {
    for (const response of ['<html>OK</html>', 'size=1\n']) {
        await withServer((req, res) => {
            req.resume();
            req.on('end', () => res.end(response));
        }, async url => {
            await assert.rejects(measureConfirmedUpload(url, { durationMs: 250 }), /确认/);
        });
    }
});

test('never follows a redirect to another upload destination', async () => {
    let redirectedRequests = 0;
    await withServer((req, res) => { redirectedRequests++; res.end('size=16384'); }, async other => {
        await withServer((req, res) => {
            req.resume();
            res.writeHead(302, { Location: other }).end();
        }, async url => {
            await assert.rejects(measureConfirmedUpload(url, { durationMs: 250 }), /302/);
        });
    });
    assert.equal(redirectedRequests, 0);
});

test('bounds a stalled upload and does not report unconfirmed socket writes as bandwidth', async () => {
    await withServer(req => req.resume(), async url => {
        const started = Date.now();
        await assert.rejects(measureConfirmedUpload(url, { durationMs: 100 }), /超时|确认/);
        assert.ok(Date.now() - started < 2000);
    });
});

test('starts gently and increases concurrency only after upload acknowledgements', async t => {
    let active = 0;
    const concurrency = [];
    t.mock.method(globalThis, 'fetch', async (url, options) => {
        concurrency.push(++active);
        await new Promise(resolve => setTimeout(resolve, 10));
        active--;
        return new Response(`size=${options.body.byteLength}\n`);
    });
    const result = await measureConfirmedUpload('http://node.example/upload.php', {durationMs:2000});
    assert.deepEqual(concurrency.slice(0,3), [1,1,1]);
    assert.ok(Math.max(...concurrency) <= 4);
    assert.ok(Math.max(...concurrency) > 1);
    assert.ok(result.mbps > 0);
});

test('recovers from transient connection errors during the measurement window', async t => {
    let attempts = 0;
    t.mock.method(globalThis, 'fetch', async (url, options) => {
        if (++attempts <= 8) throw new Error('temporary connection reset');
        await new Promise(resolve => setTimeout(resolve, 10));
        return new Response(`size=${options.body.byteLength}\n`);
    });
    const result = await measureConfirmedUpload('http://node.example/upload.php', {durationMs:2000});
    assert.ok(result.confirmedBytes > 0);
    assert.ok(result.samples >= 3);
    assert.ok(result.mbps > 0);
});
