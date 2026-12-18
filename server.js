const http = require('http');
const fs = require('fs');
const path = require('path');
const { execSync, execFile, spawn } = require('child_process');
const si = require('systeminformation');
const os = require('node:os');
const { cleanDeviceModel, buildNetworkInfo, buildHardwareDetails, buildDeviceIdentity } = require('./hardware-info');
const { collectNetworkDetails } = require('./network-details');
const { createDeviceAccess, routes: deviceRoutes } = require('./device-access');

let sea = null;
try { sea = require('node:sea'); } catch (e) {}

// ================= 1. 读取内置环境配置 =================
function getEnvConfig() {
    try {
        if (sea && sea.isSea()) {
            return JSON.parse(sea.getAsset('env-config.json', 'utf8'));
        }
        const configPath = path.join(__dirname, 'env-config.json');
        if (fs.existsSync(configPath)) {
            return JSON.parse(fs.readFileSync(configPath, 'utf8'));
        }
    } catch (e) {}
    return { envKey: 'local', envName: '本地开发环境', domain: 'http://127.0.0.1:10101/administration' };
}

const CURRENT_ENV = getEnvConfig();
const BACKEND_DOMAIN = (CURRENT_ENV.envKey === 'local' && process.env.HW_TOOL_BACKEND_URL || CURRENT_ENV.domain).replace(/\/$/, '');
const deviceAccess = createDeviceAccess(BACKEND_DOMAIN, CURRENT_ENV.envKey);
const { runNetworkTest } = require('./network-test');
const QRCode = require('qrcode');

function getHtmlContent() {
    if (sea && sea.isSea()) {
        return sea.getAsset('index.html', 'utf8');
    }
    return fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
}

// ================= 3. 辅助采集函数 =================
function getDefaultBrowser() {
    const platform = process.platform;
    let browser = '未识别';
    let version = '未知';
    try {
        if (platform === 'win32') {
            const progIdOut = execSync('reg query "HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\http\\UserChoice" /v ProgId', { encoding: 'utf8' });
            if (progIdOut.includes('ChromeHTML')) {
                browser = 'Google Chrome';
                const verOut = execSync('reg query "HKEY_CURRENT_USER\\Software\\Google\\Chrome\\BLBeacon" /v version', { encoding: 'utf8' });
                const m = verOut.match(/REG_SZ\s+([^\s]+)/);
                version = m ? m[1] : '未知';
            } else if (progIdOut.includes('MSEdgeHTM')) {
                browser = 'Microsoft Edge';
                const verOut = execSync('reg query "HKEY_CURRENT_USER\\Software\\Microsoft\\Edge\\BLBeacon" /v version', { encoding: 'utf8' });
                const m = verOut.match(/REG_SZ\s+([^\s]+)/);
                version = m ? m[1] : '未知';
            } else if (progIdOut.includes('FirefoxURL')) {
                browser = 'Mozilla Firefox';
                const verOut = execSync('reg query "HKEY_LOCAL_MACHINE\\SOFTWARE\\Mozilla\\Mozilla Firefox" /v CurrentVersion', { encoding: 'utf8' });
                const m = verOut.match(/REG_SZ\s+([^\s]+)/);
                version = m ? m[1] : '未知';
            }
        } else if (platform === 'darwin') {
            let defaultsOut = '';
            try { defaultsOut = execSync('defaults read ~/Library/Preferences/com.apple.LaunchServices/com.apple.launchservices.secure LSHandlers', { encoding: 'utf8' }); } catch (e) {}
            if (defaultsOut.includes('com.google.chrome')) {
                browser = 'Google Chrome';
                version = execSync('defaults read "/Applications/Google Chrome.app/Contents/Info" CFBundleShortVersionString', { encoding: 'utf8' }).trim();
            } else if (defaultsOut.includes('com.microsoft.edgemac')) {
                browser = 'Microsoft Edge';
                version = execSync('defaults read "/Applications/Microsoft Edge.app/Contents/Info" CFBundleShortVersionString', { encoding: 'utf8' }).trim();
            } else {
                browser = 'Apple Safari';
                version = execSync('defaults read "/Applications/Safari.app/Contents/Info" CFBundleShortVersionString', { encoding: 'utf8' }).trim();
            }
        }
    } catch (err) {}
    return { defaultBrowserName: browser, defaultBrowserVersion: version };
}

