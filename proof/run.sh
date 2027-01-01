#!/usr/bin/env bash
# run.sh <fixed|published> <react-express|react-hono|vue-express|next|nuxt>
# Fresh npm install of the packed (fixed) or published 0.6.0 SDK, a real Chrome, and a stand-in API
# that adds unknown fields, unknown statuses, wrong types and result material. Fake keys only.
set -uo pipefail
source=$1; app=$2; here=$(cd "$(dirname "$0")" && pwd)
front=${app%%-*}; work=$RUNNER_TEMP/app; cp -r "$here/$front" "$work"; cp "$here"/*.mjs "$here/definition.json" "$work"
[ "$front" = react ] || [ "$front" = vue ] && cp "$here"/*.ts "$work"
cd "$work"
# 0.6.0 exports no error classes on these entry points.
# 0.6.0 also refuses its own session request behind a proxy and guards the Nuxt module's own routes
# (both fixed in 0.6.1); the published apps get the documented settings around that, so that only
# the unknown fields can make them fail.
if [ "$source" = published ] && [ -f server-express.ts ]; then sed -i '/allowedPolicies/d; /MainError/d; s/AuthboundClientError, //; s|  debug: true,|  debug: true,\n  allowedOrigins: "http://localhost:5173",|' server-express.ts server-hono.ts; fi
if [ "$source" = published ] && [ "$front" = next ]; then sed -i '/allowedPolicies/d; s|  debug: true,|  debug: true,\n  allowedOrigins: ["https://localhost:5443"],|' "app/api/authbound/[...authbound]/route.ts"; fi
if [ "$source" = published ] && [ "$front" = nuxt ]; then sed -i 's|    debug: true,|    debug: true,\n    middleware: false,\n    allowedOrigins: "http://localhost:3000",|' nuxt.config.ts; fi
grep -hn "allowedOrigins\|middleware:\|allowedPolicies" server-*.ts nuxt.config.ts app/api/authbound/*/route.ts 2>/dev/null
node - "$source" "$front" "$here/tarballs" <<'NODE'
const { readdirSync, writeFileSync } = require("node:fs");
const [, , source, front, dir] = process.argv;
const v = (n) => source === "fixed" ? `file:${dir}/${readdirSync(dir).find((f) => f.startsWith(`authbound-${n}-`))}` : "0.6.0";
const deps = { react: { "@authbound/react": v("react"), "@authbound/server": v("server"), react: "^19", "react-dom": "^19", "@vitejs/plugin-react": "latest" },
  vue: { "@authbound/vue": v("vue"), "@authbound/server": v("server"), vue: "^3.5.34", "@vitejs/plugin-vue": "latest" },
  next: { "@authbound/nextjs": v("nextjs"), next: "^16", react: "^19", "react-dom": "^19", typescript: "^5", "@types/react": "^19", "@types/node": "^24" },
  nuxt: { "@authbound/nuxt": v("nuxt"), nuxt: "^4.4.4", vue: "^3.5.34" } }[front];
if (front === "react" || front === "vue") Object.assign(deps, { vite: "latest", express: "^5", "cookie-parser": "^1.4.7", hono: "^4.12", "@hono/node-server": "^1", tsx: "^4" });
deps["playwright-core"] = "^1.57";
const overrides = source === "fixed" ? Object.fromEntries(["core", "server", "react", "vue"].filter((n) => !deps[`@authbound/${n}`]).map((n) => [`@authbound/${n}`, v(n)])) : {};
writeFileSync("package.json", JSON.stringify({ name: "fresh", private: true, type: "module", dependencies: deps, overrides }, null, 2));
NODE
npm install --no-audit --no-fund 2>&1 | tail -3; npm ls @authbound/core @authbound/server @authbound/react @authbound/vue @authbound/nextjs @authbound/nuxt 2>/dev/null | grep authbound | sort -u
pk=pk_test_$(printf 'p%.0s' $(seq 32)); api=http://localhost:4610
export AUTHBOUND_API_URL=$api AUTHBOUND_SECRET_KEY=sk_test_$(printf 's%.0s' $(seq 32)) AUTHBOUND_SESSION_SECRET=fake-session-secret-for-this-proof-0123456789
export AUTHBOUND_PUBLISHABLE_KEY=$pk VITE_AUTHBOUND_PK=$pk VITE_AUTHBOUND_API_URL=$api NEXT_PUBLIC_AUTHBOUND_PK=$pk NEXT_PUBLIC_AUTHBOUND_API_URL=$api AUTHBOUND_WEBHOOK_SECRET=whsec_fake_0123456789abcdef
export NUXT_PUBLIC_AUTHBOUND_PK=$pk NUXT_TELEMETRY_DISABLED=1
node mock-api.mjs >mock.log 2>&1 &
case "$front" in
  next)
    npx next build 2>&1 | tail -8
    npx next start -p 3000 >server.log 2>&1 &
    openssl req -x509 -newkey rsa:2048 -nodes -keyout key.pem -out cert.pem -days 1 -subj /CN=localhost 2>/dev/null
    node tls-proxy.mjs >/dev/null 2>&1 & url=https://localhost:5443/; ready=http://localhost:3000/api/authbound/status; auto= ;;
  nuxt)
    npx nuxt build >build.log 2>&1 || { tail -30 build.log; exit 1; }
    PORT=3000 node .output/server/index.mjs >server.log 2>&1 & url=http://localhost:3000/verify; ready=$url; auto=auto ;;
  *)
    npx tsx "server-${app#*-}.ts" >server.log 2>&1 &
    npx vite >vite.log 2>&1 & url=http://localhost:5173/; ready=http://localhost:3000/api/authbound/status; auto=$([ "$front" = vue ] && echo auto) ;;
