from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import shutil
import subprocess
import tempfile

root = Path(__file__).resolve().parent.parent
dist = root / 'dist'
node = Path('C:/Users/Administrator/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/bin/node.exe')
compiler = Path('C:/Users/Administrator/AppData/Local/Programs/Inno Setup 6/ISCC.exe')
output = dist / 'installers-current'
output.mkdir(exist_ok=True)
staging = Path(tempfile.mkdtemp(prefix='windows-build-', dir=dist))

environments = {
    'local': json.loads((root / 'env-config.json').read_text(encoding='utf-8-sig')),
    'test': {'envKey': 'test', 'envName': '测试环境', 'domain': 'http://39.98.45.42/devicescan'},
    'prod': {'envKey': 'prod', 'envName': '正式环境', 'domain': 'https://www.5itt.online/devicescan'},
}

def run(args, cwd):
    result = subprocess.run(args, cwd=cwd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    if result.returncode:
        raise RuntimeError(result.stdout.decode('utf-8', errors='replace'))

def build(item):
    key, config = item
    folder = staging / key
    (folder / 'dist').mkdir(parents=True)
    for file in ['index.html', 'windows-tray.ps1', 'sea-config.json', 'dist/bundle.js']:
        shutil.copyfile(root / file, folder / file)
    (folder / 'env-config.json').write_text(json.dumps(config, ensure_ascii=False), encoding='utf-8')
    run([str(node), '--experimental-sea-config', 'sea-config.json'], folder)
    executable = folder / 'dist/hw-tool-windows.exe'
    shutil.copyfile(node, executable)
    run([str(node), str(root / 'node_modules/postject/dist/cli.js'), str(executable), 'NODE_SEA_BLOB',
         str(folder / 'dist/sea-prep.blob'), '--sentinel-fuse', 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2'], folder)
    run([str(compiler), '/O' + str(output), '/DBuildEnvironment=' + key, '/DClientPath=' + str(executable),
         '/DSpeedtestPath=' + str(dist / 'speedtest-go.exe'), '/DSpeedtestLicensePath=' + str(dist / 'speedtest-go-LICENSE.txt'),
         str(root / 'installer/hw-tool.iss')], root)
    installer = output / f'hw-tool-setup-{key}.exe'
    if not installer.is_file() or installer.stat().st_size == 0:
        raise RuntimeError(f'Installer is missing for {key}')
    print(f'{installer} ({installer.stat().st_size} bytes)', flush=True)
    return key, {'executable': str(executable), 'domain': config['domain']}

with ThreadPoolExecutor(max_workers=2) as workers:
    binaries = dict(workers.map(build, environments.items()))
(output / 'build-check.json').write_text(json.dumps(binaries), encoding='utf-8')
