#!/bin/sh
# Build luci-app-mortdocker as a local .apk for OpenWrt 25.12 (apk-tools 3).
# Usage: ./build-apk.sh [pkgver[-rN]]   e.g. ./build-apk.sh 0.1.0-r3
set -eu
cd "$(dirname "$0")"

PYTHON=$(command -v python3 || command -v python); [ -n "$PYTHON" ] || { echo "need python3 or python" >&2; exit 1; }

PKGNAME=luci-app-mortdocker
PKGVER="${1:-0.1.0-r1}"
OUT_DIR="dist"
STAGE="$(pwd)/build/$PKGNAME"

rm -rf "$STAGE"
mkdir -p "$STAGE" "$OUT_DIR"

# payload layout: root/ + htdocs/ (htdocs -> www)
mkdir -p "$STAGE/data"
cp -a root/. "$STAGE/data/"
mkdir -p "$STAGE/data/www"
cp -a htdocs/luci-static "$STAGE/data/www/"

# post-install: rpcd must be restarted so the ubus object is (re)registered
cat > "$STAGE/.post-install" <<'EOF'
#!/bin/sh
/etc/init.d/rpcd restart 2>/dev/null || true
exit 0
EOF
chmod 755 "$STAGE/.post-install"

$PYTHON - "$STAGE" "$PKGNAME" "$PKGVER" <<'PY'
import sys, os, tarfile, io, hashlib, time

stage, pkgname, pkgver = sys.argv[1], sys.argv[2], sys.argv[3]
data = os.path.join(stage, 'data')

# collect file list with metadata
entries = []
for root, dirs, files in os.walk(data):
    for f in files:
        full = os.path.join(root, f)
        arc = os.path.join(os.path.relpath(full, data)).replace('\\', '/')
        entries.append((full, arc))

total_size = sum(os.path.getsize(f) for f, _ in entries)

# .PKGINFO
pkg_info = f"""pkgname = {pkgname}
pkgver = {pkgver}
pkgdesc = MortOP Docker 管理(LuCI):容器/镜像/网络/卷标/事件概览、新建容器、docker CLI、配置页
url = https://github.com/urbanescavenger/MortOP
builddate = {int(time.time())}
packager = MortOP
arch = noarch
origin = {pkgname}
license = GPL-2.0-only
depends = luci-base dockerd docker-compose
size = {total_size}
"""
with open(os.path.join(stage, '.PKGINFO'), 'w', newline='\n') as f:
    f.write(pkg_info)

def add_file(tar, arcname, path, mode=None, content=None):
    ti = tar.gettarinfo(path, arcname) if path else None
    if path:
        ti = tar.gettarinfo(path, arcname)
        ti.uid = ti.gid = 0
        ti.uname = ti.gname = 'root'
        if mode is not None:
            ti.mode = mode
        ti.mtime = 0
        with open(path, 'rb') as fh:
            tar.addfile(ti, fh)
    else:
        data_bytes = content.encode()
        ti = tarfile.TarInfo(arcname)
        ti.size = len(data_bytes)
        ti.mode = 0o644
        ti.mtime = 0
        ti.uid = ti.gid = 0
        ti.uname = ti.gname = 'root'
        tar.addfile(ti, io.BytesIO(data_bytes))

out = os.path.join(os.getcwd() if False else os.path.dirname(stage), '..', 'dist')
# caller cd'd into package dir; stage is <pkg>/build/<name>; out is <pkg>/dist
out_dir = os.path.normpath(os.path.join(os.path.dirname(stage), '..', 'dist'))
os.makedirs(out_dir, exist_ok=True)
apk_path = os.path.join(out_dir, f'{pkgname}-{pkgver}.apk')

with tarfile.open(apk_path, 'w:gz', compresslevel=9, format=tarfile.PAX_FORMAT) as tar:
    add_file(tar, '.PKGINFO', None, content=pkg_info)
    add_file(tar, '.post-install', os.path.join(stage, '.post-install'), mode=0o755)
    for full, arc in sorted(entries, key=lambda x: x[1]):
        add_file(tar, arc, full, mode=0o755 if os.access(full, os.X_OK) else 0o644)

with open(apk_path, 'rb') as f:
    print('built', apk_path, os.path.getsize(apk_path), 'bytes')
PY
