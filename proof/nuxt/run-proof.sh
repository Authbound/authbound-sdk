#!/usr/bin/env bash
# Fresh-install proof for @authbound/nuxt against a local mock API. Fake keys only.
#
# Usage: run-proof.sh <project-dir> <mode>
#   dev            nuxt dev, the keys in the environment at start
#   prod           nuxt build and node .output/server/index.mjs, the keys in both
#   prod-runtime   nuxt build WITHOUT the keys, node .output with the keys set only
#                  at run time (AUTHBOUND_* fallbacks and NUXT_PUBLIC_AUTHBOUND_*)
# Prints one PASS/FAIL line per check and exits non-zero on any FAIL.
set -u
project=$(cd "$1" && pwd); mode=$2
here=$(cd "$(dirname "$0")" && pwd)
app_port=${APP_PORT:-3470}; mock_port=${MOCK_PORT:-4610}
origin="http://localhost:$app_port"
work=$(mktemp -d "$here/run.XXXXXX"); jar="$work/jar"
fails=0

export_keys() {
  export AUTHBOUND_API_URL="http://127.0.0.1:$mock_port"
  export NUXT_PUBLIC_AUTHBOUND_PK="pk_test_$(printf 'p%.0s' $(seq 32))"
  export AUTHBOUND_SECRET_KEY="sk_test_$(printf 's%.0s' $(seq 32))"
  export AUTHBOUND_SESSION_SECRET="fake-session-secret-for-local-proof-only-0123456789"
}
runtime_keys() {
  export NUXT_PUBLIC_AUTHBOUND_API_URL="http://127.0.0.1:$mock_port"
  export NUXT_PUBLIC_AUTHBOUND_PUBLISHABLE_KEY="pk_test_$(printf 'p%.0s' $(seq 32))"
  export AUTHBOUND_SECRET_KEY="sk_test_$(printf 's%.0s' $(seq 32))"
  export AUTHBOUND_SESSION_SECRET="fake-session-secret-for-local-proof-only-0123456789"
}

check() { # name, expected, actual
  if [ "$2" = "$3" ]; then echo "PASS $1 ($3)"; else echo "FAIL $1: expected $2, got $3"; fails=$((fails+1)); fi
}

MOCK_PORT=$mock_port node "$here/mock-api.mjs" >"$work/mock.log" 2>&1 &
mock_pid=$!
app_pid=""
cleanup() { [ -n "$app_pid" ] && kill -- "-$app_pid" 2>/dev/null; kill "$mock_pid" 2>/dev/null; wait 2>/dev/null; }
trap cleanup EXIT

cd "$project"
case "$mode" in
  dev)
    export_keys
    PORT=$app_port NUXT_TELEMETRY_DISABLED=1 setsid npx nuxt dev --port "$app_port" --host localhost >"$work/app.log" 2>&1 &
    app_pid=$! ;;
  prod)
    export_keys
    NUXT_TELEMETRY_DISABLED=1 npx nuxt build >"$work/build.log" 2>&1 || { echo "FAIL build"; tail -n 30 "$work/build.log"; exit 1; }
    PORT=$app_port setsid node .output/server/index.mjs >"$work/app.log" 2>&1 &
    app_pid=$! ;;
  prod-runtime)
    env -u AUTHBOUND_API_URL -u NUXT_PUBLIC_AUTHBOUND_PK -u AUTHBOUND_SECRET_KEY -u AUTHBOUND_SESSION_SECRET \
      NUXT_TELEMETRY_DISABLED=1 npx nuxt build >"$work/build.log" 2>&1 || { echo "FAIL build"; tail -n 30 "$work/build.log"; exit 1; }
    runtime_keys
    PORT=$app_port setsid node .output/server/index.mjs >"$work/app.log" 2>&1 &
    app_pid=$! ;;
  *) echo "unknown mode $mode"; exit 64 ;;
esac

for i in $(seq 1 180); do
  code=$(curl -s -o /dev/null -w '%{http_code}' "$origin/verify") && [ "$code" = 200 ] && break
  sleep 2
done
check "verify page renders" 200 "$(curl -s -o /dev/null -w '%{http_code}' "$origin/verify")"

