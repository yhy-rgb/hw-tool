const { randomBytes } = require('node:crypto');
const { performance } = require('node:perf_hooks');

const targetUrl = 'https://speed.cloudflare.com';
const sampleBytes = 1_000_000;
const round = value => Math.round(value * 100) / 100;

async function measure(path, body) {
    const start = performance.now();
    const response = await fetch(targetUrl + path, {
        method: body ? 'POST' : 'GET',
        body,
        cache: 'no-store',
        redirect: 'error',
        signal: AbortSignal.timeout(15000)
    });
    if (!response.ok) {
        await response.body?.cancel();
        throw new Error('HTTP ' + response.status);
    }

    let bytes = 0;
    for await (const chunk of response.body || []) {
        bytes += chunk.length;
        if (bytes > sampleBytes) throw new Error('测速响应超过预期大小');
    }
    if (!body && !bytes && path !== '/__down?bytes=0') {
        throw new Error('下载资源为空');
    }
    const duration = performance.now() - start;
    return { duration, mbps: round((body?.length ?? bytes) * 8 / duration / 1000) };
}

async function runNetworkTest() {
    const result = {
        targetUrl,
        testedAt: new Date().toISOString(),
        status: 'failed',
        downloadMbps: null,
        uploadMbps: null,
        idleLatencyMs: null,
        loadedLatencyMs: null,
        jitterMs: null,
        packetLossPct: null
    };
    const errors = [];
    const idle = [];
    for (let i = 0; i < 3; i++) {
        try {
            idle.push((await measure('/__down?bytes=0')).duration);
        } catch (error) {
            errors.push('延迟探测失败：' + error.message);
            break;
        }
    }
    if (idle.length) result.idleLatencyMs = round(idle.reduce((a, b) => a + b) / idle.length);
    if (idle.length > 1) {
        const differences = idle.slice(1).map((sample, i) => Math.abs(sample - idle[i]));
        result.jitterMs = round(differences.reduce((a, b) => a + b) / differences.length);
    }

    try {
        result.downloadMbps = (await measure('/__down?bytes=' + sampleBytes)).mbps;
    } catch (error) {
        errors.push('下载测速失败：' + error.message);
    }
    try {
        result.uploadMbps = (await measure('/__up', randomBytes(sampleBytes))).mbps;
    } catch (error) {
        errors.push('上传测速失败：' + error.message);
    }
    if (result.downloadMbps !== null && result.uploadMbps !== null) result.status = 'complete';
    else if (result.downloadMbps !== null || result.uploadMbps !== null || idle.length) result.status = 'partial';
    if (errors.length) result.error = errors.join('。');
    return result;
}

module.exports = { runNetworkTest };
