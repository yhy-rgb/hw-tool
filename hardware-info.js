const { isIP } = require('node:net');

function cleanDeviceModel(value) {
    const model = typeof value === 'string' ? value.trim() : '';
    const normalized = model.toLowerCase().replace(/[\s._-]+/g, '');
    return !model || [
        'systemproductname', 'systemmodel', 'tobefilledbyoem', 'defaultstring',
        'unknown', 'none', 'na', 'n/a', 'notapplicable', 'notspecified', 'notavailable'
    ].includes(normalized) ? null : model;
}

const text = value => {
    const normalized = typeof value === 'string' ? value.trim() : '';
    return normalized && !/^(unknown|n\/?a|none|not specified|default string)$/i.test(normalized) ? normalized : null;
};
const positive = value => Number.isFinite(Number(value)) && Number(value) > 0 ? Number(value) : null;
const list = value => Array.isArray(value) ? value : [];

function buildHardwareDetails(disks, memory, displays, slotCount, displayDetails = [], platform = process.platform) {
    const modules = list(memory).filter(row => positive(row.size));
    const hasOnboard = modules.some(row => /^(soc|smd|bga|chip)$/i.test(row.formFactor || ''));
    const onboard = modules.length > 0 && modules.every(row => /^(soc|smd|bga|chip)$/i.test(row.formFactor || ''));
    // 混合板载/可更换内存时，固件的 MemoryDevices 未必只统计插槽，不能直接相减。
    const totalSlots = hasOnboard ? null : positive(slotCount) || (list(memory).some(row => !positive(row.size)) ? list(memory).length : null);
    return {
        physicalDisks: list(disks).map(row => ({
            device: text(row.device), manufacturer: text(row.vendor), model: text(row.name),
            serialNumber: text(row.serialNum), capacityBytes: positive(row.size),
            mediaType: /^(hd|hdd)$/i.test(row.type) ? 'HDD' : text(row.type), interfaceType: text(row.interfaceType)
        })),
        memoryModules: modules.map(row => ({
            slot: text(row.bank), manufacturer: text(row.manufacturer), model: text(row.partNum),
            serialNumber: text(row.serialNum), capacityBytes: positive(row.size), type: text(row.type),
            clockSpeedMhz: positive(row.clockSpeed), formFactor: text(row.formFactor)
        })),
        memorySlots: {
            totalSlots, usedSlots: hasOnboard || !list(memory).length ? null : modules.length,
            freeSlots: list(memory).length && totalSlots !== null && totalSlots >= modules.length ? totalSlots - modules.length : null,
            onboard
        },
        displays: list(displays).map(row => {
            const identity = value => text(value)?.toLowerCase().replace(/_\d+$/, '');
            const strong = list(displayDetails).filter(detail => row.displayId && detail.instanceName && identity(row.displayId) === identity(detail.instanceName));
            const bySerial = list(displayDetails).filter(detail => row.serial && detail.serialNumber && row.serial === detail.serialNumber);
            const byModel = list(displayDetails).filter(detail => row.model && detail.model && row.model.trim() === detail.model.trim());
            const detail = strong.length === 1 ? strong[0] : bySerial.length === 1 ? bySerial[0] :
                byModel.length === 1 ? byModel[0] : list(displays).length === 1 && displayDetails.length === 1 ? displayDetails[0] : {};
            // 当前 si v5 在 Windows 返回 WMI 的厘米数；Linux EDID 返回毫米。
            const multiplier = platform === 'win32' ? 10 : 1;
            const widthMm = positive(detail.widthMm) || (positive(row.sizeX) ? Number(row.sizeX) * multiplier : null);
            const heightMm = positive(detail.heightMm) || (positive(row.sizeY) ? Number(row.sizeY) * multiplier : null);
            return {
                model: text(detail.model) || text(row.model), manufacturer: text(detail.manufacturer) || text(row.vendor),
                serialNumber: text(detail.serialNumber) || text(row.serial), widthMm, heightMm,
                sizeInches: widthMm && heightMm ? Math.round(Math.hypot(widthMm, heightMm) / 25.4 * 10) / 10 : null,
                width: positive(row.resolutionX) || positive(row.currentResX), height: positive(row.resolutionY) || positive(row.currentResY),
                refreshRateHz: positive(row.currentRefreshRate), isPrimary: Boolean(row.main)
            };
        })
    };
}

