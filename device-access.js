const { createHash, createHmac } = require('node:crypto');

const serviceCode = 'device_scan';
const signingKey = 'device_scan_2026';
const localBackendDomain = 'http://172.16.10.122:10101/devicescan';
const testBackendDomain = 'http://39.98.45.42/devicescan';
const routes = new Map([
    ['/hardwareInfor/saveDeviceScan', 'POST'],
    ['/hardwareInfor/saveDeviceScanWithFiles', 'POST'],
    ['/hardwareInfor/deviceRegistration', 'POST'],
    ['/hardwareInfor/deviceTelemetry', 'POST'],
    ...['cityInfo', 'schoolInfo', 'deptInfo', 'classRoomInfo'].map(name => ['/hardwareInfor/' + name, 'GET'])
]);

function createDeviceAccess(domain, environment) {
    const backend = new URL(domain);
    const backendDomain = backend.href.replace(/\/$/, '');
    const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(backend.hostname);
    const allowedTransport = backend.protocol === 'https:' ||
        (environment === 'local' && backend.protocol === 'http:' && (loopback || backendDomain === localBackendDomain)) ||
        (environment === 'test' && backendDomain === testBackendDomain);

    function requireAllowedTransport() {
        if (!allowedTransport) throw unavailable('此后台地址需要 HTTPS 才能发送签名请求');
    }

    function headers() {
        requireAllowedTransport();
        const time = String(Date.now());
        const sign = createHash('md5').update(serviceCode + signingKey + time, 'utf8').digest('hex');
        return { servicecode: serviceCode, time, sign };
    }

    function signDeviceDetail(uid) {
        requireAllowedTransport();
        return createHmac('sha256', signingKey).update('device-detail\n' + uid, 'utf8').digest('hex');
    }

    return { headers, signDeviceDetail };
}

function unavailable(message) {
    return Object.assign(new Error(message), { status: 503 });
}

module.exports = { createDeviceAccess, routes, localBackendDomain, testBackendDomain };