# 1. A protected page redirects to the verify page.
check "GET / redirects" "302 $origin/verify?returnTo=%2F" \
  "$(curl -s -o /dev/null -w '%{http_code} %{redirect_url}' "$origin/")"
check "GET /api/authboundX stays protected" 302 \
  "$(curl -s -o /dev/null -w '%{http_code}' "$origin/api/authboundX")"
check "an app route under the prefix stays protected" 302 \
  "$(curl -s -o /dev/null -w '%{http_code}' "$origin/api/authbound/admin")"
check "GET on a POST route of the module stays protected" 302 \
  "$(curl -s -o /dev/null -w '%{http_code}' "$origin/api/authbound/session")"

# 2. The verification route reaches the mock and answers.
create() {
  curl -s -c "$jar" -b "$jar" -o "$work/create.json" -w '%{http_code}' \
    -H "content-type: application/json" -H "origin: $origin" -H "sec-fetch-site: same-origin" \
    -d '{}' "$origin/api/authbound/verification"
}
check "POST /api/authbound/verification" 200 "$(create)"
vid=$(node -e 'const b=require(process.argv[1]);process.stdout.write(b.verificationId??"")' "$work/create.json")
ctok=$(node -e 'const b=require(process.argv[1]);process.stdout.write(b.clientToken??"")' "$work/create.json")
check "verification id from the mock" 1 "$(echo "$vid" | grep -c '^vrf_mock')"
grep -q "POST /v1/verifications" "$work/mock.log"; check "mock saw POST /v1/verifications" 0 $?

# 3. A cross-origin session request is refused.
check "cross-origin session refused" 403 "$(curl -s -o "$work/cross.json" -w '%{http_code}' -b "$jar" \
  -H "content-type: application/json" -H "origin: http://evil.example" -H "sec-fetch-site: cross-site" \
  -d "{\"verificationId\":\"$vid\",\"clientToken\":\"$ctok\"}" "$origin/api/authbound/session")"
grep -q CROSS_ORIGIN_FORBIDDEN "$work/cross.json"; check "cross-origin code CROSS_ORIGIN_FORBIDDEN" 0 $?

# 4. The session route accepts a same-origin request after a verified status.
check "mock status is verified" verified "$(curl -s -H "authorization: Bearer $ctok" \
  "http://127.0.0.1:$mock_port/v1/verifications/$vid/status" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>process.stdout.write(JSON.parse(s).status))')"
check "same-origin session accepted" 200 "$(curl -s -c "$jar" -b "$jar" -o "$work/session.json" -w '%{http_code}' \
  -H "content-type: application/json" -H "origin: $origin" -H "sec-fetch-site: same-origin" \
  -d "{\"verificationId\":\"$vid\",\"clientToken\":\"$ctok\"}" "$origin/api/authbound/session")"
grep -q "__authbound	" "$jar"; check "session cookie set" 0 $?

# 5. The protected page then opens with the cookie.
check "GET / with the session cookie" 200 "$(curl -s -b "$jar" -o "$work/home.html" -w '%{http_code}' "$origin/")"
grep -q "Protected page" "$work/home.html"; check "protected page content" 0 $?

# 6. Nuxt's /_nuxt/ assets load without a session.
curl -s "$origin/verify" >"$work/verify.html"
assets=$(grep -oE '"/_nuxt/[^"]+"' "$work/verify.html" | tr -d '"' | sort -u)
[ "$mode" = dev ] && assets="$assets /_nuxt/@vite/client /_nuxt/pages/verify.vue"
n=0
for a in $assets; do
  n=$((n+1)); check "asset $a" 200 "$(curl -s -o /dev/null -w '%{http_code}' "$origin$a")"
done
check "assets found in the page" 1 "$([ $n -gt 0 ] && echo 1 || echo 0)"

# 7. The browser gets the publishable key and the API URL.
grep -q "pk_test_pppp" "$work/verify.html"; check "publishable key in the page config" 0 $?
grep -q "127.0.0.1:$mock_port" "$work/verify.html"; check "API URL in the page config" 0 $?

echo "--- server log (Authbound lines)"; grep -i "authbound" "$work/app.log" | sort | uniq -c | head -n 20
echo "--- logs in $work"
echo "RESULT $mode: $fails failure(s)"
exit $((fails > 0))
