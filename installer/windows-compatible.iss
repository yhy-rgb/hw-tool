#ifndef ModernClient
  #error Specify ModernClient
#endif
#ifndef LegacyClient
  #error Specify LegacyClient
#endif
#ifndef SpeedtestClient
  #error Specify SpeedtestClient
#endif
#ifndef SpeedtestLicense
  #error Specify SpeedtestLicense
#endif

[Setup]
AppId=HwTool-Compatible-local
AppName=硬件检测兼容版
AppVersion=1.0
DefaultDirName={localappdata}\HwTool\Compatible
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
MinVersion=0,5.1sp3
OutputBaseFilename=hw-tool-setup-compatible
Compression=lzma2
SolidCompression=yes

[Languages]
Name: "chinesesimplified"; MessagesFile: "ChineseSimplified.isl"

[Files]
Source: "{#LegacyClient}"; DestDir: "{app}"; DestName: "hw-tool-legacy.exe"; Flags: ignoreversion; Check: UseLegacy
Source: "{#ModernClient}"; DestDir: "{app}"; DestName: "hw-tool-windows.exe"; Flags: ignoreversion; Check: UseModern
Source: "{#SpeedtestClient}"; DestDir: "{app}"; DestName: "speedtest-go.exe"; Flags: ignoreversion; Check: UseModern
Source: "{#SpeedtestLicense}"; DestDir: "{app}"; DestName: "speedtest-go-LICENSE.txt"; Flags: ignoreversion; Check: UseModern

[Icons]
Name: "{userprograms}\硬件检测"; Filename: "{app}\hw-tool-legacy.exe"; Check: UseLegacy
Name: "{userprograms}\硬件检测"; Filename: "{app}\hw-tool-windows.exe"; Check: UseModern
Name: "{userdesktop}\硬件检测"; Filename: "{app}\hw-tool-legacy.exe"; Check: UseLegacy
Name: "{userdesktop}\硬件检测"; Filename: "{app}\hw-tool-windows.exe"; Check: UseModern

[Run]
Filename: "{app}\hw-tool-legacy.exe"; Description: "打开本机硬件检测"; Flags: postinstall nowait skipifsilent; Check: UseLegacy
Filename: "{app}\hw-tool-windows.exe"; Description: "打开本机硬件检测"; Flags: postinstall nowait skipifsilent; Check: UseModern

[Code]
function UseModern: Boolean;
var Version: TWindowsVersion;
begin
  GetWindowsVersionEx(Version);
  Result := IsWin64 and (Version.Major >= 10);
end;

function UseLegacy: Boolean;
begin
  Result := not UseModern;
end;
