"""Refresh the private Linux x86-64 Turbo benchmark wheel hashes from PyPI."""
import json
from pathlib import Path
import re
import urllib.request


def metadata(name, version):
    with urllib.request.urlopen(f'https://pypi.org/pypi/{name}/{version}/json', timeout=30) as response:
        return json.load(response)


def pins():
    # Keep the benchmark isolated from the contribution runtime and its locks.
    versions = dict(torch='2.9.1', filelock='3.20.3', typing_extensions='4.15.0',
                    setuptools='80.10.2', sympy='1.14.0', networkx='3.4.2',
                    jinja2='3.1.6', fsspec='2025.12.0', mpmath='1.3.0', markupsafe='3.0.3')
    for requirement in metadata('torch', versions['torch'])['info']['requires_dist']:
        if requirement.startswith(('nvidia-', 'triton==')):
            name, version = requirement.split(';')[0].strip().split('==')
            versions[name] = version
    for name, version in sorted(versions.items()):
        hashes = sorted({item['digests']['sha256'] for item in metadata(name, version)['urls']
                         if not item['yanked'] and re.search(
                             r'-(?:py3|py2.py3|cp31[0-4])-(?:none|cp31[0-4]|abi3)-(?:any|manylinux.*x86_64)\.whl$',
                             item['filename'])})
        if not hashes:
            raise ValueError(name)
        yield f'{name}=={version}' + ''.join(f' --hash=sha256:{digest}' for digest in hashes)


if __name__ == '__main__':
    Path(__file__).with_name('turbo-requirements.txt').write_text('\n'.join(pins()) + '\n')
