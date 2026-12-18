const assert = require('node:assert/strict');
const { once } = require('node:events');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { createHash, createHmac } = require('node:crypto');
const { createDeviceAccess, routes } = require('../device-access');

const source = fs.readFileSync(path.join(__dirname, '../device-access.js'), 'utf8');
const key = source.match(/const signingKey = '([^']+)'/)[1];
const uid = 'CPU+MAINBOARD+DISK';

async function main() {
    const targets = [];
    const backend = http.createServer(async (req, res) => {
        try {
            const { servicecode, time, sign } = req.headers;
            assert.equal(servicecode, 'device_scan');
            assert.ok(Math.abs(Date.now() - Number(time)) < 5000);
            assert.equal(sign, createHash('md5').update(servicecode + key + time).digest('hex'));
            assert.equal(req.headers['x-device-code'], undefined);
            assert.equal(req.headers['x-device-token'], undefined);
            targets.push(req.url);
            if (req.url === '/administration/hardwareInfor/saveDeviceScanWithFiles') {
                const body = await new Request('http://127.0.0.1', { method: 'POST', headers: req.headers, body: req, duplex: 'half' }).formData();
                assert.equal(body.get('device').type, 'application/json');
                assert.equal(JSON.parse(await body.get('device').text()).deviceUid, uid);
                assert.equal(body.get('acquisitionType'), 'purchased');
                assert.equal(body.get('approvalNo'), 'QC-2026-001');
                assert.equal(body.getAll('approvalScreenshot').length, 1);
                assert.equal(body.getAll('configurationList').length, 1);
                assert.equal(await body.get('configurationList').text(), '%PDF-配置');
            }
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ code: 0, data: null }));
        } catch (error) {
            res.writeHead(500).end(error.message);
        }
    });
    backend.listen(0, '127.0.0.1');
    await once(backend, 'listening');
    const domain = 'http://127.0.0.1:' + backend.address().port + '/administration';
    const directory = fs.mkdtempSync(path.join(__dirname, 'signing-check-'));
    const app = path.join(directory, 'bundle.js');
    fs.copyFileSync(path.join(__dirname, 'bundle.js'), app);
    fs.writeFileSync(path.join(directory, 'env-config.json'), JSON.stringify({ envKey: 'local', domain }));
    const child = spawn(process.execPath, [app, '--background'], {
        env: { ...process.env, HW_TOOL_BACKEND_URL: domain, HW_TOOL_NO_BROWSER: '1', HW_TOOL_NO_TRAY: '1' },
        stdio: ['ignore', 'pipe', 'inherit']
    });
    try {
        const [output] = await once(child.stdout, 'data');
        const local = output.toString().match(/http:\/\/127\.0\.0\.1:\d+/)[0];
        for (const [route, method] of routes) {
            const options = { method, headers: { 'X-Hw-Tool': '1' }, signal: AbortSignal.timeout(3000) };
            if (route.endsWith('/saveDeviceScanWithFiles')) {
                options.body = new FormData();
                options.body.append('device', new Blob([JSON.stringify({ deviceUid: uid })], { type: 'application/json' }));
                options.body.append('acquisitionType', 'purchased');
                options.body.append('approvalNo', 'QC-2026-001');
                options.body.append('approvalScreenshot', new Blob(['image'], { type: 'image/png' }), '签呈.png');
                options.body.append('configurationList', new Blob(['%PDF-配置']), '配置.pdf');
            } else if (method === 'POST') {
                options.body = JSON.stringify({ deviceUid: uid });
            }
            const response = await fetch(local + route, options);
            assert.equal(response.status, 200, await response.clone().text());
        }
        assert.equal(targets.length, routes.size);
        const invalidUpload = await fetch(local + '/hardwareInfor/saveDeviceScanWithFiles', {
            method: 'POST', headers: { 'X-Hw-Tool': '1', 'Content-Type': 'application/json' }, body: '{}'
        });
        assert.equal(invalidUpload.status, 415);
        assert.equal(targets.length, routes.size);
        assert.equal((await fetch(local + '/hardwareInfor/deviceAccess/status')).status, 404);
        assert.equal(createDeviceAccess(domain, 'local').signDeviceDetail(uid),
            createHmac('sha256', key).update('device-detail\n' + uid).digest('hex'));
        assert.throws(() => createDeviceAccess('http://example.test/administration', 'test').headers(), /HTTPS/);
        console.log('Signed requests verified for all desktop routes, including multipart, with no employee approval headers');
    } finally {
        child.kill();
        backend.close();
    }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
