const assert = require('node:assert/strict');
const test = require('node:test');
const { cleanDeviceModel, buildNetworkInfo, buildHardwareDetails } = require('./hardware-info');
const { buildStorageDetails } = require('./storage-info');

test('Mac storage reports physical disk capacity and shows each mounted APFS container only once', () => {
    const disks = [
        { device: 'disk0', name: 'APPLE SSD AP0256Q', size: 251000193024, serialNum: 'SSD-1' },
        ...[4, 7, 8].map(device => ({ device: 'disk' + device, type: 'Disk Image', size: 100000000 }))
    ];
    const mounts = [
        ['/dev/disk3s1s1', '/', 245107195904, 5055508480],
        ['/dev/disk3s2', '/System/Volumes/Preboot', 245107195904, 5055508480],
        ['/dev/disk3s5', '/System/Volumes/Data', 245107195904, 5055508480],
        ['/dev/disk3s6', '/System/Volumes/VM', 245107195904, 5055508480],
        ['/dev/disk4s1', '/private/tmp/homebrew-dmg', 1438605312, 573435904],
        ['/dev/disk7s1', '/Volumes/安装镜像', 132612096, 0],
        ['/dev/disk8s1', '/Volumes/APFS 镜像', 200237056, 66088960],
        ['/dev/disk9s1', '/Volumes/????', 100000000000, 50000000000],
        ['/dev/disk11s1', '/Volumes/照片', 123456789101, 50000000000],
        ['/dev/disk11s2', '/Volumes/备份', 123456789101, 50000000000]
    ].map(([fs, mount, size, available]) => ({ fs, mount, size, available, type: fs.includes('disk9') ? 'exfat' : 'apfs' }));
    const physical = { AllDisksAndPartitions: [
        { DeviceIdentifier: 'disk0', Size: 251000193024 },
        { DeviceIdentifier: 'disk9', Size: 100000000001, Partitions: [{ DeviceIdentifier: 'disk9s1', VolumeName: '外接硬盘' }] },
        { DeviceIdentifier: 'disk10', Size: 123456789102 }
    ] };
    const apfs = { Containers: [
        { PhysicalStores: [{ DeviceIdentifier: 'disk0s2' }], CapacityCeiling: 245107195904, CapacityFree: 5055508480, Volumes: [
            { DeviceIdentifier: 'disk3s1', Name: 'Macintosh HD', Roles: ['System'] },
            { DeviceIdentifier: 'disk3s2', Name: 'Preboot', Roles: ['Preboot'] },
            { DeviceIdentifier: 'disk3s5', Name: 'Data', Roles: ['Data'] },
            { DeviceIdentifier: 'disk3s6', Name: 'VM', Roles: ['VM'] }
        ] },
        { PhysicalStores: [{ DeviceIdentifier: 'disk6s1' }], Volumes: [{ DeviceIdentifier: 'disk8s1', Name: 'APFS 镜像' }] },
        { PhysicalStores: [{ DeviceIdentifier: 'disk10s1' }], CapacityCeiling: 123456789101, CapacityFree: 50000000000, Volumes: [
            { DeviceIdentifier: 'disk11s1', Name: '照片', Roles: [] }, { DeviceIdentifier: 'disk11s2', Name: '备份', Roles: ['Backup'] }
        ] }
    ] };
    const storage = buildStorageDetails(disks, mounts, 'darwin', { physical, apfs });
    assert.deepEqual(storage.physicalDisks.map(disk => disk.device), ['disk0', 'disk9', 'disk10']);
    assert.equal(storage.physicalDisks[0].serialNum, 'SSD-1');
    assert.equal(storage.diskTotalBytes, 474456982127);
    assert.deepEqual(storage.diskPartitions, [
        { drive_letter: 'Macintosh HD（APFS）', total_bytes: 245107195904, available_bytes: 5055508480 },
        { drive_letter: '照片、备份（APFS）', total_bytes: 123456789101, available_bytes: 50000000000 },
        { drive_letter: '外接硬盘（EXFAT）', total_bytes: 100000000000, available_bytes: 50000000000 }
    ]);

    const fallback = buildStorageDetails(disks, mounts, 'darwin');
    assert.equal(fallback.diskTotalBytes, 251000193024);
    assert.deepEqual(fallback.diskPartitions, [
        { drive_letter: '启动卷（APFS）', total_bytes: 245107195904, available_bytes: 5055508480 }
    ]);
});

test('Windows volumes keep their drive letters and byte fields', () => {
    const disks = [{ size: 500000000000, device: 'PhysicalDrive0' }];
    const storage = buildStorageDetails(disks, [
        { mount: 'C:', size: 250000000000, available: 50000000000 },
        { mount: 'D:', size: 249000000000, available: 0 }
    ], 'win32');
    assert.equal(storage.physicalDisks, disks);
    assert.equal(storage.diskTotalBytes, 500000000000);
    assert.deepEqual(storage.diskPartitions, [
        { drive_letter: 'C:', total_bytes: 250000000000, available_bytes: 50000000000 },
        { drive_letter: 'D:', total_bytes: 249000000000, available_bytes: 0 }
    ]);
});

