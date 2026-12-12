const assert=require('node:assert/strict');
const test=require('node:test');
const fs=require('node:fs');
const vm=require('node:vm');
const source=fs.readFileSync(require('node:path').join(__dirname,'server.js'),'utf8');
const definitions=source.slice(source.indexOf('function deviceIdentity('),source.indexOf('// ================= 5.'));

test('identity collection waits for other probes and retains the system disk rather than the first disk',async()=>{
    const pending=[];
    const probe=value=>new Promise(resolve=>pending.push(()=>resolve(value)));
    const si={};
    const values={cpu:{manufacturer:'Intel',brand:'Core',physicalCores:8,cores:16},mem:{total:16,available:8},
        diskLayout:[{device:'disk0',serialNum:'DATA-DISK',size:1000},{device:'disk1',serialNum:'SYSTEM-DISK',size:500}],fsSize:[],
        osInfo:{hostname:'pc'},system:{model:'OfficePC'},baseboard:{serial:'BOARD123'},graphics:{controllers:[],displays:[]},
        networkInterfaces:[],networkGatewayDefault:'192.168.1.1',memLayout:[]};
    for(const [name,value] of Object.entries(values))si[name]=()=>probe(value);
    let complete=false;
    const context=vm.createContext({si,process,os:{networkInterfaces:()=>({}),hostname:()=> 'pc'},
        readHardwareIdentifiers:async()=>complete?{cpuSerial:'CPU123',cpuIdentifier:'PROCESSOR-FEATURE-ID',diskSerial:'SYSTEM-DISK'}:{},
        collectNetworkDetails:()=>probe({displays:[]}),getDefaultBrowser:()=>({}),getOsInstalledTime:()=>null,
        cleanDeviceModel:value=>value,buildNetworkInfo:()=>({}),buildHardwareDetails:()=>({})});
    vm.runInContext(definitions,context);
    const result=vm.runInContext('collectAllInfo()',context);
    complete=true;pending.forEach(resolve=>resolve());
    const data=await result;
    assert.equal(data.cpuSerialNo,'CPU123');
    assert.equal(data.diskSerialNo,'SYSTEM-DISK');
    assert.equal(data.cpuIdentifier,'PROCESSOR-FEATURE-ID');
    assert.equal(data.deviceUid,'CPU123+BOARD123+SYSTEM-DISK');
});

test('legacy CPU values remain unchanged in the identity, including absent CPU serials',()=>{
    const context=vm.createContext({});vm.runInContext(definitions,context);
    const identity=vm.runInContext('deviceIdentity',context);
    const raw=identity({}, {serial:'BOARD123'},[],{cpuSerial:'To Be Filled By O.E.M.',cpuIdentifier:'FEATURES',diskSerial:'DISK123'});
    assert.equal(raw.cpuSerialNo,'To Be Filled By O.E.M.');
    assert.equal(raw.deviceUid,'To Be Filled By O.E.M.+BOARD123+DISK123');
    const missing=identity({}, {serial:'BOARD123'},[],{cpuIdentifier:'FEATURES',diskSerial:'DISK123'});
    assert.equal(missing.cpuSerialNo,'UNKNOWN_CPU');
    assert.equal(missing.deviceUid,'UNKNOWN_CPU+BOARD123+DISK123');
});
