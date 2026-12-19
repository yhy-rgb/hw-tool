const { execFile } = require('node:child_process');

const diskId = value => String(value || '').replace(/^\/dev\//, '');
const wholeDisk = value => diskId(value).match(/^disk\d+(?=s\d|$)/)?.[0];
const volumeId = value => diskId(value).replace(/^(disk\d+s\d+)s\d+$/, '$1');
const measured = value => typeof value === 'number' && Number.isFinite(value) && value >= 0;

function readDiskutil(args) {
    const options = { timeout: 5000, maxBuffer: 4 * 1024 ** 2 };
    return new Promise(resolve => {
        execFile('/usr/sbin/diskutil', args, options, (error, plist) => {
            if (error || !plist) return resolve(null);
            const convert = execFile('/usr/bin/plutil', ['-convert', 'json', '-o', '-', '-'], options, (error, output) => {
                if (error) return resolve(null);
                try { resolve(JSON.parse(output)); } catch { resolve(null); }
            });
            convert.stdin.on('error', () => {});
            convert.stdin.end(plist);
        });
    });
}

async function readMacStorage(platform = process.platform) {
    if (platform !== 'darwin') return null;
    const [physical, apfs] = await Promise.all([
        readDiskutil(['list', '-plist', 'physical']),
        readDiskutil(['apfs', 'list', '-plist'])
    ]);
    return { physical, apfs };
}

function volumeRow(name, total, available) {
    return { drive_letter: name, total_bytes: Math.round(total), available_bytes: measured(available) ? Math.round(available) : null };
}

function buildStorageDetails(disks, mounts, platform = process.platform, mac = null) {
    let physicalDisks = disks;
    let diskPartitions;
    if (platform === 'darwin') {
        const profiler = new Map();
        for (const disk of disks) {
            if ([disk.name, disk.type, disk.interfaceType].some(value => /^(?:apple )?disk image$/i.test(String(value || '').trim()))) continue;
            const id = wholeDisk(disk.device || disk.BSDName);
            if (id && (!profiler.has(id) || disk.serialNum)) profiler.set(id, disk);
        }
        const nativeDisks = mac?.physical?.AllDisksAndPartitions;
        const verified = Array.isArray(nativeDisks);
        const knownDisks = new Set(verified ? nativeDisks.map(disk => disk.DeviceIdentifier) : profiler.keys());
        physicalDisks = verified ? nativeDisks.map(disk => {
            const details = profiler.get(disk.DeviceIdentifier);
            return { ...details, device: disk.DeviceIdentifier, size: disk.Size > 0 ? disk.Size : details?.size };
        }) : [...profiler.values()];

        const userMounts = mounts.filter(mount => mount.size > 0 &&
            (mount.mount === '/' || /^\/Volumes\/[^/]+$/.test(mount.mount)));
        const startup = userMounts.find(mount => mount.mount === '/');
        const handled = new Set();
        diskPartitions = [];
        for (const container of mac?.apfs?.Containers || []) {
            const volumes = new Map((container.Volumes || []).map(volume => [volume.DeviceIdentifier, volume]));
            const mounted = userMounts.filter(mount => volumes.has(volumeId(mount.fs)));
            mounted.forEach(mount => handled.add(mount));
            const primary = mounted.find(mount => mount === startup);
            // A boot snapshot is trusted; non-boot containers must be backed by a physical disk.
            if (!primary && !(container.PhysicalStores || []).some(store => knownDisks.has(wholeDisk(store.DeviceIdentifier)))) continue;
            const visible = mounted.filter(mount => mount === startup || !(volumes.get(volumeId(mount.fs)).Roles || [])
                .some(role => /^(data|system|preboot|recovery|vm|update|xart|hardware)$/i.test(role)));
            const representative = primary || visible[0];
            if (!representative) continue;
            const names = visible.map(mount => volumes.get(volumeId(mount.fs)).Name ||
                (mount === startup ? '启动卷' : mount.mount.slice('/Volumes/'.length)));
            const total = container.CapacityCeiling > 0 ? container.CapacityCeiling : representative.size;
            const available = measured(container.CapacityFree) ? container.CapacityFree : representative.available;
            const row = volumeRow([...new Set(names)].join('、') + '（APFS）', total, available);
            if (primary) diskPartitions.unshift(row);
            else diskPartitions.push(row);
        }

        const nativeVolumes = new Map((verified ? nativeDisks : []).flatMap(disk => [disk, ...(disk.Partitions || [])])
            .map(disk => [disk.DeviceIdentifier, disk.VolumeName]));
        for (const mount of userMounts) {
            if (handled.has(mount) || (mount !== startup && !knownDisks.has(wholeDisk(mount.fs)))) continue;
            const name = nativeVolumes.get(diskId(mount.fs)) || (mount === startup ? '启动卷' : mount.mount.slice('/Volumes/'.length));
            const type = /^(?!unknown$)[a-z0-9_+-]+$/i.test(mount.type || '') ? '（' + mount.type.toUpperCase() + '）' : '';
            const row = volumeRow(name + type, mount.size, mount.available);
            if (mount === startup) diskPartitions.unshift(row);
            else diskPartitions.push(row);
        }
    } else {
        diskPartitions = mounts.filter(mount => mount.size > 0)
            .map(mount => volumeRow(mount.mount, mount.size, mount.available));
    }
    const knownSizes = physicalDisks.filter(disk => disk.size > 0);
    const total = knownSizes.reduce((sum, disk) => sum + Number(disk.size), 0);
    const diskTotalBytes = platform === 'darwin' && !knownSizes.length ? null : Math.round(total);
    return { physicalDisks, diskTotalBytes, diskPartitions };
}

module.exports = { buildStorageDetails, readMacStorage };
