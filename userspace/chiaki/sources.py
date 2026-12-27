"""Package source and Alpine patches for statically linked system libraries."""
from concurrent.futures import ThreadPoolExecutor
from hashlib import sha512
from pathlib import Path
import re
import subprocess

revision = 'ca4b0e0d7454f6a24a9b2bcdfabe356a8f2e1c29'
root = Path('build/chiaki/dependencies')
installed = subprocess.check_output(['docker','run','--rm','--network','none',
    'kiln-chiaki-builder','apk','--no-network','info','-v'], text=True).splitlines()


def fetch(url, dest, checksum=None):
    if not dest.exists():
        subprocess.run(['curl','--retry','2','-fsSL',url,'-o',str(dest)+'.part'], check=True)
        Path(str(dest)+'.part').replace(dest)
    if checksum and sha512(dest.read_bytes()).hexdigest() != checksum:
        raise ValueError('Bad checksum for '+str(dest))


def package(name):
    repo = 'community' if name == 'miniupnpc' else 'main'
    base = f'https://raw.githubusercontent.com/alpinelinux/aports/{revision}/{repo}/{name}/'
    path = root / revision / name
    path.mkdir(exist_ok=True, parents=True)
    fetch(base+'APKBUILD', path/'APKBUILD')
    recipe = (path/'APKBUILD').read_text()
    version, release = [re.search('^'+key+'=(.+)$',recipe,re.M)[1] for key in ('pkgver','pkgrel')]
    if f'{name}-dev-{version}-r{release}' not in installed:
        raise ValueError('Refresh Alpine source revision for '+name)
    files = re.findall(r'([0-9a-f]{128})  ([^"\s]+)',recipe)
    if not files:
        raise ValueError('Missing checksums for '+name)
    for checksum, file in files:
        url = 'https://distfiles.alpinelinux.org/distfiles/v3.23/' if '.tar.' in file else base
        fetch(url+file, path/file, checksum)


with ThreadPoolExecutor(6) as workers:
    list(workers.map(package, ['openssl','libevent','musl','zlib','json-c','miniupnpc']))