function buildNetworkInfo(interfaces, addresses, hostName, gateway, details = {}) {
    const detailed = Array.isArray(interfaces) ? interfaces : [];
    const rows = new Map(detailed.map(row => [row.iface, row]));
    for (const name of Object.keys(addresses)) {
        if (!rows.has(name)) rows.set(name, { iface: name });
    }
    const adapters = [];
    for (const [name, row] of rows) {
        const entries = addresses[name] || [];
        if (row.internal || (entries.length && entries.every(entry => entry.internal))) continue;
        const ipv4 = entries.filter(entry => !entry.internal && isIP(entry.address) === 4).map(entry => entry.address);
        const ipv6 = entries.filter(entry => !entry.internal && isIP(entry.address) === 6).map(entry => entry.address);
        if (!Object.hasOwn(addresses, name)) {
            if (isIP(row.ip4) === 4) ipv4.push(row.ip4);
            if (isIP(row.ip6) === 6) ipv6.push(row.ip6);
        }
        const mac = (row.mac || entries.find(entry => entry.mac)?.mac || '').replace(/-/g, ':').toLowerCase();
        const extra = list(details.adapters).find(detail => detail.name === name ||
            (mac && detail.macAddress?.replace(/-/g, ':').toLowerCase() === mac)) || {};
        adapters.push({
            name, description: row.ifaceName || name,
            type: extra.type || row.type || null, status: extra.status || row.operstate || 'unknown',
            isDefault: details.defaultIpv4Interface ? details.defaultIpv4Interface === name : Boolean(row.default), isVirtual: Boolean(row.virtual),
            macAddress: /^[0-9a-f]{2}(:[0-9a-f]{2}){5}$/.test(mac) && mac !== '00:00:00:00:00:00' ? mac : null,
            ipv4Addresses: [...new Set(ipv4)], ipv6Addresses: [...new Set(ipv6)],
            linkSpeedMbps: Number.isFinite(row.speed) && row.speed > 0 ? row.speed : null,
            manufacturer: text(extra.manufacturer), model: text(extra.model), driverVersion: text(extra.driverVersion),
            dhcpEnabled: typeof extra.dhcpEnabled === 'boolean' ? extra.dhcpEnabled : null,
            dhcpServer: text(extra.dhcpServer), dnsServers: list(extra.dnsServers).filter(ip => isIP(ip)),
            interfaceIndex: positive(extra.interfaceIndex)
        });
    }
    const defaultIpv4 = details.defaultIpv4Interface || adapters.find(row => row.isDefault)?.name || null;
    function egress(check) {
        const value = check || { address: null, status: 'unavailable', error: '公网地址尚未检测' };
        const adapter = value.localAddress && adapters.find(row => [...row.ipv4Addresses, ...row.ipv6Addresses].includes(value.localAddress.replace(/%.+$/, '').replace(/^::ffff:/, '')));
        return { ...value, interfaceName: adapter?.name || null, isVirtual: adapter ? adapter.isVirtual : null };
    }
    const ipv4 = egress(details.publicChecks?.ipv4);
    const ipv6 = egress(details.publicChecks?.ipv6);
    return {
        hostName: hostName || null,
        defaultGateway: gateway || null,
        localIpv4Addresses: [...new Set(adapters.flatMap(row => row.ipv4Addresses))],
        localIpv6Addresses: [...new Set(adapters.flatMap(row => row.ipv6Addresses))],
        networkAdapters: adapters,
        dnsServers: [...new Set(list(details.dnsServers).filter(ip => isIP(ip)))],
        publicIpv4: ipv4.address || null, publicIpv6: ipv6.address || null,
        networkEgress: { defaultIpv4Interface: defaultIpv4, defaultIpv6Interface: details.defaultIpv6Interface || null, ipv4, ipv6 }
    };
}

module.exports = { cleanDeviceModel, buildNetworkInfo, buildHardwareDetails };
