const assert=require('node:assert/strict');
const test=require('node:test');
const fs=require('node:fs');
const vm=require('node:vm');
const source=fs.readFileSync(require('node:path').join(__dirname,'server.js'),'utf8');
const {buildDeviceIdentity}=require('./hardware-info');
const {buildStorageDetails}=require('./storage-info');
const definitions=source.slice(source.indexOf('function deviceIdentity('),source.indexOf('// ================= 5.'));

test('identity collection waits for other probes and selects a physical disk independently of the OS disk',async()=>{
    const pending=[];
    const probe=value=>new Promise(resolve=>pending.push(()=>resolve(value)));
    const si={};
    const values={cpu:{manufacturer:'Intel',brand:'Core',physicalCores:8,cores:16},mem:{total:16,available:8},
        diskLayout:[{device:'disk0',serialNum:'DATA-DISK',size:1000},{device:'disk1',serialNum:'SYSTEM-DISK',size:500}],fsSize:[],
        osInfo:{hostname:'pc'},system:{model:'OfficePC'},baseboard:{serial:'BOARD123'},graphics:{controllers:[],displays:[]},
        networkInterfaces:[],networkGatewayDefault:'192.168.1.1',memLayout:[]};
    for(const [name,value] of Object.entries(values))si[name]=()=>probe(value);
    let complete=false;
    const context=vm.createContext({si,process,buildDeviceIdentity,os:{networkInterfaces:()=>({}),hostname:()=> 'pc'},
        readHardwareIdentifiers:async()=>complete?{cpuSerial:'CPU123',cpuIdentifier:'PROCESSOR-FEATURE-ID',diskSerial:'SYSTEM-DISK'}:{},
        collectNetworkDetails:()=>probe({displays:[]}),getDefaultBrowser:()=>({}),getOsInstalledTime:()=>null,
        cleanDeviceModel:value=>value,buildNetworkInfo:()=>({}),buildHardwareDetails:()=>({}),
        buildStorageDetails,readMacStorage:async()=>null});
    vm.runInContext(definitions,context);
    const result=vm.runInContext('collectAllInfo()',context);
    complete=true;pending.forEach(resolve=>resolve());
    const data=await result;
    assert.equal(Object.hasOwn(data,'cpuSerialNo'),false);
    assert.equal(data.diskSerialNo,'DATA-DISK');
    assert.equal(data.cpuIdentifier,'PROCESSOR-FEATURE-ID');
    assert.equal(data.deviceUid,'PROCESSOR-FEATURE-ID+BOARD123+DATA-DISK');
});

test('disk selection ignores array order and USB disks; missing identifiers cannot create a shared placeholder UID',()=>{
    const disks=[{device:'disk9',serialNum:'B-DRIVE'},{device:'disk0',serialNum:'A-DRIVE'},{device:'disk1',serialNum:'000-USB',interfaceType:'USB'}];
    const raw=buildDeviceIdentity({}, {serial:'BOARD123'},disks,{cpuSerial:'OLD-SERIAL',cpuIdentifier:'FEATURES',diskSerial:'OS-DISK'});
    assert.equal(raw.deviceUid,'FEATURES+BOARD123+A-DRIVE');
    assert.equal(Object.hasOwn(raw,'cpuSerialNo'),false);
    assert.equal(buildDeviceIdentity({}, {serial:'BOARD123'},disks.reverse(),{cpuIdentifier:'FEATURES'}).deviceUid,raw.deviceUid);
    assert.equal(buildDeviceIdentity({}, {serial:'To Be Filled By O.E.M.'},disks,{cpuIdentifier:'FEATURES'}).deviceUid,null);
    assert.equal(buildDeviceIdentity({}, {serial:'BOARD123'},disks,{}).deviceUid,null);
});

test('Mac identity uses platform data when component identifiers are unavailable',()=>{
    const platform={platformUuid:'AABB-CCDD',platformSerial:'MAC123'};
    const result=buildDeviceIdentity({}, {}, [], platform);
    assert.equal(result.deviceUid,'MAC-AABB-CCDD+MAC123+MAC-STORAGE-AABB-CCDD');
    assert.equal(buildDeviceIdentity({}, {}, [{serialNum:'SSD123'}], platform).diskSerialNo,'SSD123');
    assert.notEqual(buildDeviceIdentity({}, {}, [], {platformUuid:'OTHER'}).deviceUid,result.deviceUid);
});