async function readHardwareIdentifiers() {
    if (process.platform === 'darwin') {
        return new Promise(resolve => {
            execFile('/usr/sbin/ioreg', ['-rd1', '-c', 'IOPlatformExpertDevice'], { timeout: 5000 }, (error, stdout) => {
                if (error) return resolve({});
                const platformUuid = stdout.match(/"IOPlatformUUID"\s*=\s*"([^"]+)"/)?.[1];
                const platformSerial = stdout.match(/"IOPlatformSerialNumber"\s*=\s*"([^"]+)"/)?.[1];
                resolve({ platformUuid, platformSerial });
            });
        });
    }
    if (process.platform !== 'win32') return {};
    const command = [
        '$cpu = Get-CimInstance Win32_Processor | Select-Object -First 1',
        '[pscustomobject]@{ cpuIdentifier = $cpu.ProcessorId } | ConvertTo-Json -Compress'
    ].join('; ');
    return new Promise(resolve => {
        execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command],
            { timeout: 8000, windowsHide: true }, (error, stdout) => {
                if (error) return resolve({});
                try { resolve(JSON.parse(stdout)); } catch { resolve({}); }
            });
    });
}

function formatOsInstalledTime(date) {
    return date.toISOString().slice(0, 19).replace('T', ' ');
}

function getOsInstalledTime() {
    try {
        if (process.platform === 'win32') {
            const out = execSync('reg query "HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion" /v InstallDate', { encoding: 'utf8' });
            const match = out.match(/REG_DWORD\s+0x([0-9a-fA-F]+)/);
            if (match) {
                const timestampMs = parseInt(match[1], 16) * 1000;
                return formatOsInstalledTime(new Date(timestampMs));
            }
        } else if (process.platform === 'darwin') {
            const stat = fs.statSync('/var/db/.AppleSetupDone');
            return formatOsInstalledTime(stat.birthtime);
        }
    } catch (e) {}
    return null;
}

// ================= 4. 采集本机硬件字段 =================
function deviceIdentity(cpu, baseboard, diskLayout, identifiers) {
    return buildDeviceIdentity(cpu, baseboard, diskLayout, identifiers);
}

async function collectAllInfo() {
    const [cpu, mem, diskLayout, fsSize, osInfo, system, baseboard, graphics, interfaces, memoryLayout, networkDetails] = await Promise.all([
        si.cpu(), si.mem(), si.diskLayout(), si.fsSize(), si.osInfo(), si.system(), si.baseboard(), si.graphics(),
        si.networkInterfaces(true).catch(() => []),
        si.memLayout().catch(() => []), collectNetworkDetails()
    ]);
    // si 的 Windows 网络查询含同步子进程；避免它阻塞标识查询的管道读取和超时处理。
    const identifiers = await readHardwareIdentifiers();

    const browserInfo = getDefaultBrowser();
    const identity = deviceIdentity(cpu, baseboard, diskLayout, identifiers);
    const totalDiskBytes = diskLayout.reduce((sum, d) => sum + (d.size || 0), 0);

    const diskPartitions = fsSize
        .filter(p => p.size > 0)
        .map(p => ({
            drive_letter: p.mount,
            total_bytes: Math.round(p.size),
            available_bytes: Math.round(p.available)
        }));

    const gpus = (graphics.controllers || []).map(gpu => ({
        model: gpu.model || null,
        vramMb: gpu.vram > 0 ? gpu.vram : null
    }));
    const hardwareDetails = buildHardwareDetails(diskLayout, memoryLayout, graphics.displays,
        networkDetails.memorySlotCount, networkDetails.displays);

    const hardwareData = {
        ...identity,
        ...buildNetworkInfo(interfaces, os.networkInterfaces(), osInfo.hostname || os.hostname(), null, networkDetails),
        ...hardwareDetails,
        cpuModel: (cpu.manufacturer + ' ' + cpu.brand).trim(),
        cpuPhysicalCores: cpu.physicalCores || 0,
        cpuLogicalThreads: cpu.cores || 0,
        memoryTotalBytes: Math.round(mem.total || 0),
        memoryAvailableBytes: Math.round(mem.available || 0),
        diskTotalBytes: Math.round(totalDiskBytes),
        diskPartitions: diskPartitions,
        osName: osInfo.distro || '',
        osVersion: osInfo.release || '',
        osArch: osInfo.arch || '',
        deviceModel: cleanDeviceModel(system.model),
        boardVendor: baseboard.manufacturer || '',
        boardModel: baseboard.model || '',
        defaultBrowserName: browserInfo.defaultBrowserName,
        defaultBrowserVersion: browserInfo.defaultBrowserVersion,
        osInstalledTime: getOsInstalledTime(),
        gpus
    };

    return hardwareData;
}

