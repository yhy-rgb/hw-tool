const http = require('node:http');
const https = require('node:https');
const dns = require('node:dns');
const { isIP } = require('node:net');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const execute = promisify(execFile);

function isPublicAddress(address, family) {
    if (isIP(address) !== family) return false;
    if (family === 6) return /^[23]/i.test(address) && !/^2001:db8:/i.test(address);
    const [a,b,c] = address.split('.').map(Number);
    return !(a === 0 || a === 10 || a === 127 || a >= 224 ||
        (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
        (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) ||
        (a === 198 && [18,19].includes(b)) || (a === 192 && b === 0) ||
        (a === 198 && b === 51 && c === 100) || (a === 203 && b === 0 && c === 113));
}

// 强制地址族；记录实际 socket 源地址，不用本机网卡地址冒充公网地址。
function queryPublicAddress(url, family, { timeoutMs = 4000 } = {}) {
    return new Promise(resolve => {
        const checkedAt = new Date().toISOString();
        const service = new URL(url).hostname;
        let done = false;
        let request;
        const timer = setTimeout(() => {
            finish({ error: '公网地址查询超时' });
            request?.destroy();
        }, timeoutMs);
        function finish(result) {
            if (done) return;
            done = true;
            clearTimeout(timer);
            resolve({ address: null, localAddress: null, remoteAddress: null, status: 'unavailable', service, checkedAt, ...result });
        }
        try {
            const transport = url.startsWith('https:') ? https : http;
            request = transport.get(url, { family, agent: false, headers: { Accept: 'text/plain', 'User-Agent': 'hw-tool/1.0' } }, response => {
                const socket = response.socket;
                const connection = { localAddress: socket.localAddress || null, remoteAddress: socket.remoteAddress || null };
                if (response.statusCode !== 200) {
                    finish({ ...connection, error: '公网地址服务返回 HTTP ' + response.statusCode });
                    response.destroy();
                    return;
                }
                let body = '';
                response.setEncoding('utf8');
                response.on('data', chunk => {
                    body += chunk;
                    if (body.length > 256) { finish({ error: '公网地址服务返回内容异常' }); response.destroy(); }
                });
                response.on('error', () => finish({ error: '公网地址响应中断' }));
                response.on('end', () => {
                    let address = body.trim();
                    // 国内 LibreSpeed 查询接口返回 JSON，其余备用服务返回纯文本。
                    if (address.startsWith('{')) {
                        try { address = JSON.parse(address).processedString; } catch { address = ''; }
                    }
                    finish(isPublicAddress(address, family)
                        ? { ...connection, address, status: 'ok', error: null }
                        : { ...connection, error: '未返回有效的公网 IPv' + family + ' 地址' });
                });
            });
            request.on('error', error => finish({ error: '公网 IPv' + family + ' 查询未成功（' + (error.code || '连接失败') + '）' }));
        } catch { finish({ error: '无法创建公网地址查询连接' }); }
    });
}

const windowsScript = String.raw`
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding
$nics = @(try { Get-CimInstance Win32_NetworkAdapter -ErrorAction Stop } catch {})
$configs = @(try { Get-CimInstance Win32_NetworkAdapterConfiguration -ErrorAction Stop } catch {})
$drivers = @(try { Get-CimInstance Win32_PnPSignedDriver -Filter "DeviceClass='NET'" -ErrorAction Stop } catch {})
$ipInterfaces = @(try { Get-NetIPInterface -ErrorAction Stop } catch {})
$adapters = @($nics | ForEach-Object {
    $nic = $_
    $config = $configs | Where-Object { $_.Index -eq $nic.Index } | Select-Object -First 1
    $driver = $drivers | Where-Object { $_.DeviceID -eq $nic.PNPDeviceID } | Select-Object -First 1
    [pscustomobject]@{
        name=$nic.NetConnectionID; macAddress=$nic.MACAddress; interfaceIndex=$nic.InterfaceIndex
        manufacturer=$nic.Manufacturer; model=$nic.Name; driverVersion=$driver.DriverVersion
        dhcpEnabled=$(if ($null -ne $config) { [bool]$config.DHCPEnabled } else { $null })
        dhcpServer=$config.DHCPServer; dnsServers=@($config.DNSServerSearchOrder)
        status=$(if ($nic.NetConnectionStatus -eq 2) { 'up' } elseif ($null -ne $nic.NetConnectionStatus) { 'down' } else { 'unknown' })
    }
})
$routes = @(try {
    Get-NetRoute -PolicyStore ActiveStore -ErrorAction Stop | Where-Object { $_.DestinationPrefix -eq '0.0.0.0/0' -or $_.DestinationPrefix -eq '::/0' } | ForEach-Object {
        $route = $_
        $ipInterface = $ipInterfaces | Where-Object { $_.InterfaceIndex -eq $route.InterfaceIndex -and $_.AddressFamily -eq $route.AddressFamily } | Select-Object -First 1
        [pscustomobject]@{ prefix=$route.DestinationPrefix; name=$route.InterfaceAlias; cost=([int]$route.RouteMetric + [int]$ipInterface.InterfaceMetric) }
    }
} catch {})
$default4 = $routes | Where-Object prefix -eq '0.0.0.0/0' | Sort-Object cost | Select-Object -First 1
$default6 = $routes | Where-Object prefix -eq '::/0' | Sort-Object cost | Select-Object -First 1
$slotCount = try { (Get-CimInstance Win32_PhysicalMemoryArray -ErrorAction Stop | Measure-Object MemoryDevices -Sum).Sum } catch { $null }
function Decode-MonitorText($value) { -join @($value | Where-Object { $_ -gt 0 } | ForEach-Object { [char]$_ }) }
$monitorSizes = @(try { Get-CimInstance -Namespace root/wmi -ClassName WmiMonitorBasicDisplayParams -ErrorAction Stop } catch {})
$monitors = @(try {
    Get-CimInstance -Namespace root/wmi -ClassName WmiMonitorID -ErrorAction Stop | Where-Object Active | ForEach-Object {
        $monitor = $_
        $size = $monitorSizes | Where-Object InstanceName -eq $monitor.InstanceName | Select-Object -First 1
        [pscustomobject]@{
            instanceName=$monitor.InstanceName; model=(Decode-MonitorText $monitor.UserFriendlyName)
            manufacturer=(Decode-MonitorText $monitor.ManufacturerName); serialNumber=(Decode-MonitorText $monitor.SerialNumberID)
            widthMm=$(if ($size.MaxHorizontalImageSize -gt 0) { $size.MaxHorizontalImageSize * 10 } else { $null })
            heightMm=$(if ($size.MaxVerticalImageSize -gt 0) { $size.MaxVerticalImageSize * 10 } else { $null })
        }
    }
} catch {})
[pscustomobject]@{ adapters=$adapters; memorySlotCount=$slotCount; displays=$monitors; defaultIpv4Interface=$default4.name; defaultIpv6Interface=$default6.name } | ConvertTo-Json -Depth 7 -Compress
`;

function parseMacNetworkProfile(profile) {
    const adapters = (profile.SPNetworkDataType || []).filter(row => row.interface).map(row => ({
        name: row.interface, model: row.model || row.spnetwork_model || null,
        manufacturer: row.vendor || null, driverVersion: row.driver_version || null,
        dhcpEnabled: row.IPv4?.ConfigMethod === 'DHCP' ? true : row.IPv4?.ConfigMethod === 'Manual' ? false : null,
        dnsServers: Array.isArray(row.DNS?.ServerAddresses) ? row.DNS.ServerAddresses : []
    }));
    return { adapters, displays: [], memorySlotCount: null };
}

async function collectPlatformDetails() {
    const options = { timeout: 12000, maxBuffer: 4 * 1024 * 1024, windowsHide: true };
    try {
        if (process.platform === 'win32') {
            const encoded = Buffer.from(windowsScript, 'utf16le').toString('base64');
            const { stdout } = await execute('powershell.exe', ['-NoProfile','-NonInteractive','-EncodedCommand',encoded], options);
            return JSON.parse(stdout.replace(/^\uFEFF/, '').trim());
        }
        if (process.platform === 'darwin') {
            const [profile,route4,route6,systemDns] = await Promise.all([
                execute('/usr/sbin/system_profiler',['SPNetworkDataType','-json'], options).catch(() => ({stdout:'{}'})),
                execute('/sbin/route',['-n','get','default'], options).catch(() => ({stdout:''})),
                execute('/sbin/route',['-n','get','-inet6','default'], options).catch(() => ({stdout:''})),
                execute('/usr/sbin/scutil',['--dns'], options).catch(() => ({stdout:''}))
            ]);
            return {
                ...parseMacNetworkProfile(JSON.parse(profile.stdout)),
                defaultIpv4Interface: route4.stdout.match(/interface:\s*(\S+)/)?.[1] || null,
                defaultIpv6Interface: route6.stdout.match(/interface:\s*(\S+)/)?.[1] || null,
                dnsServers: [...new Set([...systemDns.stdout.matchAll(/nameserver\[\d+\]\s*:\s*(\S+)/g)].map(match => match[1]))]
            };
        }
    } catch {}
    return { adapters: [], displays: [], memorySlotCount: null };
}

async function collectNetworkDetails() {
    const [platform,ipv4,ipv6] = await Promise.all([
        collectPlatformDetails(),
        queryPublicAddress('https://test.ustc.edu.cn/backend/getIP.php',4).then(result =>
            result.status === 'ok' ? result : queryPublicAddress('https://ip.3322.net/',4)),
        queryPublicAddress('https://test6.ustc.edu.cn/backend/getIP.php',6)
    ]);
    let fallbackDns = [];
    try { fallbackDns = new dns.Resolver().getServers(); } catch {}
    const defaultAdapter = (platform.adapters || []).find(row => row.name === platform.defaultIpv4Interface);
    const platformDns = (platform.dnsServers || []).filter(Boolean);
    const adapterDns = (defaultAdapter?.dnsServers || []).filter(Boolean);
    return { ...platform, dnsServers: platformDns.length ? platformDns : adapterDns.length ? adapterDns : fallbackDns,
        publicChecks: { ipv4, ipv6 } };
}

module.exports = { queryPublicAddress, parseMacNetworkProfile, collectNetworkDetails };
