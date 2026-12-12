const { randomBytes } = require('node:crypto');
const { performance } = require('node:perf_hooks');
const { setTimeout: delay } = require('node:timers/promises');

// 部分节点无法在 CLI 的采样窗口内完成约 1 MB 的上传。
// 使用自适应小块重测，只统计服务器明确确认收到的字节。
async function measureConfirmedUpload(url, { durationMs = 12000 } = {}) {
    if (!(durationMs > 0)) throw new Error('上传复测超时');
    const started = performance.now();
    const deadline = started + durationMs;
    const payload = randomBytes(256 * 1024);
    let confirmedBytes = 0;
    let samples = 0;
    let failedRequests = 0;
    let lastError = '未收到有效的上传确认';
    const workers = new Set();

    function launch(primary = false) {
        const running = worker(primary).finally(() => workers.delete(running));
        workers.add(running);
    }

    async function worker(primary) {
        let size = 4 * 1024;
        while (performance.now() < deadline) {
            const requestStarted = performance.now();
            const remaining = Math.max(1, Math.ceil(deadline - requestStarted));
            try {
                const response = await fetch(url, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/octet-stream' },
                    body: payload.subarray(0, size),
                    redirect: 'manual',
                    signal: AbortSignal.timeout(Math.min(6000, remaining))
                });
                if (!response.ok) {
                    await response.body?.cancel();
                    lastError = `上传节点返回 HTTP ${response.status}`;
                    return;
                }
                const acknowledgement = /^size=(\d+)\s*$/.exec((await response.text()).trim());
                if (!acknowledgement || Number(acknowledgement[1]) !== size) {
                    lastError = '节点未确认完整接收上传数据';
                    return;
                }
                confirmedBytes += size;
                samples++;
                const elapsed = Math.max(1, performance.now() - requestStarted);
                // 以约 500ms 的请求为目标，限制增长速度，避免大块上传反复超时。
                size = Math.round(Math.max(4 * 1024,
                    Math.min(payload.length, size * 2, size * 500 / elapsed)));
                // 先确认连接可上传，再逐步加并发；慢链路保留主工作线程继续采样。
                if (!primary && elapsed > 1000) return;
                if (samples >= 3 && elapsed < 800 && workers.size < 4 && deadline - performance.now() > 1000) launch();
            } catch (error) {
                lastError = error.name === 'TimeoutError' ? '上传节点响应超时' : '未收到有效的上传确认';
                failedRequests++;
                size = Math.max(4 * 1024, Math.floor(size / 2));
                const remaining = Math.floor(deadline - performance.now());
                if (remaining <= 0) break;
                // 不在两次瞬时失败后提前放弃整个采样窗口，也避免失败时紧密循环。
                await delay(Math.min(100, remaining));
            }
        }
    }

    launch(true);
    while (workers.size) await Promise.race(workers);
    const elapsed = performance.now() - started;
    if (samples < 3 || elapsed < durationMs * 0.8) {
        throw new Error(`${lastError}（有效上传确认 ${samples} 次）`);
    }
    return {
        mbps: confirmedBytes * 8 / (elapsed / 1000) / 1e6,
        confirmedBytes,
        samples,
        failedRequests,
        durationMs: elapsed
    };
}

module.exports = { measureConfirmedUpload };
