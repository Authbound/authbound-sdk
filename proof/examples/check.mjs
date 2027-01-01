// Drives the examples in real Chrome against the strict stand-in API. Exits 1 when a check fails.
import { chromium } from "playwright-core";
import jsqr from "jsqr";
import { PNG } from "pngjs";
const shots = process.argv[2];
let failed = 0;
const check = (name, ok, detail = "") => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"} ${name} ${detail}`); };
const attempt = async (name, run) => { try { await run(); } catch (error) { check(name, false, String(error).split("\n")[0]); } };
const browser = await chromium.launch({ channel: "chrome" });
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
const visible = (selector, timeout = 15_000) => page.locator(selector).waitFor({ state: "visible", timeout }).then(() => true, () => false);

await attempt("basic issuer", async () => {
  await page.goto("http://localhost:4701/");
  check("basic issuer shows no wallet link before there is an offer", !(await page.isVisible("#wallet-link")));
  await page.click("#create");
  await page.waitForFunction(() => !document.querySelector("#create").disabled, null, { timeout: 15_000 });
  const output = await page.textContent("#output");
  check("basic issuer creates its definition and an offer", output.startsWith("openid-credential-offer://") && (await page.isVisible("#wallet-link")), output.slice(0, 160).replace(/\s+/g, " "));
});
await attempt("pension issuer", async () => {
  await page.goto("http://localhost:4702/");
  const slugs = await page.$$eval("#credential-slug option", (all) => all.map((o) => o.value).filter(Boolean));
  for (const slug of slugs) {
    await page.selectOption("#credential-slug", slug);
    await page.click("#issue-button");
    await page.waitForFunction(() => !document.querySelector("#issue-qr-stage").hidden || !document.querySelector("#issue-error").hidden, null, { timeout: 15_000 });
    check(`pension issuer offers ${slug}`, await page.isVisible("#issue-qr-stage"), (await page.textContent("#issue-error")).slice(0, 160));
  }
  await page.click('[data-tab="verify"]');
  await page.click("#verify-button");
  check("pension verifying shows that it waits", await visible("#verify-badge"), (await page.textContent("#verify-error")).slice(0, 160));
  check("pension verifying shows the result", await visible("#verify-success"));
  check("the waiting note is gone with the result", !(await page.isVisible("#verify-badge")));
  await page.screenshot({ path: `${shots}/pension-verified.png` });
});
await attempt("pension without the setting", async () => {
  await page.goto("http://localhost:4703/");
  await page.click('[data-tab="verify"]');
  await page.click("#verify-button");
  await visible("#verify-error");
  const text = await page.textContent("#verify-error");
  check("pension without a policy names the setting", text.includes("AUTHBOUND_PENSION_POLICY_ID"), text.slice(0, 160));
});
await attempt("AltID", async () => {
  await page.goto("http://localhost:3120/");
  const answer = page.waitForResponse((r) => r.url().endsWith("/api/age-check") && r.request().method() === "POST");
  await page.click("button");
  const { walletUrl } = await (await answer).json();
  const image = page.getByAltText("AltID QR code");
  await image.waitFor();
  const png = PNG.sync.read(await image.screenshot({ path: `${shots}/altid-code.png` }));
  await page.screenshot({ path: `${shots}/altid-page.png` });
  check("AltID code is readable from a screenshot", jsqr(new Uint8ClampedArray(png.data), png.width, png.height)?.data === walletUrl, `${png.width}px, link of ${walletUrl.length} characters`);
  const text = await page.locator("output").textContent({ timeout: 20_000 });
  check("AltID shows the under-18 outcome", text.includes("did not confirm that you are 18 or older"), text);
});
await browser.close();
console.log(`RESULT ${failed} failure(s)`);
process.exit(failed ? 1 : 0);
