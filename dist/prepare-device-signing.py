import hashlib
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / 'device-signing-update'
JAVA = Path('D:/xiaoyangwork/tiantong1/java/tiantong-admin')
WEB = Path('D:/xiaoyangwork/tiantongUi/tiantong-admin-ui')
MODULE = Path('tiantong-visual/tiantong-edu-administration/src/main')
ADMIN = MODULE / 'java/net/itt/tiantong/administration/admin'
manifest = []


def one(text, old, new):
    if text.count(old) != 1:
        raise ValueError(old)
    return text.replace(old, new)


def stage(project, relative, edit):
    base = JAVA if project == 'backend' else WEB
    source = base / relative
    old = source.read_bytes() if source.exists() else None
    text = old.decode('utf-8').replace('\r\n', '\n') if old else ''
    new = edit(text)
    dst = OUT / project / relative
    dst.parent.mkdir(parents=True, exist_ok=True)
    dst.write_bytes(new.encode('utf-8'))
    manifest.append([project, relative.as_posix(), hashlib.sha256(old).hexdigest() if old else None])


def controller(text):
    for name in ('java.io.InputStream', 'java.security.SecureRandom'):
        text = one(text, f'import {name};\n', '')
    text = text[:text.index('    private static final int MIB =')] + '}\n'
    start = text.index('    @PostMapping("/deviceProcurement")')
    end = text.index('    @ExceptionHandler', start)
    text = text[:start] + '''    @GetMapping("/deviceScanOptions/{kind}")
    public R<?> deviceScanOptions(@PathVariable String kind,
            @RequestParam(required = false) Long cityId, @RequestParam(required = false) Long schoolId) {
        switch (kind) {
            case "cityInfo": return R.ok(schoolInfoService.selectCityList());
            case "deptInfo": return R.ok(schoolInfoService.selectDepartMent());
            case "schoolInfo":
                if (cityId != null) return R.ok(schoolInfoService.selectListByCityId(cityId));
                break;
            case "classRoomInfo":
                if (schoolId != null) return R.ok(schoolInfoService.selectListBySchoolId(schoolId));
                break;
            default: throw new ResponseStatusException(HttpStatus.NOT_FOUND, "下拉选项不存在");
        }
        throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "缺少下拉选项查询参数");
    }

''' + text[end:]
    start = text.index('    @PostMapping("/deviceAccess/start")')
    end = text.index('    @PostMapping(value = "/deviceTelemetry"', start)
    text = text[:start] + text[end:]
    text = text.replace('HttpServletRequest request,', 'HttpServletRequest request, ')
    text = text.replace(', \n', ',\n')
    for value in ('DeviceScan device,\n            @RequestHeader(value = "X-Device-Token", required = false) String token)',
                  'DeviceScan device,\n            @RequestHeader("X-Device-Code") String code, @RequestHeader("X-Device-Proof") String proof)'):
        text = text.replace(value, 'DeviceScan device)')
    text = one(text, '            @RequestHeader("X-Device-Code") String code, @RequestHeader("X-Device-Proof") String proof,\n', '')
    text = text.replace('DeviceAccessService.checkSign(request)', 'deviceAccess.checkSign(request)')
    text = text.replace('deviceAccess.registration(device, token)', 'deviceAccess.registration(device)')
    text = text.replace('deviceAccess.telemetry(device, token)', 'deviceAccess.telemetry(device)')
    text = text.replace('deviceAccess.save(device, acquisition, code, proof)', 'deviceAccess.save(device, acquisition)')
    text = one(text, '.queryParam("uid", UriUtils.encode(uid, StandardCharsets.UTF_8)).build(true).toUriString();',
               '.queryParam("uid", UriUtils.encode(uid, StandardCharsets.UTF_8))\n'
               '                .queryParam("sig", deviceAccess.signDeviceDetail(uid)).build(true).toUriString();')
    text = one(text, 'public ResponseEntity<String> detail(@RequestParam String uid) {', '''public ResponseEntity<String> detail(HttpServletRequest request, @RequestParam String uid) {
        Map<String, Object> signResult = deviceAccess.checkSign(request);
        if ((Integer) signResult.get("code") != 200) {
            throw new ResponseStatusException(HttpStatus.FORBIDDEN, (String) signResult.get("msg"));
        }''')
    for segment in text.split('@Inner(value = false)')[1:]:
        handler = segment.split('\n    @', 1)[0]
        assert handler.count('Map<String, Object> signResult = deviceAccess.checkSign(request);') == 1
    return text


stage('backend', ADMIN / 'controller/HardwareInforController.java', controller)
stage('backend', ADMIN / 'service/DeviceAccessService.java', lambda _: '''package net.itt.tiantong.administration.admin.service;

import net.itt.tiantong.administration.admin.model.entity.DeviceAcquisition;
import net.itt.tiantong.administration.admin.model.entity.DeviceScan;

import javax.servlet.http.HttpServletRequest;
import java.util.Map;

public interface DeviceAccessService {
    Map<String, Object> checkSign(HttpServletRequest request);

    String signDeviceDetail(String uid);

    Map<String, Object> registration(DeviceScan device);

    Map<String, Object> save(DeviceScan device, DeviceAcquisition acquisition);

    void telemetry(DeviceScan device);
}
''')

stage('backend', ADMIN / 'service/impl/DeviceAccessServiceImpl.java',
      lambda _: (ROOT / 'dist/DeviceAccessServiceImpl.java').read_text(encoding='utf-8'))


def mapper_java(text):
    text = one(text, 'int updateDeviceTelemetry(@Param("device") DeviceScan device, @Param("tokenHash") String tokenHash);',
               'int updateDeviceTelemetry(@Param("device") DeviceScan device);')
    return one(text, '    Map<String, Object> findProcurement(@Param("device") DeviceScan device);\n\n', '')


def mapper_xml(text):
    text = one(text, '''        UPDATE device_scan d JOIN device_scan_access a
          ON a.uid_hash = SHA2(d.device_uid, 256) AND a.token_hash = #{tokenHash}
''', '''        UPDATE device_scan d
''')
    start = text.index('    <select id="findProcurement"')
    end = text.index('</select>', start) + len('</select>\n\n')
    return text[:start] + text[end:]


stage('backend', ADMIN / 'mapper/SchoolInfoMapper.java', mapper_java)
stage('backend', MODULE / 'resources/mapper/admin/SchoolInfoMapper.xml', mapper_xml)


def web_page(text):
    text = one(text, '          <el-button @click="openDeviceAuthorization">设备授权</el-button>\n', '')
    begin = text.index('    <el-dialog title="设备授权"')
    end = text.index('    <el-dialog title="设备二维码"', begin)
    text = text[:begin] + text[end:]
    text, substitutions = re.subn(r'^      device(?:Authorization|Approval)[^\n]+\n', '', text, flags=re.MULTILINE)
    assert substitutions == 4
    begin = text.index('    openDeviceAuthorization()')
    end = text.index('\n    },', text.index('async approveDeviceAuthorization()', begin)) + len('\n    },\n')
    text = text[:begin] + text[end:]
    for item in ('cityInfo', 'deptInfo', 'schoolInfo', 'classRoomInfo'):
        text = one(text, f"get('/{item}'", f"get('/deviceScanOptions/{item}'")
    return text


stage('admin-ui', Path('src/views/administration/deviceConfiguration/index.vue'), web_page)
(OUT / 'manifest.json').write_text(json.dumps(manifest, indent=2), encoding='utf-8')
