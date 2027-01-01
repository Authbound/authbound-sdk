#!/usr/bin/env bash
# run.sh <published|fixed> <react-express|react-hono|vue-express|next> <normal|stall>
# Fresh npm install, README or guide setup, real Chrome, a stand-in API. Fake keys only.
set -euo pipefail
source=$1; app=$2; stream=$3; here=$(cd "$(dirname "$0")" && pwd)
front=${app%%-*}; work=$RUNNER_TEMP/app; cp -r "$here/$front" "$work"; cp "$here"/*.mjs "$work"; [ "$front" = next ] || cp "$here"/*.ts "$work"; cd "$work"
# 0.6.0 exports no error classes on these entry points.
if [ "$source" = published ] && [ "$front" != next ]; then sed -i '/allowedPolicies/d; /MainError/d; s/AuthboundClientError, //' server-express.ts server-hono.ts; fi
if [ "$source" = published ] && [ "$front" = next ]; then sed -i '/allowedPolicies/d' "app/api/authbound/[...authbound]/route.ts"; fi
node - "$source" "$front" "$here/tarballs" <<'NODE'
const { readdirSync, writeFileSync } = require("node:fs");
const [, , source, front, dir] = process.argv;
const v = (n) => source === "fixed" ? `file:${dir}/${readdirSync(dir).find((f) => f.startsWith(`authbound-${n}-`))}` : "0.6.0";
const deps = { react: { "@authbound/react": v("react"), "@authbound/server": v("server"), react: "^19", "react-dom": "^19", "@vitejs/plugin-react": "latest" },
  vue: { "@authbound/vue": v("vue"), "@authbound/server": v("server"), vue: "^3.5.34", "@vitejs/plugin-vue": "latest" },
  next: { "@authbound/nextjs": v("nextjs"), next: "^16", react: "^19", "react-dom": "^19", typescript: "^5", "@types/react": "^19", "@types/node": "^24" } }[front];
if (front !== "next") Object.assign(deps, { vite: "latest", express: "^5", "cookie-parser": "^1.4.7", hono: "^4.12", "@hono/node-server": "^1", tsx: "^4" });
deps["playwright-core"] = "^1.57";
const overrides = source === "fixed" ? Object.fromEntries(["core", "server", "react", "vue"].filter((n) => !deps[`@authbound/${n}`]).map((n) => [`@authbound/${n}`, v(n)])) : {};
writeFileSync("package.json", JSON.stringify({ name: "fresh", private: true, type: "module", dependencies: deps, overrides }, null, 2));
NODE
npm install --no-audit --no-fund 2>&1 | tail -5; npm ls --depth=0 | grep authbound
pk=pk_test_$(printf 'p%.0s' $(seq 32)); api=http://localhost:4610
export AUTHBOUND_API_URL=$api AUTHBOUND_SECRET_KEY=sk_test_$(printf 's%.0s' $(seq 32)) AUTHBOUND_SESSION_SECRET=fake-session-secret-for-this-proof-0123456789
export AUTHBOUND_PUBLISHABLE_KEY=$pk VITE_AUTHBOUND_PK=$pk VITE_AUTHBOUND_API_URL=$api NEXT_PUBLIC_AUTHBOUND_PK=$pk NEXT_PUBLIC_AUTHBOUND_API_URL=$api AUTHBOUND_WEBHOOK_SECRET=whsec_fake_0123456789abcdef
MOCK_STREAM=$stream node mock-api.mjs >mock.log 2>&1 &
if [ "$front" = next ]; then
  npx next build 2>&1 | tail -15
  npx next start -p 3000 >server.log 2>&1 &
  openssl req -x509 -newkey rsa:2048 -nodes -keyout key.pem -out cert.pem -days 1 -subj /CN=localhost 2>/dev/null
  node tls-proxy.mjs & url=https://localhost:5443/
else
  npx tsx "server-${app#*-}.ts" >server.log 2>&1 &
  npx vite >vite.log 2>&1 & url=http://localhost:5173/
fi
for _ in $(seq 60); do curl -ksf -o /dev/null "$url" && curl -s -o /dev/null http://localhost:3000/api/authbound/status && break; sleep 1; done
if [ "$stream" = phone ]; then node screens.mjs "$url" "$RUNNER_TEMP/shots/$source" "$source"; exit; fi
if [ "$source" = fixed ]; then
  refused=$(curl -sk -o refused.json -w '%{http_code}' -H 'content-type: application/json' -d '{"policyId":"pol_other_v1"}' "${url}api/authbound/verification"); echo "RESULT other policy: $refused $(cat refused.json)"
  [ "$refused" = 403 ] && grep -q POLICY_NOT_ALLOWED refused.json || { echo "::error::another policy was accepted"; exit 1; }
fi
if [ "$stream" = other-policy ]; then node browser.mjs "$url" 15000 && { echo "::error::session for another policy"; exit 1; } || exit 0; fi
code=0; node browser.mjs "$url" 45000 $([ "$front" = vue ] && echo auto) || code=$?
echo "--- server"; tail -20 server.log; echo "--- mock"; sort mock.log | uniq -c | head -20
if [ "$source" = fixed ]; then exit $code; fi
[ $code -ne 0 ] && echo "EXPECTED: the published 0.6.0 fails here" || { echo "::error::0.6.0 passes here"; exit 1; }
