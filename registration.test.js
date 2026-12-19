const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const vm = require('node:vm');
const html = fs.readFileSync(require('node:path').join(__dirname, 'index.html'), 'utf8');
const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
const identity = { cpuIdentifier: 'CPU123', boardSerialNo: 'BOARD123', diskSerialNo: 'DISK123', deviceUid: 'CPU123+BOARD123+DISK123' };
const existing = { ...identity, regionId: 1, campusId: 2, departmentId: 3, isExternal: 0, purpose: null, cityName: '地区', campusName: '分校', departmentName: '行政部' };
const speedResult = { downloadMbps: 100, uploadMbps: 20, idleLatencyMs: 10, jitterMs: 0.38 };

function page({ record = existing, lookupFails = false, invalidSignature = false, model = 'System Product Name', deviceIdentity = identity, hardware = {}, remembered = new Map(), network = speedResult } = {}) {
    const elements = new Map();
    const requests = [];
    const saves = [];
    const acquisitions = [];
    function element(id) {
        if (elements.has(id)) return elements.get(id);
        const classes = new Set(['step-1', 'step-2', 'startup-retry'].includes(id) ? ['hidden'] : []);
        const fileInput = id === 'approvalScreenshot' || id === 'configurationList';
        const accept = id === 'approvalScreenshot' ? '.png,.jpg,.jpeg,.webp,.gif,.bmp' : '.xls,.xlsx,.doc,.docx,.pdf,.png,.jpg,.jpeg,.webp,.gif,.bmp';
        let value = '';
        const node = {
            get value() { return value; },
            set value(next) { value = next; if (fileInput && next === '') this.files = []; },
            selectedOptions: [], children: [], textContent: '', accept, files: [],
            focus() { this.focused = true; },
            classList: { add: (...names) => names.forEach(n => classes.add(n)), remove: (...names) => names.forEach(n => classes.delete(n)), contains: n => classes.has(n), toggle(n, yes) { yes ? classes.add(n) : classes.delete(n); } },
            replaceChildren(...children) { this.children = children; }, append(...children) { this.children.push(...children); }
        };
        if (id) elements.set(id, node);
        return node;
    }
    const schoolType = element('schoolType');
    schoolType.value = '0';
    const context = vm.createContext({
        console, Date, Map, URL, AbortSignal, AbortController, setInterval, clearInterval, Blob, FormData,
        document: { getElementById: element, createElement: () => element(), querySelector: () => schoolType },
        window: { addEventListener() {} }, alert(message) { throw new Error(message); },
        Option: function(text, value) { this.text = text; this.value = value; },
        fetch: async (url, options) => {
            requests.push(url);
            let result;
            if (url === '/local/device-identity') result = deviceIdentity;
            else if (url.startsWith('/local/registration?')) {
                const uid = new URL(url, 'http://localhost').searchParams.get('uid');
                if (options?.method === 'PUT') remembered.set(uid, JSON.parse(options.body));
                result = { data: remembered.get(uid) || null };
            }
            else if (url === '/hardwareInfor/deviceRegistration') {
                assert.deepEqual(JSON.parse(options.body), deviceIdentity);
                if (lookupFails) throw new Error('backend unavailable');
                result = invalidSignature ? { code: 402, msg: '签名认证失败' } : { code: 0, data: record };
            } else if (url === '/hardwareInfor/deviceTelemetry') {
                saves.push(JSON.parse(options.body));
                result = { code: 0 };
            } else if (url === '/local/hardware-info') result = { ...identity, deviceModel: model, hostName: 'office-pc', localIpv4Addresses: ['192.168.1.5'], networkAdapters: [{name:'Ethernet',macAddress:'aa:bb:cc:dd:ee:ff',ipv4Addresses:['192.168.1.5'],ipv6Addresses:[],status:'up',linkSpeedMbps:1000}], ...(await hardware) };
            else if (url === '/local/network-test') result = await network;
            else if (url.startsWith('/local/device-qr')) result = { image: 'data:image/png;base64,TEST' };
            else if (url === '/hardwareInfor/saveDeviceScanWithFiles') {
                assert.ok(options.body instanceof FormData);
                const devicePart = options.body.get('device');
                assert.equal(devicePart.type, 'application/json');
                saves.push(JSON.parse(await devicePart.text()));
                acquisitions.push(options.body);
                result = { code: 0, data: {
                    acquisitionType: options.body.get('acquisitionType'),
                    purchaseDate: options.body.get('purchaseDate'),
                    approvalNo: options.body.get('approvalNo'),
                    approvalScreenshotName: options.body.get('approvalScreenshot')?.name,
                    configurationListName: options.body.get('configurationList')?.name
                } };
            }
            else result = { code: 0, data: [] };
            return { ok: true, status: 200, json: async () => result };
        }
    });
    vm.runInContext(script, context);
    element('step-1');
    element('step-2');
    return { context, element, elements, requests, saves, acquisitions, initialize: () => vm.runInContext('initializePage()', context) };
}

