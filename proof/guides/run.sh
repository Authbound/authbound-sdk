#!/usr/bin/env bash
# run.sh <react|vue> <fixed|published>: the guide as written, in a new Vite app, in real Chrome.
set -euo pipefail
guide=$1; source=$2; here=$(cd "$(dirname "$0")" && pwd); proof=$here/..
cd "$RUNNER_TEMP" && npm create vite@latest app -- --template "$guide-ts" --no-interactive </dev/null && cd app
packages=$(grep -m1 'pnpm add' "$here/$guide.mdx" | sed 's/.*pnpm add//'); echo "guide installs:$packages"
if [ "$source" = fixed ]; then
  tar() { ls "$proof"/tarballs/authbound-$1-*.tgz; }
  node -e 'const fs=require("fs");const p=JSON.parse(fs.readFileSync("package.json"));p.overrides={"@authbound/core":"file:"+process.argv[1]};fs.writeFileSync("package.json",JSON.stringify(p,null,2))' "$(tar core)"
  packages=$(for p in $packages; do case $p in @authbound/*) tar "${p#@authbound/}";; *) echo "$p";; esac; done)
else packages=$(for p in $packages; do case $p in @authbound/*) echo "$p@0.6.0";; *) echo "$p";; esac; done); fi
npm install --no-audit --no-fund $packages 2>&1 | tail -3; npm ls --depth=0 | grep authbound
node "$here/guide.mjs" "$here/$guide.mdx"; grep -c allowedOrigins server.ts || true
mkdir "$RUNNER_TEMP/driver" && cp "$proof"/browser.mjs "$proof"/mock-api.mjs "$RUNNER_TEMP/driver" && (cd "$RUNNER_TEMP/driver" && npm init -y >/dev/null && npm install --no-audit --no-fund playwright-core@^1.57 | tail -1)
node "$RUNNER_TEMP/driver/mock-api.mjs" >mock.log 2>&1 &
npx --yes tsx --env-file=.env server.ts >server.log 2>&1 &
npm run dev >vite.log 2>&1 &
for _ in $(seq 60); do curl -sf -o /dev/null http://localhost:5173/ && curl -s -o /dev/null http://localhost:3000/api/authbound/status && break; sleep 1; done
code=0; TEXT="You're verified" node "$RUNNER_TEMP/driver/browser.mjs" http://localhost:5173/ 45000 $([ "$guide" = vue ] && echo auto) || code=$?
tail -15 server.log
if [ "$source" = fixed ]; then exit $code; fi
[ $code -ne 0 ] && echo "EXPECTED: the guide fails with the published 0.6.0" || { echo "::error::0.6.0 passes here"; exit 1; }
