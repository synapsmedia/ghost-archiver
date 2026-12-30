#!/usr/bin/env bash
# Archives a stock Ghost with the given image and checks the result.
# Usage: scripts/docker-smoke.sh ghcr.io/synapsmedia/ghost-archiver:test
set -euo pipefail

IMAGE="${1:?usage: $0 <image>}"
GHOST_IMAGE="${GHOST_IMAGE:-ghost:6-alpine}"
NAME="ga-smoke-$$"
NETWORK="$NAME-net"
OUT="$(mktemp -d)"

# shellcheck disable=SC2329 # invoked by the EXIT trap
cleanup() {
  docker logs "$NAME-ghost" 2>&1 | tail -n 20 || true
  docker rm -f "$NAME-ghost" >/dev/null 2>&1 || true
  docker network rm "$NETWORK" >/dev/null 2>&1 || true
  rm -rf "$OUT" "$OUT.result" || true
}
trap cleanup EXIT

docker run --rm "$IMAGE" --version

docker network create "$NETWORK" >/dev/null
docker run -d --name "$NAME-ghost" --network "$NETWORK" \
  -e NODE_ENV=development \
  -e url=https://smoke.example/ \
  -e database__client=sqlite3 \
  -e database__connection__filename=/var/lib/ghost/content/data/ghost.db \
  "$GHOST_IMAGE" >/dev/null

echo "waiting for Ghost"
for _ in $(seq 1 90); do
  if docker exec "$NAME-ghost" wget -q -O /dev/null \
    --header 'X-Forwarded-Proto: https' http://127.0.0.1:2368/ 2>/dev/null; then
    break
  fi
  sleep 2
done

set +e
# As the calling user, like the README says, so the files are ours to clean up.
docker run --rm --network "$NETWORK" --user "$(id -u):$(id -g)" -v "$OUT:/out" "$IMAGE" \
  --site-url https://smoke.example/ --ghost-url "http://$NAME-ghost:2368" --log-format json \
  >"$OUT.result"
status=$?
set -e
cat "$OUT.result"
rm -f "$OUT.result"
[ "$status" -eq 0 ] || { echo "archiver exited with $status"; exit 1; }

for file in index.html 404.html rss/index.html sitemap.xml _archive/manifest.json _archive/search.js; do
  [ -f "$OUT/$file" ] || { echo "missing $file"; exit 1; }
done
grep -q 'portal.min.js' "$OUT/index.html" && { echo "Portal script left in index.html"; exit 1; }
[ -n "$(find "$OUT/_archive/search/index" -path '*/fragment/*' -type f -print -quit)" ] || { echo "empty search index"; exit 1; }
echo "smoke test passed"