// ================= 5. 本地 HTTP 服务与接口路由 =================
const server = http.createServer(async (req, res) => {
    try {
        const localHost = '127.0.0.1:' + req.socket.localPort;
        if (req.headers.host !== localHost || (req.method === 'POST' &&
            (req.headers['x-hw-tool'] !== '1' || (req.headers.origin && req.headers.origin !== 'http://' + localHost)))) {
            res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ code: 1, msg: '请求来源无权访问本机硬件检测服务' }));
            return;
        }
        if (req.url === '/local/device-identity' && req.method === 'GET') {
            const [cpu, board, disks] = await Promise.all([
                si.cpu(), si.baseboard(), si.diskLayout(),
            ]);
            const identifiers = await readHardwareIdentifiers();
            res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
            res.end(JSON.stringify(deviceIdentity(cpu, board, disks, identifiers)));
            return;
        }

        if (req.url === '/local/hardware-info' && req.method === 'GET') {
            const data = await collectAllInfo();
            res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify(data));
            return;
        }

        if (req.method === 'GET' && req.url.startsWith('/local/device-qr?')) {
            const uid = new URL(req.url, 'http://localhost').searchParams.get('uid');
            if (!uid || uid.split('+').length < 3) {
                res.writeHead(400).end();
                return;
            }
            const detail = new URL((CURRENT_ENV.detailBaseUrl || BACKEND_DOMAIN).replace(/\/$/, '') + '/hardwareInfor/deviceDetail');
            detail.searchParams.set('uid', uid);
            detail.searchParams.set('sig', deviceAccess.signDeviceDetail(uid));
            const image = await QRCode.toDataURL(detail.href, { width: 256, margin: 4 });
            res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
            res.end(JSON.stringify({ image }));
            return;
        }

        if (req.url === '/local/network-test' && req.method === 'POST') {
            const result = await runNetworkTest();
            res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify(result));
            return;
        }

        if (req.url.startsWith('/hardwareInfor/')) {
            const route = new URL(req.url, 'http://127.0.0.1');
            if (deviceRoutes.get(route.pathname) !== req.method) {
                res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
                res.end(JSON.stringify({ code: 1, msg: '设备接口不存在' }));
                return;
            }
            const targetUrl = BACKEND_DOMAIN + route.pathname + route.search;
            if (req.method === 'GET') {
                const backendRes = await fetch(targetUrl, { signal: AbortSignal.timeout(10000), headers: deviceAccess.headers(), redirect: 'error' });
                const text = await backendRes.text();
                res.writeHead(backendRes.status, { 'Content-Type': 'application/json; charset=utf-8' });
                res.end(text);
            } else if (req.method === 'POST') {
                const contentType = req.headers['content-type'] || 'application/json';
                const hasFiles = route.pathname === '/hardwareInfor/saveDeviceScanWithFiles';
                if (hasFiles && !/^multipart\/form-data\s*;/i.test(contentType)) {
                    res.writeHead(415, { 'Content-Type': 'application/json; charset=utf-8' });
                    res.end(JSON.stringify({ code: 1, msg: '文件上传需要 multipart/form-data' }));
                    return;
                }
                const limit = 11 * 1024 ** 2;
                const chunks = [];
                let size = 0;
                req.on('data', chunk => {
                    if (size > limit) return;
                    size += chunk.length;
                    if (size > limit) {
                        chunks.length = 0;
                        res.writeHead(413, { 'Content-Type': 'application/json; charset=utf-8' });
                        res.end(JSON.stringify({ code: 1, msg: '提交内容超过 11 MB' }));
                        return;
                    }
                    chunks.push(chunk);
                });
                req.on('end', async () => {
                    if (size > limit) return;
                    try {
                        const backendRes = await fetch(targetUrl, {
                            method: 'POST',
                            signal: AbortSignal.timeout(hasFiles ? 90000 : 15000),
                            headers: { 'Content-Type': hasFiles ? contentType : 'application/json', ...deviceAccess.headers() },
                            body: Buffer.concat(chunks, size),
                            redirect: 'error'
                        });
                        const text = await backendRes.text();
                        res.writeHead(backendRes.status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
                        res.end(text);
                    } catch (err) {
                        res.writeHead(err.status || 502, { 'Content-Type': 'application/json; charset=utf-8' });
                        res.end(JSON.stringify({ code: 1, msg: '请求后端保存接口失败 (' + targetUrl + '): ' + err.message }));
                    }
                });
            }
            return;
        }

        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(getHtmlContent());
    } catch (err) {
        res.writeHead(err.status || 500, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ code: 1, msg: err.message }));
    }
});

