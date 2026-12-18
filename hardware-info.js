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

function buildDeviceIdentity(cpu, baseboard, disks, identifiers = {}) {
    const valid = value => {
        const cleaned = text(value);
        return cleaned && cleanDeviceModel(cleaned) && !/^(UNKNOWN_.*|0+|f{8,})$/i.test(cleaned) && !cleaned.includes('+') ? cleaned : null;
    };
    const platformIdentity = valid(identifiers.platformUuid) || valid(identifiers.platformSerial);
    const cpuIdentifier = valid(identifiers.cpuIdentifier) || (platformIdentity && 'MAC-' + platformIdentity);
    const boardSerialNo = valid(baseboard.serial) || valid(identifiers.platformSerial)
        || (platformIdentity && 'MAC-BOARD-' + platformIdentity);
    const serials = list(disks).filter(disk => !/usb/i.test(disk.interfaceType || '') && disk.removable !== true)
        .map(disk => valid(disk.serialNum)).filter(Boolean).sort();
    const diskSerialNo = serials[0] || (platformIdentity && 'MAC-STORAGE-' + platformIdentity);
    return { cpuIdentifier, boardSerialNo, diskSerialNo,
        deviceUid: cpuIdentifier && boardSerialNo && diskSerialNo ? [cpuIdentifier,boardSerialNo,diskSerialNo].join('+') : null };
}

function isVirtualAdapter(row, extra = {}) {
    const label = [row.iface,row.ifaceName,extra.name,extra.model,extra.manufacturer].filter(Boolean).join(' ');
    return row.virtual === true || extra.physicalAdapter === false ||
        /^(ROOT|SWD)\\/i.test(extra.pnpDeviceId || '') ||
        /vmware|hyper-v|vethernet|virtualbox|vbox|\bvirtual\b|\btap[-\s]|sstap|wintun|wireguard|mihomo|\btunnel\b|\bloopback\b|\b(?:utun|tun|tap|veth|awdl|llw|anpi|ipsec|gif|stf)\d+\b|\b(?:docker|bridge|br-)\d*/i.test(label);
}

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
        if (isVirtualAdapter(row,extra)) {
            continue;
        }
        adapters.push({
            name, description: row.ifaceName || name,
            type: extra.type || row.type || null, status: extra.status || row.operstate || 'unknown',
            isVirtual: false,
            macAddress: /^[0-9a-f]{2}(:[0-9a-f]{2}){5}$/.test(mac) && mac !== '00:00:00:00:00:00' ? mac : null,
            ipv4Addresses: [...new Set(ipv4)], ipv6Addresses: [...new Set(ipv6)],
            linkSpeedMbps: Number.isFinite(row.speed) && row.speed > 0 ? row.speed : null,
            manufacturer: text(extra.manufacturer), model: text(extra.model), driverVersion: text(extra.driverVersion),
            dhcpEnabled: typeof extra.dhcpEnabled === 'boolean' ? extra.dhcpEnabled : null,
            dhcpServer: text(extra.dhcpServer), dnsServers: list(extra.dnsServers).filter(ip => isIP(ip)),
            interfaceIndex: positive(extra.interfaceIndex)
        });
    }
    return {
        hostName: hostName || null,
        localIpv4Addresses: [...new Set(adapters.flatMap(row => row.ipv4Addresses))],
        localIpv6Addresses: [...new Set(adapters.flatMap(row => row.ipv6Addresses))],
        networkAdapters: adapters,
        dnsServers: [...new Set(list(details.dnsServers).filter(ip => isIP(ip)))],
        publicIpv4: details.publicChecks?.ipv4?.address || null
    };
}

module.exports = { cleanDeviceModel, buildNetworkInfo, buildHardwareDetails, buildDeviceIdentity, isVirtualAdapter };