test('omits BIOS placeholder models while preserving actual device models', () => {
    for (const model of ['System Product Name', ' To Be Filled By O.E.M. ', 'Default string', 'N/A', '', null]) {
        assert.equal(cleanDeviceModel(model), null);
    }
    assert.equal(cleanDeviceModel(' MacBookPro18,3 '), 'MacBookPro18,3');
    assert.equal(cleanDeviceModel('ThinkPad T14 Gen 4'), 'ThinkPad T14 Gen 4');
});

test('collects every address per adapter, labels virtual adapters and excludes loopback', () => {
    const result = buildNetworkInfo([
        { iface: 'Ethernet', ifaceName: 'Intel Ethernet', mac: 'AA-BB-CC-DD-EE-FF', default: true, type: 'wired', operstate: 'up', speed: 1000 },
        { iface: 'Wi-Fi', ifaceName: 'Wireless', mac: '00:00:00:00:00:00', operstate: 'down', speed: -1 },
        { iface: 'vEthernet', virtual: true, operstate: 'up' },
        { iface: 'lo', internal: true }
    ], {
        Ethernet: [
            { address: '192.168.1.2', family: 'IPv4', internal: false },
            { address: '192.168.1.3', family: 'IPv4', internal: false },
            { address: 'fe80::123', family: 'IPv6', internal: false }
        ],
        lo: [{ address: '127.0.0.1', family: 'IPv4', internal: true }]
    }, 'office-pc', '192.168.1.1');
    assert.equal(result.hostName, 'office-pc');
    assert.equal(Object.hasOwn(result,'defaultGateway'),false);
    assert.deepEqual(result.localIpv4Addresses, ['192.168.1.2', '192.168.1.3']);
    assert.equal(result.networkAdapters.length, 2);
    assert.equal(result.networkAdapters[0].macAddress, 'aa:bb:cc:dd:ee:ff');
    assert.equal(result.networkAdapters[0].linkSpeedMbps, 1000);
    assert.equal(result.networkAdapters[1].macAddress, null);
    assert.equal(result.networkAdapters[1].linkSpeedMbps, null);
    assert.equal(result.networkAdapters.some(row => row.isVirtual), false);
});

test('retains OS adapter addresses if the detailed network collector is unavailable', () => {
    const result = buildNetworkInfo([], {
        en0: [{ address: '10.0.0.8', family: 'IPv4', internal: false, mac: 'aa:bb:cc:dd:ee:ff' }],
        lo0: [{ address: '::1', family: 'IPv6', internal: true }]
    }, 'mac', null);
    assert.equal(result.networkAdapters.length, 1);
    assert.deepEqual(result.networkAdapters[0].ipv4Addresses, ['10.0.0.8']);
    assert.equal(result.networkAdapters[0].status, 'unknown');
});

test('preserves per-disk and per-module inventory and calculates monitor diagonal from physical dimensions', () => {
    const details = buildHardwareDetails([
        {device:'disk0',vendor:'Samsung',name:'SSD 980',serialNum:'DISK-1',size:1000000000000,type:'SSD',interfaceType:'NVMe'},
        {device:'disk1',vendor:'Seagate',name:'ST2000',serialNum:'DISK-2',size:2000000000000,type:'HD',interfaceType:'SATA'}
    ], [{size:8589934592,bank:'DIMM_A1',type:'DDR4',clockSpeed:3200,manufacturer:'Kingston',partNum:'KVR',serialNum:'RAM-1',formFactor:'DIMM'}],
    [{model:'DELL U2419H',vendor:'Dell',serial:'DISPLAY-1',sizeX:52.7,sizeY:29.6,resolutionX:1920,resolutionY:1080,currentRefreshRate:60,main:true}],4,[], 'win32');
    assert.equal(details.physicalDisks[0].interfaceType,'NVMe');
    assert.equal(details.physicalDisks[1].mediaType,'HDD');
    assert.equal(details.physicalDisks[1].serialNumber,'DISK-2');
    assert.equal(details.memoryModules[0].capacityBytes,8589934592);
    assert.equal(details.memoryModules[0].clockSpeedMhz,3200);
    assert.deepEqual(details.memorySlots,{totalSlots:4,usedSlots:1,freeSlots:3,onboard:false});
    assert.equal(details.displays[0].serialNumber,'DISPLAY-1');
    assert.equal(details.displays[0].sizeInches,23.8);
});

test('does not invent free RAM slots or monitor size when the OS does not report them', () => {
    const details=buildHardwareDetails([], [{size:17179869184,type:'LPDDR5',formFactor:'SOC',bank:'0'}],[{model:'Built-in display',sizeX:null,sizeY:null}],null);
    assert.equal(details.memorySlots.totalSlots,null);
    assert.equal(details.memorySlots.freeSlots,null);
    assert.equal(details.memorySlots.onboard,true);
    assert.equal(details.displays[0].sizeInches,null);
    const missing=buildHardwareDetails([],[],[],4);
    assert.equal(missing.memorySlots.usedSlots,null);
    assert.equal(missing.memorySlots.freeSlots,null);
});