test('a registered device bypasses registration and automatically submits hardware and speed data only', async () => {
    const app = page();
    await app.initialize();
    assert.equal(app.elements.get('step-1').classList.contains('hidden'), true);
    assert.equal(app.elements.get('step-2').classList.contains('hidden'), false);
    assert.equal(app.requests.includes('/hardwareInfor/cityInfo'), false);
    assert.equal(app.saves.length, 2);
    assert.equal(app.saves[0].regionId, undefined);
    assert.equal(app.saves[0].campusId, undefined);
    assert.equal(app.saves[0].isExternal, undefined);
    assert.equal(Object.hasOwn(app.saves[0], 'externalAddress'), false);
    assert.equal(app.requests.includes('/hardwareInfor/saveDeviceScanWithFiles'), false);
    assert.equal(app.saves[1].jitterMs, 0.38);
    assert.equal(app.saves[0].networkAdapters[0].macAddress, 'aa:bb:cc:dd:ee:ff');
});

test('hardware is sent to the save endpoint while the speed test is still pending', async () => {
    let finishNetwork;
    const network = new Promise(resolve => { finishNetwork = resolve; });
    const app = page({ network });
    const started = app.initialize();
    try {
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(app.saves.length, 1);
        assert.equal(app.saves[0].deviceUid, identity.deviceUid);
        assert.equal(Object.hasOwn(app.saves[0], 'downloadMbps'), false);
    } finally {
        finishNetwork(speedResult);
        await started;
    }
    assert.equal(app.saves.length, 2);
    assert.equal(app.saves[1].jitterMs, speedResult.jitterMs);
});

test('a deleted database record opens the form even when an old local registration exists', async () => {
    const app = page({ record: null, remembered: new Map([[identity.deviceUid, existing]]) });
    await app.initialize();
    assert.equal(app.element('step-1').classList.contains('hidden'), false);
    assert.equal(app.element('step-2').classList.contains('hidden'), true);
    assert.equal(app.requests.some(url => url.startsWith('/local/registration?')), false);
    assert.equal(app.saves.length, 0);
});

test('first-page values are submitted with hardware after collection completes', async () => {
    let finishHardware;
    const hardware = new Promise(resolve => { finishHardware = resolve; });
    const app = page({ record: null, hardware });
    await app.initialize();
    for (const [name, value] of [['areaSelect', '1'], ['schoolSelect', '2'], ['deptSelect', '3'], ['acquisitionType', 'existing'], ['purchaseDate', '2025-06-01']]) {
        app.element(name).value = value;
    }
    const started = vm.runInContext('goToStep2()', app.context);
    try {
        await new Promise(resolve => setImmediate(resolve));
        assert.ok(app.requests.includes('/local/hardware-info'));
        assert.equal(app.saves.length, 0);
        assert.equal(app.requests.some(url => url.startsWith('/local/registration?')), false);
    } finally {
        finishHardware({ cpuModel: 'Detected CPU' });
        await started;
    }
    assert.equal(app.saves[0].campusId, 2);
    assert.equal(app.saves[0].cpuModel, 'Detected CPU');
    assert.equal(app.saves[0].deviceUid, identity.deviceUid);
    assert.equal(app.acquisitions.length, 1);
    assert.equal(app.acquisitions[0].get('acquisitionType'), 'existing');
    assert.equal(app.acquisitions[0].get('purchaseDate'), '2025-06-01');
    assert.equal(app.acquisitions[0].has('approvalScreenshot'), false);
});

