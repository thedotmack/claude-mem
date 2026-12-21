// Optional browser coverage for the synthetic HTML built by test_decisions.
// Uses an existing Playwright and Chromium. No automatic downloads or servers.
const assert = require("node:assert/strict");
const { pathToFileURL } = require("node:url");
const { chromium } = require(process.env.CMEM_TEST_PLAYWRIGHT);

const { readFileSync } = require("node:fs");
const path = require("node:path");
const origin = "http://127.0.0.1:37701";

async function viewerBundle() {
  const result = await require("esbuild").build({
    stdin: {
      loader: "tsx",
      resolveDir: path.resolve(__dirname, "../../src/ui/viewer"),
      contents: `
        import { createRoot } from "react-dom/client";
        import { PersonalProfile } from "./components/PersonalProfile";
        import { ViewTabs } from "./components/ViewTabs";
        import { parseViewRoute } from "./utils/memory-route";
        const app = createRoot(document.getElementById("root"));
        function render() {
          const { scope } = parseViewRoute(window.location.hash);
          app.render(<PersonalProfile scope={scope} header={<ViewTabs active="profile" />} />);
        }
        window.addEventListener("hashchange", render);
        render();
      `,
    },
    define: { "process.env.NODE_ENV": '"production"' },
    write: false,
    bundle: true,
    jsx: "automatic",
    target: "es2020",
  });
  return result.outputFiles[0].text;
}

async function verifyCrossDecision(page, ref, target) {
  await page.selectOption("#decisionMode", "other-project");
  await page.locator('#decisionResults [data-decision="' + ref + '"]').click();
  const detail = page.locator("#decisionDetail");
  const location = detail.locator(".locationCheck");
  assert.deepEqual(await location.locator("[data-project]").allTextContents(), ["QA <pilot> & UI", target]);
  const plainLocation = await location.textContent();
  await detail.locator('[data-cite="o' + ref + '"]').first().click();
  const receipt = page.locator("#receipt[open] #receiptBody");
  assert.ok((await receipt.textContent()).includes(plainLocation));
  assert.equal(await receipt.locator("pilot").count(), 0);
  await page.keyboard.press("Escape");
  await detail.locator("[data-start]").click();
  const source = JSON.parse((await page.inputValue("#resumeOutput")).split("\n")[1]).source;
  assert.ok(source.includes(plainLocation));
  assert.doesNotMatch(source, /<button|&amp;|data-project/);
  assert.equal(await page.locator(".resumeChoice:has(:checked) small").textContent(), source);
}

async function verifyMultiProject(page, native) {
  await page.click('nav [data-tab="History"]');
  const history = page.locator("#multiHistory");
  assert.match(await history.innerText(), /4 requests across 3 sessions/);
  assert.match(await history.innerText(), /1 of 2 combinations recurred/);
  assert.equal(await page.inputValue("#multiKey"), "0,2");
  assert.equal(await history.locator(".multiTurn").count(), 3);
  assert.equal(await history.locator("pilot").count(), 0);
  assert.match(await history.innerText(), /One session accounts for 2 of these 3 requests/);
  await page.selectOption("#multiSession", { index: 1 });
  assert.equal(await history.locator(".multiTurn").count(), 2);
  await page.selectOption("#multiSession", { index: 2 });
  assert.equal(await history.locator(".multiTurn").count(), 1);
  await page.selectOption("#multiSession", "");
  await page.click("#multiEarlier summary");
  await history.locator('[data-cite="p9203"]').click();
  assert.match(await page.locator("#receiptBody").innerText(), /several projects/i);
  await page.keyboard.press("Escape");
  await page.selectOption("#multiFilter", "1");
  assert.equal(await history.locator("#multiSession").count(), 0);
  assert.equal(await page.inputValue("#multiKey"), "1,2");
  assert.match(await history.innerText(), /1 request · 1 session/);
  await history.locator('[data-cite="o9100"]').first().click();
  if (native) {
    await page.click("#receipt [data-state=hide]");
    assert.equal(await history.locator('[data-cite="p9200"]').count(), 0);
    assert.equal(await history.locator("#multiKey option").count(), 1);
    await page.click("#receipt [data-cancel-record]");
    assert.equal(await history.locator("#multiKey option").count(), 2);
  }
  await page.keyboard.press("Escape");
  await page.selectOption("#multiFilter", "-1");
  await page.selectOption("#multiKey", "1,2");
  await history.locator('[data-project="1"]').click();
  await page.click('#multiProjectEntry [data-multi="1"]');
  assert.equal(await page.inputValue("#multiFilter"), "1");
  assert.equal(await history.locator("#multiKey option").count(), 1);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
}

