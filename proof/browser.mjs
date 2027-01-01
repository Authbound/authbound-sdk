// browser.mjs <url> <label> <verified|refused> [auto] [raw-marker]
// Opens the page in Chrome, records every response body, every console line, the page text,
// the HTML, storage and cookies, and looks for the marker the stand-in API adds.
// verified: the page must show success and the session cookie must exist. refused: neither.
// raw-marker: the API answers the browser reads directly must hold the marker (the detector works).
import { chromium } from "playwright-core";
const [url, label, expect, ...flags] = process.argv.slice(2);
const MARK = /qamark7f3c91/i;
const page0 = new URL(url);
const browser = await chromium.launch({ channel: "chrome" });
const context = await browser.newContext({ ignoreHTTPSErrors: true });
const seen = []; const bodies = []; const consoleLines = []; const streamed = [];
// DevTools cannot read a streamed body, so a copy of every API answer read through fetch is
// passed to this script as it arrives. The copy lives only in this script, not in the page.
await context.exposeBinding("__proofRecord", (_, url, chunk) => { streamed.push({ url, chunk }); });
await context.addInitScript(() => {
  const original = window.fetch;
  window.fetch = async (...args) => {
    const response = await original(...args);
    if (new URL(response.url, location.href).port === "4610" && response.body) {
      const reader = response.clone().body.getReader(); const decoder = new TextDecoder();
      (async () => { try { for (;;) { const { done, value } = await reader.read(); if (done) break; window.__proofRecord(response.url, decoder.decode(value, { stream: true })); } } catch {} })();
    }
    return response;
  };
});
const page = await context.newPage();
page.on("console", (m) => { consoleLines.push(m.text()); console.log(`[console.${m.type()}]`, m.text().slice(0, 400)); });
page.on("pageerror", (e) => { consoleLines.push(String(e)); console.log("[pageerror]", String(e).slice(0, 300)); });
page.on("response", (r) => {
  const u = new URL(r.url());
  const side = u.origin === page0.origin ? "app" : u.port === "4610" ? "api" : "other";
  if (side === "other" || /\.(js|css|svg|png|ico|woff2?)$|\/_next\/static|\/_nuxt\/|\/@vite|\/node_modules\/|\/src\//.test(u.pathname)) return;
  const entry = { side, method: r.request().method(), path: u.pathname, status: r.status(), type: r.headers()["content-type"] ?? "" };
  seen.push(entry);
  bodies.push(Promise.race([r.text(), new Promise((_, no) => setTimeout(() => no(new Error("timeout")), 8000))])
    .then((text) => { entry.body = text; }, (e) => { entry.body = null; entry.bodyError = String(e).slice(0, 80); }));
});
const t = Date.now();
await page.goto(url);
if (!flags.includes("auto")) {
  const start = page.getByRole("button", { name: "Start Verification" });
  await start.waitFor({ timeout: 30_000 }); await start.click();
}
let shown = false;
try { await page.getByText("You are verified").waitFor({ timeout: expect === "verified" ? 45_000 : 15_000 }); shown = true; } catch {}
if (expect === "refused") await page.waitForTimeout(1500);
await Promise.all(bodies);
const text = await page.evaluate(() => document.body.innerText);
const html = await page.content();
const storage = await page.evaluate(() => JSON.stringify({ local: { ...localStorage }, session: { ...sessionStorage }, cookie: document.cookie }));
const cookies = await context.cookies();
const session = cookies.some((c) => c.name === "__authbound");
let fails = 0;
const check = (name, ok, detail = "") => { if (!ok) fails++; console.log(`${ok ? "PASS" : "FAIL"} [${label}] ${name}${detail ? ` (${detail})` : ""}`); };
console.log(`--- [${label}] responses`);
for (const e of seen) console.log(`${e.side} ${e.method} ${e.path} ${e.status} ${e.type.split(";")[0]} ${e.body == null ? `body unavailable: ${e.bodyError}` : `${e.body.length} bytes${MARK.test(e.body) ? " MARKED" : ""}: ${e.body.replace(/\s+/g, " ").slice(0, 260)}`}`);
console.log(`--- [${label}] page text: ${text.replace(/\s+/g, " ").slice(0, 300)}`);
console.log(`--- [${label}] cookies: ${cookies.map((c) => c.name).join(", ") || "none"}`);
const app = seen.filter((e) => e.side === "app");
const api = seen.filter((e) => e.side === "api");
check("the page read answers from its own server", app.length > 0, app.map((e) => `${e.method} ${e.path} ${e.status}`).join(", "));
check("no marker in any answer from the app's own server", !app.some((e) => e.body && MARK.test(e.body)));
check("every app answer body was read", app.every((e) => e.body != null));
check("no marker in console output or callbacks", !consoleLines.some((l) => MARK.test(l)));
check("no marker in the page text or HTML", !MARK.test(text) && !MARK.test(html));
check("no marker in storage or cookies", !MARK.test(storage) && !cookies.some((c) => MARK.test(c.value)));
console.log(`INFO [${label}] direct API requests from the browser: ${[...new Set(api.map((e) => `${e.method} ${e.path.replace(/vrf_mock\d+/, ":id")}`))].join(", ") || "none"}`);
if (flags.includes("raw-marker")) {
  const marked = api.filter((e) => e.body && MARK.test(e.body)).length;
  const streamMarked = streamed.filter((e) => e.url.includes("/events/sse") && MARK.test(e.chunk)).length;
  console.log(`INFO [${label}] stream data the browser received: ${streamed.filter((e) => e.url.includes("/events/sse")).map((e) => e.chunk.replace(/\s+/g, " ").slice(0, 200)).join(" | ") || "none"}`);
  check("detector self-test: the raw API answers the browser read hold the marker", marked + streamMarked > 0, `${marked} answers, ${streamMarked} stream chunks`);
}
if (expect === "verified") {
  check("the page shows success", shown);
  check("the session cookie is set", session);
} else {
  check("the page does not show success", !shown);
  check("no session cookie", !session);
}
console.log(`RESULT [${label}] expect=${expect} shown=${shown} session=${session} after=${((Date.now() - t) / 1000).toFixed(1)}s failures=${fails}`);
await browser.close();
process.exit(fails ? 1 : 0);