test('external registration requires a trimmed address of at most 500 characters and saves it with the device', async () => {
    const app = page({ record: null });
    await app.initialize();
    for (const [id, value] of [['areaSelect', '1'], ['schoolSelect', '2'], ['deptSelect', '3'],
        ['acquisitionType', 'existing'], ['purchaseDate', '2025-06-01']]) app.element(id).value = value;
    const group = app.element('externalAddressGroup');
    const input = app.element('externalAddress');
    const error = app.element('externalAddressError');
    const next = () => vm.runInContext('goToStep2()', app.context);
    assert.equal(group.classList.contains('hidden'), true);
    app.element('schoolType').value = '1';
    vm.runInContext('onSchoolTypeChange()', app.context);
    assert.equal(group.classList.contains('hidden'), false);
    assert.equal(input.required, true);
    assert.equal(input.disabled, false);

    input.value = '   ';
    await next();
    assert.equal(error.textContent, '请填写外挂地点');
    assert.equal(input.focused, true);
    input.value = '址'.repeat(501);
    await next();
    assert.match(error.textContent, /不能超过 500 个字符/);
    assert.equal(app.requests.includes('/local/hardware-info'), false);
    assert.equal(app.saves.length, 0);

    const address = '址'.repeat(500);
    input.value = ' ' + address + ' ';
    await next();
    assert.equal(app.acquisitions[0].has('externalAddress'), false);
    assert.equal(app.saves[0].isExternal, 1);
    assert.equal(app.saves[0].externalAddress, address);
    assert.equal(Object.hasOwn(app.saves[1], 'externalAddress'), false);
});

test('switching from an external school to an on-campus school omits the entered address', async () => {
    const app = page({ record: null });
    await app.initialize();
    for (const [id, value] of [['areaSelect', '1'], ['schoolSelect', '2'], ['deptSelect', '3'],
        ['acquisitionType', 'existing'], ['purchaseDate', '2025-06-01']]) app.element(id).value = value;
    app.element('schoolType').value = '1';
    vm.runInContext('onSchoolTypeChange()', app.context);
    app.element('externalAddress').value = '外挂分校地址';
    app.element('schoolType').value = '0';
    vm.runInContext('onSchoolTypeChange()', app.context);
    assert.equal(app.element('externalAddressGroup').classList.contains('hidden'), true);
    assert.equal(app.element('externalAddress').required, false);
    assert.equal(app.element('externalAddress').disabled, true);
    await vm.runInContext('goToStep2()', app.context);
    assert.equal(app.saves[0].isExternal, 0);
    assert.equal(Object.hasOwn(app.saves[0], 'externalAddress'), false);
});

test('registration opens with only the two acquisition choices and defaults to an existing computer', async () => {
    const app = page({ record: null });
    await app.initialize();
    const select = html.match(/<select id="acquisitionType"[^>]*>([\s\S]*?)<\/select>/)[1];
    assert.deepEqual(Array.from(select.matchAll(/<option value="([^"]*)">([^<]*)<\/option>/g), option => option.slice(1)), [
        ['existing', '原有电脑'], ['purchased', '新购入电脑']
    ]);
    assert.equal(app.element('acquisitionType').value, 'existing');
    assert.equal(app.element('purchaseDateGroup').classList.contains('hidden'), false);
    assert.equal(app.element('purchaseDate').required, true);
});

test('the purchase date keyboard shortcut opens the picker and manual date keys are blocked', () => {
    const app = page();
    const input = html.match(/<input type="date" id="purchaseDate"[^>]*>/)[0];
    assert.match(input, /onpaste="event\.preventDefault\(\)"/);
    assert.match(input, /ondrop="event\.preventDefault\(\)"/);
    let opens = 0;
    const press = (key, altKey = false) => {
        let blocked = false;
        app.context.keyEvent = {
            key, altKey, currentTarget: { showPicker() { opens += 1; } },
            preventDefault() { blocked = true; }
        };
        vm.runInContext('onPurchaseDateKeydown(keyEvent)', app.context);
        return blocked;
    };
    for (const key of ['2', 'Backspace', 'Delete', 'ArrowDown', 'ArrowUp']) assert.equal(press(key), true);
    assert.equal(opens, 0);
    assert.equal(press('Tab'), false);
    assert.equal(press('Enter'), true);
    assert.equal(press('ArrowDown', true), true);
    assert.equal(opens, 2);
});

