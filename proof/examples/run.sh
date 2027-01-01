#!/usr/bin/env bash
# run.sh <fixed|published>: the repository's examples as shipped, after pnpm install and pnpm build.
set -euo pipefail
source=$1; here=$(cd "$(dirname "$0")" && pwd); root=$(cd "$here/../.." && pwd); work=$RUNNER_TEMP/examples; shots=$RUNNER_TEMP/shots/examples-$source
mkdir -p "$work" "$shots"; cp "$here"/*.mjs "$work"; (cd "$work" && npm init -y >/dev/null && npm install --no-audit --no-fund playwright-core@^1.57 jsqr pngjs | tail -1)
node "$work/api.mjs" 4757 "$work/state.json" "$work/api.log" &
export AUTHBOUND_SECRET_KEY=sk_test_$(printf 's%.0s' $(seq 32)) AUTHBOUND_PUBLISHABLE_KEY=pk_test_$(printf 'p%.0s' $(seq 32)) AUTHBOUND_API_URL=http://127.0.0.1:4757
cd "$root/examples/issuer-agent-basic" && PORT=4701 node server.mjs >"$work/basic.log" 2>&1 &
cd "$root/examples/issuer-agent-pension"
PORT=4702 AUTHBOUND_PENSION_POLICY_ID=pol_my_pension npx tsx server.ts >"$work/pension.log" 2>&1 &
PORT=4703 npx tsx server.ts >"$work/pension-unset.log" 2>&1 &
cd "$root/examples/nextjs-altid-age-check"
export AUTHBOUND_ALTID_POLICY_ID=pol_age_over_18_altid_test_v1 AGE_CHECK_COOKIE_SECRET=ZmFrZS1jb29raWUtc2VjcmV0LWZvci10aGlzLXByb29mLTAx
npx next build 2>&1 | tail -5; npx next start -p 3120 >"$work/altid.log" 2>&1 &
for p in 4701 4702 4703 3120; do for _ in $(seq 60); do curl -s -o /dev/null "http://localhost:$p/" && break; sleep 1; done; done
code=0; (cd "$work" && node check.mjs "$shots") || code=$?
echo "--- API"; cut -c1-220 "$work/api.log" | head -40; tail -n 5 "$work"/*.log | grep -i error | head || true
if [ "$source" = fixed ]; then exit $code; fi
[ $code -ne 0 ] && echo "EXPECTED: the examples of 0.6.0 fail" || { echo "::error::0.6.0 passes here"; exit 1; }
