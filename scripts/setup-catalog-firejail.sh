#!/usr/bin/env bash
# Match the Firejail binaries used by AppImageHub on a disposable Ubuntu 22.04 runner.
set -euo pipefail
test "${GITHUB_ACTIONS:-}" = true
stage=$(mktemp -d)
trap 'rm -rf -- "$stage"' EXIT
cd "$stage"
curl -fsSLo firejail.tar.gz --retry 3 https://github.com/AppImage/appimage.github.io/releases/download/deps/alpine-firejail-git20230825.tar.gz
curl -fsSLo musl.apk --retry 3 https://dl-cdn.alpinelinux.org/alpine/v3.13/main/x86_64/musl-1.2.2-r2.apk
sha256sum -c <<'HASH'
e346e52ac7dbff3a3f1e8aad3cbb2f06584afcb51c840de07cb8d50e134492d9  firejail.tar.gz
3d459f4f3a83e60c6c260c6aee26745e7aa22697f53e3a01445227d2cfeeae8a  musl.apk
HASH
tar xf firejail.tar.gz firejail-0_git20230825-r0.apk
tar --warning=no-unknown-keyword -xzf musl.apk lib
tar --warning=no-unknown-keyword -xzf firejail-0_git20230825-r0.apk etc/firejail usr/lib/firejail usr/bin/firejail
sudo install -o root -g root -m 755 lib/ld-musl-x86_64.so.1 /lib/ld-musl-x86_64.so.1
sudo ln -sfn ld-musl-x86_64.so.1 /lib/libc.musl-x86_64.so.1
sudo cp -a etc/firejail /etc/
sudo cp -a usr/lib/firejail /usr/lib/
sudo chown -R root:root /usr/lib/firejail /etc/firejail
sudo install -o root -g root -m 4755 usr/bin/firejail /usr/bin/firejail
firejail --version
