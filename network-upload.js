const { randomBytes } = require('node:crypto');
const { performance } = require('node:perf_hooks');

// 部分节点无法在 CLI 的采样窗口内完成约 1 MB 的上传。
// 使用自适应小块重测，只统计服务器明确确认收到的字节。
async function measureConfirmedUpload(url, { durationMs = 12000 } = {}) {
    if (!(durationMs > 0)) throw new Error('上传复测超时');
    const started = performance.now();
    const deadline = started + durationMs;
    const payload = randomBytes(256 * 1024);
    let confirmedBytes = 0;
    let samples = 0;
    let lastError = '未收到有效的上传确认';

    async function worker() {
        let size = 16 * 1024;
        let failures = 0;
        while (performance.now() < deadline) {
            const requestStarted = performance.now();
            const remaining = Math.max(1, Math.ceil(deadline - requestStarted));
            try {
                const response = await fetch(url, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/octet-stream' },
                    body: payload.subarray(0, size),
                    redirect: 'manual',
                    signal: AbortSignal.timeout(Math.min(4000, remaining))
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
                failures = 0;
                const elapsed = Math.max(1, performance.now() - requestStarted);
                // 以约 500ms 的请求为目标，限制增长速度，避免大块上传反复超时。
                size = Math.round(Math.max(16 * 1024,
                    Math.min(payload.length, size * 2, size * 500 / elapsed)));
            } catch (error) {
                lastError = error.name === 'TimeoutError' ? '上传节点响应超时' : '未收到有效的上传确认';
                size = Math.max(16 * 1024, Math.floor(size / 2));
                if (++failures >= 2) return;
            }
        }
    }

    await Promise.all(Array.from({ length: 4 }, worker));
    const elapsed = performance.now() - started;
    if (samples < 3 || elapsed < durationMs * 0.8) throw new Error(lastError);
    return {
        mbps: confirmedBytes * 8 / (elapsed / 1000) / 1e6,
        confirmedBytes,
        samples,
        durationMs: elapsed
    };
}

module.exports = { measureConfirmedUpload };
