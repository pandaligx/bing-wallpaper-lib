"""Make the optional redistributable from an already compiled, verified build.

    python package.py <directory with DLL, source tarball, signature and ffmpeg-9.1/>
Only the source archive, C wrapper, build text, licenses and DLL enter the ZIP.
No post-install command or script is needed by the app.
"""
import argparse
from hashlib import sha256
from pathlib import Path
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED, ZIP_STORED

HERE = Path(__file__).resolve().parent
UPSTREAM = 'ffmpeg-9.1.tar.xz'
SOURCE_HASH = '1a4d394ae63d190a526cd052eb4415c156b5c5e2df37efab41a7de0b8fde2433'
DLL = 'MotionDecode-1.dll'


def pack(build, dest):
    archive = (build / UPSTREAM).read_bytes()
    if sha256(archive).hexdigest() != SOURCE_HASH:
        raise ValueError('Wrong FFmpeg source')
    for filename in ('motion_decode.c', 'build-libraries.sh'):
        if (build / filename).read_bytes() != (HERE / filename).read_bytes():
            raise ValueError(f'{filename} changed after build')
    binary = (build / DLL).read_bytes()
    if not binary.startswith(b'MZ'):
        raise ValueError('Expected a Windows DLL')
    binary_hash = sha256(binary).hexdigest()
    name = f'BingWallpaper-MotionCodec-1-{binary_hash[:12]}-win64.zip'
    dest.mkdir(parents=True, exist_ok=True)
    target = dest / name
    config = (HERE / 'build-libraries.sh').read_text(encoding='utf-8').split('\n', 1)[1]
    notice = (HERE / 'BUILD.txt').read_text(encoding='utf-8').replace('@CONFIG@', config)
    with ZipFile(target, 'w', allowZip64=False) as package:
        def put(path, data, method=ZIP_DEFLATED):
            info = ZipInfo(path, (2026, 12, 27, 0, 0, 0))
            info.create_system = 3
            info.external_attr = 0o100644 << 16
            package.writestr(info, data, compress_type=method, compresslevel=9)
        put(DLL, binary)
        put('BUILD.txt', notice.encode('utf-8'))
        for name_ in ('COPYING.LGPLv2.1', 'LICENSE.md'):
            put(name_, (build / 'ffmpeg-9.1' / name_).read_bytes())
        put('source/motion_decode.c', (HERE / 'motion_decode.c').read_bytes())
        put('source/' + UPSTREAM, archive, ZIP_STORED)
        put('source/' + UPSTREAM + '.asc', (build / (UPSTREAM + '.asc')).read_bytes())
    blob = target.read_bytes()
    with ZipFile(target) as check:
        if check.testzip() is not None or check.read(DLL) != binary or len(check.infolist()) != 7:
            raise ValueError('Package verification failed')
    manifest = f'''//! Generated with desktop/codec/package.py after verifying the FFmpeg release.
pub const ASSET: &str = "{name}";
pub const ZIP_BYTES: u64 = {len(blob)};
pub const ZIP_SHA256: &str = "{sha256(blob).hexdigest()}";
pub const DLL: &str = "{DLL}";
pub const DLL_BYTES: u64 = {len(binary)};
pub const DLL_SHA256: &str = "{binary_hash}";
'''
    (HERE / 'runtime/src/asset.rs').write_text(manifest, encoding='utf-8', newline='\n')
    print(manifest)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('build', type=Path)
    parser.add_argument('--out', type=Path, required=True)
    args = parser.parse_args()
    pack(args.build, args.out)
