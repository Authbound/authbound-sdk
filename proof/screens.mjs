// Screenshots of the verification page on a phone and on a desktop, and whether the wallet button shows.
import { chromium, devices } from "playwright-core";
const [url, dir, source] = process.argv.slice(2);
const browser = await chromium.launch({ channel: "chrome" });
let bad = 0;
for (const [name, options, want] of [["phone", devices["iPhone 15"], source === "fixed"], ["desktop", { viewport: { width: 1280, height: 900 } }, false]]) {
  const page = await (await browser.newContext(options)).newPage();
  await page.goto(url);
  await page.locator(".ab-wall__qr svg, .ab-wall__qr canvas, .ab-wall__qr img").first().waitFor({ timeout: 20_000 });
  await page.waitForTimeout(1000);
  const shown = await page.locator("[data-authbound-deep-link]").count() > 0;
  await page.screenshot({ path: `${dir}/vue-${name}-${source}.png` });
  console.log(`RESULT ${source} ${name}: wallet button ${shown ? "shown" : "not shown"}`);
  if (shown !== want) bad = 1;
}
await browser.close();
process.exit(bad);
