package net.itt.tiantong.administration.admin.service.impl;

import lombok.RequiredArgsConstructor;
import net.itt.tiantong.administration.admin.mapper.SchoolInfoMapper;
import net.itt.tiantong.administration.admin.model.entity.DeviceAcquisition;
import net.itt.tiantong.administration.admin.model.entity.DeviceScan;
import net.itt.tiantong.administration.admin.service.DeviceAccessService;
import net.itt.tiantong.administration.admin.service.SchoolInfoService;
import net.itt.tiantong.administration.operation.utils.MD5;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.web.server.ResponseStatusException;

import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import javax.servlet.http.HttpServletRequest;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.util.Arrays;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.TimeUnit;

@Service
@RequiredArgsConstructor
public class DeviceAccessServiceImpl implements DeviceAccessService {
    private static final String SERVICE_CODE = "device_scan";
    private static final long MAX_TIME_SKEW_MS = TimeUnit.MINUTES.toMillis(5);

    private final SchoolInfoMapper mapper;
    private final SchoolInfoService scans;

    @Value("${device-access.signing-key:${HW_TOOL_SIGN_KEY:}}")
    private String signingKey;

    @Override
    public Map<String, Object> checkSign(HttpServletRequest request) {
        if (signingKey == null || signingKey.trim().isEmpty()) return result(503, "服务端未配置设备签名密钥");
        if ("GET".equals(request.getMethod()) && request.getRequestURI().endsWith("/hardwareInfor/deviceDetail")) {
            String uid = request.getParameter("uid");
            String signature = request.getParameter("sig");
            if (uid == null || uid.length() > 767 || signature == null || !signature.matches("[0-9a-f]{64}")) {
                return result(400, "二维码缺少有效签名");
            }
            return matches(signDeviceDetail(uid), signature) ? result(200, "成功") : result(402, "二维码签名认证失败");
        }

        String signature = request.getHeader("sign");
        String time = request.getHeader("time");
        String serviceCode = request.getHeader("servicecode");
        if (signature == null || !signature.matches("[0-9a-f]{32}") || time == null || !time.matches("[0-9]{13}")
                || serviceCode == null || serviceCode.isEmpty()) {
            return result(400, "签名参数错误");
        }
        if (Math.abs(System.currentTimeMillis() - Long.parseLong(time)) > MAX_TIME_SKEW_MS) {
            return result(401, "签名时间无效，请检查设备时钟");
        }
        if (!SERVICE_CODE.equals(serviceCode) || !matches(MD5.md5Encode(serviceCode + signingKey + time), signature)) {
            return result(402, "签名认证失败");
        }
        return result(200, "成功");
    }

    @Override
    public String signDeviceDetail(String uid) {
        if (signingKey == null || signingKey.trim().isEmpty()) {
            throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE, "服务端未配置设备签名密钥");
        }
        try {
            Mac mac = Mac.getInstance("HmacSHA256");
            mac.init(new SecretKeySpec(signingKey.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
            byte[] bytes = mac.doFinal(("device-detail\n" + uid).getBytes(StandardCharsets.UTF_8));
            StringBuilder signature = new StringBuilder(64);
            for (byte value : bytes) {
                signature.append(Character.forDigit((value & 0xff) >>> 4, 16));
                signature.append(Character.forDigit(value & 0x0f, 16));
            }
            return signature.toString();
        } catch (GeneralSecurityException error) {
            throw new IllegalStateException("无法签名设备详情", error);
        }
    }

    @Override
    public Map<String, Object> registration(DeviceScan device) {
        validateIdentity(device);
        List<Map<String, Object>> matches = mapper.findDeviceRegistration(device);
        if (matches.size() > 1) throw new ResponseStatusException(HttpStatus.CONFLICT, "设备编号存在冲突");
        return matches.isEmpty() ? null : matches.get(0);
    }

    @Override
    public Map<String, Object> save(DeviceScan device, DeviceAcquisition acquisition) {
        validateIdentity(device);
        device.setProcurement(null);
        return scans.saveDeviceScanWithAcquisition(device, acquisition);
    }

    @Override
    public void telemetry(DeviceScan device) {
        validateIdentity(device);
        if (mapper.updateDeviceTelemetry(device) == 0 && registration(device) == null) {
            throw new ResponseStatusException(HttpStatus.NOT_FOUND, "设备尚未登记");
        }
    }

    private static void validateIdentity(DeviceScan device) {
        String[] serials = {device.getCpuSerialNo(), device.getBoardSerialNo(), device.getDiskSerialNo()};
        if (Arrays.stream(serials).anyMatch(part -> part == null || part.trim().isEmpty() || part.contains("+"))) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "设备标识不完整");
        }
        String uid = String.join("+", Arrays.stream(serials).map(String::trim).toArray(String[]::new));
        if (uid.length() > 767 || !uid.equals(device.getDeviceUid())) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "设备编号不一致");
        }
    }

    private static boolean matches(String expected, String supplied) {
        return MessageDigest.isEqual(expected.getBytes(StandardCharsets.US_ASCII), supplied.getBytes(StandardCharsets.US_ASCII));
    }

    private static Map<String, Object> result(int code, String message) {
        Map<String, Object> result = new HashMap<>();
        result.put("code", code);
        result.put("msg", message);
        return result;
    }
}
