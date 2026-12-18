# 保存设备检测信息和附件

通过网关调用 `POST /administration/hardwareInfor/saveDeviceScanWithFiles`。请求使用 `multipart/form-data`，用于新增或更新设备检测信息和设备来源资料。附件存入 OSS，`device_scan_acquisition` 保存文件名和 OSS 对象路径。

## 请求头

| 请求头 | 规则 |
| --- | --- |
| `servicecode` | 固定为 `device_scan` |
| `time` | 13 位 Unix 毫秒时间戳，与服务端时钟相差最多 5 分钟 |
| `sign` | `MD5(servicecode + signingKey + time)`，使用 UTF-8 编码，输出为 32 位小写十六进制字符串 |

桌面客户端通过本机服务生成签名并转发请求。直接调用网关时，由调用方提供签名请求头。浏览器使用 `FormData` 时应让浏览器自动设置请求的 `Content-Type` 和 boundary。

## 表单参数

| 字段 | 类型 | 原有设备 | 新购入设备 |
| --- | --- | --- | --- |
| `device` | `application/json` 表单部分 | 必填 | 必填 |
| `acquisitionType` | 文本 | `existing` | `purchased` |
| `purchaseDate` | `yyyy-MM-dd` 文本 | 必填 | 省略 |
| `approvalNo` | 文本，最多 128 字符 | 省略 | 必填 |
| `approvalScreenshot` | 文件，最多一个 | 省略 | 首次登记或缺少已存文件时必填 |
| `configurationList` | 文件，最多一个 | 省略 | 首次登记或缺少已存文件时必填 |

`device` 至少包含 `regionId`、`campusId`、`departmentId`、`isExternal`、`cpuIdentifier`、`boardSerialNo`、`diskSerialNo`、`cpuModel` 和 `deviceUid`。`isExternal` 取值为 `0`（本校）或 `1`（外挂）。对三个设备标识去除首尾空白后，用 `+` 按 `cpuIdentifier`、`boardSerialNo`、`diskSerialNo` 的顺序拼成 `deviceUid`。其余检测字段随原设备数据提交。来源类型、购买日期、签呈号和附件作为独立表单字段提交。

- 签呈截图支持 PNG、JPG、JPEG、WEBP、GIF 和 BMP。
- 配置清单还支持 PDF、DOC、DOCX、XLS 和 XLSX。
- 每个文件最多 5,242,880 字节（5 MiB）。更新时可以只提交需要替换的附件。省略已有附件字段时，服务端保留其原 OSS 路径。

## 调用示例

```js
const form = new FormData()
form.set('device', new Blob([JSON.stringify({
  regionId: 28,
  campusId: 62,
  departmentId: 3,
  isExternal: 0,
  cpuIdentifier: 'CPU-001',
  boardSerialNo: 'BOARD-001',
  diskSerialNo: 'DISK-001',
  deviceUid: 'CPU-001+BOARD-001+DISK-001',
  cpuModel: 'Intel Core i7-10700'
})], { type: 'application/json' }))
form.set('acquisitionType', 'purchased')
form.set('approvalNo', 'QC-2026-001')
form.set('approvalScreenshot', screenshotFile)
form.set('configurationList', configurationFile)

const response = await fetch('/administration/hardwareInfor/saveDeviceScanWithFiles', {
  method: 'POST',
  headers: signedHeaders,
  body: form
})
const result = await response.json()
if (!response.ok || result.code !== 0) throw new Error(result.msg || '保存设备失败')
```

原有设备提交 `acquisitionType=existing` 和 `purchaseDate`，省略签呈号和附件。

## 返回数据

保存成功时 `code` 为 `0`。`data` 包含设备编号、当前归属信息、设备来源及附件名称和路径。下方展示新购入设备的返回示例。

```json
{
  "code": 0,
  "msg": null,
  "data": {
    "deviceUid": "CPU-001+BOARD-001+DISK-001",
    "regionId": 28,
    "campusId": 62,
    "departmentId": 3,
    "isExternal": 0,
    "acquisitionType": "purchased",
    "purchaseDate": null,
    "approvalNo": "QC-2026-001",
    "approvalScreenshotName": "签呈.jpg",
    "approvalScreenshotPath": "CPU-001+BOARD-001+DISK-001/SignatureScreenshot/随机文件名.jpg",
    "configurationListName": "配置清单.pdf",
    "configurationListPath": "CPU-001+BOARD-001+DISK-001/ConfigurationList/随机文件名.pdf"
  }
}
```

验签失败时，响应体 `code` 为 `400`（参数错误）、`401`（签名时间无效）或 `402`（签名认证失败）。提交方应同时检查 HTTP 状态和响应体 `code`，并展示 `msg`。

查看附件时，通过已登录的管理后台向 `POST /administration/hardwareInfor/deviceAcquisitionViewUrl` 提交 `{"path":"返回的 OSS 路径"}`。成功响应的 `data` 是临时查看地址。
