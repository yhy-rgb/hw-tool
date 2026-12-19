import concurrent.futures
import json
import plistlib
import shutil
import struct
import subprocess
from pathlib import Path

WORK = Path(__file__).resolve().parent
BUILD = WORK / 'current'
PROJECT = WORK.parent.parent
NODE = Path('C:/Users/Administrator/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/bin/node.exe')
MAC_NODE = WORK / 'node-v24.22.3-darwin-arm64'
CODESIGN = WORK / 'apple-codesign-0.29.0-x86_64-pc-windows-msvc' / 'rcodesign.exe'
POSTJECT = PROJECT / 'node_modules/postject/dist/cli.js'
PROFILES = {
    'local': ('本地版', None),
    'test': ('测试版', {'envKey': 'test', 'envName': '测试环境', 'domain': 'http://39.98.45.42/devicescan'}),
    'prod': ('正式版', {'envKey': 'prod', 'envName': '正式环境', 'domain': 'https://www.5itt.online/devicescan'}),
}


def run(*command):
    subprocess.run([str(value) for value in command], check=True, cwd=PROJECT)


def check_arm64(path):
    with path.open('rb') as binary:
        magic, cpu_type = struct.unpack('<II', binary.read(8))
    if (magic, cpu_type) != (0xfeedfacf, 0x0100000c):
        raise ValueError(f'{path.name} is not a thin ARM64 Mach-O')


def build(profile, suffix, settings):
    build_dir = BUILD / profile
    app = build_dir / 'staging' / f'硬件检测_{suffix}.app'
    macos = app / 'Contents/MacOS'
    resources = app / 'Contents/Resources'
    macos.mkdir(parents=True, exist_ok=True)
    resources.mkdir(parents=True, exist_ok=True)
    executable = macos / 'hw-tool'
    speedtest = macos / 'speedtest-go'
    shutil.copyfile(MAC_NODE / 'bin/node', executable)
    shutil.copyfile(WORK / 'speedtest-go', speedtest)
    shutil.copyfile(MAC_NODE / 'LICENSE', resources / 'Node-LICENSE.txt')
    shutil.copyfile(WORK / 'LICENSE', resources / 'speedtest-go-LICENSE.txt')
    check_arm64(executable)
    check_arm64(speedtest)

    config = json.loads((PROJECT / 'sea-config.json').read_text(encoding='utf-8'))
    config['main'] = (BUILD / 'bundle.js').as_posix()
    config['output'] = (build_dir / 'sea-prep.blob').as_posix()
    config['assets'] = {key: (PROJECT / value).as_posix() for key, value in config['assets'].items()}
    if settings:
        env = build_dir / 'env-config.json'
        env.write_text(json.dumps(settings, ensure_ascii=False), encoding='utf-8')
        config['assets']['env-config.json'] = env.as_posix()
    sea_config = build_dir / 'sea-config.json'
    sea_config.write_text(json.dumps(config), encoding='utf-8')
    run(NODE, '--experimental-sea-config', sea_config)
    run(NODE, POSTJECT, executable, 'NODE_SEA_BLOB', config['output'],
        '--sentinel-fuse', 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2',
        '--macho-segment-name', 'NODE_SEA')

    version = json.loads((PROJECT / 'package.json').read_text(encoding='utf-8'))['version']
    with (app / 'Contents/Info.plist').open('wb') as plist:
        plistlib.dump({
            'CFBundleExecutable': 'hw-tool',
            'CFBundleName': app.stem,
            'CFBundleDisplayName': app.stem,
            'CFBundleIdentifier': f'online.5itt.hw-tool.{profile}',
            'CFBundlePackageType': 'APPL',
            'CFBundleShortVersionString': version,
            'CFBundleVersion': version,
        }, plist)
    run(CODESIGN, '-C', '/dev/null', 'sign', app)
    check_arm64(executable)
    check_arm64(speedtest)
    print(f'Signed {profile} ARM64 app', flush=True)


if __name__ == '__main__':
    BUILD.mkdir(exist_ok=True)
    run(NODE, PROJECT / 'node_modules/esbuild/bin/esbuild', 'server.js', '--bundle',
        '--platform=node', '--external:node:sea', f'--outfile={BUILD / "bundle.js"}')
    with concurrent.futures.ThreadPoolExecutor(max_workers=2) as executor:
        builds = [executor.submit(build, profile, *settings) for profile, settings in PROFILES.items()]
        for result in builds:
            result.result()