function startWindowsTray(url) {
    try {
        const name = 'windows-tray.ps1';
        const script = sea && sea.isSea()
            ? sea.getAsset(name, 'utf8')
            : fs.readFileSync(path.join(__dirname, name), 'utf8');
        const encoded = Buffer.from(script.replace(/^\uFEFF/, ''), 'utf16le').toString('base64');
        const tray = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-STA', '-EncodedCommand', encoded], {
            windowsHide: true,
            env: { ...process.env, HW_TOOL_TRAY_URL: url, HW_TOOL_TRAY_PARENT: String(process.pid) },
            stdio: ['ignore', 'pipe', 'inherit']
        });
        let ready = false;
        tray.stdout.setEncoding('utf8');
        tray.stdout.once('data', output => { ready = output.trim() === 'ready'; });
        tray.on('error', error => console.error('Windows 托盘启动失败:', error.message));
        tray.on('exit', code => {
            if (ready && code === 0) {
                server.close();
                server.closeAllConnections();
            } else {
                console.error('Windows 托盘已停止，退出码:', code);
            }
        });
        process.once('exit', () => tray.kill());
    } catch (error) {
        console.error('Windows 托盘启动失败:', error.message);
    }
}

server.listen(0, '127.0.0.1', () => {
    const port = server.address().port;
    const url = 'http://127.0.0.1:' + port;
    console.log('[' + CURRENT_ENV.envName + '] 服务已启动: ' + url + ' -> 目标后端: ' + BACKEND_DOMAIN);
    const openCmd = process.platform === 'win32' ? ('start ' + url) : ('open ' + url);
    const background = process.argv.includes('--background');
    if (process.platform === 'win32' && process.env.HW_TOOL_NO_TRAY !== '1') startWindowsTray(url);
    if (!background && process.env.HW_TOOL_NO_BROWSER !== '1') {
        try { execSync(openCmd); } catch (e) {}
    }
});