esac
for _ in $(seq 90); do curl -ksf -o /dev/null "$url" && curl -s -o /dev/null "$ready" && break; sleep 1; done
mode() { curl -s -d "{\"mode\":\"$1\",\"sse\":\"$2\"}" "$api/__mode"; }
fails=0; summary=()
run() { # mode sse expect [raw-marker]
  mode "$1" "$2"; echo "::group::$source $app $1 sse=$2 expect=$3"
  node browser.mjs "$url" "$1/sse-$2" "$3" $auto ${4:-} >last.txt 2>&1; code=$?; cat last.txt
  echo "::endgroup::"; summary+=("$1 sse=$2 expect=$3 exit=$code"); return $code
}
echo "::group::server code ($source)"; node sdk-keys.mjs "$source"; server_code=$?; echo "::endgroup::"
if [ "$source" = fixed ]; then
  [ $server_code -eq 0 ] || fails=$((fails+1))
  run plain on verified || fails=$((fails+1))
  run fields on verified raw-marker || fails=$((fails+1))
  run fields off verified raw-marker || fails=$((fails+1))
  run magic-status on refused || fails=$((fails+1))
  run magic-status off refused || fails=$((fails+1))
  run magic-result on refused || fails=$((fails+1))
  run badtype-create on refused || fails=$((fails+1))
  run badtype-result on refused || fails=$((fails+1))
  run leak-token on refused || fails=$((fails+1))
  run leak-token off refused || fails=$((fails+1))
  run leak-claims on refused || fails=$((fails+1))
  run leak-claims off refused || fails=$((fails+1))
  run nulls on verified || fails=$((fails+1))
  run nulls off verified || fails=$((fails+1))
else
  [ $server_code -eq 0 ] || { echo "::error::0.6.0 server code did not refuse the unknown fields"; fails=$((fails+1)); }
  run plain on verified || { echo "::error::0.6.0 does not pass without new fields"; fails=$((fails+1)); }
  # 0.6.0 must fail with the same answers: not verified, no session.
  for s in on off; do
    run fields "$s" refused raw-marker
    if grep -q "shown=false session=false" last.txt; then echo "EXPECTED: the published 0.6.0 fails here (sse=$s)"; else echo "::error::0.6.0 verified with unknown fields (sse=$s)"; fails=$((fails+1)); fi
  done
  # For comparison only: how 0.6.0 takes client_action and failure_code as null on a verified status.
  for s in on off; do run nulls "$s" verified; echo "INFO 0.6.0 nulls sse=$s: $(grep '^RESULT' last.txt)"; done
fi
if [ "$front" = next ]; then
  # The standalone createStatusRoute of @authbound/nextjs/server, mounted at /api/status/[verificationId].
  echo "::group::standalone createStatusRoute ($source)"
  mode plain on
  id=$(curl -s -H "x-authbound-key: $AUTHBOUND_SECRET_KEY" -d '{"policy_id":"pol_age_over_18_eudi_v1"}' "$api/v1/verifications" | node -pe 'JSON.parse(require("fs").readFileSync(0, "utf8")).id')
  sleep 3
  rcheck() { # mode expected-code must-not-match [must-match]
    mode "$1" on
    code=$(curl -s -o route.json -w '%{http_code}' -H 'authorization: Bearer client_token_mock' "http://localhost:3000/api/status/$id")
    echo "ROUTE $1: $code $(cat route.json)"
    ok=1; [ "$code" = "$2" ] || ok=0; grep -qiE "$3" route.json && ok=0; [ -z "${4:-}" ] || grep -qE "$4" route.json || ok=0
    if [ "$source" = published ]; then echo "INFO [status route] 0.6.0 $1: $code"
    elif [ $ok = 1 ]; then echo "PASS [status route] $1: $code"
    else echo "FAIL [status route] $1: expected $2 without /$3/, got $code"; fails=$((fails+1)); fi
  }
  rcheck plain 200 'qamark7f3c91|result_token|claims' '"status":"verified"'
  rcheck fields 200 'qamark7f3c91|result_token|claims' '"status":"verified"'
  rcheck nulls 200 'qamark7f3c91|result_token|claims' '"status":"verified"'
  rcheck leak-token 502 'qamark7f3c91|result_token|e30\.'
  rcheck leak-claims 502 'qamark7f3c91|claims|age_over'
  rcheck null-status 502 'qamark7f3c91'
  echo "::endgroup::"
fi
mode plain on
echo "--- server log: $(wc -l <server.log) lines"; cat server.log | tail -60
if grep -qi qamark7f3c91 server.log; then echo "FAIL the server log holds the marker"; grep -i qamark7f3c91 server.log | head -5; fails=$((fails+1)); else echo "PASS no marker in the server log"; fi
grep -q "(marked)" mock.log && echo "INFO the stand-in sent marked stream events: $(grep -c '(marked)' mock.log)"
echo "--- summary $source $app"; printf '%s\n' "${summary[@]}"
echo "RESULT $source $app: $fails failure(s)"
exit $((fails > 0))
