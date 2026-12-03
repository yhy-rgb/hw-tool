const { setTimeout: delay } = require('node:timers/promises');
const { randomBytes } = require('node:crypto');
const dgram = require('node:dgram');

const round = value => Math.round(value * 100) / 100;

async function probe(url, count, signal, method, stop = signal) {
    const samples = [];
    for (let i = 0; i < count && !stop.aborted; i++) {
        const start = performance.now();
        try {
            const response = await fetch(url, {
                method,
                cache: 'no-store',
                redirect: 'error',
                signal: AbortSignal.any([signal, AbortSignal.timeout(3000)])
            });
            const elapsed = performance.now() - start;
            await response.body?.cancel();
            if (response.ok) samples.push(elapsed);
        } catch {}
        if (!stop.aborted) await delay(150, undefined, { signal: stop }).catch(() => {});
    }
    return samples;
}

function measurePacketLoss(host, port) {
    return new Promise(resolve => {
        const socket = dgram.createSocket('udp4');
        const packets = new Set();
        const timers = [];
        const count = 10;
        let received = 0;
        let finished = false;
        function finish(result) {
            if (finished) return;
            finished = true;
            timers.forEach(clearTimeout);
            socket.close();
            resolve(result);
        }
        timers.push(setTimeout(() => finish(null), 2500));
        socket.on('error', () => finish(null));
        socket.on('message', message => {
            if (packets.delete(message.toString('hex'))) received++;
            if (received === count) finish(0);
        });
        socket.connect(port, host, () => {
            if (finished) return;
            for (let i = 0; i < count; i++) {
                timers.push(setTimeout(() => {
                    const packet = randomBytes(16);
                    packets.add(packet.toString('hex'));
                    socket.send(packet, error => { if (error) finish(null); });
                }, i * 100));
            }
            timers.push(setTimeout(() => finish(round((count - received) * 100 / count)), 2100));
        });
    });
}

async function transfer(url, signal, body) {
    const start = performance.now();
    const response = await fetch(url, {
        method: body ? 'POST' : 'GET',
        headers: body ? { 'Content-Type': 'application/octet-stream' } : { 'Accept-Encoding': 'identity' },
        body,
        cache: 'no-store',
        redirect: 'error',
        signal
    });
    if (!response.ok) {
        await response.body?.cancel();
        throw new Error('HTTP ' + response.status);
    }
    let bytes = 0;
    for await (const chunk of response.body || []) {
        if (!body) {
            bytes += chunk.length;
            if (bytes > 32 * 1024 ** 2) throw new Error('下载资源超过 32 MiB');
        }
    }
    if (!body && !bytes) throw new Error('下载资源为空');
    return round((body ? body.length : bytes) * 8 / (performance.now() - start) / 1000);
}

const average = samples => samples.length ? round(samples.reduce((sum, value) => sum + value, 0) / samples.length) : null;

async function runNetworkTest(config = {}) {
    const { origin, downloadPath, uploadPath, probePath, probeMethod = 'HEAD', udpEchoPort } = config;
    const result = {
        targetUrl: origin || null,
        testedAt: new Date().toISOString(),
        status: 'unavailable',
        downloadMbps: null,
        uploadMbps: null,
        idleLatencyMs: null,
        loadedLatencyMs: null,
        jitterMs: null,
        packetLossPct: null
    };
    if (!origin || !probePath) {
        return { ...result, error: '当前环境延迟探测地址尚未配置。' };
    }
    const base = new URL(origin);
    const endpoint = path => {
        const url = new URL(path, base);
        if (url.origin !== base.origin) throw new Error('测速资源必须与当前环境同源');
        return url;
    };
    const download = downloadPath && endpoint(downloadPath);
    const upload = uploadPath && endpoint(uploadPath);
    const ping = endpoint(probePath);
    const idle = await probe(ping, 5, AbortSignal.timeout(8000), probeMethod);
    result.idleLatencyMs = average(idle);
    result.jitterMs = average(idle.slice(1).map((value, index) => Math.abs(value - idle[index])));
    const loaded = [];
    const errors = [];
    if (!idle.length) errors.push('当前环境未返回有效的延迟探测响应');
    if (!download || !upload) errors.push('尚未配置下载或上传测速资源');
    for (const [key, url, body] of [
        ['downloadMbps', download, undefined],
        ['uploadMbps', upload, randomBytes(10 * 1024 ** 2)]
    ]) {
        if (!url) continue;
        const controller = new AbortController();
        const transferSignal = AbortSignal.timeout(6500);
        const transferResult = transfer(url, transferSignal, body);
        const samples = probe(ping, 20, transferSignal, probeMethod, controller.signal);
        try {
            result[key] = await transferResult;
        } catch (error) {
            errors.push((body ? '上传' : '下载') + '测速失败：' + error.message);
        } finally {
            controller.abort();
            const transferSamples = await samples;
            if (result[key] !== null) loaded.push(...transferSamples);
        }
    }
    result.loadedLatencyMs = average(loaded);
    if (Number.isInteger(udpEchoPort) && udpEchoPort > 0 && udpEchoPort <= 65535) {
        result.packetLossPct = await measurePacketLoss(base.hostname, udpEchoPort);
    }
    const metrics = ['downloadMbps', 'uploadMbps', 'idleLatencyMs', 'loadedLatencyMs', 'jitterMs', 'packetLossPct'];
    result.status = metrics.every(key => result[key] !== null) ? 'complete'
        : metrics.some(key => result[key] !== null) ? 'partial' : 'failed';
    if (errors.length) result.error = errors.join('。');
    return result;
}

module.exports = { runNetworkTest };
