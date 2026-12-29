#!/bin/bash
# From repo root, after build:pwa, patched Heart, margin-worker and cargo build --release.
set -euo pipefail
out=${1:?new output directory}
sync=${2:?any-sync-dockercompose checkout}
test "$(git -C "$sync" rev-parse HEAD)" = 960805aab318d45854f4cbd735fb28059d835573
mkdir -m 700 "$out"
mkdir "$out"/{bin,sync}
git -C "$sync" archive HEAD .env.example docker-compose.yml docker-generateconfig garage LICENSE.md | tar -x -C "$out/sync"
cp server/release/{setup.html,README.md,compose.yml,proxy.yml,shared.env.example} LICENSE.* "$out"
pyinstaller --clean --noconfirm --onefile --name margin-server --distpath "$out" --workpath "$out/.build" --specpath "$out/.build" "$PWD/server/release/install.py"
rm -rf "$out/.build"
python3 server/release/gateway.py "$out/Caddyfile"
cp dist/anytypeHelper "$out/bin/server"
cp -R dist-web "$out/"
sed -i 's/<head>/<head data-margin-team>/' "$out/dist-web/index.html"
grep -q data-margin-team "$out/dist-web/index.html"
# Compress large scripts and styles once instead of on every cold start.
find "$out/dist-web/js" "$out/dist-web/css" -type f \( -name '*.js' -o -name '*.css' \) -size +64k -exec gzip -kn6 {} +
cp server/release/private.yml "$out/sync/"
# Bind to both internal interfaces while keeping the advertised Docker DNS names.
sed -Ei 's/- %(ANY_SYNC_[A-Z0-9_]+)_ADDRESSES%/- 0.0.0.0:%\1_PORT%/' "$out"/sync/docker-generateconfig/etc/*.yml
docker build -t margin-team-portal:0.3 server/release/portal
docker build -t margin-team-desk:0.2 -f server/release/Dockerfile server/service-desk/target/release
docker tag margin-worker:0.1 margin-team-worker:0.2
docker save margin-team-portal:0.3 margin-team-desk:0.2 margin-team-worker:0.2 margin-sync-init:0.2 > "$out/images.tar"