test('the selected acquisition type requires the corresponding date or purchase documentation', async () => {
    const app = page({ record: null });
    await app.initialize();
    for (const [name, value] of [['areaSelect', '1'], ['schoolSelect', '2'], ['deptSelect', '3']]) app.element(name).value = value;
    const next = () => vm.runInContext('goToStep2()', app.context);
    const error = app.element('acquisitionError');
    await next();
    assert.match(error.textContent, /请选择有效的购买日期/);
    app.element('acquisitionType').value = 'purchased';
    await next();
    assert.match(error.textContent, /请填写签呈号/);
    app.element('approvalNo').value = '审批-001';
    await next();
    assert.match(error.textContent, /请上传签呈截图/);
    app.element('approvalScreenshot').files = [new File(['image'], '签呈.png', { type: 'image/png' })];
    await next();
    assert.match(error.textContent, /请上传配置清单/);
    app.element('configurationList').files = [new File(['document'], '配置清单.txt')];
    await next();
    assert.match(error.textContent, /格式不支持/);
    assert.equal(app.requests.includes('/local/hardware-info'), false);
    app.element('configurationList').files = [new File(['%PDF-'], '配置清单.pdf', { type: 'application/pdf' })];
    await next();
    assert.equal(app.saves.length, 2);
    assert.equal(app.acquisitions.length, 1);
    const acquisition = app.acquisitions[0];
    assert.equal(acquisition.get('approvalNo'), '审批-001');
    assert.equal(acquisition.get('approvalScreenshot').name, '签呈.png');
    assert.equal(acquisition.get('configurationList').name, '配置清单.pdf');
    assert.equal(acquisition.getAll('approvalScreenshot').length, 1);
    assert.equal(acquisition.getAll('configurationList').length, 1);
    assert.equal(acquisition.has('purchaseDate'), false);
});

test('removing a selected attachment lets the user replace it and preserves the other selection', async () => {
    const app = page({ record: null });
    await app.initialize();
    for (const [name, value] of [['areaSelect', '1'], ['schoolSelect', '2'], ['deptSelect', '3'],
        ['acquisitionType', 'purchased'], ['approvalNo', '审批-001']]) app.element(name).value = value;
    const screenshot = new File(['image'], '截图.png', { type: 'image/png' });
    const first = new File(['%PDF-'], '旧清单.pdf', { type: 'application/pdf' });
    const replacement = new File(['%PDF-'], '新清单.pdf', { type: 'application/pdf' });
    app.element('approvalScreenshot').files = [screenshot];
    app.element('configurationList').files = [first];
    vm.runInContext('onAcquisitionChange()', app.context);
    assert.equal(app.element('configurationListFilename').textContent, '旧清单.pdf');
    assert.equal(app.element('configurationListDelete').classList.contains('hidden'), false);
    vm.runInContext("removeAcquisitionFile('configurationList')", app.context);
    assert.equal(app.element('configurationListRow').classList.contains('hidden'), true);
    assert.deepEqual(app.element('approvalScreenshot').files, [screenshot]);
    await vm.runInContext('goToStep2()', app.context);
    assert.match(app.element('acquisitionError').textContent, /请上传配置清单/);
    app.element('configurationList').files = [first, replacement];
    await vm.runInContext('goToStep2()', app.context);
    assert.match(app.element('acquisitionError').textContent, /配置清单只能上传 1 个文件/);
    assert.equal(app.acquisitions.length, 0);
    app.element('configurationList').files = [replacement];
    await vm.runInContext('goToStep2()', app.context);
    const form = app.acquisitions[0];
    assert.equal(form.get('approvalScreenshot').name, '截图.png');
    assert.deepEqual(form.getAll('configurationList').map(file => file.name), ['新清单.pdf']);
});

test('an already registered purchased device shows detection without editing ownership or sending files', async () => {
    const app = page({ record: { ...existing, acquisitionType: 'purchased', approvalNo: '审批-001',
        approvalScreenshotName: '已保存截图.png', approvalScreenshotPath: 'device/SignatureScreenshot/a.png',
        configurationListName: '已保存清单.pdf', configurationListPath: 'device/ConfigurationList/b.pdf' } });
    await app.initialize();
    assert.equal(app.element('step-1').classList.contains('hidden'), true);
    assert.equal(app.element('step-2').classList.contains('hidden'), false);
    assert.doesNotMatch(html, /返回修改归属信息|backToStep1|backBtn/);
    assert.equal(app.acquisitions.length, 0);
    assert.equal(app.requests.filter(url => url === '/hardwareInfor/deviceTelemetry').length, 2);
});

