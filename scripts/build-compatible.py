import argparse
import json
from pathlib import Path
import plistlib
import shutil
import subprocess
import zipfile

ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / 'installer' / 'legacy'
BUILD = ROOT / 'dist' / 'legacy-build'
OUTPUT = ROOT / 'dist' / 'installers-compatible'


def native_windows():
    compiler = Path('C:/Program Files (x86)/Microsoft Visual Studio/2017/BuildTools/VC/Tools/MSVC/14.16.27023')
    sdk = Path('C:/Program Files (x86)/Windows Kits/10')
    version = '10.0.17763.0'
    includes = [compiler / 'include'] + [sdk / 'Include' / version / part for part in ['ucrt', 'shared', 'um']]
    subprocess.run([str(compiler / 'bin/Hostx86/x86/cl.exe'), '/nologo', '/c', '/Od', '/GS-', '/GR-', '/Zl',
        '/utf-8', '/W3', *['/I' + str(folder) for folder in includes],
        '/Fo' + str(BUILD / 'windows-inventory.obj'), str(SOURCE / 'windows-inventory.cpp')], check=True)
    libraries = ['kernel32', 'user32', 'ole32', 'oleaut32', 'wbemuuid', 'comdlg32', 'gdi32', 'shell32']
    subprocess.run([str(compiler / 'bin/Hostx86/x86/link.exe'), '/nologo', '/NODEFAULTLIB', '/ENTRY:LegacyMain',
        '/SUBSYSTEM:WINDOWS,5.01', '/MACHINE:X86', '/OUT:' + str(BUILD / 'hw-tool-legacy.exe'),
        '/LIBPATH:' + str(sdk / 'Lib' / version / 'um/x86'), str(BUILD / 'windows-inventory.obj'),
        *[name + '.lib' for name in libraries]], check=True)


def windows_installer(node):
    modern = BUILD / 'modern'
    (modern / 'dist').mkdir(parents=True, exist_ok=True)
    for file in ['index.html', 'windows-tray.ps1', 'env-config.json', 'sea-config.json']:
        shutil.copyfile(ROOT / file, modern / file)
    subprocess.run([node, '-e', "require('esbuild').buildSync({entryPoints:['server.js'],bundle:true,platform:'node',external:['node:sea'],outfile:process.argv[1]});",
                    str(modern / 'dist/bundle.js')], check=True, cwd=ROOT)
    subprocess.run([node, '--experimental-sea-config', 'sea-config.json'], check=True, cwd=modern)
    executable = modern / 'dist/hw-tool-windows.exe'
    shutil.copyfile(node, executable)
    subprocess.run([node, str(ROOT / 'node_modules/postject/dist/cli.js'), str(executable), 'NODE_SEA_BLOB',
        str(modern / 'dist/sea-prep.blob'), '--sentinel-fuse', 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2'], check=True)
    compile_windows(executable)


def compile_windows(executable):
    chinese = (ROOT / 'installer/ChineseSimplified.isl').read_text(encoding='utf-8-sig')
    translations = dict(line.split('=', 1) for line in chinese.splitlines() if '=' in line and not line.startswith(';'))
    translations.update(LanguageName='<7b80><4f53><4e2d><6587>', LanguageID='$0804', LanguageCodePage='936')
    defaults = (BUILD / 'inno5/Default.isl').read_text(encoding='utf-8-sig')
    language = []
    for line in defaults.splitlines():
        key = line.split('=', 1)[0]
        language.append(key + '=' + translations[key] if '=' in line and key in translations else line)
    (BUILD / 'ChineseSimplified.isl').write_text('\n'.join(language), encoding='gbk', errors='replace')
    script = (SOURCE / 'windows-compatible.iss').read_text(encoding='utf-8')
    staged_script = BUILD / 'windows-compatible.iss'
    staged_script.write_text(script, encoding='utf-8-sig')
    subprocess.run([str(BUILD / 'inno5/ISCC.exe'), '/O' + str(OUTPUT), '/DModernClient=' + str(executable),
        '/DLegacyClient=' + str(BUILD / 'hw-tool-legacy.exe'), '/DSpeedtestClient=' + str(ROOT / 'dist/speedtest-go.exe'),
        '/DSpeedtestLicense=' + str(ROOT / 'dist/speedtest-go-LICENSE.txt'),
        str(staged_script)], check=True)


def mac_package():
    stage = BUILD / 'mac-staging'
    app = stage / '硬件检测兼容版.app' / 'Contents'
    (app / 'MacOS').mkdir(parents=True, exist_ok=True)
    (app / 'Resources').mkdir(parents=True, exist_ok=True)
    shutil.copyfile(SOURCE / 'mac-launcher.sh', app / 'MacOS' / 'hw-tool')
    shutil.copyfile(SOURCE / 'mac-inventory.js', app / 'Resources' / 'mac-inventory.js')
    with (app / 'Info.plist').open('wb') as file:
        plistlib.dump({'CFBundleExecutable': 'hw-tool', 'CFBundleIdentifier': 'online.5itt.hwtool.legacy',
            'CFBundleName': '硬件检测兼容版', 'CFBundlePackageType': 'APPL', 'CFBundleShortVersionString': '1.0',
            'CFBundleVersion': '1', 'LSMinimumSystemVersion': '10.10', 'LSUIElement': True}, file)
    (stage / 'Applications').write_bytes(b'/Applications')
    writer = ROOT / 'dist/mac-build/mkdmg.exe'
    if writer.is_file():
        subprocess.run([str(writer), '-src', str(stage), '-out', str(OUTPUT / 'hw-tool-mac-compatible.dmg'),
                        '-mode', 'udzo', '-gpt', '-name', '硬件检测兼容版'], check=True)
    with zipfile.ZipFile(OUTPUT / 'hw-tool-mac-compatible.zip', 'w', zipfile.ZIP_DEFLATED) as archive:
        for file in sorted(stage.rglob('*')):
            if file.is_file() and file.name != 'Applications':
                info = zipfile.ZipInfo(file.relative_to(stage).as_posix())
                info.create_system = 3
                info.external_attr = ((0o100755 if file.name == 'hw-tool' else 0o100644) << 16)
                info.compress_type = zipfile.ZIP_DEFLATED
                archive.writestr(info, file.read_bytes())


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--node', required=True)
    args = parser.parse_args()
    BUILD.mkdir(parents=True, exist_ok=True)
    OUTPUT.mkdir(parents=True, exist_ok=True)
    native_windows()
    windows_installer(args.node)
    mac_package()
