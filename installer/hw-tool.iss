#ifndef BuildEnvironment
  #define BuildEnvironment "local"
#endif
#ifndef ClientPath
  #define ClientPath "..\dist\hw-tool-windows.exe"
#endif

[Setup]
AppId=HwTool-{#BuildEnvironment}
AppName=硬件检测（{#BuildEnvironment}）
AppVersion=1.0
DefaultDirName={localappdata}\HwTool\{#BuildEnvironment}
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
OutputDir=..\dist
OutputBaseFilename=hw-tool-setup-{#BuildEnvironment}
Compression=lzma2
SolidCompression=yes
WizardStyle=modern

[Languages]
Name: "chinesesimplified"; MessagesFile: "ChineseSimplified.isl"

[Tasks]
Name: "autostart"; Description: "登录 Windows 后自动启动硬件检测"

[Files]
Source: "{#ClientPath}"; DestDir: "{app}"; DestName: "hw-tool-windows.exe"; Flags: ignoreversion

[Icons]
Name: "{userprograms}\硬件检测（{#BuildEnvironment}）"; Filename: "{app}\hw-tool-windows.exe"; WorkingDir: "{app}"
Name: "{userstartup}\硬件检测（{#BuildEnvironment}）"; Filename: "{app}\hw-tool-windows.exe"; Parameters: "--background"; WorkingDir: "{app}"; Flags: runminimized; Tasks: autostart

[InstallDelete]
Type: files; Name: "{userstartup}\硬件检测（{#BuildEnvironment}）.lnk"; Tasks: not autostart

[Run]
Filename: "{app}\hw-tool-windows.exe"; WorkingDir: "{app}"; Description: "安装完成后打开硬件检测网页"; Flags: postinstall nowait skipifsilent runhidden