test('a rejected signature stops registration and leaves the retry action available', async () => {
    const app = page({ invalidSignature: true });
    await app.initialize();
    assert.equal(app.element('step-1').classList.contains('hidden'), true);
    assert.equal(app.element('step-2').classList.contains('hidden'), true);
    assert.equal(app.element('startup-retry').classList.contains('hidden'), false);
    assert.equal(app.saves.length, 0);
    assert.match(app.element('startup-status').textContent, /签名认证失败/);
});

test('renders and saves component inventory, public IP, DNS, DHCP and actual connection source separately',async()=>{
    const hardware={
        diskTotalBytes: 251000193024,
        diskPartitions: [{ drive_letter: 'Macintosh HD（APFS）', total_bytes: 245107195904, available_bytes: 5055508480 }],
        physicalDisks:[{manufacturer:'DiskBrand',model:'NVMeDrive',serialNumber:'DISK-X',capacityBytes:1024**4,mediaType:'SSD',interfaceType:'NVMe'}],
        memoryModules:[{slot:'DIMM1',manufacturer:'RAMBrand',capacityBytes:16*1024**3,type:'DDR4',clockSpeedMhz:3200}],
        memorySlots:{totalSlots:4,usedSlots:1,freeSlots:3,onboard:false},
        displays:[{model:'Screen',manufacturer:'DEL',serialNumber:'DISPLAY-X',widthMm:527,heightMm:296,sizeInches:23.8,width:1920,height:1080,refreshRateHz:60}],
        publicIpv4:'1.2.3.4',dnsServers:['192.168.1.1'],
        networkAdapters:[{name:'Ethernet',manufacturer:'NICBrand',model:'NIC-X',driverVersion:'12.34',dhcpEnabled:true,dhcpServer:'192.168.1.1',dnsServers:['192.168.1.1']}],
    };
    const app=page({hardware});await app.initialize();
    const rows=new Map(app.elements.get('hw-content').children.map(row=>row.children.map(part=>part.textContent)));
    assert.equal(rows.get('物理硬盘总容量'), '251.00 GB');
    assert.match(rows.get('存储卷'), /Macintosh HD.*245\.11 GB.*5\.06 GB/);
    assert.match(rows.get('每块物理硬盘'),/DiskBrand.*NVMeDrive/s);
    assert.match(rows.get('每块物理硬盘'),/DISK-X/);
    assert.match(rows.get('内存条详情'),/RAMBrand.*DDR4/s);
    assert.match(rows.get('内存插槽'),/4.*1.*3/);
    assert.match(rows.get('网卡信息'),/NICBrand.*NIC-X.*12.34.*DHCP.*192.168.1.1/s);
    assert.match(rows.get('显示器信息'),/DEL.*DISPLAY-X.*23.8/s);
    assert.equal(rows.get('公网出口 IPv4'),'1.2.3.4');
    assert.equal(rows.has('公网出口 IPv6'),false);
    assert.equal(rows.has('实际网络出口'),false);
    assert.equal(rows.get('系统 DNS'),'192.168.1.1');
    for(const key of Object.keys(hardware)) assert.deepEqual(app.saves[0][key],hardware[key]);
});

test('onboard memory and unknown fields do not render fictional empty slots or zero inch displays',async()=>{
    const app=page({hardware:{memorySlots:{onboard:true},displays:[{model:'Built-in'}]}});
    await app.initialize();
    const rows=new Map(app.elements.get('hw-content').children.map(row=>row.children.map(part=>part.textContent)));
    assert.match(rows.get('内存插槽'),/板载/);
    assert.doesNotMatch(rows.get('内存插槽'),/空闲.*0/);
    assert.doesNotMatch(rows.get('显示器信息'),/0.*英寸/);
});

test('saves CPU identifier and physical disk serial and removes retired UI fields',async()=>{
    const app=page();await app.initialize();
    const rows=new Map(app.elements.get('hw-content').children.map(row=>row.children.map(part=>part.textContent)));
    assert.equal(rows.has('CPU 序列号'),false);
    assert.equal(rows.has('系统盘序列号'),false);
    assert.equal(rows.has('公网出口 IPv6'),false);
    assert.equal(rows.get('CPU 标识'),'CPU123');
    assert.equal(rows.get('硬盘序列号'),'DISK123');
    assert.equal(app.saves[0].cpuIdentifier,'CPU123');
    assert.equal(Object.hasOwn(app.saves[0],'cpuSerialNo'),false);
    assert.equal(Object.hasOwn(app.saves[0],'publicIpv6'),false);
    assert.equal(Object.hasOwn(app.saves[0],'defaultGateway'),false);
    assert.equal(Object.hasOwn(app.saves[0],'networkEgress'),false);
    assert.equal(rows.has('默认网关'),false);
});

