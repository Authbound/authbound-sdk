// Opens the page in Chrome, waits for the protected content, and checks the session.
import { chromium } from "playwright-core";
const [url, waitMs] = [process.argv[2], Number(process.argv[3])];
const browser = await chromium.launch({ channel: "chrome" });
const page = await (await browser.newContext({ ignoreHTTPSErrors: true })).newPage();
page.on("console", (m) => m.type() === "error" && console.log("[console]", m.text().slice(0, 300)));
page.on("response", (r) => r.url().includes("/api/authbound") && console.log("[api]", r.request().method(), new URL(r.url()).pathname, r.status()));
const t = Date.now();
let verified = true;
await page.goto(url);
// React and Next.js wait for a click; the Vue wall starts by itself.
const start = page.getByRole("button", { name: "Start Verification" });
if (!process.argv[4]) { await start.waitFor({ timeout: 20_000 }); await start.click(); }
try { await page.getByText(process.env.TEXT ?? "You are verified").waitFor({ timeout: waitMs }); } catch { verified = false; }
const status = await page.evaluate(async () => (await (await fetch("/api/authbound/status")).json()).isVerified);
console.log(`RESULT shown=${verified} session=${status} after=${((Date.now() - t) / 1000).toFixed(1)}s`);
await browser.close();
process.exit(verified && status ? 0 : 1);
