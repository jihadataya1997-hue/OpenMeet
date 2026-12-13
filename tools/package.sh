#!/usr/bin/env bash
# Builds the Windows server release zip.  Needs: Go 1.26+, Node 22, network access to proxy.golang.org, npm and nodejs.org
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
VER=$(node -p "require('$ROOT/server/package.json').version")
LK_VER=${LK_VER:-v1.13.11}
NODE_VER=${NODE_VER:-v22.24.0}
WORK=${WORK:-$(mktemp -d)}
OUT="$ROOT/release"; NAME="OpenMeet-Server-$VER-win-x64"; PKG="$WORK/$NAME"
rm -rf "$PKG"; mkdir -p "$PKG/payload"/{bin,services} "$OUT"

# LiveKit media server for Windows (built from source)
if [ ! -f "$WORK/livekit-server.exe" ]; then
  D=$(cd /tmp && go mod download -json github.com/livekit/livekit-server@$LK_VER | node -pe "JSON.parse(require('fs').readFileSync(0)).Dir")
  rm -rf "$WORK/lk" && cp -r "$D" "$WORK/lk" && chmod -R u+w "$WORK/lk"
  (cd "$WORK/lk" && GOOS=windows GOARCH=amd64 go build -o "$WORK/livekit-server.exe" ./cmd/server)
fi
cp "$WORK/livekit-server.exe" "$PKG/payload/bin/"

# Node.js runtime for Windows (checksum verified)
if [ ! -f "$WORK/node.exe" ]; then
  Z="node-$NODE_VER-win-x64.zip"
  curl -sSLo "$WORK/$Z" "https://nodejs.org/dist/$NODE_VER/$Z"
  (cd "$WORK" && curl -sSL "https://nodejs.org/dist/$NODE_VER/SHASUMS256.txt" | grep " $Z\$" | sha256sum -c -)
  unzip -q -o -j "$WORK/$Z" "node-$NODE_VER-win-x64/node.exe" -d "$WORK"
fi
cp "$WORK/node.exe" "$PKG/payload/bin/"

# Windows service wrapper
(cd "$ROOT/deploy/windows/service-wrapper" && GOOS=windows GOARCH=amd64 go build -ldflags "-s -w" -o "$PKG/payload/services/openmeet-service.exe" .)

# setup helper (cert, firewall, services, health check, diagnostics)
(cd "$ROOT/deploy/windows/setup" && GOOS=windows GOARCH=amd64 go build -ldflags "-s -w" -o "$PKG/openmeet-setup.exe" .)

# server (pure-JS dependencies only, so Linux-installed node_modules work on Windows)
mkdir -p "$PKG/payload/server"
cp -r "$ROOT/server/src" "$ROOT/server/package.json" "$ROOT/server/config.example.json" "$PKG/payload/server/"
[ -f "$ROOT/server/package-lock.json" ] && cp "$ROOT/server/package-lock.json" "$PKG/payload/server/"
(cd "$PKG/payload/server" && npm ci --omit=dev --no-audit --no-fund >/dev/null 2>&1 || npm install --omit=dev --no-audit --no-fund >/dev/null)
if find "$PKG/payload/server/node_modules" -name "*.node" | grep -q .; then echo "native module found - not portable"; exit 1; fi
cp -r "$ROOT/web" "$PKG/payload/web"
# Windows client installer, offered to staff at https://<server>/downloads/ (build desktop-win + client.nsi first)
CLIENT=$(ls "$OUT"/OpenMeet-Setup-*.exe 2>/dev/null | tail -1 || true)
if [ -n "$CLIENT" ]; then mkdir -p "$PKG/payload/web/downloads" && cp "$CLIENT" "$PKG/payload/web/downloads/OpenMeet-Setup.exe"; fi

cp "$ROOT"/deploy/windows/*.ps1 "$PKG/"
cp "$ROOT/docs/ADMIN-GUIDE.md" "$ROOT/README.md" "$PKG/"
rm -f "$OUT/$NAME.zip"
(cd "$WORK" && zip -qr9 "$OUT/$NAME.zip" "$NAME")
echo "built $OUT/$NAME.zip"

# NSIS installer (apt install nsis)
if command -v makensis >/dev/null; then
  (cd "$ROOT/deploy/installers" && makensis -V2 -DPKG="$PKG" -DICON="$ROOT/desktop-win/icon.ico" -DOUTDIR="$OUT" server.nsi)
  (cd "$ROOT/deploy/installers" && makensis -V2 -DPKG="$PKG" -DICON="$ROOT/desktop-win/icon.ico" -DOUTDIR="$OUT" server-update.nsi)
  echo "built $OUT/OpenMeet-Server-Setup-$VER.exe and OpenMeet-Server-Update-$VER.exe"
fi