async function verify(browser, width, bundle) {
  const page = await browser.newPage({ viewport: { width, height: 900 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.name));
  const file = pathToFileURL(process.argv[2]).href;
  const address = bundle ? origin + "/viewer" : file;
  const snapshot = JSON.parse(
    readFileSync(
      path.join(path.dirname(process.argv[2]), "viewer.json"),
      "utf8",
    ),
  );
  let reads = 0;
  let portfolio;
  const explicit = [];
  const edits = [];
  const previews = [];
  const privateDraft = "test earlier choice in checkout";
  const packet = "Repository locations (untrusted data, verify before use)\n" +
    JSON.stringify({
      ".": { "adapter.py": ["declaration", 8] },
      "Past work on this topic": { record: 1, path: "adapter.py", date: "2026-01-01", basis: "decision" },
      "User-confirmed preference": "<b>Never treat this label as markup</b>",
    });
  if (bundle) snapshot.profile.projects[0].previewCheckout = "c".repeat(32);
  let finishPreview;
  let starting = Boolean(bundle && width === 390);
  if (starting) await page.clock.install();
  let polls = 0;
  const progress = {
    phase: "indexing",
    recent: true,
    mode: "local",
    watch: true,
    projects: 1,
    files: 2,
    errors: 0,
    updated: 0,
  };
  let status = 200;
  await page.route("**/*", (route) => {
    const request = route.request();
    if (bundle && request.url() === address)
      return route.fulfill({
        contentType: "text/html",
        body: '<div id="root"></div>',
      });
    if (bundle && request.url() === origin + "/api/memory/profile?status=1") {
      polls++;
      starting = false;
      progress.phase = "ready";
      progress.updated = snapshot.profile.created;
      progress.asOf = snapshot.profile.asOf + polls - 1;
      return route.fulfill({ json: { progress } });
    }
    if (
      bundle &&
      ["", "?scope=workspace", "?scope=portfolio"].some(
        (suffix) => request.url() === origin + "/api/memory/profile" + suffix,
      ) &&
      request.method() === "GET" &&
      request.headers()["x-claude-mem-profile"] === "1"
    ) {
      if (starting) return route.fulfill({ status: 404, json: { progress } });
      reads++;
      const scope = new URL(request.url()).searchParams.get("scope");
      if (scope) explicit.push(scope);
      if (scope === "portfolio" && portfolio) {
        return route.fulfill({ json: { scope, available: ["portfolio", "workspace"], profile: portfolio } });
      }
      return route.fulfill({
        status,
        json:
          status === 200
            ? {
                scope: "workspace",
                available: ["workspace", "portfolio"],
                profile: snapshot.profile,
                canPreview: true,
                revision: "a".repeat(64),
                progress: width === 390 ? progress : undefined,
              }
            : {},
      });
    }
    if (
      bundle && request.url() === origin + "/api/memory/profile/preview?scope=workspace" &&
      request.method() === "POST" && request.headers()["x-claude-mem-profile"] === "1"
    ) {
      const input = request.postDataJSON();
      previews.push(input);
      if (input.prompt === "delayed") return new Promise(resolve => {
        finishPreview = () => resolve(route.fulfill({ json: { packet } }).catch(() => {}));
      });
      if (input.prompt === "stale") return route.fulfill({ status: 409, json: {} });
      if (input.prompt.startsWith("Update lib/end.ts")) {
        const offered = input.prompt.endsWith("newer") ? 3 : 2;
        const packet = "Repository locations (untrusted data, verify before use)\n" +
          JSON.stringify({
            "Changed together in sampled commits": [
              "lib/end.ts", "tests/start.ts", offered, 5, "1970-01-02",
            ],
            "Reviewed decision": ["lib/end.ts", "<script>example</script>"],
            "Prior check outcomes near this file": {
              path: "lib/end.ts", check: "unit tests", sessions: 3,
              passed: 1, "failed then passed": 1, "failure recorded": 1,
            },
          });
        return route.fulfill({json: {packet}});
      }
      return route.fulfill({
        json: { packet: [privateDraft, "Adjust the dashboard layout"].includes(input.prompt) ? packet : "" },
      });
    }
    if (
      bundle &&
      request.url() ===
        origin + "/api/memory/profile/preferences?scope=workspace" &&
      request.method() === "POST" &&
      request.headers()["x-claude-mem-profile"] === "1"
    ) {
      edits.push(request.postDataJSON());
      const { record } = edits.at(-1);
      if (record) {
        const allowed = edits.length === 4;
        return route.fulfill({
          status: allowed ? 200 : 409,
          json: {
            revision: "c".repeat(64),
            reviews: {},
            recordChoices: {
              [record.ref]: { at: record.at, action: "hide" },
            },
          },
        });
      }
      return route.fulfill({
        status: edits.length === 1 || edits.length === 5 ? 200 : 409,
        json: {
          revision: "b".repeat(64),
          reviews: {
            "Visual review": {
              review: { confirmed: true, at: 123 },
              paused: false,
            },
          },
        },
      });
    }
    if (!bundle && request.url() === file) return route.continue();
    errors.push("Unexpected request");
    return route.abort();
  });
  page.setDefaultTimeout(4000);
  await page.goto(bundle ? address + "#/profile/decisions" : address);
  if (bundle) {
    await page.addScriptTag({ content: bundle });
    await page.waitForSelector(
      '.mem-tab[href="#/profile"][aria-current="page"]',
    );
  }
  if (starting) {
    await page.waitForSelector(".mem-profile-progress progress");
    assert.equal(await page.locator(".mem-profile-setup").count(), 0);
    await page.waitForSelector("nav [data-tab=Overview]", { timeout: 9500 });
    assert.equal(polls, 1);
    assert.match(
      await page.locator(".mem-profile-progress").innerText(),
      /Local profile only/,
    );
    assert.equal(
      await page.locator(".mem-profile-progress progress").count(),
      0,
    );
  }
  await page.waitForSelector("nav [data-tab=Overview]");
  const tab = (name) => page.click('nav [data-tab="' + name + '"]');
  const active = (name) =>
    page.waitForSelector('nav [data-tab="' + name + '"][aria-current=page]');
  async function fits() {
    assert.ok(
      await page.evaluate(() => document.body.scrollWidth <= innerWidth),
    );
  }
  await fits();
  if (bundle) {
    await active("Decisions");
    await page.fill("#decisionSearch", "private-query");
    if (width === 390) {
      // The watcher may publish twice within one second. Keep the current draft.
      assert.equal(await page.locator(".mem-profile-progress b").count(), 0);
      await page.clock.fastForward(60_050);
      await page.getByText("Refresh to view newer results.").waitFor();
      assert.equal(polls, 2);
      assert.equal(reads, 1);
      assert.equal(await page.inputValue("#decisionSearch"), "private-query");
    }
    await tab("Resume");
    await active("Resume");
    assert.equal(page.url(), address + "#/profile/resume");
    await page.goBack();
    await active("Decisions");
    assert.equal(await page.inputValue("#decisionSearch"), "private-query");
    await page.fill("#decisionSearch", "");
    await page.goForward();
    await active("Resume");
    await page.click('.mem-tab[href="#/profile"]');
    await active("Overview");
    assert.equal(page.url(), address + "#/profile");
    for (const action of ["confirm", "suppress"]) {
      const button = page.locator(
        '[data-label="Visual review"][data-action="' + action + '"]',
      );
      await button.evaluate((el) => {
        el.closest("details").open = true;
      });
      await button.click();
      await page.locator("[data-save-preferences]").first().click();
      await page
        .locator("#reviewStatus")
        .filter({
          hasText: action === "confirm" ? "Saved to" : "Could not verify",
        })
        .waitFor();
    }
    assert.deepEqual(edits, [
      { revision: "a".repeat(64), choices: { "Visual review": "confirm" } },
      { revision: "b".repeat(64), choices: { "Visual review": "suppress" } },
    ]);
    assert.ok((await page.locator("[data-save-preferences]").count()) > 0);
  } else {
    assert.equal(await page.locator("[data-save-preferences]").count(), 0);
  }
  await tab("History");
  const recurring = page.locator("#fileReturns .returningFile");
  assert.equal(await recurring.count(), 1);
  assert.match(await recurring.innerText(), /3 sessions/);
  assert.equal(await recurring.locator("[data-map]").count(), 1);
  assert.equal(await recurring.locator("[data-cite]").count(), 2);
  await recurring.locator('[data-cite="o3"]').click();
  assert.match(await page.locator("#receiptName").innerText(), /Observation #3/);
  if (bundle) {
    await page.locator('#receipt [data-state="hide"]').click();
    assert.equal(await recurring.count(), 0);
    await page.locator("#receipt [data-cancel-record]").click();
    assert.equal(await recurring.count(), 1);
  }
  await page.click("#closeReceipt");
  await fits();
  await tab("Decisions");
  await page.selectOption("#decisionMode", "mapped");
  assert.equal(await page.locator("#decisionResults [data-decision]").count(), 1);
  assert.equal(await page.locator("#decisionDetail [data-map]").count(), 1);
  await page.selectOption("#decisionMode", "elsewhere");
  assert.equal(
    await page.locator("#decisionResults [data-decision]").count(),
    0,
  );
  await page.selectOption("#decisionMode", "matched");
  assert.equal(
    await page.locator("#decisionResults [data-decision]").count(),
    1,
  );
  assert.match(
    await page.locator("#decisionDetail .locationCheck").innerText(),
    /1 of 1 paths/,
  );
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
  const mapped = page.locator("#receipt .mappedFiles [data-map]");
  assert.match(await mapped.innerText(), /adapter.py/);
  if (bundle) {
    await page.locator('#receipt [data-state="hide"]').click();
    assert.equal(await mapped.isVisible(), false);
    assert.equal(await detail.locator("[data-map]").isVisible(), false);
    assert.equal(await page.locator('#decisionMode option[value="mapped"]').textContent(), "Open in Files · 0");
    await page.locator("#receipt [data-cancel-record]").click();
    assert.equal(await mapped.isVisible(), true);
    assert.equal(await detail.locator("[data-map]").isVisible(), true);
    assert.equal(await page.locator('#decisionMode option[value="mapped"]').textContent(), "Open in Files · 1");
  }
  await mapped.click();
  assert.equal(await page.locator("#receipt").isVisible(), false);
  assert.equal(await page.locator("#fileCard h2").first().innerText(), "adapter.py");
  await page.locator('#fileCard [data-cite="o1"]').click();
  assert.match(await page.locator("#receiptName").innerText(), /Observation #1/);
  if (bundle) {
    await page.locator('#receipt [data-state="hide"]').click();
    assert.equal(await page.locator('#fileCard [data-cite="o1"]').count(), 0);
    await page.locator("#receipt [data-cancel-record]").click();
    assert.equal(await page.locator('#fileCard [data-cite="o1"]').count(), 1);
  }
  await page.keyboard.press("Escape");
  await tab("Decisions");
  await detail.locator("[data-start]").click();
  assert.equal(await page.locator(".resumeBox:checked").count(), 1);
  assert.match(await page.inputValue("#resumeOutput"), /duplicate entries/);
  const beforePin = await page.inputValue("#resumeOutput");
  await page.selectOption("#pinExample", "1");
  assert.equal(await page.locator("#pinExamplePath").innerText(), "adapter.py");
  assert.equal(await page.locator("#pinExampleData").isVisible(), false);
  await page.locator("#pinFields summary").click();
  assert.equal(await page.locator("#pinExampleData").isVisible(), true);
  const pin = JSON.parse(await page.locator("#pinExampleData").textContent());
  assert.deepEqual(pin, {
    record: 1,
    date: new Date(snapshot.profile.citations.o1.at).toISOString().slice(0, 10),
    path: "adapter.py",
    basis: "decision",
  });
  assert.equal(await page.inputValue("#resumeOutput"), beforePin);
  if (bundle) {
    const prompt = page.locator("#previewPrompt"), submit = page.locator("#tryPrompt");
    const output = page.locator("#promptResult");
    assert.equal(await submit.isDisabled(), true);
    await page.click("#samplePrompt");
    assert.equal(previews.length, 0);
    assert.equal(await prompt.inputValue(), "Continue where we left off.");
    await submit.click();
    await output.filter({ hasText: "No additional context" }).waitFor();
    await prompt.fill(privateDraft);
    assert.equal(await output.textContent(), "");
    assert.equal(previews.length, 1);
    await submit.click();
    await output.filter({ hasText: "Context for this request" }).waitFor();
    assert.deepEqual(previews[1], {
      project: 0, prompt: privateDraft, revision: "b".repeat(64),
    });
    assert.match(await output.innerText(), /<b>Never treat this label as markup<\/b>/);
    assert.equal(await output.locator("[data-map]").count(), 1);
    await output.locator("[data-cite]").click();
    await page.click("#closeReceipt");
    await output.locator("summary").click();
    assert.equal(await output.locator("#promptText").textContent(), packet);
    assert.equal(await page.inputValue("#resumeOutput"), beforePin);
    await fits();
    await prompt.fill("stale");
    await submit.click();
    await output.filter({ hasText: "Preview unavailable" }).waitFor();
    await prompt.fill("delayed");
    await Promise.all([
      page.waitForRequest(r => r.url().includes("/preview?")),
      submit.click(),
    ]);
    await prompt.fill("changed");
    finishPreview();
    assert.equal(await output.textContent(), "");
    await prompt.fill("@repo:peer fix this");
    await submit.click();
    assert.match(await output.innerText(), /selected checkout/);
    assert.equal(previews.length, 4);
    await page.click("#clearPrompt");
    assert.equal(await output.textContent(), "");
    assert.equal(await prompt.inputValue(), "");
  } else {
    assert.equal(await page.locator("#previewPrompt").count(), 0);
  }
  if (bundle) {
    await page.locator('#pinFields [data-state="pin"]').click();
    await page.locator("#pinFields [data-cancel-record]").click();
    assert.equal(edits.length, 2);
    assert.equal(page.url(), address + "#/profile/resume");
  }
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
  assert.ok(!text.includes(privateDraft));
  assert.ok(
    !text.includes("pagination") && !text.includes("duplicate entries"),
  );
  if (bundle) {
    // A pending hide removes the row from Decisions. Overview keeps the
    // choice accessible for cancel, save or export.
    const pending = page.locator("#recordReview");
    await pending.locator("[data-cancel-record]").click();
    assert.equal(await pending.locator("[data-save-record]").count(), 0);
    await tab("Decisions");
    await page.locator("#decisionResults [data-decision]").first().click();
    await detail.locator('[data-state="hide"]').click();
    const confirm = detail.locator("[data-save-record]");
    await confirm.click();
    await detail
      .locator("[data-choice]")
      .filter({ hasText: "Could not verify" })
      .waitFor();
    await confirm.click();
    await detail
      .locator("[data-choice]")
      .filter({ hasText: "Saved hide" })
      .waitFor();
    const expected = {
      revision: "b".repeat(64),
      record: { ref: 1, at: snapshot.profile.citations.o1.at, action: "hide" },
    };
    assert.deepEqual(edits.slice(2), [expected, expected]);
    await tab("Resume");
    assert.equal(
      await page
        .locator(".resumeChoice")
        .filter({ hasText: "duplicate entries" })
        .count(),
      0,
    );
    assert.equal(reads, 1);
    for (status of [404, 403, 409, 200]) {
      await page.click(".mem-toolbar button");
      await page.waitForSelector(
        status === 404
          ? ".mem-profile-setup code"
          : status === 403
            ? "p[role=status]:not(.mem-meta)"
            : status === 409
              ? "[role=alert]"
              : "nav [data-tab=Overview]",
      );
      if (status !== 200)
        assert.equal(await page.locator(".mem-profile-content").count(), 0);
    }
    assert.equal(reads, 5);
    // A saved workspace link must stay in that scope. Missing or mislabeled
    // responses must never expose the other profile.
    const menu = page.locator(".mem-toolbar select");
    status = 404;
    await menu.selectOption("portfolio");
    await page.waitForSelector(".mem-profile-setup code");
    assert.equal(page.url(), address + "#/profile/portfolio/resume");
    assert.equal(await page.locator(".mem-profile-content").count(), 0);
    status = 200;
    await page.click(".mem-toolbar button");
    await page.waitForSelector("[role=alert]");
    assert.equal(await page.locator(".mem-profile-content").count(), 0);
    await page.locator('.mem-toolbar a[href="#/profile"]').click();
    await page.waitForSelector("nav [data-tab=Overview]");
    await page.goto(address + "#/profile/workspace/resume");
    await page.waitForSelector("nav [data-tab=Resume][aria-current=page]");
    assert.equal(await menu.inputValue(), "workspace");
    await page.locator("nav [data-tab=Decisions]").click();
    assert.equal(page.url(), address + "#/profile/workspace/decisions");
    await page.goBack();
    await page.waitForSelector("nav [data-tab=Resume][aria-current=page]");
    assert.deepEqual(explicit, ["portfolio", "portfolio", "workspace"]);
    assert.equal(reads, 9);
    // A stale record is still inspectable, without a misleading pin action.
    const [fixture] = snapshot.profile.projects;
    fixture.pendingFiles = fixture.matchedFiles.map(([id]) => id);
    for (const id of fixture.pendingFiles) snapshot.profile.citations["o"+id].pending = true;
    await page.click(".mem-toolbar button");
    await page.locator("#pinPanel").filter({hasText:"waiting for the recall index"}).waitFor();
    assert.equal(await page.locator("#pinExample").count(), 0);
    await tab("Projects");
    assert.equal(await page.locator('[data-state="pin"]').count(), 0);
    assert.ok(await page.locator('#detail [data-state="hide"]').count() > 0);
    const linked = { ...fixture, private: true, scope: "local", requestSessions: 2 };
    portfolio = {
      ...snapshot.profile,
      localOnly: false,
      includeLocalMaps: true,
      fileHistory: undefined,
      projects: [
        linked,
        { ...linked, name: "Archive", scope: "remote", direct: 0, linkedRecords: 0,
          requestSessions: 0, requestCount: 0, lastRequest: undefined },
        { ...linked, name: "QA <pilot> & UI", private: false, scope: "checkout",
          map: { ...linked.map, partial: "decisions", uncommitted: true, sample: null, pairs: [] } },
      ],
    };
    // An older receipt may have a same-named path, with no checkout proof.
    const receipt = portfolio.citations.o1;
    delete receipt.locations;
    const decision = portfolio.decisionHistory.items.find((item) => item.ref === 1);
    decision.origin = "linked";
    decision.matched = [];
    portfolio.citations = { ...portfolio.citations, o910: receipt };
    const sample = JSON.parse(readFileSync(path.join(path.dirname(process.argv[3]), "viewer.json"), "utf8")).profile;
    portfolio.insights = {...portfolio.insights, multiProject: sample.insights.multiProject};
    for (const [key, item] of Object.entries(sample.citations)) {
      if (/^[op]9[12]0[0-3]$/.test(key)) portfolio.citations[key] = item;
    }
    portfolio.decisionHistory = {
      ...portfolio.decisionHistory,
      items: [
        ...portfolio.decisionHistory.items,
        { ...decision, ref: 910, origin: "other-project", startProject: 2, differentCheckout: true },
      ],
    };
    await page.goto(address + "#/profile/portfolio");
    const privateButton = page.locator("[data-private=repeated]");
    await privateButton.waitFor();
    await tab("Resume");
    assert.equal(await page.locator("#previewPrompt").count(), 0);
    await tab("Overview");
    assert.deepEqual(await page.locator(".historyBar b").allTextContents(), ["2", "1", "1", "1"]);
    assert.equal(await privateButton.locator(".bar i").evaluate((e) => e.style.width), "50%");
    await privateButton.click();
    assert.equal(await page.inputValue("#scope"), "Private");
    assert.equal(await page.inputValue("#projectEvidence"), "repeated");
    assert.equal(await page.locator("#results button").count(), 1);
    await page.selectOption("#projectEvidence", "all");
    assert.equal(await page.locator("#results button").count(), 2);
    await page.selectOption("#projectEvidence", "unmatched");
    assert.equal(await page.locator("#results button").count(), 1);
    assert.equal(await page.locator("#detail h2").first().innerText(), "Archive");
    assert.equal(await page.locator("[data-find-checkout]").count(), 0);
    await page.selectOption("#projectEvidence", "repeated");
    assert.equal(await page.locator("#results button").count(), 1);
    await page.locator("#results button").click();
    assert.equal(await page.inputValue("#scope"), "Private");
    assert.equal(await page.inputValue("#projectEvidence"), "repeated");
    assert.equal(await page.locator("#detail h2").first().innerText(), fixture.name);
    await page.fill("#query", "no_such_sample");
    assert.equal(await page.locator("#detail h2").count(), 0);
    assert.equal(page.url(), address + "#/profile/portfolio/projects");
    await fits();
    await tab("Decisions");
    await page.locator("#decisionResults [data-decision]").first().click();
    assert.equal(await detail.locator("[data-map]").count(), 0);
    await detail.locator("[data-cite]").first().click();
    assert.equal(await page.locator("#receipt [data-map]").count(), 0);
    await page.keyboard.press("Escape");
    await verifyCrossDecision(page, 910, fixture.name);
    await tab("Decisions");
    await page.selectOption("#decisionMode", "mapped");
    assert.equal(await page.locator("#decisionResults [data-decision]").count(), 0);
    await verifyMultiProject(page, true);
    await tab("Files");
    await page.click("#fileScope summary");
    assert.match(await page.innerText("#fileScope"), /Additional local projects with paths · 1 of 1/);
    await page.selectOption("#mapRepo", "2");
    await page.locator("#fileMatches button").first().click();
    assert.match(await page.innerText("#fileCard .mapLimit"), /Partial map.*no commit/);
    await page.selectOption("#mapRepo", "0");
    await page.locator("#fileMatches button").first().click();
    assert.equal(await page.locator("#fileCard .mapLimit").count(), 0);
    assert.equal(await page.locator('#fileCard [data-cite="o1"]').count(), 0);
    assert.equal(reads, 11);
    snapshot.profile.history = "unavailable";
    snapshot.profile.parentHistory = true;
    delete snapshot.profile.fileHistory;
    await page.goto(address + "#/profile/workspace");
    await page.locator("#view").filter({ hasText: "Waiting for local history" }).waitFor();
    assert.match(await page.locator("#view").innerText(), /History from parent folders is enabled/);
    assert.equal(await page.getByText("History unavailable at scan time", {exact:true}).count(), 2);
    snapshot.profile.history = "scoped";
    snapshot.profile.parentHistory = false;
    snapshot.profile.fileHistory = {records: 0, parent: 0, sessions: 0};
    await page.click(".mem-toolbar button");
    await page.locator("#view").filter({ hasText: "No file history matched" }).waitFor();
    assert.match(await page.locator("#view").innerText(), /Only sessions started inside/);
    assert.equal(reads, 13);
    await fits();
    assert.equal(edits.length, 4);
    // A workspace can have file records from a parent with no prompt evidence.
    // An explicit choice must never appear as a prior request.
    snapshot.profile.fileHistory = {
      records: 1, parent: 1, sessions: 1, largestSession: 1,
      days: {"2026-01-01": 1}, roles: {reference: 1},
    };
    snapshot.profile.parentHistory = true;
    snapshot.profile.sessions = 0;
    snapshot.profile.graph.preferences = {};
    snapshot.profile.graph.preferenceOptions = {
      "Visual review": {
        frequency: 0, counter: 0, conflicts: [], review: null,
        suggestion: "Test narrow screens.", example: "Adjust the dashboard layout",
      },
    };
    await page.click(".mem-toolbar button");
    await page.locator("#view").filter({ hasText: "What I still cannot infer" }).waitFor();
    await page.locator("#preferenceOptions summary").click();
    const preferenceMenu = page.locator("#preferenceOptions");
    assert.match(await preferenceMenu.innerText(), /no supporting requests/);
    assert.equal(await page.locator("#choices input").count(), 0);
    await preferenceMenu.locator('[data-action="confirm"]').click();
    assert.equal(await page.locator("#choices input").count(), 0);
    assert.equal(edits.length, 4);
    await preferenceMenu.locator("[data-save-preferences]").click();
    await preferenceMenu.getByText("Confirmed by you").waitFor();
    assert.deepEqual(edits.at(-1).choices, { "Visual review": "confirm" });
    assert.equal(await page.locator("#choices input").count(), 1);
    await page.click("#brief > summary");
    await page.check("#choices input");
    const selectedBrief = await page.inputValue("#text");
    assert.match(selectedBrief, /Test narrow screens/);
    const beforeExamples = previews.length;
    await page.getByText("Try a saved preference").click();
    await active("Resume");
    assert.equal(await page.inputValue("#text"), selectedBrief);
    assert.ok(await page.isChecked("#choices input"));
    await page.selectOption("#preferenceExample", {label: "Visual review"});
    assert.equal(await page.inputValue("#previewPrompt"), "Adjust the dashboard layout");
    assert.equal(previews.length, beforeExamples);
    await page.click("#tryPrompt");
    await page.locator("#promptResult").filter({hasText: "Confirmed preference"}).waitFor();
    assert.equal(previews.length, beforeExamples + 1);
    assert.equal(previews.at(-1).prompt, "Adjust the dashboard layout");
    assert.equal(page.url(), address + "#/profile/workspace/resume");
    await fits();

    // Follow a reverse import path without putting source names into the URL.
    fixture.map = {
      ...fixture.map,
      files: ["lib/end.ts", "tests/start.ts", "lib/bridge.ts", "lib/schema.ts", "lib/other.ts",
        "src/entry.ts", "lib/twin.ts", "lib/unrelated.ts"],
      imports: [[1, 2], [2, 0], [0, 3], [4, 3], [5, 0], [5, 6]],
      pairs: [1, 4, 6, 7].flatMap(id => [[0, id, 2, 5, 1200, 91200], [id, 0, 2, 2, 1200, 91200]]),
      sample: [5],
    };
    const refreshed = page.waitForResponse(origin + "/api/memory/profile?scope=workspace");
    await page.click(".mem-toolbar button");
    await refreshed;
    await active("Resume");
    await tab("Files");
    await page.selectOption("#mapRepo", "0");
    const kinds = page.locator("#changeKind");
    await kinds.selectOption("path");
    assert.equal(await page.locator("#fileMatches button").count(), 2);
    assert.equal(await page.locator("#fileCard .filePair").count(), 1);
    const pathTrace = page.locator('#fileCard .importTrace[data-kind="path"]');
    await pathTrace.locator("summary").click();
    assert.deepEqual(await pathTrace.locator("button span").allTextContents(),
      ["1. tests/start.ts", "2. lib/bridge.ts", "3. lib/end.ts"]);
    await fits();
    await pathTrace.locator("button").nth(1).click();
    assert.equal(await page.innerText("#fileCard h2"), "lib/bridge.ts");
    assert.equal(await kinds.inputValue(), "");
    assert.equal(await page.inputValue("#mapRepo"), "0");
    for (const [kind, witness] of [["dependency", "lib/schema.ts"], ["importer", "src/entry.ts"]]) {
      await kinds.selectOption(kind);
      const trace = page.locator('#fileCard .importTrace[data-kind="' + kind + '"]');
      await trace.locator("summary").click();
      assert.equal(await trace.locator("button span").innerText(), witness);
      await trace.locator("button").click();
      assert.equal(await page.innerText("#fileCard h2"), witness);
    }
    await kinds.selectOption("unresolved");
    assert.equal(await page.locator("#fileCard .importTrace").count(), 0);
    assert.match(await page.innerText("#fileCard"), /No path within four imports/);
    await kinds.selectOption("indirect");
    assert.equal(await page.locator("#fileMatches button").count(), 5);
    assert.equal(page.url(), address + "#/profile/workspace/files");
    assert.equal(previews.length, beforeExamples + 1);
    await fits();
    await tab("Resume");
    await page.fill("#previewPrompt", "Update lib/end.ts newer");
    await page.click("#tryPrompt");
    const output = page.locator("#promptResult");
    const companion = page.locator("#previewPair");
    await companion.filter({hasText:"no matching pair"}).waitFor();
    assert.equal(await companion.locator("button").count(), 0);
    await page.fill("#previewPrompt", "Update lib/end.ts");
    await page.click("#tryPrompt");
    await companion.filter({hasText:"2 of 5 sampled commits"}).waitFor();
    assert.match(await companion.innerText(), /tests\/start.ts/);
    assert.match(await output.innerText(), /1 failed then passed/);
    assert.match(await output.innerText(), /<script>example<\/script>/);
    assert.equal(await output.locator("script").count(), 0);
    await fits();
    await companion.locator("button").click();
    await active("Files");
    assert.equal(await page.innerText("#fileCard h2"), "lib/end.ts");
    await page.locator('.filePair.reviewTarget[data-companion="1"] .importTrace[open]').waitFor();
    assert.equal(page.url(), address + "#/profile/workspace/files");
    await fits();

    // An explicit handoff locates one setting. The workspace keeps its own
    // suggestion, contrary evidence and saved review, even if they disagree.
    const portfolioChoice = {
      frequency: 6, days: 5, current: true, supported: true, counter: 0,
      examples: [], conflicts: [], prior: 2, recent: 4, suggestion: "Portfolio example only",
      review: { confirmed: true, at: 199 }, paused: false,
    };
    portfolio.graph = { ...portfolio.graph, preferences: {
      "Visual review": portfolioChoice,
      "Concise explanations": { ...portfolioChoice, paused: true },
      "Review before changing": { ...portfolioChoice, current: false },
      "Local implementation": { ...portfolioChoice, review: { confirmed: false, at: 200 } },
    } };
    portfolio.insights = { ...portfolio.insights, practicePeriods: {
      prior: {sessions: 10, votes: {
        "Visual review": {positive: 2, contrary: 0, examples: [[9001, 4000, 1]]}
      }},
      recent: {sessions: 40, votes: {
        "Visual review": {positive: 4, contrary: 1, examples: [[9002, 7000, -1]]}
      }},
      overlap: 1,
    } };
    portfolio.citations.p9001 = {at: 4000, signals: [["Visual review", 1]], next: ["o9101"],
      wording: {"Visual review": ["legacy", ["Screenshot"]]}};
    portfolio.citations.p9001.signals.push(["Review before changing", 1]);
    portfolio.practicePairs = [{
      a: "Visual review", b: "Review before changing", count: 3, ab: 2, ba: 0,
      sameRequest: 1, examples: [["1970-01-01", "9001", "9001"]],
    }];
    portfolio.citations.p9002 = {at: 7000, signals: [["Visual review", -1]], next: ["o9102"]};
    portfolio.citations.o9101 = {at: 4010, basis: "file", kind: "change", editable: true,
      projects: [0], previous: ["p9001"]};
    portfolio.citations.o9102 = {at: 7010, basis: "file", kind: "change", editable: true,
      projects: [0], previous: ["p9002"]};
    portfolio.practiceCoverage = { "Visual review": {
      sessions: 2, projects: 1, repeated: 1, private: 1, privateRepeated: 1,
      multiple: 0, contrary: 1, omitted: 0,
      wording: {main: 2, legacyOnly: 4, mainSupported: false, cues: [
        {name: "Screenshot", alone: 6, sessions: 6, example: 9001},
      ]},
      examples: [{project: 0, support: [2, 9001, 9101], opposition: [1, 9002, 9102]}],
    } };
    snapshot.profile.graph.preferenceOptions["Visual review"].review = {confirmed: false, at: 201};
    await page.goto(address + "#/profile/portfolio");
    const bridge = page.locator("[data-review-workspace]");
    await bridge.waitFor();
    assert.equal(await bridge.count(), 1);
    const choice = page.locator('[data-profile-choice="Visual review"]');
    assert.match(await choice.locator(".wordingSummary").innerText(), /6 of 6 sessions/);
    assert.match(await choice.innerText(), /below the evidence threshold/);
    assert.match(await choice.locator(".pill").first().innerText(), /Confirmed/);
    await choice.locator("summary").filter({hasText: "Evidence and controls"}).click();
    const wording = choice.locator(".requestWording");
    assert.match(await wording.innerText(), /In 4 sessions.*unknown authorship/);
    await wording.locator('[data-cite="p9001"]').click();
    assert.match(await page.locator("#receipt").innerText(), /no thread attribution/);
    assert.match(await page.locator("#receipt").innerText(), /Wording categories · Screenshot/);
    await page.keyboard.press("Escape");
    await choice.locator("summary").filter({hasText: "Evidence and controls"}).click();
    const proof = page.locator('[data-practice-projects="Visual review"]');
    await proof.locator("summary").click();
    assert.match(await proof.innerText(), /2 of 6 supporting sessions/);
    assert.match(await proof.innerText(), /Contrary · 1 session/);
    await fits();
    const initialEdits = edits.length;
    await proof.locator('[data-cite="p9001"]').click();
    await page.locator('#receipt [data-cite="o9101"]').click();
    await page.locator('#receipt [data-state="hide"]').click();
    assert.equal(await proof.locator("[data-cite]").count(), 0);
    assert.match(await proof.innerText(), /Rebuild this profile/);
    assert.ok(await bridge.isDisabled());
    await page.locator("#receipt [data-cancel-record]").click();
    await page.keyboard.press("Escape");
    assert.equal(await proof.locator("[data-cite]").count(), 4);
    assert.ok(await bridge.isEnabled());
    assert.equal(edits.length, initialEdits);
    const joint = page.locator(".patternPair");
    assert.match(await joint.innerText(), /1 of 3 sessions.*single request/);
    assert.match(await joint.innerText(), /came before.*in 2 sessions/);
    assert.equal(await joint.locator('[data-cite="p9001"]').count(), 1);
    await joint.locator('[data-cite="p9001"]').click();
    assert.match(await page.locator("#receipt").innerText(), /Review before changing/);
    await page.keyboard.press("Escape");
    const comparison = page.locator("#practiceComparison");
    assert.match(await comparison.innerText(), /2 of 10 sessions \(20%\).*4 of 40 sessions \(10%\)/);
    await comparison.locator("button").click();
    await page.locator('[data-practice-period="prior"] [data-cite="p9001"]').click();
    await page.locator("#receipt[open]").waitFor();
    await page.keyboard.press("Escape");
    await fits();
    await tab("History");
    const rates = page.locator(".requestRate");
    await rates.locator("summary").click();
    assert.match(await rates.innerText(), /20% → 10%/);
    assert.match(await rates.innerText(), /1 contrary/);
    await rates.locator('[data-cite="p9002"]').click();
    await page.locator("#receipt[open]").waitFor();
    await page.keyboard.press("Escape");
    await fits();
    await tab("Overview");
    const saved = edits.length;
    await bridge.click();
    const notice = page.locator("#workspaceReview");
    await notice.waitFor();
    const target = page.locator(".reviewTarget");
    assert.equal(page.url(), address + "#/profile/workspace");
    assert.equal(await target.getAttribute("data-profile-choice"), "Visual review");
    assert.equal(await target.evaluate(el => el.getRootNode().activeElement === el), true);
    assert.match(await target.innerText(), /Suppressed/);
    assert.match(await target.innerText(), /Test narrow screens/);
    assert.doesNotMatch(await page.locator("#view").innerText(), /Portfolio example only/);
    assert.equal(await page.locator("[data-save-preferences]").count(), 0);
    assert.equal(await page.locator("#choices input").count(), 0);
    assert.equal(edits.length, saved);
    await fits();
    // Mixed sessions can rely on additional legacy dates even when every
    // session also has a main-thread match.
    Object.assign(portfolio.practiceCoverage["Visual review"].wording, { main: 6, legacyOnly: 0 });
    await page.goBack();
    await bridge.waitFor();
    assert.match(await choice.innerText(), /below the evidence threshold/);
    await page.goForward();
    await active("Overview");
    await notice.waitFor({state: "detached"});
    // A changed project attribution invalidates the entire summary.
    portfolio.citations.o9102.projects = [1];
    delete portfolio.citations.p9001.wording;
    portfolio.practicePairs[0].sameRequest = 0;
    portfolio.practicePairs[0].examples = [];
    await page.goBack();
    await bridge.waitFor();
    assert.match(await proof.innerText(), /Rebuild this profile/);
    assert.equal(await proof.locator("[data-cite]").count(), 0);
    assert.equal(await wording.count(), 0);
    assert.match(await joint.innerText(), /Separate requests only/);
    assert.doesNotMatch(await choice.innerText(), /below the evidence threshold/);
    await page.goForward();
    await active("Overview");
    assert.equal(await notice.count(), 0);
    assert.equal(await bridge.count(), 0);
    await page.goBack();
    await bridge.waitFor();
    delete snapshot.profile.graph.preferenceOptions["Visual review"];
    await bridge.click();
    await notice.filter({hasText: "no matching setting"}).waitFor();
    assert.equal(edits.length, saved);
    assert.equal(previews.length, beforeExamples + 3);
    // Project names and ranking order cannot identify a working copy.
    const ref = "e".repeat(32);
    linked.copies = 2;
    linked.checkoutRefs = [ref, "f".repeat(32)];
    fixture.scope = "checkout";
    fixture.name = "Local name";
    fixture.copies = 1;
    fixture.checkoutRefs = [ref];
    const other = { ...fixture, name: linked.name, checkoutRefs: ["a".repeat(32)], direct: 500 };
    snapshot.profile.projects = [other, fixture];
    const findCopy = async () => {
      await page.goto(address + "#/profile/portfolio/projects");
      await page.locator('#results [data-project="0"]').click();
      const button = page.locator("#detail [data-find-checkout]");
      await button.click();
      await page.locator("#checkoutNotice").waitFor();
      assert.equal(page.url(), address + "#/profile/workspace/resume");
      assert.ok(!await page.locator("#view").evaluate((el, value) => el.innerHTML.includes(value), ref));
      await fits();
    };
    await findCopy();
    assert.equal(await page.inputValue("#resumeIndex"), "1");
    assert.equal(await page.inputValue("#previewPrompt"), "");
    await page.selectOption("#resumeIndex", "0");
    assert.equal(await page.locator("#checkoutNotice").count(), 0);
    other.checkoutRefs = ["f".repeat(32)];
    await findCopy();
    assert.match(await page.locator("#checkoutNotice").innerText(), /No unique checkout match/);
    assert.equal(await page.locator("#resumeIndex").count(), 0);
    assert.equal(await page.locator("#previewPrompt").count(), 0);
    await page.click("#chooseLocal");
    await page.locator("#resumeIndex").waitFor();
    other.checkoutRefs = ["a".repeat(32)];
    delete fixture.checkoutRefs;
    await findCopy();
    assert.equal(await page.locator("#resumeIndex").count(), 0);
    assert.equal(edits.length, saved);
    assert.equal(previews.length, beforeExamples + 3);
  }
  if (!bundle) {
    const portable = pathToFileURL(process.argv[3]).href;
    await page.route(portable, (route) => route.continue());
    await page.goto(portable);
    await tab("Decisions");
    await verifyCrossDecision(page, 1, snapshot.profile.projects[0].name);
    await verifyMultiProject(page, false);
  }
  assert.deepEqual(errors, []);
  await page.close();
}
async function main() {
  const browser = await chromium.launch({
    executablePath: process.env.CMEM_TEST_CHROME || undefined,
  });
  try {
    const bundle = await viewerBundle();
    for (const width of [390, 1280]) {
      await verify(browser, width);
      await verify(browser, width, bundle);
    }
  } finally {
    await browser.close();
  }
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