test('missing identity components leave hardware visible without saving or creating a null QR',async()=>{
    const app=page({hardware:{cpuIdentifier:null,deviceUid:null}});await app.initialize();
    assert.equal(app.saves.length,0);
    assert.equal(app.requests.some(url=>url.startsWith('/local/device-qr')),false);
    assert.match(app.elements.get('hw-loading').textContent,/无法生成设备编号/);
});

test('incomplete existing ownership is not sent by automatic telemetry', async () => {
    for (const record of [{...existing, campusId:null}, {...existing, departmentName:'教学部',purpose:2,classroomId:null}]) {
        const app = page({ record });
        await app.initialize();
        assert.equal(app.elements.get('step-1').classList.contains('hidden'), true);
        assert.equal(app.elements.get('step-2').classList.contains('hidden'), false);
        assert.equal(app.saves.length, 2);
        assert.equal(app.saves.some(payload => Object.hasOwn(payload, 'campusId')), false);
    }
});

test('an unavailable backend without a local registration offers a retry', async () => {
    const app = page({ lookupFails: true });
    await app.initialize();
    assert.equal(app.elements.get('step-1').classList.contains('hidden'), true);
    assert.equal(app.elements.get('startup-retry').classList.contains('hidden'), false);
    assert.equal(app.saves.length, 0);
});

test('a backend lookup failure still requires a retry when a local registration exists', async () => {
    const app = page({ lookupFails: true, remembered: new Map([[identity.deviceUid, existing]]) });
    await app.initialize();
    assert.equal(app.elements.get('step-1').classList.contains('hidden'), true);
    assert.equal(app.elements.get('step-2').classList.contains('hidden'), true);
    assert.equal(app.elements.get('startup-retry').classList.contains('hidden'), false);
    assert.equal(app.saves.length, 0);
});

test('ownership from another device is never applied to this scan', async () => {
    const app = page({ record: {...existing, deviceUid:'different'} });
    await app.initialize();
    assert.equal(app.elements.get('startup-retry').classList.contains('hidden'), false);
    assert.equal(app.requests.includes('/local/hardware-info'), false);
    assert.equal(app.saves.length, 0);
});

test('retesting automatically sends the new hardware and network readings', async () => {
    const app = page();
    await app.initialize();
    await vm.runInContext('retestNetwork()', app.context);
    assert.equal(app.requests.filter(url => url === '/local/network-test').length, 2);
    assert.equal(app.elements.get('retestBtn').disabled, false);
    assert.equal(app.elements.get('submitBtn').classList.contains('hidden'), true);
    assert.equal(app.saves.length, 3);
});

test('placeholder-only identities never reuse another computer ownership', async () => {
    const app = page({deviceIdentity:{cpuIdentifier:'UNKNOWN_CPU',boardSerialNo:'To Be Filled By O.E.M.',diskSerialNo:'UNKNOWN_DISK',deviceUid:'UNKNOWN_CPU+To Be Filled By O.E.M.+UNKNOWN_DISK'}});
    await app.initialize();
    assert.equal(app.requests.includes('/hardwareInfor/deviceRegistration'), false);
    assert.equal(app.elements.get('step-1').classList.contains('hidden'), true);
    assert.equal(app.elements.get('startup-retry').classList.contains('hidden'), false);
    assert.equal(app.saves.length, 0);
});

test('hides placeholder model and displays network adapter addresses as text', async () => {
    const app = page();
    await app.initialize();
    const rows = app.elements.get('hw-content').children.map(row => row.children.map(part => part.textContent).join(':'));
    assert.equal(rows.some(row => row.startsWith('设备具体型号:')), false);
    assert.ok(rows.some(row => row.includes('aa:bb:cc:dd:ee:ff') && row.includes('192.168.1.5')));
    const actual = page({model:'MacBookPro18,3'});
    await actual.initialize();
    assert.ok(actual.elements.get('hw-content').children.some(row => row.children.some(part => part.textContent === 'MacBookPro18,3')));
});
