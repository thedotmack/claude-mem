// Optional browser coverage for the synthetic HTML built by test_decisions.
// Uses an existing Playwright and Chromium. No automatic downloads or servers.
const assert = require("node:assert/strict");
const { pathToFileURL } = require("node:url");
const { chromium } = require(process.env.CMEM_TEST_PLAYWRIGHT);

async function verify(browser, width) {
  const page = await browser.newPage({ viewport: { width, height: 900 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.name));
  await page.route("**/*", (route) => {
    if (route.request().url() === pathToFileURL(process.argv[2]).href)
      return route.continue();
    errors.push("Unexpected request");
    return route.abort();
  });
  page.setDefaultTimeout(4000);
  await page.goto(pathToFileURL(process.argv[2]).href);
  const tab = (name) => page.click('nav [data-tab="' + name + '"]');
  async function fits() {
    assert.ok(
      await page.evaluate(() => document.body.scrollWidth <= innerWidth),
    );
  }
  await fits();
  await tab("Decisions");
  await page.selectOption("#decisionMode", "why");
  await page.fill("#decisionSearch", "pagination duplicate");
  const result = page.locator("#decisionResults [data-decision]");
  assert.equal(await result.count(), 1);
  await result.click();
  const detail = page.locator("#decisionDetail");
  assert.match(await detail.innerText(), /duplicate entries/);
  await fits();
  await detail.locator("[data-cite]").first().click();
  assert.match(
    await page.locator("#receiptName").innerText(),
    /Observation #1/,
  );
  assert.match(await page.locator("#receipt").innerText(), /subtitle/);
  await page.keyboard.press("Escape");
  await detail.locator("[data-start]").click();
  assert.equal(await page.locator(".resumeBox:checked").count(), 1);
  assert.match(await page.inputValue("#resumeOutput"), /duplicate entries/);
  await fits();
  await page.fill("#resumeQuery", "unmatched_zzz");
  assert.equal(await page.inputValue("#resumeOutput"), "");
  await tab("Decisions");
  await detail.locator('[data-state="hide"]').click();
  await tab("Resume");
  assert.equal(
    await page
      .locator(".resumeChoice")
      .filter({ hasText: "duplicate entries" })
      .count(),
    0,
  );
  await tab("Overview");
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.click("#export"),
  ]);
  const text = require("node:fs").readFileSync(await download.path(), "utf8");
  assert.ok(text.includes("hide"));
  assert.ok(
    !text.includes("pagination") && !text.includes("duplicate entries"),
  );
  assert.deepEqual(errors, []);
  await page.close();
}
async function main() {
  const browser = await chromium.launch({
    executablePath: process.env.CMEM_TEST_CHROME || undefined,
  });
  try {
    for (const width of [390, 1280]) await verify(browser, width);
  } finally {
    await browser.close();
  }
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
