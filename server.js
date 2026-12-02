const http = require('http');
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');
const si = require('systeminformation');

let sea = null;
try { sea = require('node:sea'); } catch (e) {}

// 自动判断：如果是打包后的 exe 就从内部读取网页，否则从同级目录读取
function getHtmlContent() {
    if (sea && sea.isSea()) {
        return sea.getAsset('index.html', 'utf8');
    }
    return fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
}

// 跨平台获取默认浏览器及精确版本号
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
                version = verOut.match(/REG_SZ\s+([^\s]+)/)?.[1] || '未知';
            } else if (progIdOut.includes('MSEdgeHTM')) {
                browser = 'Microsoft Edge';
                const verOut = execSync('reg query "HKEY_CURRENT_USER\\Software\\Microsoft\\Edge\\BLBeacon" /v version', { encoding: 'utf8' });
                version = verOut.match(/REG_SZ\s+([^\s]+)/)?.[1] || '未知';
            } else if (progIdOut.includes('FirefoxURL')) {
                browser = 'Mozilla Firefox';
                const verOut = execSync('reg query "HKEY_LOCAL_MACHINE\\SOFTWARE\\Mozilla\\Mozilla Firefox" /v CurrentVersion', { encoding: 'utf8' });
                version = verOut.match(/REG_SZ\s+([^\s]+)/)?.[1] || '未知';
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
    return { defaultBrowser: browser, browserVersion: version };
}

// 采集硬件与系统精确信息
async function collectAllInfo() {
    const [cpu, mem, diskLayout, fsSize, osInfo, system, baseboard] = await Promise.all([
        si.cpu(), si.mem(), si.diskLayout(), si.fsSize(), si.osInfo(), si.system(), si.baseboard()
    ]);
    const totalDiskBytes = diskLayout.reduce((sum, d) => sum + (d.size || 0), 0);
    const browserInfo = getDefaultBrowser();
    return {
        cpuModel: `${cpu.manufacturer} ${cpu.brand}`.trim(),
        cpuPhysicalCores: cpu.physicalCores,
        cpuLogicalCores: cpu.cores,
        memoryTotalGB: `${(mem.total / (1024 ** 3)).toFixed(2)} GB`,
        memoryAvailableGB: `${(mem.available / (1024 ** 3)).toFixed(2)} GB`,
        diskTotalGB: `${(totalDiskBytes / (1024 ** 3)).toFixed(2)} GB`,
        diskPartitions: fsSize.filter(p => p.size > 1024 ** 3).map(p => `${p.mount} (总计: ${(p.size / (1024 ** 3)).toFixed(1)} GB, 可用: ${(p.available / (1024 ** 3)).toFixed(1)} GB)`),
        osFamily: osInfo.distro,
        osVersion: osInfo.release,
        osArch: osInfo.arch,
        manufacturer: system.manufacturer,
        deviceModel: system.model,
        motherboardManufacturer: baseboard.manufacturer || '未知',
        motherboardModel: baseboard.model || '未知',
        motherboardSerial: baseboard.serial || '未知',
        defaultBrowser: browserInfo.defaultBrowser,
        browserVersion: browserInfo.browserVersion
    };
}

const server = http.createServer(async (req, res) => {
    if (req.url === '/api/info') {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify(await collectAllInfo()));
    } else {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(getHtmlContent());
    }
});

const PORT = 18888;
server.listen(PORT, () => {
    const url = `http://localhost:${PORT}`;
    console.log(`服务已启动: ${url}`);
    execSync(process.platform === 'win32' ? `start ${url}` : `open ${url}`);
});
