const { execFile } = require('node:child_process');
const path = require('node:path');
const { promisify } = require('node:util');
const { performance } = require('node:perf_hooks');
const { measureConfirmedUpload } = require('./network-upload');

const execute = promisify(execFile);
const round = value => Math.round(value * 100) / 100;
const validRate = value => Number.isFinite(value) && value > 0;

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

    const executable = process.env.HW_TOOL_SPEEDTEST_GO || path.join(
        path.dirname(process.execPath),
        process.platform === 'win32' ? 'speedtest-go.exe' : 'speedtest-go'
    );

    try {
        const { stdout } = await execute(
            executable,
            ['--json', '--filter-cc=CN'],
            { timeout: 75000, maxBuffer: 1024 * 1024, windowsHide: true }
        );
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

        let uploadError;
        if (result.uploadMbps === null && server.url && server.host) {
            try {
                const uploadUrl = new URL(server.url);
                if (!['http:', 'https:'].includes(uploadUrl.protocol) ||
                    uploadUrl.host !== server.host || uploadUrl.username || uploadUrl.password) {
                    throw new Error('上传节点地址与国内节点信息不一致');
                }
                const upload = await measureConfirmedUpload(uploadUrl.href, {
                    durationMs: Math.min(12000, deadline - performance.now())
                });
                result.uploadMbps = round(upload.mbps);
                result.uploadMethod = 'confirmed-http';
            } catch (error) {
                uploadError = error.message;
            }
        }

        if (result.downloadMbps !== null && result.uploadMbps !== null) {
            result.status = 'complete';
        } else {
            result.status = result.downloadMbps !== null || result.uploadMbps !== null
                ? 'partial' : 'failed';
            result.error = result.uploadMbps === null
                ? '当前国内节点的上传测速未成功' + (uploadError ? '：' + uploadError : '，请稍后重试')
                : '当前国内节点的下载测速未成功，请稍后重试';
        }
    } catch (error) {
        const detail = String(error.stderr || error.message).trim().slice(0, 500);
        result.error = error.code === 'ENOENT'
            ? '测速组件缺失，请重新安装硬件检测。'
            : error.killed
                ? '国内测速节点响应超时，请稍后重试。'
                : '测速失败：' + detail;
    }

    return result;
}

module.exports = { runNetworkTest };
