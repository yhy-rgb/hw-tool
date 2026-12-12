const { execFile } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const { promisify } = require('node:util');
const { performance } = require('node:perf_hooks');
const { setTimeout: delay } = require('node:timers/promises');
const { measureConfirmedUpload } = require('./network-upload');

const execute = promisify(execFile);
const round = value => Math.round(value * 100) / 100;
const validRate = value => Number.isFinite(value) && value > 0;

function isPackagedApp() {
    try { return require('node:sea').isSea(); } catch { return false; }
}

function speedtestExecutable() {
    if (process.env.HW_TOOL_SPEEDTEST_GO) return process.env.HW_TOOL_SPEEDTEST_GO;
    const filename = process.platform === 'win32' ? 'speedtest-go.exe' : 'speedtest-go';
    if (isPackagedApp()) return path.join(path.dirname(process.execPath), filename);
    const candidates = [path.join(__dirname, 'dist', filename), path.join(__dirname, filename)];
    return candidates.find(file => fs.existsSync(file)) || candidates[0];
}

function isLatencyConnectionTimeout(error) {
    const detail = String(error.stderr || error.message);
    return /latency/i.test(detail) && /server connect timeout/i.test(detail);
}

function getNodeUrl(server) {
    if (!server.url || !server.host) throw new Error('缺少国内节点地址');
    const url = new URL(server.url);
    if (!['http:', 'https:'].includes(url.protocol) ||
        url.host !== server.host || url.username || url.password) {
        throw new Error('测速节点地址与国内节点信息不一致');
    }
    return url;
}

async function measureLatency(server, deadline) {
    const url = new URL('latency.txt', getNodeUrl(server));
    const samples = [];
    let warmedUp = false;
    for (let attempt = 0; attempt < 7; attempt++) {
        const remaining = Math.floor(deadline - performance.now());
        if (remaining <= 0) break;
        url.searchParams.set('r', `${Date.now()}-${attempt}-${Math.random()}`);
        const started = performance.now();
        try {
            const response = await fetch(url.href, {
                cache: 'no-store', redirect: 'manual',
                signal: AbortSignal.timeout(Math.min(2000, remaining))
            });
            if (!response.ok) {
                await response.body?.cancel();
            } else if ((await response.text()).trim() === 'test=test') {
                // 排除第一次建连的耗时；样本用毫秒浮点数计算，避免纳秒整数平方溢出。
                if (warmedUp) samples.push(performance.now() - started);
                warmedUp = true;
            }
        } catch {
            // 单次连接失败不计入样本，也不能用 0 代替。
        }
        if (attempt < 6 && deadline - performance.now() > 100) await delay(100);
    }
    if (samples.length < 3) {
        throw new Error(`延迟与抖动复测采样不足（有效 ${samples.length} 次，需要至少 3 次）`);
    }
    const mean = samples.reduce((sum, value) => sum + value, 0) / samples.length;
    const variance = samples.reduce((sum, value) => sum + (value - mean) ** 2, 0) / samples.length;
    return { latency: round(mean), jitter: round(Math.sqrt(variance)), count: samples.length };
}

async function runNetworkTest() {
    const deadline = performance.now() + 75000;
    const result = {
        targetUrl: '国内测速节点',
        testedAt: new Date().toISOString(),
        status: 'failed',
        downloadMbps: null,
        uploadMbps: null,
        idleLatencyMs: null,
        loadedLatencyMs: null,
        jitterMs: null,
        packetLossPct: null
    };

    const executable = speedtestExecutable();

    try {
        let stdout;
        try {
            ({ stdout } = await execute(
                executable,
                ['--json', '--filter-cc=CN'],
                { timeout: 75000, maxBuffer: 1024 * 1024, windowsHide: true }
            ));
        } catch (error) {
            const remaining = Math.floor(deadline - performance.now());
            // 仅重试延迟建连失败，保留国内筛选；不延长总时限，也不反复循环重试。
            if (!isLatencyConnectionTimeout(error) || remaining < 15000) throw error;
            result.connectionRetried = true;
            ({ stdout } = await execute(
                executable,
                ['--json', '--filter-cc=CN', '--ping-mode=tcp'],
                { timeout: remaining, maxBuffer: 1024 * 1024, windowsHide: true }
            ));
        }
        const server = JSON.parse(stdout).servers?.[0];
        if (server?.cc !== 'CN' || server.country !== 'China') {
            throw new Error('没有找到可用的国内测速节点');
        }

        result.targetUrl = ['国内测速节点', server.name, server.sponsor].filter(Boolean).join(' · ');
        if (validRate(server.dl_speed)) result.downloadMbps = round(server.dl_speed * 8 / 1e6);
        if (validRate(server.ul_speed)) result.uploadMbps = round(server.ul_speed * 8 / 1e6);
        if (Number.isFinite(server.latency) && server.latency >= 0) {
            result.idleLatencyMs = round(server.latency / 1e6);
        }
        if (Number.isFinite(server.jitter) && server.jitter >= 0) {
            result.jitterMs = round(server.jitter / 1e6);
        }
        const loss = server.packet_loss;
        if (loss?.sent > 0 && loss.max >= 0) {
            result.packetLossPct = round((1 - (loss.sent - loss.dup) / (loss.max + 1)) * 100);
        }

        let latencyError;
        if (result.idleLatencyMs === null || result.jitterMs === null) {
            try {
                // 在上传复测前测量空闲延迟，避免本程序的上传流量干扰采样。
                const latency = await measureLatency(server, Math.min(deadline, performance.now() + 8000));
                result.idleLatencyMs = latency.latency;
                result.jitterMs = latency.jitter;
                result.latencyMethod = 'http-samples';
                result.latencySampleCount = latency.count;
            } catch (error) {
                latencyError = error.message;
            }
        }

        let uploadError;
        if (result.uploadMbps === null && server.url && server.host) {
            try {
                const uploadUrl = getNodeUrl(server);
                const upload = await measureConfirmedUpload(uploadUrl.href, {
                    durationMs: Math.min(12000, deadline - performance.now())
                });
                result.uploadMbps = round(upload.mbps);
                result.uploadMethod = 'confirmed-http';
            } catch (error) {
                uploadError = error.message;
            }
        }

        const errors = [];
        if (result.downloadMbps === null) errors.push('当前国内节点的下载测速未成功，请稍后重试');
        if (result.uploadMbps === null) {
            errors.push('当前国内节点的上传测速未成功' + (uploadError ? '：' + uploadError : '，请稍后重试'));
        }
        if (result.idleLatencyMs === null || result.jitterMs === null) {
            errors.push('延迟或网络抖动未测得：' + (latencyError || '组件未返回有效数据'));
        }
        if (errors.length === 0) {
            result.status = 'complete';
        } else {
            result.status = result.downloadMbps !== null || result.uploadMbps !== null
                ? 'partial' : 'failed';
            result.error = errors.join('；');
        }
    } catch (error) {
        const detail = String(error.stderr || error.message).trim().slice(0, 500);
        result.error = error.code === 'ENOENT'
            ? isPackagedApp()
                ? '测速组件缺失，请重新安装硬件检测。'
                : '本地测速组件缺失，请将测速程序放到：' + executable
            : error.killed
                ? '国内测速节点响应超时，请稍后重试。'
                : isLatencyConnectionTimeout(error)
                    ? '国内测速节点连接超时' + (result.connectionRetried ? '，自动重试后仍无法连接' : '') + '。请稍后重试；如启用了代理或 VPN，请检查其国内节点连接线路。'
                : '测速失败：' + detail;
    }

    return result;
}

module.exports = { runNetworkTest };
