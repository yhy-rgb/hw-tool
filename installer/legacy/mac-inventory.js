ObjC.import('Foundation');
ObjC.import('AppKit');

var application = Application.currentApplication();
application.includeStandardAdditions = true;

function execute(program, args) {
    var task = $.NSTask.alloc.init;
    var pipe = $.NSPipe.pipe;
    task.launchPath = program;
    task.arguments = $(args);
    task.standardOutput = pipe;
    task.standardError = $.NSFileHandle.fileHandleWithNullDevice;
    task.launch;
    var data = pipe.fileHandleForReading.readDataToEndOfFile;
    task.waitUntilExit;
    var text = ObjC.unwrap($.NSString.alloc.initWithDataEncoding(data, $.NSUTF8StringEncoding)) || '';
    return { status: task.terminationStatus, text: text, data: data };
}

function escapeHtml(text) {
    return String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function writeFile(path, text) {
    if (!$(text).writeToFileAtomicallyEncodingError(path, true, $.NSUTF8StringEncoding, null)) {
        throw new Error('无法保存检测报告。');
    }
}

function collect() {
    var supported = execute('/usr/sbin/system_profiler', ['-listDataTypes']).text;
    var requested = ['SPHardwareDataType', 'SPMemoryDataType', 'SPSerialATADataType', 'SPNVMeDataType', 'SPDisplaysDataType'];
    var types = [];
    for (var i = 0; i < requested.length; i++) {
        if (supported.indexOf(requested[i]) >= 0) types.push(requested[i]);
    }
    if (!types.length) throw new Error('系统没有提供可用的硬件查询项目。');
    var native = execute('/usr/sbin/system_profiler', ['-xml', '-timeout', '20'].concat(types));
    if (native.status !== 0 || !native.text) throw new Error('系统硬件查询失败，请重新运行。');
    var plist = $.NSPropertyListSerialization.propertyListWithDataOptionsFormatError(native.data, 0, null, null);
    if (!plist) throw new Error('无法解析系统返回的硬件信息。');
    var readable = execute('/usr/sbin/system_profiler', ['-timeout', '20'].concat(types));
    var ports = execute('/usr/sbin/networksetup', ['-listallhardwareports']).text;
    var interfaces = [];
    var physical = [];
    var lines = ports.split(/\r?\n/);
    for (var j = 0; j < lines.length; j++) {
        var match = lines[j].match(/^Device:\s*(en\d+)\s*$/);
        if (match && interfaces.indexOf(match[1]) < 0) {
            interfaces.push(match[1]);
            var info = execute('/sbin/ifconfig', [match[1]]);
            physical.push({ name: match[1], nativeInfo: info.status === 0 ? info.text : null });
        }
    }
    var volumes = execute('/usr/sbin/diskutil', ['list']);
    var os = execute('/usr/bin/sw_vers', []).text;
    var report = {
        schema: 'hw-tool-legacy-macos-1',
        collectedAt: new Date().toISOString(),
        operatingSystem: os,
        hardware: ObjC.deepUnwrap(plist),
        physicalNetwork: physical,
        storageLayout: volumes.status === 0 ? volumes.text : null
    };
    var home = ObjC.unwrap($.NSHomeDirectory());
    var directory = home + '/Library/Application Support/HwTool/LegacyReports/' + new Date().getTime();
    if (!$.NSFileManager.defaultManager.createDirectoryAtPathWithIntermediateDirectoriesAttributesError(directory, true,
            $({ NSFilePosixPermissions: 448 }), null)) throw new Error('无法创建报告目录。');
    var jsonPath = directory + '/hardware.json';
    var htmlPath = directory + '/hardware.html';
    writeFile(jsonPath, JSON.stringify(report, null, 2));
    var sections = [['操作系统', os], ['硬件信息', readable.text], ['物理网卡与地址', ''],
        ['磁盘布局（包含系统卷和已挂载镜像）', report.storageLayout || '未读取到']];
    for (var k = 0; k < physical.length; k++) sections[2][1] += physical[k].name + '\n' + (physical[k].nativeInfo || '未读取到') + '\n';
    if (!physical.length) sections[2][1] = '未读取到';
    var html = '<!doctype html><html><head><meta charset="utf-8"><title>硬件检测兼容版</title>' +
        '<style>body{font:15px sans-serif;color:#17233b;background:#f1f5f9;margin:24px}main{max-width:960px;margin:auto;background:white;padding:28px}pre{white-space:pre-wrap;word-wrap:break-word;line-height:1.6}h2{font-size:18px;border-bottom:1px solid #ddd;padding-bottom:8px}</style></head><body><main>' +
        '<h1>硬件检测兼容版</h1><p>本地检测完成，报告保存在本机。</p><p><a href="hardware.json">查看或保存 JSON 报告</a></p>';
    for (var section = 0; section < sections.length; section++) {
        html += '<h2>' + escapeHtml(sections[section][0]) + '</h2><pre>' + escapeHtml(sections[section][1]) + '</pre>';
    }
    html += '</main></body></html>';
    writeFile(htmlPath, html);
    $.NSWorkspace.sharedWorkspace.openURL($.NSURL.fileURLWithPath(htmlPath));
}

try {
    collect();
} catch (error) {
    application.displayDialog(String(error.message || error), { withTitle: '硬件检测', buttons: ['确定'], defaultButton: '确定' });
}