test('a laptop with both soldered and replaceable RAM is not labelled as entirely onboard',()=>{
    const mixed=buildHardwareDetails([],[{size:8*1024**3,formFactor:'SMD'},{size:8*1024**3,formFactor:'SODIMM'}],[],2);
    assert.equal(mixed.memorySlots.onboard,false);
    assert.equal(mixed.memorySlots.freeSlots,null);
    assert.equal(mixed.memoryModules.length,2);
});

test('prefers the monitor identity read directly from WMI over an incomplete si model',()=>{
    const details=buildHardwareDetails([],[],[{model:'C7390',serial:'H4LR802303'}],null,
        [{model:'C27F390',serialNumber:'H4LR802303',manufacturer:'SAM',widthMm:600,heightMm:340}],'win32');
    assert.equal(details.displays[0].model,'C27F390');
    assert.equal(details.displays[0].sizeInches,27.2);
});

test('matches identical monitor models by display identity when serial numbers are missing',()=>{
    const details=buildHardwareDetails([],[],[
        {model:'Same model',displayId:'display\\ABC\\UID1',deviceName:'\\\\.\\DISPLAY1'},
        {model:'Same model',displayId:'display\\ABC\\UID2',deviceName:'\\\\.\\DISPLAY2'}
    ],null,[
        {model:'Same model',instanceName:'DISPLAY\\ABC\\UID2_0',widthMm:600,heightMm:340,serialNumber:'SECOND'},
        {model:'Same model',instanceName:'DISPLAY\\ABC\\UID1_0',widthMm:520,heightMm:290,serialNumber:'FIRST'}
    ],'win32');
    assert.equal(details.displays[0].serialNumber,'FIRST');
    assert.equal(details.displays[1].serialNumber,'SECOND');
    assert.equal(details.displays[0].widthMm,520);
});

test('joins adapter hardware, DNS, DHCP and observed source routes without labelling unknown DHCP as static', () => {
    const result=buildNetworkInfo([{iface:'Ethernet',ifaceName:'Ethernet',mac:'aa:bb:cc:dd:ee:ff',dhcp:false,default:true}],
        {Ethernet:[{address:'192.168.1.5',internal:false}]},'pc','192.168.1.1',{
            adapters:[{name:'Ethernet',manufacturer:'Intel',model:'Intel I219-V',driverVersion:'12.19',dhcpEnabled:true,dnsServers:['192.168.1.1']}],
            dnsServers:['192.168.1.1'],defaultIpv4Interface:'Ethernet',
            publicChecks:{ipv4:{address:'1.2.3.4',localAddress:'192.168.1.5',status:'ok'},ipv6:{address:null,status:'unavailable',error:'ENETUNREACH'}}
        });
    assert.equal(result.networkAdapters[0].manufacturer,'Intel');
    assert.equal(result.networkAdapters[0].driverVersion,'12.19');
    assert.equal(result.networkAdapters[0].dhcpEnabled,true);
    assert.deepEqual(result.networkAdapters[0].dnsServers,['192.168.1.1']);
    assert.equal(result.publicIpv4,'1.2.3.4');
    assert.equal(Object.hasOwn(result,'publicIpv6'),false);
    assert.equal(Object.hasOwn(result,'networkEgress'),false);
    const unknown=buildNetworkInfo([], {en0:[{address:'10.0.0.2',internal:false}]},'mac',null);
    assert.equal(unknown.networkAdapters[0].dhcpEnabled,null);
});

test('removes virtual adapter addresses and virtual route details even when si marks TAP as physical',()=>{
    const result=buildNetworkInfo([
        {iface:'Ethernet',virtual:false}, {iface:'SSTAP 1',ifaceName:'TAP-Windows Adapter V9',virtual:false},
        {iface:'VMware Network Adapter VMnet1',virtual:false}, {iface:'mihomo',virtual:false}, {iface:'awdl0',virtual:false}, {iface:'llw0',virtual:false}
    ],{Ethernet:[{address:'192.168.1.2',internal:false}],mihomo:[{address:'198.18.0.1',internal:false}]},'pc','198.18.0.2',{
        adapters:[{name:'mihomo',physicalAdapter:false}],defaultIpv4Interface:'mihomo',
        publicChecks:{ipv4:{address:'1.2.3.4',localAddress:'198.18.0.1',status:'ok'},ipv6:{address:'2400::1'}}
    });
    assert.deepEqual(result.networkAdapters.map(row=>row.name),['Ethernet']);
    assert.deepEqual(result.localIpv4Addresses,['192.168.1.2']);
    assert.equal(Object.hasOwn(result,'defaultGateway'),false);
    assert.equal(Object.hasOwn(result,'networkEgress'),false);
    assert.equal(result.publicIpv4,'1.2.3.4');
});
