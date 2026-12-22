// The Memory tab and the portable offline report use this same renderer.
// Only this packaged module supplies markup and code. A local snapshot is data.
const shell = `<style>
    * {
      box-sizing: border-box;
    }
    body {
      margin: 0;
      background: #f5f4ee;
      color: #172f2a;
      font:
        15px/1.52 system-ui,
        sans-serif;
      --green: #006854;
      --muted: #536a64;
      --line: #dedfd6;
    }
    header {
      background: #103e35;
      color: white;
    }
    nav,
    main {
      margin: auto;
      max-width: 1220px;
      padding: 0 4vw;
    }
    nav,
    .row {
      display: flex;
      align-items: center;
      gap: 12px;
      flex-wrap: wrap;
    }
    nav {
      min-height: 70px;
    }
    nav b {
      font-size: 19px;
      letter-spacing: -0.7px;
      margin-right: auto;
    }
    nav button {
      color: #daede6;
      padding: 8px 12px;
    }
    button,
    input,
    select,
    textarea {
      font: inherit;
      color: inherit;
      background: none;
      border: 0;
      border-radius: 7px;
      padding: 8px;
    }
    button {
      cursor: pointer;
      font-weight: 570;
    }
    button:hover,
    nav .on,
    .tint {
      background: #e0efe5;
      color: #154c3f;
    }
    .cite {
      font-size: 0.92rem;
      margin: 2px;
      padding: 4px 7px;
      color: var(--green);
      border: 1px solid #bad8cb;
      background: #f7faf8;
      text-decoration: underline;
      text-underline-offset: 3px;
    }
    dialog {
      width: min(92vw, 550px);
      max-height: 88vh;
      border: 1px solid var(--line);
      border-radius: 16px;
      background: white;
      color: inherit;
      padding: 23px;
      overflow-wrap: anywhere;
    }
    dialog::backdrop {
      background: #0b2e29a6;
    }
    dialog a {
      color: var(--green);
    }
    #closeReceipt {
      float: right;
      margin: 0 3px 6px 10px;
    }
    button:focus-visible {
      outline: 3px solid #c18227;
    }
    main {
      padding-bottom: 70px;
    }
    h1,
    h2,
    h3,
    p {
      margin: 0;
    }
    h1 {
      font:
        clamp(33px, 4vw, 51px) / 1.08 Georgia,
        serif;
      letter-spacing: -1.5px;
      margin: 10px 0 14px;
    }
    h2 {
      font-size: 21px;
      letter-spacing: -0.65px;
      margin: 0 0 9px;
    }
    h3 {
      font-size: 16px;
      margin: 8px 0;
    }
    p {
      color: var(--muted);
      margin: 8px 0 15px;
    }
    small,
    .tag {
      font-size: 12px;
      color: var(--muted);
    }
    .tag {
      font-weight: 700;
      letter-spacing: 1.3px;
      text-transform: uppercase;
      color: var(--green);
    }
    .intro {
      padding: 36px 0 16px;
    }
    .grid,
    .metrics {
      display: grid;
      grid-template-columns: 1.2fr 1fr;
      gap: 16px;
      margin: 16px 0;
      align-items: start;
    }
    .metrics {
      grid-template-columns: repeat(4, 1fr);
      align-items: stretch;
    }
    .metrics strong {
      font: 34px Georgia;
      display: block;
      letter-spacing: -1px;
      margin: 5px 0;
    }
    .card {
      background: #fffefa;
      border: 1px solid var(--line);
      border-radius: 16px;
      padding: 22px;
      min-width: 0;
      overflow-wrap: anywhere;
    }
    .accent {
      background: #143e35;
      color: white;
      border-color: #143e35;
    }
    .accent p,
    .accent small,
    .accent .tag {
      color: #c7e6dc;
    }
    .accent h2 {
      font: 29px/1.18 Georgia;
      margin: 12px 0;
    }
    .accent button {
      background: #d4f2cb;
      color: #123d35;
    }
    .line {
      padding: 11px 0;
      border-top: 1px solid var(--line);
    }
    .row > :first-child {
      margin-right: auto;
    }
    #multiProjects > :first-child {
      margin-right: 0;
    }
    .bar {
      height: 7px;
      border-radius: 4px;
      background: #edece6;
      overflow: hidden;
      margin: 5px 0 12px;
    }
    .bar i {
      display: block;
      height: 100%;
      background: #268774;
    }
    .historyBar {
      display: block;
      width: 100%;
      padding: 4px 0;
      text-align: left;
    }
    .historyBar .bar {
      display: block;
      margin-bottom: 3px;
    }
    .chart {
      display: flex;
      gap: 3px;
      align-items: end;
      height: 136px;
      margin: 16px 0 4px;
      border-bottom: 1px solid #bdd0c5;
    }
    .chart button {
      flex: 1;
      min-width: 0;
      padding: 0;
      background: #278673;
      border-radius: 4px 4px 0 0;
    }
    .chart button:hover,
    .chart button:focus {
      background: #d88c47;
    }
    .entry {
      width: 100%;
      text-align: left;
      display: flex;
      gap: 10px;
      justify-content: space-between;
      align-items: center;
      overflow-wrap: anywhere;
    }
    .entry span {
      min-width: 0;
    }
    .entry b {
      white-space: nowrap;
    }
    input,
    select,
    textarea {
      background: white;
      border: 1px solid #b9c7bf;
      max-width: 100%;
    }
    input {
      flex: 1;
      min-width: 150px;
    }
    textarea {
      width: 100%;
      resize: vertical;
    }
    #promptResult {overflow-wrap:anywhere}
    #promptText {white-space:pre-wrap}
    .list {
      max-height: 650px;
      overflow: auto;
      margin-top: 12px;
    }
    .pill {
      display: inline-block;
      background: #eef0e9;
      color: #365e54;
      border-radius: 6px;
      padding: 4px 7px;
      margin: 2px;
      font-size: 13px;
    }
    .note {
      background: #fff1d5;
      color: #704716;
      padding: 12px;
      border-radius: 10px;
      margin: 10px 0;
      white-space: pre-wrap;
    }
    summary {
      cursor: pointer;
      color: var(--green);
      font-weight: 600;
      margin: 12px 0;
    }
    svg {
      width: 100%;
      max-height: 370px;
    }
    svg g {
      cursor: pointer;
    }
    svg g:hover circle {
      fill: #c47c38;
    }
    svg text {
      font-size: 13px;
      fill: #163f36;
    }
    footer {
      margin-top: 22px;
      border-top: 1px solid var(--line);
      padding: 15px 0;
      color: var(--muted);
      font-size: 13px;
    }
    @media (max-width: 800px) {
      .grid {
        grid-template-columns: 1fr;
      }
      .metrics {
        grid-template-columns: 1fr 1fr;
      }
      nav {
        gap: 4px;
        padding-block: 12px;
      }
      nav b {
        width: 100%;
      }
      nav button {
        padding: 6px;
        font-size: 14px;
      }
      .list {
        max-height: 255px;
      }
      .card {
        padding: 16px;
      }
      .metrics {
        gap: 8px;
      }
      .metrics strong {
        font-size: 28px;
      }
      .chart {
        gap: 1px;
      }
    }
    .resumeControl {
      flex: 1 1 250px;
      min-width: 0;
      font-size: 14px;
      display: grid;
      gap: 8px;
    }
    .resumeControl input,
    .resumeControl select {
      width: 100%;
      min-width: 0;
      max-width: 100%;
    }
    #decisionResults button {
      line-height: 1.35;
      padding: 12px;
    }
    #decisionResults small {
      display: block;
      margin-bottom: 4px;
    }
    #decisionDetail .tag {
      line-height: 1.45;
    }
    #decisionDetail blockquote {
      margin: 16px 0;
      padding: 8px 16px;
      border-left: 3px solid #347c61;
      line-height: 1.6;
    }
    #fileCard h2 {
      overflow-wrap: anywhere;
      font:
        600 18px/1.4 ui-monospace,
        monospace;
      margin: 12px 0;
    }
    .filePair small {
      display: block;
      padding: 0 8px;
    }
    .filePair .bar {
      margin: 5px 8px 12px;
    }
    .reviewTarget {
      border-left: 3px solid var(--green);
      padding: 8px 12px;
      scroll-margin: 24px;
    }
    .reviewTarget:focus {
      outline: 1px solid var(--line);
    }
    .filePair .importTrace {
      margin: 6px 8px 14px;
      padding-left: 10px;
      border-left: 2px solid var(--line);
      font-size: 14px;
    }
    #fileMatches button,
    #fileCard .entry {
      font-size: 14px;
    }
    .resumeChoice {
      display: flex;
      gap: 12px;
      align-items: flex-start;
      line-height: 1.5;
      cursor: pointer;
    }
    .resumeChoice input {
      width: 18px;
      min-width: 18px;
      margin: 4px 0;
      accent-color: #143e35;
    }
    .resumeChoice span {
      min-width: 0;
    }
    .resumeChoice:has(input:checked) {
      background: #e6f2ea;
    }
    #resumeBody {
      margin-top: 16px;
    }
    #resumeOutput {
      line-height: 1.5;
    }
    nav {
      flex-wrap: wrap;
    }
    :host {
      display:block;
      --green:var(--color-accent-primary);
      --muted:var(--color-text-secondary);
      --line:var(--color-border-secondary);
      color:var(--color-text-primary);
      font:inherit;
      font-size:14px;
      line-height:1.5;
    }
    :host header, :host nav {background:transparent;color:inherit}
    :host nav, :host main { max-width:none; padding:0 }
    :host main {padding-bottom:32px}
    :host .intro, :host footer, :host nav b {display:none}
    :host nav {gap:4px;min-height:0;margin:0 0 16px}
    :host nav button {padding:7px 10px;color:var(--muted)}
    :host nav .on, :host .tint, :host button:hover, :host .resumeChoice:has(input:checked) {
      background:var(--color-tone-green-bg);
      color:var(--color-tone-green);
    }
    :host .card, :host dialog {
      padding:18px;
      border-color:var(--line);
      border-radius:12px;
      background:var(--color-bg-card);
    }
    :host input,:host select,:host textarea {
      background:var(--color-bg-input);
      color:var(--color-text-primary);
      border-color:var(--color-border-control);
    }
    :host button { font-weight:550; font-family:inherit }
    :host .cite {background:var(--color-bg-secondary);color:var(--green);border-color:var(--line)}
    :host h2, :host .accent h2 {font-weight:600; font-family:inherit; font-size:18px; line-height:1.35; letter-spacing:-0.35px }
    :host h3 {font-weight:600;font-size:15px}
    :host .accent {background:var(--color-tone-green-bg); color:var(--color-text-primary); border-color:var(--color-tone-green-bg)}
    :host .accent p,:host .accent small {color:var(--muted)}
    :host .accent .tag {color:var(--green)}
    :host .accent button {background:var(--color-bg-card);color:var(--green)}
    :host .metrics strong {line-height:1.18;font-family:inherit;font-size:27px;font-weight:600;letter-spacing:-.85px}
    :host .tag {font-size:11px;letter-spacing:.8px}
    :host .note,:host .pill,:host .bar {background:var(--color-bg-secondary);color:var(--color-text-primary)}
    :host .bar i {background:var(--green)}
    :host .metrics {align-items:stretch}
    :host .metrics .card {padding:14px 16px}
    :host .metrics small {display:block}
    :host .grid,:host .metrics {gap:12px}
    :host button:focus-visible {outline:2px solid var(--color-accent-focus)}
    :host .entry:hover,:host .cite:hover {background:var(--color-bg-control-hover);color:var(--color-text-primary)}
    @media(max-width:820px) {
      :host .grid {grid-template-columns:minmax(0,1fr)}
      :host .metrics {grid-template-columns:repeat(2,minmax(0,1fr))}
      :host nav button {padding:7px 8px}
      :host .card {padding:14px}
      :host .metrics .card {padding:12px}
    }
  </style>
  <header>
    <nav aria-label="Profile sections">
      <b>✳ &nbsp; Claude-Mem</b><button data-tab="Overview">Overview</button
      ><button data-tab="Resume">Resume</button
      ><button data-tab="Projects">Projects</button
      ><button data-tab="Files">Files</button
      ><button data-tab="Decisions">Decisions</button
      ><button data-tab="History">History</button
      ><button data-tab="Workflow">Workflow</button
      ><button data-tab="Evidence">Evidence</button>
    </nav>
  </header>
  <main>
    <div class="intro">
      <div class="tag" id="stamp"></div>
      <h1>What Claude-Mem Knows About Me</h1>
    </div>
    <div id="view"></div>
    <details class="card" id="brief">
      <summary>Prepare a brief for a fresh session</summary>
      <p>
        Choose which working preferences to include. Review your corrections
        before copying. This local brief contains no repository names, paths or
        record IDs unless you added them to a correction. Selections last until
        you reload or switch profiles.
      </p>
      <div id="choices"></div>
      <textarea
        id="text"
        aria-label="Session brief"
        readonly
        rows="6"
      ></textarea>
      <button id="select" class="tint">Select brief</button>
    </details>
    <footer>
      Private snapshot · All dates UTC · No external requests · Anyone with this
      file can read its contents.
    </footer>
  </main>
  <dialog id="receipt" aria-labelledby="receiptName">
    <button id="closeReceipt" class="tint" type="button">Close</button>
    <div id="receiptBody"></div>
  </dialog>`;

const pairKey = (a, b) => a < b ? a + "/" + b : b + "/" + a;

// Work only with this snapshot's permitted file IDs. A change in the opposite
// direction is the same pair, but the arrows in a path always follow imports.
export function explainChanges(map, limit = 200000) {
  const pairs = new Map(), outgoing = new Map(), incoming = new Map();
  let visits = 0;
  if (!map.pairs.length) return { pairs, visits };
  const valid = (i) => Number.isInteger(i) && i >= 0 && i < map.files.length;
  function add(index, a, b) {
    if (!index.has(a)) index.set(a, new Set());
    index.get(a).add(b);
  }
  for (const [a, b] of map.imports) {
    if (a === b || !valid(a) || !valid(b)) continue;
    add(outgoing, a, b);
    add(incoming, b, a);
  }
  const targets = new Map();
  for (const [a, b, count, , first, last] of map.pairs) {
    if (a === b || !valid(a) || !valid(b) || count < 2) continue;
    const key = pairKey(a, b);
    if (pairs.has(key)) continue;
    const direct = outgoing.get(a)?.has(b) || outgoing.get(b)?.has(a);
    pairs.set(key, {
      a: Math.min(a, b), b: Math.max(a, b),
      spanning: count >= 3 && last - first >= 86400,
      kind: direct ? "direct" : "unresolved", nodes: [],
    });
    if (!direct) {
      add(targets, a, b);
      add(targets, b, a);
    }
  }

  // One breadth-first walk per endpoint for all its peers. The export orders
  // edges by path. Stop before large generated modules can monopolize the tab.
  function walk(start, peers) {
    const parent = new Map([[start, null]]);
    let layer = [start], remaining = peers.size;
    for (let depth = 1; depth <= 4 && layer.length; depth++) {
      const next = [];
      for (const from of layer) {
        for (const to of outgoing.get(from) || []) {
          if (visits >= limit) return false;
          visits++;
          if (parent.has(to)) continue;
          parent.set(to, from);
          next.push(to);
          if (!peers.has(to)) continue;
          const match = pairs.get(pairKey(start, to));
          if (!match.nodes.length || depth + 1 < match.nodes.length) {
            const path = [to];
            for (let p = from; p !== null; p = parent.get(p)) path.push(p);
            match.kind = "path";
            match.nodes = path.reverse();
          }
          if (--remaining === 0) return true;
        }
      }
      layer = next;
    }
    return true;
  }
  const incomplete = new Set();
  for (const [a, peers] of targets) {
    if (!walk(a, peers)) incomplete.add(a);
  }
  for (const pair of pairs.values()) {
    if (pair.kind !== "unresolved") continue;
    const { a, b } = pair;
    if (incomplete.has(a) || incomplete.has(b)) {
      pair.kind = "limited";
      continue;
    }
    for (const [kind, index] of [["dependency", outgoing], ["importer", incoming]]) {
      let left = index.get(a), right = index.get(b);
      if (!left || !right) continue;
      if (left.size > right.size) [left, right] = [right, left];
      for (const id of left) {
        if (visits >= limit) {
          pair.kind = "limited";
          break;
        }
        visits++;
        if (!right.has(id)) continue;
        pair.kind = kind;
        pair.nodes = [a, id, b];
        break;
      }
      if (pair.kind !== "unresolved") break;
    }
  }
  return { pairs, visits };
}

export function mountProfile(root, D, options = {}) {
    const listener = new AbortController();
    root.innerHTML = shell;
    const scrollToTop = options.scrollToTop || (() => window.scrollTo(0, 0));
    const show = (target, value) => {
      target.innerHTML = options.sanitize ? options.sanitize(value) : value;
    };

    const
      P = D.projects,
      $ = (s) => root.querySelector(s),
      n = (x) => Number(x).toLocaleString("en-US"),
      pct = (a, b) => (b ? Math.round((100 * a) / b) + "%" : "—"),
      date = (x) =>
        x ? new Date(x * 1000).toISOString().slice(0, 10) : "Unknown",
      esc = (x) =>
        String(x).replace(/[&<>"']/g, (c) => "&#" + c.charCodeAt(0) + ";"),
      rank = (obj) => Object.entries(obj).sort((a, b) => b[1] - a[1]),
      sum = (arr, f) => arr.reduce((s, a) => s + f(a), 0);
    let tab = "Overview",
      search = "",
      filter = "All",
      projectEvidence = "all",
      sort = D.fileHistory?.records ? "linkedRecords" : "observations",
      annotations = {},
      key = "cmem.feedback." + location.pathname + (options.integrated ? "."+ D.reviewScope : "");
    try {
      annotations = JSON.parse(localStorage.getItem(key) || "{}");
    } catch {}
    const owned = P.filter((p) => p.scope != "checkout"),
      portfolio = D.localOnly ? P : owned,
      sorted = [...P].sort((a, b) => b.observations - a.observations),
      pairs = P.flatMap((p, i) =>
        p.links
          .filter(
            ([j]) =>
              i < j &&
              (D.localOnly ||
                (p.scope != "checkout" && P[j].scope != "checkout")),
          )
          .map(([j, v]) => [i, j, v]),
      ).sort((a, b) => b[2] - a[2]);
    let selected = P.indexOf(
        [...P].sort((a, b) => (b[sort] || 0) - (a[sort] || 0))[0],
      ),
      topics = Object.entries(D.topics).sort(
        (a, b) => b[1].requests - a[1].requests,
      );
    $("#stamp").textContent =
      "Private • Local snapshot   /   " +
      date(D.created) +
      " • History " +
      (D.history || "all");
    const card = (s, c = "") =>
        '<section class="card ' + c + '">' + s + "</section>",
      grid = (a, b) => '<div class="grid">' + a + b + "</div>",
      metrics = (rows) =>
        '<div class="metrics">' +
        rows
          .map(([k, v, s]) =>
            card(
              "<small>" +
                k +
                "</small><strong>" +
                v +
                "</strong><small>" +
                s +
                "</small>",
            ),
          )
          .join("") +
        "</div>";
    function bars(rows) {
      return rows
        .map(
          ([k, v]) =>
            '<div class="row"><span>' +
            esc(k) +
            "</span><b>" +
            n(v) +
            '</b></div><div class="bar"><i style="width:' +
            pct(v, rows[0][1]) +
            '"></i></div>',
        )
        .join("");
    }
    const nav = (t, label) =>
        '<button class="tint" data-tab="' + t + '">' + label + " →</button>",
      go = (i, text) =>
        '<button class="tint" data-project="' +
        i +
        '">' +
        esc(text) +
        " →</button>";
    function cite(key, text) {
      if (!D.citations?.[key]) return esc(text || "#" + key.slice(1));
      const name = key[0] === "p" ? "Prompt" : "Observation";
      return (
        '<button type="button" class="cite" data-cite="' +
        esc(key) +
        '" aria-label="Inspect ' +
        name.toLowerCase() +
        " " +
        esc(key.slice(1)) +
        '">' +
        esc(text || "#" + key.slice(1)) +
        "</button>"
      );
    }
    function fileLocations(ref, receipt) {
      if (!receipt || isHidden(ref) || receipt.projects?.length !== 1)
        return [];
      return (receipt.locations || []).filter(
        ([i, j]) =>
          i === receipt.projects[0] &&
          P[i]?.scope !== "remote" &&
          P[i]?.map?.state === "ready" &&
          Number.isSafeInteger(j) &&
          typeof P[i].map.files?.[j] === "string",
      );
    }
    function mapButtons(ref, receipt) {
      const rows = fileLocations(ref, receipt);
      if (!rows.length) return "";
      return (
        '<div class="line mappedFiles" data-locations-for="' + ref + '"><b>In the selected checkout</b><p><small>These paths matched the file map when it was built. The session may have started elsewhere and the contents may have changed.</small></p>' +
        rows.map(([i, j]) => fileButton(i, j, P[i].map.files[j])).join("") +
        "</div>"
      );
    }
    function inspect(key) {
      const receipt = D.citations?.[key];
      if (!receipt) return;
      const dialog = $("#receipt"),
        isPrompt = key[0] === "p",
        recorded = Object.values(receipt.wording || [])[0]?.[0],
        ref = Number(key.slice(1)),
        name = isPrompt ? "Prompt" : "Observation",
        visible = (keys) =>
          (keys || []).filter(other => other[0] !== "o" || !isHidden(other.slice(1))),
        later = visible(receipt.later),
        previous = visible(receipt.previous),
        next = visible(receipt.next),
        seen = receipt.at
          ? new Date(receipt.at).toISOString().replace("T", " ").slice(0, 16) +
            " UTC"
          : receipt.day || "Date unavailable",
        method = {
          file: "A file recorded with this observation was inside the project.",
          tool: "A linked tool ran in this project. There is no direct file attribution.",
          session:
            "This is the session’s starting folder. No specific file is established.",
        }[receipt.basis],
        explanation =
          (receipt.via || receipt.returnSource) === "parent"
            ? "A session started outside the checkout. Its file evidence matched one enrolled project. Parent sessions stay separate from sessions started inside the project."
            : (receipt.via || receipt.returnSource) === "checkout"
              ? "This record names a path in the current index. The file may have changed since the observation."
              : isPrompt
                ? receipt.brief
                  ? "A longer request paired goal wording with these topics. Long messages can include quotations and may be truncated. The projects below had nearby file activity. Check the original before assigning a goal to a project."
                  : (recorded === "main" ? "The request was recorded on the main thread."
                    : recorded === "legacy" ? "This older record has no thread attribution."
                    : "This short request came from the main thread or a legacy record with unknown authorship.") +
                    " Automation may appear here. The prompt text stays in the source database."
                : method ||
                  "This observation’s title matched a tracked topic. A topic match alone does not establish a project.",
        linked = (keys) =>
          keys
            .map((other) =>
              cite(
                other,
                (other[0] === "p" ? "Prompt" : "Observation") +
                  " #" +
                  other.slice(1),
              ),
            )
            .join(" "),
        decision = isPrompt ? null : decisionById.get(ref),
        title =
          decision?.title ||
          (!isPrompt && D.titles && receipt.projects?.length === 1
            ? Object.values(P[receipt.projects[0]].claims || {})
                .flat()
                .find((row) => row[0] === ref)?.[3]
            : null);
      let viewer = "";
      if (
        receipt.viewer &&
        Number.isInteger(D.viewerPort) &&
        D.viewerPort > 0 &&
        D.viewerPort <= 65535
      ) {
        const [platform, id] = receipt.viewer;
        if (
          ["claude", "codex"].includes(platform) &&
          /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(id)
        ) {
          const url =
            (options.integrated ? "" : "http://127.0.0.1:" + D.viewerPort + "/viewer")+
            "#/sessions/" +
            platform +
            "/" +
            id;
          viewer =
            '<div class="line"><a href="' +
            esc(url) +
            (options.integrated?'"':'" target="_blank"')+' rel="noopener noreferrer" referrerpolicy="no-referrer">Open full session in local viewer ↗</a><p><small>The viewer shows the broader conversation, which can contain private material outside this snapshot. Only open it on your own device with your local worker running.</small></p></div>';
        }
      }
      show($("#receiptBody"),'<div class="tag">Source evidence · ' +
        esc(seen) +
        '</div><h2 id="receiptName">' +
        name +
        " #" +
        ref +
        "</h2>" +
        (receipt.kind || receipt.role
          ? '<span class="pill">' +
            esc(receipt.kind || receipt.role) +
            "</span>"
          : "") +
        (receipt.topics || [])
          .map((x) => '<span class="pill">' + esc(x) + "</span>")
          .join("") +
        (title ? '<p class="note">' + esc(title) + "</p>" : "") +
        "<p>" +
        esc(explanation) +
        "</p>" +
        (receipt.file && !fileLocations(ref, receipt).some(([i, j]) => P[i].map.files[j] === receipt.file)
          ? "<p>Recorded path<br><code>" + esc(receipt.file) + "</code></p>"
          : "") +
        (receipt.projects || []).map((i) => go(i, P[i].name)).join(" ") +
        (isPrompt ? "" : mapButtons(ref, receipt)) +
        (receipt.signals || [])
          .map(
            ([label, sign]) =>
              '<div class="line"><b>' +
              esc(label) +
              "</b><p>" +
              (sign > 0 && receipt.wording?.[label]?.[1]?.length
                ? "Wording categories · " + receipt.wording[label][1].map(esc).join(", ")
                : sign > 0 ? "Matching phrase" : "Contrary phrase") +
              " · This session counts at most once. A contrary phrase takes precedence within the same session.</p></div>",
          )
          .join("") +
        (decision ? "<p><small>" + esc(decisionLocationText(decision)) + "</small></p>" : "") +
        (receipt.multiProject?.length && visibleTurn(key.slice(1), receipt)
          ? "<p><small>Several projects had file references after this request. It stays separate from requests linked to one project.</small></p>"
          : "") +
        (decision?.note
          ? "<blockquote>" +
            esc(decision.note.text) +
            "</blockquote><p><small>Reason wording from this observation’s " +
            esc(decision.note.field) +
            ". Check the original context before relying on it.</small></p>"
          : "") +
        (later.length && decision?.origin
          ? "<p>Later use of this path in the same checkout · " +
            linked(later) +
            "</p>"
          : "") +
        (previous.length
          ? "<p>Earlier evidence · " + linked(previous) + "</p>"
          : "") +
        (next.length
          ? "<p>Later evidence · " + linked(next) + "</p>"
          : "") +
        (previous.length || next.length
          ? "<p><small>Requests are paired with a file in the same turn before the next request. Paired observations share a session, file and specific terms. A sequence cannot establish cause or success.</small></p>"
          : "") +
        (receipt.editable && receipt.at
          ? recordControls(ref, receipt.at, Boolean(receipt.via), false)
          : "") +
        viewer);
      if (!dialog.open) dialog.showModal();
      dialog.scrollTop = 0;
      $("#closeReceipt").focus({ preventScroll: true });
    }
    function evidence(rows) {
      return (
        rows
          .map(
            ([id, d, k]) =>
              '<div class="line row">' +
              cite("o" + id) +
              "<small>" +
              esc(k) +
              " · " +
              esc(d) +
              "</small></div>",
          )
          .join("") || "<p>No directly attributed observations.</p>"
      );
    }
    function feedback(k) {
      let note = annotations[k];
      return (
        (note
          ? '<div class="note">Your correction · ' + esc(note) + "</div>"
          : "") +
        '<details><summary>Correct this interpretation</summary><textarea maxlength="500" aria-label="Local correction" placeholder="What should I remember instead?">' +
        esc(note || "") +
        '</textarea><button class="tint" data-note="' +
        esc(k) +
        '">Save note</button> <button data-remove="' +
        esc(k) +
        '">Remove</button><p>Stored in this browser for this file only. Does not modify source memories or assistant behavior.</p></details>'
      );
    }
    function chart() {
      let days = Object.keys(D.timeline).sort();
      if (!days.length) return "";
      let max = Math.max(...Object.values(D.timeline));
      return (
        '<div class="chart">' +
        days
          .map(
            (d) =>
              '<button aria-label="' +
              d +
              " · " +
              n(D.timeline[d]) +
              ' observations" title="' +
              d +
              " · " +
              n(D.timeline[d]) +
              '" style="height:' +
              Math.max(1, (D.timeline[d] * 100) / max) +
              '%" data-day="' +
              d +
              '"></button>',
          )
          .join("") +
        '</div><div class="row"><small>' +
        days[0] +
        "</small><small>" +
        days.at(-1) +
        '</small></div><p id="day">Choose a day to compare observations with session starts.</p>'
      );
    }
    const profiles = {
        ...(D.localOnly ? D.graph.preferenceOptions : {}),
        ...D.graph.preferences,
      },
      changes = {},
      edits = {};
    const suggestions = Object.fromEntries(
      Object.entries(profiles).map(([k, v]) => [k, v.suggestion]),
    );
    function accepted(label) {
      return changes[label] === "reset"
        ? undefined
        : changes[label]
          ? changes[label] === "confirm"
          : profiles[label].paused
            ? undefined
            : profiles[label].review?.confirmed;
    }
    let saving = false, feedbackStatus = "";
    function saveButton() {
      const count = Object.keys(changes).length;
      if (!options.savePreferences || !count) return "";
      return (
        '<p><button class="tint" type="button" data-save-preferences ' +
        (saving ? "disabled" : "") +
        ">" + (saving ? "Saving…" : "Save preferences · " + count) +
        "</button></p>"
      );
    }
    async function savePreferences() {
      if (!options.savePreferences || !Object.keys(changes).length || saving) return;
      clearPreview();
      saving = true;
      root.querySelectorAll("[data-save-preferences]").forEach(b => b.disabled = true);
      try {
        const reviews = await options.savePreferences({ ...changes });
        for (const label of Object.keys(changes)) {
          if (!Object.hasOwn(reviews, label)) throw new Error("Missing review");
          Object.assign(profiles[label], reviews[label]);
          delete changes[label];
        }
        feedbackStatus = "Saved to this local profile. Offline copies update on the next build.";
      } catch {
        feedbackStatus = "Could not verify this save. Refresh and check the latest choices before trying again.";
      } finally {
        saving = false;
        if (!listener.signal.aborted && tab === "Overview") {
          render();
          $("#reviewStatus")?.focus({ preventScroll: true });
          $("#reviewStatus")?.scrollIntoView({ block: "nearest" });
        }
      }
    }
    function preferenceButtons(label) {
      return ["confirm", "suppress", "reset"]
        .map((action) =>
          '<button type="button" class="tint" data-action="' +
          action + '" data-label="' + esc(label) + '">' +
          action[0].toUpperCase() + action.slice(1) + "</button>")
        .join(" ");
    }
    function savedExamples() {
      return Object.entries(profiles).filter(([label, v]) =>
        !changes[label] && accepted(label) === true && v.example);
    }
    function directPreferences(rows) {
      if (!rows.length) return "";
      const active = rows.some(([key, value]) => changes[key] || value.review);
      return (
        '<details id="preferenceOptions"' + (active ? " open" : "") +
        "><summary>Set a working preference</summary>" +
        "<p>These choices have no supporting requests in this profile. Choose only what you want me to do. Confirm sets your preference, Suppress withholds it and Reset clears your choice.</p>" +
        (D.history === "unavailable"
          ? "<p>Saved preferences wait for the memory database so I can check for conflicting requests.</p>"
          : "") +
        rows.map(([label, v]) => {
          const status = changes[label] ? "Pending · " + changes[label]
            : v.paused ? "Paused · review again"
            : !v.review ? "Unset"
            : v.review.confirmed ? "Confirmed by you" : "Suppressed";
          return '<div class="line" data-profile-choice="' + esc(label) + '"><div class="row"><b>' + esc(label) +
            '</b><span class="pill">' + esc(status) + "</span></div>" +
            "<p>" + esc(v.suggestion) + "</p>" +
            (v.counter ? "<p>Contrary requests in " + n(v.counter) +
              " sessions · " + v.conflicts.map(id => cite("p" + id)).join(" ") + "</p>" : "") +
            preferenceButtons(label) + (changes[label] ? saveButton() : "") + "</div>";
        }).join("") +
        "</details>"
      );
    }
    function workspaceLink(label, value) {
      if (!options.navigation?.reviewWorkspace || D.localOnly || !value.current ||
          value.paused || accepted(label) === false) return "";
      return '<button type="button" class="tint" data-review-workspace="' + esc(label) +
        '" aria-label="Review ' + esc(label) + ' in local workspace"' +
        (editCount() || saving ? " disabled" : "") + '>Review in local workspace →</button>';
    }
    function focusWorkspaceChoice() {
      const label = options.navigation?.focusPreference;
      if (!label || !D.localOnly || tab !== "Overview") return;
      const row = Array.from(root.querySelectorAll("[data-profile-choice]"))
        .find(el => el.dataset.profileChoice === label);
      const note = document.createElement("p");
      note.id = "workspaceReview";
      note.textContent = !row
        ? "This workspace has no matching setting in its current profile. Nothing changed."
        : "Local workspace · No evidence or choices were copied from your portfolio. " +
          (options.delivery === "continuity"
            ? "If you confirm and save, a relevant preference can reach your model."
            : options.delivery === "preview"
              ? "If you confirm and save, you can try it in Resume. Automatic recall is off."
              : "Review this workspace’s own choice below.");
      const parent = row?.closest("details");
      if (parent) parent.open = true;
      const evidence = row?.querySelector("details");
      if (evidence) evidence.open = true;
      (row || $("#view")).prepend(note);
      const target = row || note;
      target.classList.add("reviewTarget");
      target.tabIndex = -1;
      target.focus({ preventScroll: true });
      target.scrollIntoView({ block: "center" });
    }
    const periods = D.insights?.practicePeriods;
    function practiceShare(bucket, label) {
      if (!bucket.sessions) return "No eligible sessions";
      const count = bucket.votes[label]?.positive || 0;
      return n(count) + " of " + n(bucket.sessions) + " sessions (" +
        pct(count, bucket.sessions) + ")";
    }
    function practiceComparison(rows) {
      if (!periods || !periods.prior.sessions || !periods.recent.sessions) return "";
      const { prior, recent, overlap } = periods;
      const example = rows.find(([label, value]) => value.current && value.supported &&
        accepted(label) !== false && !value.paused &&
        prior.votes[label]?.positive && recent.votes[label]?.positive);
      if (!example) return "";
      const [label] = example;
      return '<div id="practiceComparison" class="note"><b>Compare the share of sessions</b><p>' +
        esc(label) + " · " + practiceShare(prior, label) + " in the earlier 14 days and " +
        practiceShare(recent, label) + " in the latest 14 days.</p>" +
        "<small>Activity and projects can change. " + n(overlap) +
        (overlap === 1 ? " session appears" : " sessions appear") +
        ' in both periods. This comparison alone cannot establish a change in preference.</small>' +
        '<p><button type="button" class="tint" data-compare-practice="' + esc(label) +
        '">Check both periods →</button></p></div>';
    }
    function practiceHistory(label) {
      if (!periods) return "";
      return ["prior", "recent"].map(key => {
        const bucket = periods[key], vote = bucket.votes[label];
        const positive = vote?.positive || 0, contrary = vote?.contrary || 0;
        const examples = (sign) => (vote?.examples || [])
          .filter(([, , direction]) => sign === direction)
          .map(([ref]) => cite("p" + ref)).join(" ");
        return '<div class="line" data-practice-period="' + key + '"><b>' +
          (key === "prior" ? "Earlier 14 days" : "Latest 14 days") + "</b><p>" +
          practiceShare(bucket, label) + " " + examples(1) + "</p>" +
          (bucket.sessions
            ? '<div class="bar"><i style="width:' + pct(positive, bucket.sessions) +
              '"></i></div><small>' + n(contrary) + " contrary " + examples(-1) + "</small>"
            : "") + "</div>";
      }).join("") +
        "<p><small>Each session counts once per period among sessions with eligible short requests. Contrary wording takes priority within that period. The overall count uses one vote for the full history.</small></p>";
    }
    function requestRates() {
      if (!periods) return "<p>Rebuild the profile to compare eligible sessions in each period.</p>";
      const {prior, recent} = periods;
      const labels = Object.keys(profiles).filter(k => prior.votes[k] || recent.votes[k]);
      if (!labels.length) return "<p>No matching requests in these periods.</p>";
      const rate = (group, k) => group.sessions
        ? pct(group.votes[k]?.positive || 0, group.sessions) : "No sessions";
      return "<p>Share of sessions with supporting requests. Earlier 14 days (" +
        n(prior.sessions) + " eligible) → latest 14 days (" + n(recent.sessions) +
        " eligible). A change in projects or capture volume can affect both periods.</p>" +
        labels.sort((a, b) => profiles[b].frequency - profiles[a].frequency)
          .map(k => '<details class="line requestRate"><summary>' + esc(k) +
            " · " + rate(prior, k) + " → " + rate(recent, k) + "</summary>" +
            practiceHistory(k) + "</details>").join("");
    }
    function requestWording(label, total) {
      const row = D.practiceCoverage?.[label]?.wording;
      if (!row || row.main + row.legacyOnly !== total || !row.cues?.length) return {};
      const items = [];
      for (const cue of row.cues) {
        const key = "p" + cue.example;
        const prompt = D.citations?.[key];
        if (!prompt?.signals?.some(([k, sign]) => k === label && sign === 1) ||
            !prompt.wording?.[label]?.[1]?.includes(cue.name) ||
            !(0 <= cue.alone && cue.alone <= cue.sessions && cue.sessions <= total)) return {};
        items.push('<div class="line"><b>' + esc(cue.name) + "</b> · " +
          n(cue.sessions) + (cue.sessions === 1 ? " session" : " sessions") +
          "<br>" + (cue.alone ? "Only match in " + n(cue.alone) +
            (cue.alone === 1 ? " session" : " sessions") : "Always appeared with another category") + " · " +
          cite(key, "Request #" + cue.example) + "</div>");
      }
      const dominant = row.cues.find(cue => cue.alone > total / 2);
      return {
        dependsOnLegacy: row.mainSupported === false,
        summary: dominant && total > 1 ? '<p class="wordingSummary">' + n(dominant.alone) + " of " + n(total) +
          " sessions matched only the “" + esc(dominant.name) + "” category.</p>" : "",
        detail: '<div class="requestWording"><b>What matched</b>' +
          "<p>A request can apply to a single task. Categories describe the wording that triggered this suggestion. " +
          "They give no permission to act. Each session can match several categories.</p>" +
          "<p>" + n(row.main) + (row.main === 1 ? " session" : " sessions") +
          " had a match on the main thread." +
          (row.legacyOnly ? " In " + n(row.legacyOnly) + (row.legacyOnly === 1 ? " session" : " sessions") +
            " the only matches came from older records with unknown authorship." : "") +
          "</p>" + items.join("") + "</div>",
      };
    }
    function practiceProjects(label) {
      const coverage = D.practiceCoverage?.[label];
      const total = profiles[label]?.frequency;
      if (!coverage || !total) return "";
      const stale = "<p>Rebuild this profile to update the project evidence after a change.</p>";
      const examples = [];
      for (const row of coverage.examples) {
        const project = P[row.project];
        if (!project) return stale;
        const records = [];
        for (const [key, sign, wording] of [["support", 1, "Supporting"], ["opposition", -1, "Contrary"]]) {
          if (!row[key]) continue;
          const [count, pid, oid] = row[key];
          const prompt = D.citations?.["p" + pid], event = D.citations?.["o" + oid];
          if (isHidden(oid) || !prompt?.signals?.some(([k, s]) => k === label && s === sign) ||
              !prompt.next?.includes("o" + oid) || !event?.previous?.includes("p" + pid) ||
              event.basis !== "file" || event.projects?.length !== 1 || event.projects[0] !== row.project ||
              !(prompt.at > 0 && prompt.at < event.at && event.at - prompt.at < 3600000 && event.at <= D.asOf)) {
            return stale;
          }
          records.push("<p>" + wording + " · " + n(count) + (count === 1 ? " session" : " sessions") +
            "<br>" + esc(date(prompt.at / 1000)) + " · " + cite("p" + pid, "Request #" + pid) +
            " → " + cite("o" + oid, "File record #" + oid) + "</p>");
        }
        examples.push('<div class="line">' + go(row.project, project.name) + records.join("") + "</div>");
      }
      const { sessions, projects, repeated, multiple, contrary } = coverage;
      return '<details class="projectEvidence"><summary>Where this came up · ' +
        n(sessions) + " of " + n(total) + " supporting sessions linked to files</summary>" +
        (projects ? "<p>Requests matched file activity in " + n(projects) +
          (projects === 1 ? " project group." : " project groups.") +
          (repeated ? " The pattern appeared in multiple sessions in " + n(repeated) +
            (repeated === 1 ? " group." : " groups.") : " No group had a repeat match.") + "</p>"
          : "<p>There is too little file evidence to tie this preference to a project.</p>") +
        (coverage.private === 1
          ? "<p>One private repository had a match" +
            (coverage.privateRepeated ? " in multiple sessions." : " in a single session.") + "</p>"
          : coverage.private ? "<p>Of " + n(coverage.private) + " private repositories with a match, " +
            (coverage.privateRepeated ? n(coverage.privateRepeated) : "none") +
            " had matches in multiple sessions.</p>" : "") +
        (multiple ? "<p>" + n(multiple) + (multiple === 1 ? " supporting session" : " supporting sessions") +
          " involved several groups.</p>" : "") +
        (contrary ? "<p>" + n(contrary) + (contrary === 1 ? " session" : " sessions") +
          " linked a contrary request to file activity.</p>" : "") +
        "<small>A match requires file activity in one group in the same turn as the request. " +
        "Each example shows the latest match. A match alone cannot establish a project rule.</small>" +
        examples.join("") +
        (coverage.omitted ? "<small>Additional groups omitted · " + n(coverage.omitted) + "</small>" : "") +
        "</details>";
    }
    function patterns() {
      if (!Object.keys(profiles).length)
        return card(
          '<div id="preferenceSection" class="tag">Working preferences</div><h2>No suggested preferences yet</h2><p>Claude-Mem looks for recurring short requests in the sessions you include. To enable local analysis, rebuild with <code>--include-history</code>. No profile text is sent to a provider by this report.</p>' +
            reviewPanel(),
        );

      const rows = Object.entries(profiles).filter(([, v]) => v.frequency > 0).sort(
        (a, b) => b[1].frequency - a[1].frequency,
      );
      const direct = Object.entries(profiles).filter(([, v]) => v.frequency === 0);
      return card(
        '<div id="preferenceSection" class="tag">Working preferences · Review</div><h2>How I would adapt the next session</h2>' +
          (rows.length ? "<p>Counts use one vote per session across " + n(D.requestSessions) +
            " sessions with short prompts. A phrase can be a one-off request. These suggestions grant no permissions.</p>"
            : "<p>No preferences inferred yet. You can set one directly without granting any permissions.</p>") +
          practiceComparison(rows) +
          (options.navigation?.reviewWorkspace && !D.localOnly
            ? "<p>Open the matching setting in your local workspace to review it there. Your evidence and choices stay separate." +
              (editCount() ? " Save pending changes or refresh to discard them before opening a workspace setting." : "") + "</p>"
            : "") +
          (options.savePreferences
            ? '<p id="reviewStatus" tabindex="-1" aria-live="polite">' +
              esc(feedbackStatus || (!D.localOnly
                ? "Saved preferences stay in this portfolio. They do not enable automatic recall."
                : options.delivery === "preview"
                  ? "Saved choices apply across this workspace. Try a relevant prompt in Resume. Automatic recall stays off."
                  : "Saved choices apply across this workspace. With automatic continuity enabled a relevant preference can reach your model.")) +
              "</p>" + saveButton() +
              (options.preview && savedExamples().length ? nav("Resume", "Try a saved preference") : "")
            : "") +
          rows
            .map(([label, v]) => {
              const approved = accepted(label);
              const wording = requestWording(label, v.frequency);
              const reliesOnLegacy = v.supported && wording.dependsOnLegacy;
              const status =
                approved === true
                  ? "Confirmed"
                  : approved === false
                    ? "Suppressed"
                    : v.paused && !changes[label]
                      ? "Paused · review again"
                      : !v.current
                        ? "Stale or contradicted"
                        : reliesOnLegacy
                          ? "Depends on older records"
                          : v.supported
                            ? "Repeated wording"
                            : "Limited evidence";
              return (
                '<div class="line" data-profile-choice="' + esc(label) + '"><div class="row"><b>' +
                esc(label) +
                '</b><span class="pill">' +
                (changes[label] ? "Pending · " + esc(changes[label]) : status) +
                "</span></div>" +
                (changes[label] ? saveButton() : "") +
                "<small>" +
                n(v.frequency) +
                " sessions · " +
                n(v.days) +
                " days · " +
                n(v.counter) +
                " contrary signals</small>" +
                "<p>" +
                esc(annotations["request " + label] || v.suggestion) +
                "</p>" +
                (wording.summary || "") +
                (reliesOnLegacy ? "<p>Without support from records of unknown authorship, this pattern falls below the evidence threshold. All contrary requests still count.</p>" : "") +
                workspaceLink(label, v) +
                (v.paused && !changes[label]
                  ? "<p>Your confirmation is paused. Check for a later contrary request or an inconsistent date before confirming again.</p>"
                  : "") +
                "<details><summary>Evidence and controls</summary><p>First match " +
                esc(v.first || "—") +
                " · Last match " +
                esc(v.last || "—") +
                "</p>" +
                (wording.detail || "") +
                practiceHistory(label) +
                "<small>Matching prompt IDs across all dates</small><br>" +
                v.examples.map((id) => cite("p" + id)).join("") +
                (v.conflicts.length
                  ? "<p>Recent contrary prompt IDs · " +
                    v.conflicts.map((x) => cite("p" + x)).join(" ") +
                    "</p>"
                  : "") +
                '<p>Review the original suggestion</p><div class="note">' +
                esc(v.suggestion) +
                "</div>" +
                preferenceButtons(label) +
                "</details>" +
                (D.practiceCoverage?.[label]
                  ? '<div data-practice-projects="' + esc(label) + '">' + practiceProjects(label) + '</div>'
                  : "") +
                feedback("request " + label) +
                "</div>"
              );
            })
            .join("") +
          directPreferences(direct) +
          reviewPanel(),
      );
    }
    function reviewPanel() {
      return (
        previousChoices() +
        (D.localOnly
          ? "<p>A pin can supply a verified file when you ask to resume a checkout. Test it with <code>claude-mem deepwiki preview</code> inside that checkout. Only automatic continuity can send it to a model.</p>"
          : "<p>Portfolio choices apply to this local profile. They do not activate recall for individual checkouts.</p>") +
        "<p>Hiding withholds a record from personal recall and removes its links on the next build. Source memories and earlier exports are preserved.</p>" +
        (options.savePreferences
          ? "<p>Save a record choice beside the evidence or save your preferences above. Personal notes stay in this browser.</p>"
          : "<p>Review choices stay on this page until you export and import the file. Notes stay in this browser. Only the enrolled workspace review can affect automatic recall with continuity enabled.</p>") +
        '<button id="export" class="tint" ' +
        (!editCount() ? "disabled" : "") +
        ">Export review · " +
        editCount() +
        "</button><p><code>lab/repo/run deepwiki preferences import ~/Downloads/cmem-review.json" +
        (D.localOnly ? " --workspace" : "") +
        "</code></p><small>Rebuild the dashboard after import. Reset removes a previous choice.</small>"
      );
    }
    function editCount() {
      return Object.keys(changes).length + Object.keys(edits).length;
    }
    function savedChoice(id) {
      const choice = D.recordChoices?.[id];
      const at = D.citations?.["o" + id]?.at;
      return choice && (!at || at === choice.at) ? choice.action : undefined;
    }
    function isHidden(id) {
      return (edits[id]?.action || savedChoice(id)) === "hide";
    }
    function recordStatus(id, message = "") {
      const pending = edits[id]?.action;
      const saved = savedChoice(id);
      if (!pending) return esc(message || (saved ? "Saved " + saved : ""));
      const cancel = '<button class="tint" type="button" data-cancel-record="' + id + '">Cancel</button> ';
      if (!options.saveRecord)
        return cancel + "Pending " + esc(pending) + " · Export your review in Overview";
      const label = { pin: "Save pin", hide: "Save hide", reset: "Save reset" }[pending];
      const info = {
        pin: "Only an enrolled workspace with continuity enabled can recall this file.",
        hide: "Removes this evidence from personal recall. Rebuild to update the snapshot. The source stays intact.",
        reset: "Removes the earlier choice. A hidden record may need a new scan to return.",
      }[pending];
      return (
        '<button class="tint" type="button" data-save-record="' + id + '">' +
        label + "</button> " +
        cancel +
        "<small>" + esc(message || info) + "</small>"
      );
    }
    function updateRecord(id, message) {
      root.querySelectorAll("[data-review-workspace], [data-find-checkout]").forEach(node => {
        node.disabled = Boolean(editCount() || saving);
      });
      if ($("#export")) {
        $("#export").disabled = !editCount();
        $("#export").textContent = "Export review · " + editCount();
      }
      root.querySelectorAll('[data-locations-for="' + id + '"]').forEach((node) => {
        node.hidden = isHidden(id);
      });
      root.querySelectorAll("[data-practice-projects]").forEach(node => {
        const label = node.dataset.practiceProjects;
        if (D.practiceCoverage[label].examples.some(row =>
          row.support?.[2] === Number(id) || row.opposition?.[2] === Number(id))) {
          show(node, practiceProjects(label));
        }
      });
      if (tab === "Files" && fileFocus) renderFile();
      if (tab === "History" && $("#fileReturns")) show($("#fileReturns"), fileReturns());
      if ($("#multiHistory")) updateMultiHistory();
      if ($("#multiProjectEntry")) show($("#multiProjectEntry"), multiProjectEntry(selected));
      const mapped = $('#decisionMode option[value="mapped"]');
      if (mapped) mapped.textContent = mappedLabel();
      root.querySelectorAll('[data-choice="' + id + '"]').forEach((node) => {
        show(node, recordStatus(id, message));
      });
    }
    async function saveRecord(id) {
      if (saving || !edits[id] || !options.saveRecord) return;
      const { at, action } = edits[id];
      clearPreview();
      saving = true;
      let message;
      try {
        const records = await options.saveRecord({ ref: Number(id), at, action });
        if (!records || (action === "reset"
          ? Object.hasOwn(records, id)
          : records[id]?.at !== at || records[id]?.action !== action))
          throw new Error("Missing record confirmation");
        D.recordChoices = records;
        delete edits[id];
        message = {
          pin: "Saved pin. Recall still checks the source and current file.",
          hide: "Saved hide. Rebuild to update this snapshot.",
          reset: "Reset saved. Rebuild to restore previously hidden evidence.",
        }[action];
      } catch {
        message = "Could not verify this save. Refresh and review the latest evidence before trying again.";
      } finally {
        saving = false;
        if (!listener.signal.aborted) {
          updateRecord(id, message);
          if (tab === "Resume" && !edits[id]) {
            if (action === "hide") populateResume();
            showPinExample(Number(id), message);
          }
        }
      }
    }
    function recordControls(id, at, pinnable = false, inspectable = true) {
      if (
        !D.reviewScope ||
        !Number.isSafeInteger(id) ||
        !Number.isSafeInteger(at)
      )
        return "";
      const button = (action, text) =>
        '<button type="button" class="tint" data-ref="' +
        id +
        '" data-at="' +
        at +
        '" data-state="' +
        action +
        '">' +
        text +
        "</button>";
      const editable = !options.saveRecord || D.citations?.["o" + id]?.editable;
      return (
        '<div class="recordTools">' +
        (inspectable && D.citations?.["o" + id]
          ? cite("o" + id, "Inspect #" + id)
          : "") +
        (pinnable && D.localOnly && editable
          ? D.citations?.["o" + id]?.pending
            ? "<small>Waiting for the recall index. Rebuild the local profile after the next update to pin this record.</small>"
            : button("pin", "Pin for next session")
          : "") +
        (editable ? button("hide", "Hide record") : "") +
        button("reset", "Reset") +
        '<p data-choice="' + id + '" aria-live="polite">' +
        recordStatus(id) +
        "</p></div>"
      );
    }
    function previousChoices() {
      const choices = Object.entries({ ...D.recordChoices, ...edits });
      if (!choices.length) return "";
      return (
        '<details id="recordReview"' + (Object.keys(edits).length ? " open" : "") +
        '><summary>Record choices · ' +
        n(choices.length) +
        "</summary>" +
        choices
          .map(
            ([id, v]) =>
              "<p>Observation #" +
              esc(id) +
              "</p>" +
              recordControls(Number(id), v.at),
          )
          .join("") +
        "</details>"
      );
    }
    function download() {
      const a = document.createElement("a"),
        url = URL.createObjectURL(
          new Blob(
            [
              JSON.stringify({
                version: 3,
                scope: D.reviewScope,
                asOf: D.asOf,
                choices: changes,
                records: edits,
              }),
            ],
            {
              type: "application/json",
            },
          ),
        );
      a.href = url;
      a.download = "cmem-review.json";
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 500);
    }
    function projectStage(p) {
      if (!p.latest || p.latest > D.created) return "Unknown";
      let days = (D.created - p.latest) / 86400;
      return days <= 30
        ? "Recent commits"
        : days > 180
          ? "Dormant"
          : "Earlier commits";
    }
    function reviewTimeline(projects) {
      const months = {};
      for (const project of projects) {
        for (const [, , stamp, merged, before] of project.reviews.evidence) {
          if (!merged) continue;
          const month = date(stamp / 1000).slice(0, 7);
          const bucket = (months[month] ??= [0, 0]);
          bucket[1]++;
          if (before.length) bucket[0]++;
        }
      }
      if (!Object.keys(months).length) return "";
      return (
        "<details><summary>Review rates by opening month</summary><p>Among merged pull requests opened by your account that month, how many had a review by another account before merge? Changes in the project mix can shift these rates.</p>" +
        Object.keys(months)
          .sort()
          .reverse()
          .map((month) => {
            const [count, total] = months[month];
            return (
              '<div class="row"><b>' +
              esc(month) +
              "</b><small>" +
              n(count) +
              " of " +
              n(total) +
              " · " +
              pct(count, total) +
              '</small></div><div class="bar"><i style="width:' +
              pct(count, total) +
              '"></i></div>'
            );
          })
          .join("") +
        "</details>"
      );
    }
    function reviewSamples() {
      const status = D.reviewSamples;
      if (!status) return "";
      if (!status.checked)
        return card(
          '<div class="tag">GitHub reviews</div><h2>No review sample available</h2><p>' +
            esc(status.state) +
            ". Confirm that the selected GitHub account and GitHub CLI match. Missing requests are excluded from behavior counts.</p>",
        );
      const projects = P.filter((p) => p.reviews),
        total = sum(projects, (p) => p.reviews.total);
      const tally = (k) => sum(projects, (p) => p.reviews.counts[k] || 0),
        merged = tally("merged");
      const withMerges = projects.filter((p) => p.reviews.counts.merged),
        withPrior = withMerges
          .filter((p) => p.reviews.counts.before)
          .sort((a, b) => b.reviews.counts.before - a.reviews.counts.before),
        top = withPrior.slice(0, 2),
        largest = sum(top, (p) => p.reviews.counts.before);
      return grid(
        card(
          '<div class="tag">GitHub · Explicit sample</div><h2>Before merging your own pull requests</h2><p>Checked ' +
            n(status.checked) +
            " of " +
            n(status.scope) +
            " approved personal repositories. Of " +
            n(tally("sample")) +
            " sampled pull requests, your account opened " +
            n(tally("authored")) +
            " and " +
            n(merged) +
            " of those merged.</p>" +
            (merged
              ? "<p>Another account submitted a review before merge on <b>" +
                n(tally("before")) +
                " of " +
                n(merged) +
                "</b>.</p>" +
                '<div class="bar"><i style="width:' +
                pct(tally("before"), merged) +
                '"></i></div>' +
                "<small>" +
                pct(tally("before"), merged) +
                " reviewed · " +
                n(tally("accountBefore")) +
                " by a GitHub user account · " +
                n(tally("botBefore")) +
                " by a GitHub bot</small>" +
                "<p>" +
                n(tally("onlyBot")) +
                " had only bot reviews in the available pre-merge records. " +
                n(merged - tally("before")) +
                " had no recorded review by another account before merge.</p>" +
                "<small>Categories can overlap. Accounts can run automations. Missing reviews can reflect sampling, comments elsewhere or deleted records.</small>" +
                (withMerges.length > 1
                  ? '<div class="line"><h3>Check the project before assuming a workflow</h3><p>Pre-merge reviews appeared in ' +
                    n(withPrior.length) +
                    " of " +
                    n(withMerges.length) +
                    " projects where your account opened a merged pull request." +
                    (withPrior.length > 2
                      ? " The two projects with the most reviewed pull requests account for " +
                        n(largest) +
                        " of " +
                        n(tally("before")) +
                        " cases."
                      : "") +
                    "</p>" +
                    top
                      .map(
                        (p) =>
                          go(P.indexOf(p), p.name) +
                          " <small>" +
                          n(p.reviews.counts.before) +
                          " of " +
                          n(p.reviews.counts.merged) +
                          "</small><br>",
                      )
                      .join("") +
                    "</div>"
                  : "") +
                reviewTimeline(projects)
              : "<p>No merged pull requests from this account were available to assess.</p>"),
        ),
        card(
          '<div class="tag">Your account as reviewer</div><h2>' +
            (tally("reviewed")
              ? n(tally("reviewed")) +
                " pull requests reviewed for other accounts"
              : "No submissions found on other accounts’ work") +
            "</h2>" +
            (tally("reviewed")
              ? "<p>Submitted reviews on pull requests opened by other accounts</p>" +
                bars(
                  [
                    ["Approved", "APPROVED"],
                    ["Requested changes", "CHANGES_REQUESTED"],
                    ["Commented", "COMMENTED"],
                    ["Dismissed", "DISMISSED"],
                  ]
                    .map(([k, key]) => [k, tally(key)])
                    .filter(([, v]) => v)
                    .sort((a, b) => b[1] - a[1]),
                )
              : "<p>No such submitted review in this sample. This cannot establish whether you review code elsewhere.</p>") +
            "<details><summary>Review evidence by project</summary>" +
            projects
              .filter((p) => p.reviews.evidence.length)
              .sort(
                (a, b) => b.reviews.evidence.length - a.reviews.evidence.length,
              )
              .map(
                (p) =>
                  '<div class="line">' +
                  go(P.indexOf(p), p.name) +
                  "<br><small>" +
                  n(p.reviews.counts.authored || 0) +
                  " opened · " +
                  n(p.reviews.counts.reviewed || 0) +
                  " reviewed on other accounts’ work</small></div>",
              )
              .join("") +
            "</details>" +
            "<p><small>" +
            n(tally("sample")) +
            " of " +
            n(total) +
            " pull requests · up to 220 most recently updated per repository, last 20 review records each. " +
            n(tally("partial")) +
            " have more review records. Captured " +
            esc(date(status.at / 1000)) +
            ". The review query used " +
            n(status.requests) +
            " GitHub requests and " +
            n(status.points) +
            " GraphQL points. Counts cannot establish review quality or a preferred process.</small></p>",
        ),
      );
    }
    function reviewExamples(p) {
      const r = p.reviews;
      if (!r) return "";
      const c = r.counts;
      return (
        '<details id="reviewExamples"><summary>GitHub reviews · ' +
        n(c.sample || 0) +
        " of " +
        n(r.total) +
        " pull requests sampled</summary><p>Activity linked to your signed-in account. Dates mark creation for your own work or the most recent sampled review you submitted on someone else’s work.</p>" +
        (c.merged
          ? "<p>" +
            n(c.before || 0) +
            " of " +
            n(c.merged) +
            " merged requests had reviews by another account before merge. " +
            n(c.onlyBot || 0) +
            " had only bot reviews in the available pre-merge records.</p>"
          : "") +
        reviewTimeline([p]) +
        (r.evidence
          .map(
            ([num, role, stamp, merged, before]) =>
              '<div class="line"><b>PR #' +
              n(num).replaceAll(",", "") +
              "</b> · " +
              esc(role) +
              " · " +
              esc(date(stamp / 1000)) +
              (merged
                ? "<br><small>Merged · " +
                  (before.length
                    ? "Prior review by " +
                      esc(
                        before
                          .map((k) =>
                            k === "account"
                              ? "a GitHub user"
                              : k === "bot"
                                ? "a GitHub bot"
                                : "an unknown account",
                          )
                          .join(", "),
                      )
                    : "No prior review found in this sample") +
                  "</small>"
                : "") +
              "</div>",
          )
          .join("") ||
          "<p>No activity linked to your account in these records.</p>") +
        "<small>Only PR numbers, roles, dates and aggregate counts appear here. No titles or review text were requested.</small></details>"
      );
    }
    function sampled(p) {
      const a = p.activity;
      if (!a) return "";
      return (
        "<details><summary>Contributions in " +
        n(a.sample) +
        " sampled commits</summary><p>" +
        n(a.contributors) +
        " distinct " +
        (p.scope === "remote"
          ? "linked GitHub accounts"
          : "author email addresses") +
        " across " +
        n(a.attributed) +
        " attributable commits. The largest contributor accounts for " +
        pct(a.largest, a.attributed) +
        " of attributed commits.</p>" +
        (a.account == null
          ? ""
          : "<p>" + n(a.account) + " linked to the signed-in account.</p>") +
        "<small>Up to 50 commits at this revision, including merges. A person may have several identities. No author identities are stored.</small>" +
        bars([...a.weeks].sort((a, b) => b[1] - a[1])) +
        "</details>"
      );
    }
    function claimList(p) {
      return Object.entries(p.claims || {})
        .map(
          ([kind, rows]) =>
            "<details><summary>" +
            esc(kind) +
            " · " +
            n(rows.length) +
            " records</summary>" +
            rows
              .map(
                ([id, day, path, title, at]) =>
                  '<div class="line"><small>#' +
                  esc(id) +
                  " · " +
                  esc(day) +
                  "</small><p>" +
                  esc(title) +
                  "</p><code>" +
                  esc(path) +
                  "</code>" +
                  recordControls(id, at) +
                  "</div>",
              )
              .join("") +
            "<p>Local observation titles describe past reports. Check the source and current implementation before relying on them.</p></details>",
        )
        .join("");
    }
    function recentWork() {
      return P.filter((p) => p.work?.recent).sort(
        (a, b) =>
          b.work.recent - a.work.recent ||
          b.work.last.localeCompare(a.work.last) ||
          (b.requestCount || 0) - (a.requestCount || 0),
      );
    }
    // A busy parent is poor evidence for any one of its repositories.
    // Show the latest dated pairs without treating them as assignments.
    function nestedActivity(parent, compact) {
      if (!parent.children?.length) return "";
      const day = 86400000;
      const rows = parent.children.flatMap((index) => {
        const project = P[index];
        if (!project?.recentRequestSessions || !project.lastRequest) return [];
        const [stamp, pid, at, oid] = project.lastRequest;
        const prompt = D.citations?.["p" + pid];
        const observation = D.citations?.["o" + oid];
        if (
          !Number.isSafeInteger(stamp) || !Number.isSafeInteger(at) ||
          !(D.asOf - 14 * day < stamp && stamp < at && at <= D.asOf) ||
          prompt?.at !== stamp || observation?.at !== at ||
          !prompt.next?.includes("o" + oid) ||
          observation.basis !== "file" ||
          !observation.projects?.includes(index) || isHidden(oid)
        ) return [];
        return [{ project, index, stamp, pid, oid }];
      }).sort((a, b) => b.stamp - a.stamp || a.index - b.index);
      if (!rows.length)
        return compact ? "<p>This workspace contains " + n(parent.children.length) +
          " indexed projects. Check the specific checkout before choosing where to resume.</p>" : "";
      const today = rows.filter((r) => r.stamp > D.asOf - day).length;
      const cards = rows.slice(0, compact ? 1 : rows.length).map(({ project, index, stamp, pid, oid }) =>
        '<div class="line nestedRequest">' +
        go(index, project.name) + " " +
        '<button class="tint" data-brief="' + index + '">Build a brief →</button>' +
        "<p><small>Last linked request · " +
        new Date(stamp).toISOString().slice(0, 16).replace("T", " ") +
        " UTC · " + n(project.recentRequestSessions) + " sessions in 14 days</small></p>" +
        cite("p" + pid, "Request #" + pid) + " → " +
        cite("o" + oid, "File record #" + oid) + "</div>"
      ).join("");
      return (
        '<section class="nestedActivity"><h3>Inside this workspace</h3><p>' +
        n(rows.length) + " of " + n(parent.children.length) +
        " nested projects had a request followed by a file reference in the last 14 days. " +
        n(today) + " in the 24 hours before this snapshot.</p>" +
        (compact ? "<small>Most recent match · Check the evidence before resuming.</small>" : "") +
        cards + "</section>"
      );
    }
    function focusPanel() {
      const p = recentWork()
        .filter((v) => v.recentRequestSessions > 0 && v.files)
        .sort(
          (a, b) =>
            b.recentRequestSessions - a.recentRequestSessions ||
            b.work.last.localeCompare(a.work.last),
        )[0];
      if (!p || D.fileHistory?.records) return "";
      const w = p.work,
        i = P.indexOf(p);
      const suggested = Object.entries(profiles)
        .filter(
          ([label, x]) =>
            x.supported && x.current && !x.paused && accepted(label) !== false &&
            (accepted(label) === true || !requestWording(label, x.frequency).dependsOnLegacy),
        )
        .sort((a, b) => b[1].frequency - a[1].frequency)
        .slice(0, 2);
      return grid(
        card(
          '<div class="tag">Fresh session · Starting point</div><h2>' +
            esc(p.name) +
            " had file activity after a request in " +
            n(p.recentRequestSessions) +
            " recent sessions</h2><p>Earlier 14 days → latest 14 days · " +
            n(p.priorRequestSessions) +
            " → " +
            n(p.recentRequestSessions) +
            ". This is a place to pick up work based on distinct sessions with a short request followed by file evidence. Automated requests can appear here.</p><p>Latest file evidence " +
            esc(w.last) +
            " · " +
            n(p.requestCount || 0) +
            " short requests linked across the full sample.</p>" +
            '<button class="tint" data-brief="' +
            i +
            '">Build a brief →</button> ' +
            go(i, p.children?.length ? "Check workspace" : "Check evidence") +
            nestedActivity(p, true),
          "accent",
        ),
        card(
          '<div class="tag">What I would check first</div><h2>How much should an assistant take on?</h2>' +
            (suggested
              .map(
                ([label, x]) =>
                  '<div class="line"><b>' +
                  esc(label) +
                  "</b><p>" +
                  esc(x.suggestion) +
                  "</p><small>" +
                  n(x.frequency) +
                  " supporting sessions · " +
                  n(x.counter) +
                  " contrary · " +
                  (accepted(label) === true
                    ? "Confirmed in this review"
                    : "Needs your review") +
                  "</small>" + (requestWording(label, x.frequency).summary || "") + "</div>",
              )
              .join("") ||
              "<p>There is too little current evidence to suggest a working preference.</p>") +
            '<p>These patterns can guide a conversation. They never grant permissions.</p><button class="tint" id="seePatterns">Review preferences ↓</button>',
        ),
      );
    }
    function goalExcerpt([id, day, topics, matches]) {
      return (
        '<div class="line goal"><small>' +
        esc(day) +
        " · Prompt " +
        cite("p" + id) +
        "</small><h3>" +
        esc(topics.join(" · ")) +
        "</h3><p>" +
        (matches.length > 1
          ? "More than one project had file activity in this turn. Choose where to pick up."
          : matches.length === 1
            ? "One project matched the eligible file references in this turn. Check the match before resuming."
            : "No clear match to a small set of projects in this turn.") +
        "</p>" +
        matches
          .map(
            ([i, oid]) =>
              "<p>" +
              go(i, P[i].name) +
              " " +
              cite("o" + oid, "File evidence #" + oid) +
              ' <button class="tint" data-brief="' +
              i +
              '">Build a brief →</button></p>',
          )
          .join("") +
        "</div>"
      );
    }
    function goalPanel(all = false) {
      const items = D.insights?.briefs;
      if (!items?.length) return "";
      return card(
        '<div class="tag">Goal wording · Check the source</div><h2>' +
          (all
            ? "Topics near stated goals"
            : "What did you want to carry forward?") +
          "</h2>" +
          items
            .slice(0, all ? 8 : 1)
            .map(goalExcerpt)
            .join("") +
          "<p><small>Only the topic labels are kept from the passage. A long brief can quote someone else or describe an earlier aim. A file link means activity within an hour, before the next recorded prompt.</small></p>" +
          (!all && items.length > 1
            ? nav("History", "Check earlier goal wording")
            : ""),
      );
    }
    function combinedPatterns(all = false) {
      const eligible = (name) =>
        profiles[name] && !profiles[name].paused && accepted(name) !== false;
      const pairs = (D.practicePairs || []).filter(
        ({ a, b }) => eligible(a) && eligible(b),
      );
      if (!pairs.length) return "";
      return card(
        '<div class="tag">Work habits · Observed together</div><h2>Which requests appear together?</h2><p>Of ' +
          n(D.requestSessions) +
          " sessions with short requests, these combinations occurred in at least three.</p>" +
          pairs
            .slice(0, all ? pairs.length : 3)
            .map(({ a, b, count, ab, ba, sameRequest, examples }, i) => {
              if (profiles[a].frequency > profiles[b].frequency) {
                [a, b] = [b, a];
                [ab, ba] = [ba, ab];
                examples = examples.map(([day, first, second]) => [day, second, first]);
              }
              const breakdown = Number.isInteger(sameRequest) && sameRequest >= 0 && sameRequest <= count;
              return (
                "<details " +
                (i ? "" : "open ") +
                'class="line patternPair"><summary>' +
                esc(a) +
                " + " +
                esc(b) +
                " · " +
                n(count) +
                "</summary><p><b>" +
                n(count) +
                " of " +
                n(profiles[a].frequency) +
                "</b> sessions asking for “" +
                esc(a) +
                "” also asked for “" +
                esc(b) +
                "”. “" + esc(b) + "” appeared in " +
                n(profiles[b].frequency) +
                " sessions overall.</p>" +
                (breakdown ? '<p class="requestOverlap">' +
                  (sameRequest
                    ? "<b>" + n(sameRequest) + " of " + n(count) + " sessions</b> included both categories in a single request." +
                      (sameRequest === count ? "" : " The remaining matches came from separate requests.")
                    : "<b>Separate requests only.</b> No short request in these sessions matched both categories.") +
                  "</p>" : "") +
                (ab || ba ? "<p>Across separate requests, “" + esc(a) + "” came before “" +
                  esc(b) + "” in " + n(ab) + (ab === 1 ? " session" : " sessions") +
                  " and after it in " + n(ba) + ". Both orders can occur in one session.</p>" : "") +
                examples
                  .map(
                    ([day, id, other]) =>
                      "<p><small>" +
                      esc(day) +
                      (breakdown ? (id === other ? " · Same request" : " · Separate requests") : "") +
                      " · " +
                      [...new Set([id, other])]
                        .map((r) => cite("p" + r))
                        .join(" + ") +
                      "</small></p>",
                  )
                  .join("") +
                "</details>"
              );
            })
            .join("") +
          "<p><small>Sessions with opposing requests for either practice are excluded from the overlap. Long sessions have more chances to match. No standing permission is implied.</small></p>" +
          (all || pairs.length <= 3
            ? ""
            : nav(
                "Workflow",
                "Explore all " + n(pairs.length) + " combinations",
              )),
      );
    }
    function continuityPanel() {
      const goal = goalPanel(),
        pairs = combinedPatterns();
      return goal && pairs ? grid(goal, pairs) : goal || pairs;
    }
    function requestTrends() {
      const v = D.insights;
      if (!v || (!v.windows.recent && !v.windows.prior)) return "";
      const a = v.windows.prior,
        b = v.windows.recent;
      const entries = Object.entries(v.topics).sort(
        (x, y) => y[1].recent - x[1].recent,
      );
      const groups = recentWork();
      return grid(
        card(
          '<div class="tag">Topics in short requests</div><h2>What you asked about</h2><p>Each session counts at most once per topic in each window. The earlier 14 days had ' +
            n(a) +
            " sessions with eligible requests. The latest 14 had " +
            n(b) +
            ". Topics can overlap.</p>" +
            (entries
              .map(
                ([k, x]) =>
                  '<div class="row line"><b>' +
                  esc(k) +
                  "</b><span>" +
                  n(x.prior) +
                  " (" +
                  pct(x.prior, a) +
                  ") → " +
                  n(x.recent) +
                  " (" +
                  pct(x.recent, b) +
                  ')</span></div><div class="bar"><i style="width:' +
                  (b ? pct(x.recent, b) : "0%") +
                  '"></i></div>',
              )
              .join("") || "<p>No tracked topics in this window.</p>") +
            "<h3>Goals and priorities to check</h3>" +
            (v.priority.length
              ? "<p>Explicit priority wording appeared alongside these topics. Check the original request before treating it as an active goal.</p>" +
                v.priority
                  .map(
                    ([id, d, topics]) =>
                      '<div class="line">' +
                      esc(topics.join(", ")) +
                      "<br><small>Prompt " +
                      cite("p" + id) +
                      " · " +
                      esc(d) +
                      "</small></div>",
                  )
                  .join("")
              : "<p>No eligible short prompt paired explicit priority wording with a tracked topic. Frequency alone cannot establish a goal.</p>") +
            nav("Evidence", "Inspect prompt IDs"),
        ),
        card(
          '<div class="tag">Work across sessions</div><h2>Which projects keep coming up?</h2><p>Distinct sessions with a direct file reference to one project in a record. The same session can appear in several projects. Earlier 14 days → latest 14 days.</p>' +
            (groups
              .slice(0, 8)
              .map(
                (p) =>
                  '<button class="entry line" data-project="' +
                  P.indexOf(p) +
                  '"><span>' +
                  esc(p.name) +
                  "</span><b>" +
                  n(p.work.prior) +
                  " → " +
                  n(p.work.recent) +
                  "</b></button>",
              )
              .join("") || "<p>No recent session-level links.</p>") +
            "<p>Across the full sample, " +
            n(v.requests) +
            " short requests had file evidence for a single project in the same turn. A linked file does not prove a task was completed.</p>" +
            nav("Resume", "Build a brief"),
        ),
      );
    }
    function latestRequest(p) {
      if (!p.lastRequest) return "";
      const [stamp, pid, at, oid] = p.lastRequest;
      const prompt = D.citations?.["p" + pid];
      const receipt = D.citations?.["o" + oid];
      if (
        isHidden(oid) || prompt?.at !== stamp || receipt?.at !== at ||
        !prompt.next?.includes("o" + oid) || !(stamp < at && at <= D.asOf) ||
        receipt.basis !== "file" || !receipt.projects?.includes(P.indexOf(p))
      ) return "";
      return (
        '<div class="line lastTask"><b>Latest linked request</b><p>' +
        cite("p" + pid, "Request #" + pid) + " → " +
        cite("o" + oid, "File record #" + oid) + " · " + date(stamp / 1000) +
        "</p>" +
        (mapButtons(oid, receipt) ||
          "<small>The project is known. No file in this checkout was verified for this request.</small>") +
        "</div>"
      );
    }
    function taskExamples(p) {
      if (!p.work) return "";
      const w = p.work;
      return (
        "<details><summary>Work in " +
        n(w.sessions) +
        " distinct sessions</summary><p>" +
        n(w.records) +
        " file-linked records across " +
        n(w.days) +
        " dates · " +
        esc(w.first) +
        " to " +
        esc(w.last) +
        ". The busiest session accounts for " +
        pct(w.largest, w.records) +
        ".</p>" +
        w.examples
          .map(
            ([id, d, kind, at]) =>
              '<div class="line">#' +
              esc(id) +
              " · " +
              esc(kind) +
              " · " +
              esc(d) +
              recordControls(id, at) +
              "</div>",
          )
          .join("") +
        "<p>Matched " +
        n(p.requestCount || 0) +
        " short requests with later single-project file evidence. Up to six examples with tracked topics follow.</p>" +
        (p.workExamples || [])
          .map(
            ([pid, oid, day, topics]) =>
              '<div class="line">' +
              esc(topics.join(", ")) +
              "<br><small>Prompt " +
              cite("p" + pid) +
              " → observation " +
              cite("o" + oid) +
              " · " +
              esc(day) +
              "</small></div>",
          )
          .join("") +
        "</details>"
      );
    }
    function sequences() {
      if (!D.insights?.sequences) return "";
      const rows = P.flatMap((p) =>
        (p.followups || []).map((row) => [p, row]),
      ).sort((a, b) => b[1][4] - a[1][4]);
      const minute = (t) =>
        new Date(t).toISOString().slice(0, 16).replace("T", " ");
      return card(
        '<div class="tag">Debugging · Candidates for review</div><h2>What followed a reported failure?</h2><p>' +
          n(D.insights.sequences) +
          " pairs shared a session, file and at least two topic terms within two hours. The second report may concern a different issue. Check both records before reusing an approach.</p>" +
          rows
            .slice(0, 10)
            .map(
              ([p, [a, start, problem, b, end, followup, path, kind]]) =>
                "<details><summary>" +
                esc(p.name) +
                " · " +
                esc(path) +
                " · " +
                esc(kind) +
                "</summary><p><b>" +
                esc(problem) +
                "</b></p><small>#" +
                esc(a) +
                " · " +
                minute(start) +
                "</small>" +
                recordControls(a, start) +
                "<p>" +
                esc(followup) +
                "</p><small>#" +
                esc(b) +
                " · " +
                minute(end) +
                "</small>" +
                recordControls(b, end) +
                go(P.indexOf(p), "Inspect project") +
                "</details>",
            )
            .join(""),
      );
    }
    function returnSummary() {
      const counts = D.fileHistory?.returns;
      if (!counts?.paths) return "";
      return "<p><b>" + n(counts.repeated) + " of " + n(counts.paths) +
        (counts.paths === 1 ? " file path" : " file paths") + "</b> appeared in different sessions in the same checkout. " +
        n(counts.separated) + " had records at least 24 hours apart across sessions.</p>";
    }
    function fileReturns() {
      const counts = D.fileHistory?.returns;
      if (!counts?.repeated) return "";
      const rows = counts.examples.flatMap(({ project, path, sessions, pair }) => {
        if (!P[project] || P[project].copies !== 1 || pair.length !== 2 ||
          pair.some(([ref, at]) => {
            const ev = D.citations?.["o" + ref];
            return isHidden(ref) || ev?.at !== at || !ev.projects?.includes(project);
          })) return [];
        const position = P[project].map?.files?.indexOf(path) ?? -1;
        const mapped = position >= 0 && pair.every(([ref]) =>
          fileLocations(ref, D.citations["o" + ref]).some(
            ([i, j]) => i === project && j === position,
          ),
        );
        const links = pair.map(([ref, at, role]) =>
          cite("o" + ref, date(at / 1000) + " · " + role + " #" + ref),
        );
        return [
          '<div class="line returningFile"><div class="row">' + go(project, P[project].name) +
          "<b>" + n(sessions) + " sessions</b></div>" +
          (mapped ? fileButton(project, position, path) : "<p><code>" + esc(path) + "</code></p>") +
          "<p>" + links.join(" → ") + "</p></div>",
        ];
      });
      return card(
        '<div class="tag">File history · Last 180 days</div><h2>Files seen across sessions</h2>' +
        returnSummary() +
        (Number.isSafeInteger(counts.changedAgain) ?
          "<p>Of the recurring paths, " + n(counts.changed) +
          " had an edit or decision recorded in at least one session. " +
          (counts.changedAgain ? n(counts.changedAgain) + " had" : "None had") + " an edit or decision in two or more sessions.</p>" : "") +
        "<p><small>Counts reflect the last scan. Repeated reads can be automated. A matching path does not mean the contents or the task stayed the same.</small></p>" +
        (rows.length
          ? "<p>Up to six examples with records at least a day apart. Open either record to check the evidence.</p>" + rows.join("")
          : ""),
      );
    }
    function linkedActivity(detailed = false) {
      const h = D.fileHistory;
      if (!h?.records) {
        if (!D.localOnly || typeof D.parentHistory !== "boolean" || detailed) return "";
        return card(
          (D.history === "unavailable"
            ? "<h2>Waiting for local history</h2><p>The repository index is available. The memory database was unavailable during this scan. "
            : "<h2>No file history matched these checkouts yet</h2><p>") +
          (D.parentHistory
            ? "History from parent folders is enabled. Each file record must point to one selected checkout."
            : "Only sessions started inside the selected checkouts are included. If you usually open Claude one folder higher, setup offers a separate option to include parent-folder file history.") +
          "</p><p>After your first coding session, check the next scan or run <code>claude-mem deepwiki refresh</code>.</p>",
        );
      }
      const projects = [...P]
        .filter((p) => p.linkedRecords)
        .sort((a, b) => b.linkedRecords - a.linkedRecords);
      const days = Object.entries(h.days);
      const maximum = Math.max(...Object.values(h.days));
      const spike = pct(h.largestSession, h.records);
      return grid(
        card(
          '<div class="tag">Working history · Last 180 days</div><h2>' +
            n(h.records) +
            " records come from " +
            n(h.sessions) +
            " sessions</h2><p>One session accounts for " +
            spike +
            " of these records. A long session can produce many references to the same file. That alone is weak evidence of a lasting preference.</p>" +
            (D.parentHistory === false
              ? "<p>Parent-folder history is off. Only sessions opened in these checkouts contribute file records.</p>"
              : "<p>" + n(h.parent) +
                " records came from a parent folder. Every file reference in each of those records identified one enrolled checkout. Parent prompts and titles stay outside this view.</p>") +
            bars(
              rank(h.roles).map(([k, v]) => [
                {
                  decision: "Decisions",
                  edit: "Edits",
                  reference: "File references",
                }[k],
                v,
              ]),
            ) +
            "<small>Roles can overlap. A record can reference one file and edit another.</small>" +
            (!detailed ? returnSummary() : "") + "<p>" +
            nav(
              detailed ? "Resume" : "History",
              detailed ? "Draft a handoff" : "Inspect the timeline",
            ) +
            "</p>",
        ),
        card(
          '<div class="tag">Current index · File evidence</div><h2>Where you can pick up prior work</h2><p>Records with a path in the index. Counts include automated work. The file may have changed since the event.</p>' +
            projects
              .slice(0, detailed ? 24 : 6)
              .map(
                (p) =>
                  '<button class="entry line" data-project="' +
                  P.indexOf(p) +
                  '"><span>' +
                  esc(p.name) +
                  "<br><small>" +
                  n(p.linkedSessions) +
                  " sessions</small></span><b>" +
                  n(p.linkedRecords) +
                  "</b></button>",
              )
              .join("") +
            (detailed
              ? "<h3>Records by active day · UTC</h3><p>" +
                esc(days[0][0]) +
                " to " +
                esc(days[days.length - 1][0]) +
                "</p>" +
                days
                  .map(
                    ([day, v]) =>
                      '<div class="row"><span>' +
                      esc(day) +
                      "</span><b>" +
                      n(v) +
                      '</b></div><div class="bar"><i style="width:' +
                      pct(v, maximum) +
                      '"></i></div>',
                  )
                  .join("")
              : ""),
        ),
      );
    }
    // Keep each combination intact. Hiding one proof must not turn a request
    // spanning three projects into apparent support for a pair.
    let multiFilter = -1, multiKey = "";
    function visibleTurn(pid, prompt) {
      const links = prompt?.multiProject;
      return Number.isSafeInteger(Number(pid)) && Number(pid) > 0 &&
        prompt?.at > 0 && links?.length > 1 &&
        links.every(([i, oid]) => {
          const obs = D.citations?.["o" + oid];
          return P[i] && Number.isInteger(i) && Number.isSafeInteger(oid) &&
            !isHidden(oid) && obs?.basis === "file" && obs.projects?.includes(i) &&
            prompt.at < obs.at && obs.at <= D.asOf && obs.at - prompt.at < 3600000;
        });
    }
    function crossProjectHistory() {
      const groups = new Map(), sessions = new Set(), projects = new Set();
      let total = 0;
      for (const [pid, at, sid, links] of D.insights?.multiProject?.turns || []) {
        const prompt = D.citations?.["p" + pid];
        if (!visibleTurn(pid, prompt) || prompt.at !== at ||
            links.length !== prompt.multiProject.length ||
            !links.every(([i, oid], k) => prompt.multiProject[k][0] === i && prompt.multiProject[k][1] === oid)) continue;
        const ids = links.map(([i]) => i), key = ids.join(",");
        if (!groups.has(key)) groups.set(key, {key, ids, rows: [], sessions: new Set()});
        const group = groups.get(key);
        group.rows.push({pid, at, links, sid});
        group.sessions.add(sid);
        sessions.add(sid);
        for (const i of ids) projects.add(i);
        total++;
      }
      return {
        total, sessions: sessions.size,
        projects: [...projects].sort((a, b) => P[a].name.localeCompare(P[b].name)),
        groups: [...groups.values()].sort((a, b) =>
          b.sessions.size - a.sessions.size || b.rows[0].at - a.rows[0].at),
      };
    }
    function multiProjectEntry(i) {
      const groups = crossProjectHistory().groups.filter(g => g.ids.includes(i));
      return groups.length
        ? '<p><button class="tint" data-tab="History" data-multi="' + i +
          '">See which projects appeared alongside this one →</button></p>'
        : "";
    }
    function multiEvidence({pid, at, links}) {
      const topics = D.citations["p" + pid].topics || [];
      const distinct = new Set(links.map(([, oid]) => oid));
      return '<div class="line multiTurn"><div class="row"><b>' +
        esc(new Date(at).toISOString().slice(0, 16).replace("T", " ")) + " UTC</b>" +
        cite("p" + pid, "Request #" + pid) + "</div>" +
        (topics.length ? "<small>" + esc(topics.join(" · ")) + "</small>" : "") +
        links.map(([i, oid]) => '<div class="row"><span>' + esc(P[i].name) + '</span>' +
          cite("o" + oid, "Observation #" + oid) + "</div>").join("") +
        (distinct.size < links.length ? "<small>A single observation mentions multiple projects.</small>" : "") +
        "</div>";
    }
    function updateMultiHistory(focus, session = "") {
      const target = $("#multiHistory");
      if (!target) return;
      const {total, sessions, projects, groups} = crossProjectHistory();
      const {older, wider} = D.insights.multiProject;
      if (!total) {
        show(target, card("<p>No complete multi-project examples are visible. Rebuild after updating evidence.</p>"));
        return;
      }
      if (!projects.includes(multiFilter)) multiFilter = -1;
      const choices = groups.filter(g => multiFilter < 0 || g.ids.includes(multiFilter));
      const group = choices.find(g => g.key === multiKey) || choices[0];
      multiKey = group.key;
      const count = (v, noun) => n(v) + " " + noun + (v === 1 ? "" : "s");
      const option = (key, text) => '<option value="' + esc(key) + '">' + esc(text) + "</option>";
      const bySession = new Map();
      for (const row of group.rows) {
        const key = String(row.sid);
        if (!bySession.has(key)) bySession.set(key, []);
        bySession.get(key).push(row);
      }
      const batches = [...bySession].sort(([, a], [, b]) => b.length - a.length);
      const rows = bySession.get(session) || group.rows;
      const first = date(group.rows.at(-1).at / 1000), last = date(group.rows[0].at / 1000);
      show(target, card(
        '<div class="tag">History · File references</div><h2>Which projects appear together?</h2><p>' +
        count(total, "request") + " across " + count(sessions, "session") +
        " had file references in several projects. " +
        n(groups.filter(g => g.sessions.size > 1).length) + " of " + count(groups.length, "combination") +
        " recurred across sessions.</p>" +
        '<div class="row"><label class="resumeControl">Include project<select id="multiFilter">' +
        option(-1, "All projects") + projects.map(i => option(i, P[i].name)).join("") +
        '</select></label><label class="resumeControl">Exact combination<select id="multiKey">' +
        choices.map(g => option(g.key, count(g.sessions.size, "session") + " · " +
          g.ids.map(i => P[i].name).join(" + "))).join("") + "</select></label></div>" +
        '<p class="row" id="multiProjects">' + group.ids.map(i => go(i, P[i].name)).join("") +
        '</p><p><b>' + count(group.rows.length, "request") + " · " + count(group.sessions.size, "session") +
        "</b> · " + first + (first === last ? "" : " to " + last) + "</p>" +
        (batches.length > 1
          ? '<label class="resumeControl">Session<select id="multiSession">' +
            option("", "All sessions") + batches.map(([key, list], i) =>
              option(key, (i + 1) + ". " + count(list.length, "request") + " · last " +
                new Date(list[0].at).toISOString().slice(0, 16).replace("T", " ") + " UTC")
            ).join("") + "</select></label>" +
            (batches[0][1].length > 1
              ? "<small>One session accounts for " + n(batches[0][1].length) +
                " of these " + count(group.rows.length, "request") + ".</small>" : "")
          : "") +
        "<p>Each project had a file reference within an hour and before the next prompt. " +
        "A comparison or shared tool can explain the overlap. File references alone cannot establish a dependency or identify the intended project.</p>" +
        multiEvidence(rows[0]) + (rows.length > 1
          ? '<details id="multiEarlier"><summary>Earlier requests · ' + n(rows.length - 1) +
            "</summary>" + rows.slice(1).map(multiEvidence).join("") + "</details>" : "") +
        (older || wider ? "<p><small>Omitted from this view · " + n(older) +
          " older requests and " + n(wider) + " involving more than six projects.</small></p>" : "")
      ));
      const picker = $("#multiSession");
      if (picker) {
        picker.value = session;
        picker.onchange = () => updateMultiHistory("multiSession", picker.value);
        if (focus === "multiSession") picker.focus({preventScroll:true});
      }
      for (const id of ["multiFilter", "multiKey"]) {
        const control = $("#" + id);
        control.value = id === "multiKey" ? multiKey : String(multiFilter);
        control.onchange = () => {
          if (id === "multiKey") multiKey = control.value;
          else { multiFilter = Number(control.value); multiKey = ""; }
          updateMultiHistory(id);
        };
        if (focus === id) control.focus({preventScroll:true});
      }
    }
    function historyView() {
      const samples = portfolio.filter((p) => p.activity),
        total = sum(samples, (p) => p.activity.sample),
        active = portfolio.filter((p) => projectStage(p) === "Recent commits"),
        quiet = portfolio.filter((p) => projectStage(p) === "Dormant"),
        claims = P.filter((p) => Object.keys(p.claims || {}).length),
        timeline = claims
          .flatMap((p) =>
            Object.entries(p.claims).flatMap(([kind, rows]) =>
              rows.map(([id, day, path, title]) => ({
                p,
                id,
                day,
                path,
                title,
                kind,
              })),
            ),
          )
          .sort((a, b) => b.day.localeCompare(a.day) || b.id - a.id);
      const direct = sorted
        .filter((p) => p.direct > 0)
        .sort((a, b) => (b.recentFiles || 0) - (a.recentFiles || 0))
        .slice(0, 8);
      return (
        metrics([
          ["Recently committed", n(active.length), "Within 30 days"],
          ["Dormant by commit date", n(quiet.length), "More than 180 days"],
          D.fileHistory
            ? [
                "File-linked sessions",
                n(D.fileHistory.sessions),
                "Within 180 days",
              ]
            : ["Commit sample", n(total), n(samples.length) + " projects"],
          D.fileHistory
            ? [
                "File-linked records",
                n(D.fileHistory.records),
                n(D.fileHistory.projects) + " projects",
              ]
            : [
                "History to review",
                n(timeline.length),
                n(claims.length) + " projects with titles",
              ],
        ]) +
        (D.fileHistory?.returns?.repeated ? '<div id="fileReturns">' + fileReturns() + '</div>' : "") +
        (D.insights?.multiProject?.turns?.length ? '<div id="multiHistory"></div>' : "") +
        linkedActivity(true) +
        goalPanel(true) +
        requestTrends() +
        sequences() +
        grid(
          card(
            '<div class="tag">Direct file references</div><h2>Where sessions point</h2><p>Earlier 14 days → latest 14 days. All indexed groups, including local worktrees. Directory-only matches are excluded.</p>' +
              (direct
                .map(
                  (p) =>
                    '<button class="entry line" data-project="' +
                    P.indexOf(p) +
                    '"><span>' +
                    esc(p.name) +
                    "</span><b>" +
                    n(p.priorFiles || 0) +
                    " → " +
                    n(p.recentFiles || 0) +
                    "</b></button>",
                )
                .join("") || "<p>No direct references in this history.</p>"),
          ),
          card(
            '<div class="tag">User requests</div><h2>What changed in your requests</h2>' +
              requestRates() +
              nav("Overview", "Review assumptions"),
          ),
        ) +
        grid(
          card(
            '<div class="tag">Private history · Inspect evidence</div><h2>Decisions and reported outcomes</h2><p>Up to four recent examples of each type per project. Each record has a direct file reference. A reported fix can still regress.</p>' +
              (timeline.length
                ? '<label>Find a project, file or topic <input type="search" id="historyFilter"></label><div id="claims"></div>'
                : "<p>To include a sample of filtered titles locally, rebuild with <code>--include-history --titles</code>. Anyone with that file can read the titles.</p>"),
          ),
          inventoryCard(),
        )
      );
    }
    function claimResults() {
      if (!$("#historyFilter")) return;
      const q = $("#historyFilter").value.toLowerCase();
      const events = P.flatMap((p) =>
        Object.entries(p.claims || {}).flatMap(([kind, rows]) =>
          rows.map(([id, day, path, title]) => ({
            p,
            id,
            day,
            path,
            title,
            kind,
          })),
        ),
      )
        .filter((x) =>
          [x.p.name, x.id, x.day, x.path, x.kind, x.title]
            .join(" ")
            .toLowerCase()
            .includes(q),
        )
        .sort((a, b) => b.day.localeCompare(a.day) || b.id - a.id);
      show($("#claims"),"<p>" +
        n(events.length) +
        " matches · Showing up to 24</p>" +
        events
          .slice(0, 24)
          .map(
            (x) =>
              "<details><summary>" +
              esc(x.day) +
              " · " +
              esc(x.kind) +
              " · #" +
              esc(x.id) +
              "</summary><p>" +
              esc(x.title) +
              "</p><code>" +
              esc(x.path) +
              "</code><p>" +
              go(P.indexOf(x.p), x.p.name) +
              "</p></details>",
          )
          .join(""));
    }
    function projectFacts(p) {
      return (
        (p.domains?.length
          ? "<h3>Topics from project documentation</h3>" +
            p.domains
              .map((x) => '<span class="pill">' + esc(x) + "</span>")
              .join("")
          : "") +
        (p.tech?.length
          ? "<details><summary>Technologies and import evidence</summary>" +
            p.tech
              .map(
                ([label, count]) =>
                  '<div class="line"><b>' +
                  esc(label) +
                  "</b> · " +
                  n(count) +
                  " imports<br><small>" +
                  esc(p.techSources[label] || "") +
                  "</small></div>",
              )
              .join("") +
            "</details>"
          : "") +
        (p.linkedRecords
          ? "<details><summary>Past work linked by file · " +
            n(p.linkedRecords) +
            "</summary><p>" +
            n(p.parentRecords) +
            " records came from parent folders. Each matched only this checkout. These records span " +
            n(p.linkedSessions || 0) +
            " sessions and can overlap the checkout totals. Up to twelve examples include recent decisions, edits and references.</p>" +
            p.matchedFiles
              .map(
                ([id, at, path, kind, via, observed]) =>
                  '<div class="line"><b>' +
                  esc(path) +
                  "</b><br><small>#" +
                  esc(id) +
                  " · " +
                  esc(at) +
                  " · " +
                  esc(kind) +
                  " · " +
                  esc(via) +
                  "</small>" +
                  recordControls(id, observed, true) +
                  "</div>",
              )
              .join("") +
            "</details>"
          : "") +
        (p.checks?.length
          ? "<details><summary>Prior validation outcomes</summary><p>These results cover individual checks associated with files in a turn. A passing check cannot establish that a task was completed.</p>" +
            p.checks
              .map(
                (row) =>
                  '<div class="line"><b>' +
                  esc(row.path) +
                  " · " +
                  esc(row.check) +
                  "</b><br><small>" +
                  n(row.sessions) +
                  " sessions · " +
                  n(row.sessions - row.failures) +
                  " clean · " +
                  n(row.recovered) +
                  " failed then passed · " +
                  n(row.failures - row.recovered) +
                  " failures without a recorded recovery</small></div>",
              )
              .join("") +
            "</details>"
          : "") +
        (p.hubs?.length
          ? "<details><summary>High-impact files</summary><p>Check callers before changing these interfaces.</p>" +
            p.hubs
              .map(
                ([file, v]) =>
                  '<div class="line">' +
                  esc(file) +
                  "<br><small>" +
                  n(v) +
                  " direct importers</small></div>",
              )
              .join("") +
            "</details>"
          : "") +
        (p.roles && Object.keys(p.roles).length
          ? "<details><summary>Components by path</summary>" +
            bars(rank(p.roles)) +
            "</details>"
          : "") +
        (p.weeks?.length
          ? "<details><summary>Commit history and frequent changes</summary><small>Latest 12 recorded weeks · All contributors</small>" +
            bars([...p.weeks].sort((a, b) => b[1] - a[1])) +
            "<p>Frequently touched areas in sampled Git history</p>" +
            bars(p.hotspots) +
            "</details>"
          : "") +
        (p.decisions?.length
          ? "<details><summary>Decisions with a file reference</summary>" +
            p.decisions
              .map(
                ([id, d, t]) =>
                  '<div class="line">' +
                  cite("o" + id) +
                  " · " +
                  esc(d) +
                  "<br>" +
                  esc(t.join(" · ") || "No recognized topic") +
                  "</div>",
              )
              .join("") +
            "</details>"
          : "")
      );
    }
    function recent() {
      const hot = sorted
        .filter((p) => (D.localOnly || p.scope !== "checkout") && p.recent > 0)
        .sort((a, b) => b.recent - a.recent)
        .slice(0, 8);
      return card(
        '<div class="tag">Portfolio · Recent activity</div><h2>Where attention shifted</h2><p>Observations linked to portfolio projects in the last 14 days compared with the preceding 14. Directory links can include automated work.</p>' +
          hot
            .map(
              (p) =>
                '<button class="entry line" data-project="' +
                P.indexOf(p) +
                '"><span>' +
                esc(p.name) +
                "</span><b>" +
                n(p.prior) +
                " → " +
                n(p.recent) +
                "</b></button>",
            )
            .join("") +
          "<p>GitHub-only snapshots rarely have local history. A zero does not imply inactivity.</p>" +
          feedback("focus"),
      );
    }
    const fileEvidence = (p) => p.direct > 0 || p.linkedRecords > 0;
    const projectFilters = {
      all: ["All evidence", () => true],
      indexed: ["Indexed files", (p) => p.files > 0],
      unmatched: ["Indexed files without a file record", (p) => p.files > 0 && !fileEvidence(p)],
      linked: ["File history", fileEvidence],
      ...(D.insights
        ? {
            requests: ["Request linked to a file", (p) => p.requestSessions > 0],
            repeated: ["Requests in multiple sessions", (p) => p.requestSessions > 1],
          }
        : {}),
    };
    function privateCoverage() {
      const projects = owned.filter((p) => p.private);
      if (D.localOnly || !projects.length || !D.insights) return "";
      const rows = [
        ["indexed", "With indexed files"],
        ["linked", "With file-linked memories"],
        ["requests", "With a request linked to a file"],
        ["repeated", "With linked requests in 2+ sessions"],
      ];
      return (
        '<div id="privateCoverage"><h3>Private repositories · ' + n(projects.length) +
        '</h3><p>Select a bar to inspect the repositories it counts. Groups overlap.</p>' +
        rows.map(([kind, label]) => {
          const count = projects.filter(projectFilters[kind][1]).length;
          const share = Math.round(1000 * count / projects.length) / 10;
          return '<button type="button" class="historyBar" data-tab="Projects" data-private="' + kind +
            '"><span class="row"><span>' + label + '</span><b>' + n(count) +
            '</b></span><span class="bar"><i style="width:' + share + '%"></i></span></button>';
        }).join("") +
        '<p><small>A request counts when Claude-Mem later recorded a file for one project in the same turn. Automated work can appear here.</small></p>' +
        '<button type="button" class="tint" data-tab="Projects" data-private="all">Check private repositories →</button></div>'
      );
    }
    function breadth() {
      const local = portfolio.filter((p) => p.scope !== "remote"),
        other = portfolio.filter((p) => p.scope === "remote"),
        live = local.filter((p) => p.direct || p.linkedRecords),
        remoteDirect = other.filter((p) => p.direct),
        neighbors = other.filter((p) => p.links.some(([i]) => P[i].direct)),
        matches = portfolio
          .filter((p) => p.sharedHistoryCount)
          .sort((a, b) => b.sharedHistoryCount - a.sharedHistoryCount),
        leads = matches.length ? matches : neighbors;
      return grid(
        card(
          '<div class="tag">Coverage · Evidence quality</div><h2>Where personal history adds context</h2><p>' +
            n(live.length) +
            " of " +
            n(local.length) +
            " local projects have at least one observation linked by file. " +
            (other.length
              ? n(remoteDirect.length) +
                " of " +
                n(other.length) +
                " remote snapshots have direct personal history."
              : "") +
            "</p><p>A file link shows where work was recorded. Neither a snapshot nor a shared file can establish your intent or a completed task.</p>" +
            privateCoverage() +
            (other.length
              ? "<h3>Remote projects</h3>" +
                bars([
                  ["Reviewed snapshots", other.length],
                  ["With indexed files", other.filter((p) => p.files).length],
                  [
                    "Code shared with a project with file history",
                    neighbors.length,
                  ],
                  ["File-linked history", remoteDirect.length],
                ])
              : nav("Evidence", "Check the scope")),
        ),
        card(
          '<div class="tag">Related work · Check before reuse</div><h2>' +
            (matches.length
              ? n(matches.length) +
                " projects have a matching path in earlier work"
              : neighbors.length
                ? n(neighbors.length) +
                  " remote snapshots overlap a project with history"
                : "No overlap with earlier work found") +
            "</h2><p>" +
            (matches.length
              ? "The current snapshots share an exact file fingerprint. A record from another project mentions its matching path. The file may have changed since then."
              : "A related repository is a possible place to look. No record is transferred automatically.") +
            "</p>" +
            leads
              .slice(0, 5)
              .map(
                (p) =>
                  '<div class="line">' +
                  go(P.indexOf(p), p.name) +
                  (p.sharedHistoryCount
                    ? " <small>" +
                      n(p.sharedHistoryCount) +
                      " paths to check</small>"
                    : "") +
                  "</div>",
              )
              .join("") +
            (leads.length
              ? ""
              : "<p>Additional history may appear when work is recorded in an enrolled checkout.</p>"),
        ),
      );
    }
    function neighborList(p) {
      if (!p.sharedHistory?.length) return "";
      return (
        "<details><summary>Prior work on matching code · " +
        n(p.sharedHistoryCount) +
        "</summary><p>Current content matches across two indexed snapshots. The original observation applies only to the other project. Review the original record before reusing a change. Up to twelve examples.</p>" +
        p.sharedHistory
          .map(
            ([j, there, here, id, day, kind]) =>
              '<div class="line"><b>' +
              esc(here) +
              "</b><p>Matches " +
              esc(there) +
              " in " +
              go(j, P[j].name) +
              "</p><small>Other project · " +
              cite("o" + id) +
              " · " +
              esc(day) +
              " · " +
              esc(kind) +
              "</small></div>",
          )
          .join("") +
        "</details>"
      );
    }
    function inventoryCard() {
      const languages = {},
        frameworks = {};
      for (const p of portfolio) {
        for (const k of Object.keys(p.langs))
          languages[k] = (languages[k] || 0) + 1;
        for (const [k] of p.tech || [])
          frameworks[k] = (frameworks[k] || 0) + 1;
      }
      return card(
        '<div class="tag">Code evidence</div><h2>What appears across projects</h2><p>Counted once per repository. Language and import matches show availability. They cannot establish preference or authorship.</p>' +
          bars(rank(languages).slice(0, 6)) +
          "<h3>Common imports</h3>" +
          bars(rank(frameworks).slice(0, 6)) +
          nav("Projects", "Inspect projects"),
      );
    }
    const decisions = D.decisionHistory?.items || [],
      decisionById = new Map(decisions.map((v) => [v.ref, v])),
      decisionProjects = [...new Set(decisions.map((v) => v.project))].sort(
        (a, b) => P[a].name.localeCompare(P[b].name),
      );
    let decisionFocus,
      decisionFilter = -1,
      decisionSearch = "",
      decisionMode = "all",
      startWith;
    $("nav [data-tab=Decisions]").hidden = !D.decisionHistory;
    const activeDecision = (v) => !isHidden(v.ref),
      laterVisible = (v) => v.origin && v.later && !isHidden(v.later.ref),
      matchedReason = (v) => v.note && v.matched?.length && v.origin === "selected";
    function decisionProjectLink(i) {
      return '<button class="tint" data-project="' + i + '">' + esc(P[i].name) + '</button>';
    }
    function decisionFiles(v) {
      const files = new Map();
      if (v.origin !== "selected" || v.differentCheckout || !v.matched?.length) return files;
      for (const [i, j] of fileLocations(v.ref, D.citations?.["o" + v.ref])) {
        const path = P[i].map.files[j];
        if (v.project === i && v.matched.includes(path)) files.set(path, j);
      }
      return files;
    }
    function mappedLabel() {
      return "Open in Files · " + n(decisions.filter(v => activeDecision(v) && decisionFiles(v).size).length);
    }
    function decisionLocationText(v) {
      return decisionLocation(v, (i) => P[i].name);
    }
    function decisionLocation(v, projectName) {
      if (v.origin === "unverified") return "Recording checkout unknown · A file reference alone cannot identify where a session started.";
      if (v.origin === "other-project" && Number.isInteger(v.startProject) && Number.isInteger(v.project) && P[v.startProject]) {
        return "Session started in " + projectName(v.startProject) + ". The referenced files are in " +
          projectName(v.project) + ". The starting folder alone cannot establish a dependency.";
      }
      if (v.differentCheckout) {
        const source = v.origin === "linked" ? "a linked Git worktree" : v.origin === "sibling" ? "another indexed checkout" : "the selected checkout";
        return "Recorded in " + source + " · The files belong to a different checkout. Verify both copies before reusing this decision.";
      }
      if (v.origin === "linked") return "Linked Git worktree · This record came from another checkout. Its files were not scanned for this view.";
      if (v.origin === "sibling") return "Other indexed checkout · Verify the active version before reusing this decision.";
      if (v.origin !== "selected") return "Recording checkout unverified · Rebuild this profile to compare paths.";
      return v.matched?.length
        ? "Selected checkout · " + n(v.matched.length) + " of " + n(v.paths.length) + " paths matched the indexed metadata when checked. This does not establish that the decision still applies."
        : "Selected checkout · No referenced file could be verified against current index metadata.";
    }
    function decisionView() {
      const subset = decisions.filter(activeDecision);
      const cross = subset.filter(v => v.origin === "other-project" && P[v.startProject]);
      const pairs = new Set(cross.map(v => v.startProject + "/" + v.project));
      return (
        metrics([
          [
            "Decisions",
            n(subset.length),
            n(D.decisionHistory.available) + " eligible records",
          ],
          [
            "Projects",
            n(new Set(subset.map((v) => v.project)).size),
            "With file evidence",
          ],
          [
            "Possible reasons",
            n(subset.filter((v) => v.note).length),
            n(subset.filter(matchedReason).length) + " with a matching local path",
          ],
          [
            "Later activity",
            n(subset.filter(laterVisible).length),
            "Same checkout and path, different session",
          ],
        ]) +
        card(
          '<div class="tag">Historical decisions · Local only</div><h2>Why did we do it this way?</h2><p>Search a feature, project or path. These are recorded decisions, which may have changed. A later mention is a reason to check the current implementation.</p>' +
            '<p id="checkoutBasis"><b>' +
            n(subset.filter(v => v.origin === "linked" || v.origin === "sibling").length) +
            ' from other copies of the same project. ' +
            (cross.length ? n(cross.length) + ' from sessions that started in a different project (' + n(pairs.size) +
              (pairs.size === 1 ? ' project pair). ' : ' project pairs). ') : '') +
            n(subset.filter(v => v.origin === "unverified" || !v.origin).length) +
            ' with an unknown recording checkout.</b> Identical paths can refer to different code. Later activity requires the same recording checkout, file checkout and path.</p>' +
            '<div class="row"><label class="resumeControl">Search decisions<input id="decisionSearch" type="search" value="' +
            esc(decisionSearch) +
            '" placeholder="Feature, file or record number"></label>' +
            '<label class="resumeControl">Project<select id="decisionProject"><option value="-1">All projects</option>' +
            decisionProjects
              .map(
                (i) =>
                  '<option value="' +
                  i +
                  '" ' +
                  (decisionFilter === i ? "selected" : "") +
                  ">" +
                  esc(P[i].name) +
                  "</option>",
              )
              .join("") +
            '</select></label><label class="resumeControl">Evidence<select id="decisionMode">' +
            [
              ["all", "All records"],
              ["why", "With a possible reason"],
              ["matched", "Reason and matching local path"],
              ...(maps.length ? [["mapped", mappedLabel()]] : []),
              ["elsewhere", "From other checkouts"],
              ["other-project", "Session started in another project"],
              ["unverified", "Recording checkout unknown"],
              ["later", "With later activity"],
              ["missing", "At least one path missing"],
            ]
              .map(
                ([k, x]) =>
                  '<option value="' +
                  k +
                  '" ' +
                  (k === decisionMode ? "selected" : "") +
                  ">" +
                  x +
                  "</option>",
              )
              .join("") +
            "</select></label></div>",
        ) +
        grid(
          card(
            '<div class="tag" id="decisionCount" aria-live="polite"></div><div class="list" id="decisionResults"></div>',
          ),
          card('<div id="decisionDetail" tabindex="-1"></div>'),
        ) +
        "<p><small>This opt-in view shows up to 120 eligible decisions per project and 1,200 total. A possible reason uses a subtitle or fact with overlapping terms and explanatory wording. It comes from a memory record, which can be mistaken. No prompt receives these excerpts automatically.</small></p>"
      );
    }
    function decisionResults() {
      const words = decisionSearch
        .toLowerCase()
        .split(/\s+/)
        .filter(Boolean)
        .slice(0, 10);
      const items = decisions.filter((v) => {
        if (
          !activeDecision(v) ||
          (decisionFilter >= 0 && v.project !== decisionFilter)
        )
          return false;
        if (
          (decisionMode === "why" && !v.note) ||
          (decisionMode === "matched" && !matchedReason(v)) ||
          (decisionMode === "mapped" && !decisionFiles(v).size) ||
          (decisionMode === "elsewhere" && v.origin !== "linked" && v.origin !== "sibling") ||
          (decisionMode === "other-project" && v.origin !== "other-project") ||
          (decisionMode === "unverified" && v.origin && v.origin !== "unverified") ||
          (decisionMode === "later" && !laterVisible(v)) ||
          (decisionMode === "missing" && v.indexed.length === v.paths.length)
        )
          return false;
        const text = [
          v.title,
          v.note?.text,
          P[v.project].name,
          v.origin === "other-project" ? P[v.startProject]?.name : "",
          "#" + v.ref,
          ...v.paths,
        ]
          .join(" ")
          .toLowerCase();
        return words.every((w) => text.includes(w));
      });
      if (!items.some((v) => v.ref === decisionFocus))
        decisionFocus = items[0]?.ref;
      $("#decisionCount").textContent =
        n(items.length) + " matches · newest first";
      show($("#decisionResults"),items
        .map(
          (v) =>
            '<button data-decision="' +
            v.ref +
            '" aria-pressed="' +
            (v.ref === decisionFocus) +
            '" class="entry line ' +
            (v.ref === decisionFocus ? "tint" : "") +
            '"><span><small>' +
            esc(date(v.at / 1000)) +
            " · " +
            esc(P[v.project].name) +
            (v.note ? " · Reason" : "") +
            (v.origin === "linked" ? " · Worktree" : v.origin === "sibling" ? " · Other copy" : v.origin === "unverified" ? " · Checkout unknown" : v.origin === "other-project" ? " · Started in " + esc(P[v.startProject]?.name || "another project") : "") +
            "</small>" +
            esc(v.title) +
            "</span><b>→</b></button>",
        )
        .join(""));
      const v = decisionById.get(decisionFocus);
      if (!v) {
        show($("#decisionDetail"),"<h2>No eligible match</h2><p>Try a broader topic or include all projects. Earlier work may lack a direct file reference or a decision record.</p>");
        return;
      }
      const p = P[v.project], targets = decisionFiles(v),
        late = laterVisible(v) ? v.later : null,
        canApprove = Boolean(
          D.localOnly &&
          options.saveDecision &&
          v.origin === "selected" &&
          !v.differentCheckout &&
          v.matched?.length &&
          p.previewCheckout,
        );
      const trimField = (text, max) => {
        const clean = String(text || "").replace(/\s+/g, " ").trim();
        if (clean.length <= max) return clean;
        return clean.slice(0, Math.max(8, max - 1)).trimEnd() + "…";
      };
      const evidenceDefault = "Observation #" + v.ref + " (" + date(v.at / 1000) + ")";
      const budget = Math.max(24, 220 - 6 - evidenceDefault.length);
      const rawReason = String(
        v.note?.text || ("Confirmed from observation #" + v.ref),
      ).replace(/\s+/g, " ").trim();
      const approachMax = Math.min(
        Math.max(40, Math.floor(budget * 0.5)),
        Math.max(40, budget - Math.min(rawReason.length, 40)),
      );
      const approachDefault = trimField(v.title, approachMax);
      const reasonDefault = trimField(rawReason, Math.max(8, budget - approachDefault.length));
      const approveMarkup = canApprove
        ? '<div class="recordTools" id="approveDecisionBox">' +
          '<button type="button" class="tint" id="approveDecisionBtn">Approve as checkout decision</button>' +
          '<details id="approveDecisionEdit"><summary>Customize file, wording, or sharing</summary>' +
          '<label class="resumeControl">File<select id="approveDecisionPath">' +
          v.matched
            .map((path) => '<option value="' + esc(path) + '">' + esc(path) + "</option>")
            .join("") +
          "</select></label>" +
          '<label class="resumeControl">Rule / approach<input id="approveDecisionApproach" type="text" maxlength="200"></label>' +
          '<label class="resumeControl">Reason<input id="approveDecisionReason" type="text" maxlength="200"></label>' +
          '<label class="resumeControl">Evidence<input id="approveDecisionEvidence" type="text" maxlength="100"></label>' +
          '<label><input id="approveDecisionShare" type="checkbox" checked> Share in fresh sessions (supersedes earlier conflicting notes)</label>' +
          "</details>" +
          '<p id="approveDecisionStatus" aria-live="polite"></p></div>'
        : "";
      show($("#decisionDetail"),'<div class="tag">' +
        esc(date(v.at / 1000)) +
        " · " +
        esc(p.name) +
        "</div><h2>" +
        esc(v.title) +
        "</h2><p class=locationCheck><small>" + decisionLocation(v, decisionProjectLink) + "</small></p>" +
        (v.note
          ? "<h3>Possible reason</h3><blockquote>" +
            esc(v.note.text) +
            "</blockquote><p><small>From " +
            esc(v.note.field) +
            " in " +
            cite("o" + v.ref, "observation #" + v.ref) +
            ".</small></p>"
          : "<p>No separate reason met the evidence filter. Check the original record.</p>") +
        '<div data-locations-for="' + v.ref + '"><h3>Referenced files</h3>' +
        v.paths
          .map((path) => {
            return targets.has(path)
              ? fileButton(v.project, targets.get(path), path)
              : "<p><code>" +
                  esc(path) +
                  "</code><br><small>" +
                  (v.origin === "selected" && v.matched?.includes(path)
                    ? "Matched this checkout at scan time. This path is outside the exported file map."
                    : v.indexed.includes(path)
                    ? "The selected index has this name. The recorded checkout or current file could not be matched."
                    : "Missing from the representative snapshot") +
                  "</small></p>";
          })
          .join("") +
        (late
          ? "<h3>What happened later</h3><p>" +
            n(late.sessions) +
            " other session" +
            (late.sessions === 1 ? "" : "s") +
            " mentioned a listed path in this checkout after the decision. The latest was a " +
            esc(late.kind) +
            " record on " +
            esc(date(late.at / 1000)) +
            " for <code>" +
            esc(late.path) +
            "</code> " +
            cite("o" + late.ref) +
            ".</p>"
          : "<p>No verified later reference from another session in this checkout.</p>") +
        "<p>" +
        go(v.project, "Inspect project") +
        ' <button class="tint" data-brief="' +
        v.project +
        '" data-start="' +
        v.ref +
        '">Start a brief with this decision →</button></p></div>' +
        approveMarkup +
        recordControls(
          v.ref,
          v.at,
          Boolean((p.matchedFiles || []).some((r) => r[0] === v.ref)),
        ));
      if (canApprove) {
        const pathField = $("#approveDecisionPath"),
          approachField = $("#approveDecisionApproach"),
          reasonField = $("#approveDecisionReason"),
          evidenceField = $("#approveDecisionEvidence"),
          shareField = $("#approveDecisionShare"),
          approveBtn = $("#approveDecisionBtn"),
          statusEl = $("#approveDecisionStatus"),
          editBox = $("#approveDecisionEdit");
        approachField.value = approachDefault;
        reasonField.value = reasonDefault;
        evidenceField.value = evidenceDefault;
        shareField.checked = true;
        const describeStatus = () => {
          const selectedPath = pathField.value;
          const existing = (p.reviewedLessons || []).find(
            (note) => note.kind === "decision" && note.status === "current" && note.path === selectedPath,
          );
          if (existing && existing.approach === approachField.value.trim()) {
            statusEl.textContent = "Already approved as the current checkout decision for " + selectedPath + ".";
          } else if (existing) {
            statusEl.textContent = "Approving will supersede the earlier reviewed decision for " + selectedPath + ".";
          } else {
            statusEl.textContent = "Saves as the current checkout decision for " + selectedPath + " (supersedes earlier conflicting notes).";
          }
        };
        pathField.onchange = describeStatus;
        describeStatus();
        approveBtn.onclick = async () => {
          if (saving) return;
          const selectedPath = pathField.value;
          const approach = approachField.value.trim();
          const reason = reasonField.value.trim();
          const evidence = evidenceField.value.trim();
          const share = Boolean(shareField.checked);
          const combined = [approach, reason, evidence].join(" | ");
          if (approach.length < 8 || reason.length < 8 || evidence.length < 8 || combined.length > 220) {
            statusEl.textContent = "Keep approach, reason, and evidence to 8+ characters each (220 total) — adjust in Customize above.";
            if (editBox) editBox.open = true;
            return;
          }
          clearPreview();
          saving = true;
          approveBtn.disabled = true;
          statusEl.textContent = "Saving checkout decision…";
          try {
            const saved = await options.saveDecision({
              project: v.project,
              path: selectedPath,
              approach,
              reason,
              evidence,
              share,
            });
            p.reviewedLessons = saved.lessons;
            show(
              statusEl,
              "Approved as current checkout decision (" +
                (share ? "shared in fresh sessions" : "local only") +
                "). Active immediately. " +
                '<button type="button" class="tint" id="tryApprovedDecision">Test in Resume preview →</button>',
            );
            const tryBtn = $("#tryApprovedDecision");
            if (tryBtn) {
              tryBtn.onclick = () => {
                resumeIndex = v.project;
                tab = "Resume";
                options.navigation?.select(tab);
                render();
                scrollToTop();
                const field = $("#previewPrompt");
                if (field) {
                  field.value = "Why " + selectedPath + "?";
                  clearPreview();
                  field.focus();
                }
              };
            }
          } catch (err) {
            const code = err?.code;
            if (code === "invalid_decision_text") {
              statusEl.textContent = "Text did not pass the non-private filter (8+ chars per field, 220 total, no URLs, paths, or secrets). Adjust in Customize above.";
              if (editBox) editBox.open = true;
            } else if (code === "file_not_indexed") {
              statusEl.textContent = "This file is not in the current checkout index. Refresh the workspace index and try again.";
            } else if (code === "refresh_profile") {
              statusEl.textContent = "Profile changed. Refresh this page before approving.";
            } else if (code === "preview_busy") {
              statusEl.textContent = "Another local check is running. Try again in a moment.";
            } else {
              statusEl.textContent = "Could not save this checkout decision. Refresh and check the local index.";
            }
          } finally {
            saving = false;
            if (!listener.signal.aborted) approveBtn.disabled = false;
          }
        };
      }
    }
    // Drafts stay in this view. Only a deliberate preview reaches the local worker.
    let resumeIndex = -1;
    let checkoutMatch;
    function localCopies(p) {
      const refs = p?.checkoutRefs;
      return Array.isArray(refs) && refs.length > 0 && refs.length <= 128 &&
        refs.length === p.copies && new Set(refs).size === refs.length &&
        refs.every(id => typeof id === "string" && /^[a-f0-9]{32}$/.test(id))
        ? refs : null;
    }
    function findCheckout(p) {
      return !D.localOnly && p.scope === "local" && options.navigation?.findCheckout && localCopies(p);
    }
    function matchWorkspace(refs) {
      const wanted = new Set(refs);
      const matches = P.filter(p =>
        p.scope === "checkout" && localCopies(p)?.some(id => wanted.has(id)));
      // Do not assume that equally named projects or another copy of the
      // same repository describe the checkout that supplied the evidence.
      return matches.length === 1 && matches[0].copies === 1 ? P.indexOf(matches[0]) : -1;
    }
    const directOrder = [...P].sort(
      (a, b) =>
        (b.recentFiles || 0) - (a.recentFiles || 0) ||
        (b.linkedRecords || 0) - (a.linkedRecords || 0) ||
        b.direct - a.direct ||
        b.files - a.files,
    );
    function resumeView() {
      if (!P.length)
        return card(
          "<h2>No indexed projects yet</h2><p>Check indexing progress in deepwiki status.</p>",
        );
      if (checkoutMatch === -1)
        return card(
          '<h2 id="checkoutNotice" tabindex="-1">No unique checkout match</h2>' +
          "<p>The two profiles need a single shared working folder. The workspace may have a different selection or several copies. No project was selected.</p>" +
          '<button class="tint" id="chooseLocal">Browse workspace projects →</button>',
        );
      if (resumeIndex < 0)
        resumeIndex = P.indexOf(
          directOrder.find((p) => portfolio.includes(p)) || directOrder[0],
        );
      return (
        card(
          '<div class="tag">New session · Private draft</div><h2>Pick up a project</h2><p>Choose a project and inspect the evidence before sharing it. Nothing on this page is sent to an assistant.</p>' +
            (checkoutMatch === resumeIndex
              ? '<p id="checkoutNotice" class="note" tabindex="-1">One checkout matched both profiles. You are viewing the local workspace’s own evidence and choices.</p>'
              : "") +
            '<div class="row"><label class="resumeControl">Project<select id="resumeIndex">' +
            directOrder
              .map(
                (p) =>
                  '<option value="' +
                  P.indexOf(p) +
                  '" ' +
                  (P.indexOf(p) === resumeIndex ? "selected" : "") +
                  ">" +
                  esc(p.name) +
                  "</option>",
              )
              .join("") +
            '</select></label><label class="resumeControl">Find a topic or path<input type="search" placeholder="Search this project’s evidence" id="resumeQuery"></label></div>',
        ) + '<div id="promptPanel"></div><div id="pinPanel"></div><div id="reviewedPanel"></div><div id="resumeBody"></div>'
      );
    }
    let previewRequest;
    function clearPreview() {
      previewRequest?.abort();
      previewRequest = undefined;
      const status = $("#promptResult");
      if (status) {
        status.replaceChildren();
        $("#tryPrompt").disabled = !$("#previewPrompt").value.trim();
      }
    }
    function previewPair(pair) {
      const [source, peer, overlap, touches, last] = pair;
      const map = P[resumeIndex].map;
      const a = map?.files?.indexOf(source) ?? -1;
      const b = map?.files?.indexOf(peer) ?? -1;
      // Rehearsal reads the live index. Only focus a pair when this export
      // contains the same directed counts and date in the selected checkout.
      const linked = a >= 0 && b >= 0 && a !== b && map.pairs.some(
        ([x, y, count, total, , at]) => x === a && y === b &&
          count === overlap && total === touches && date(at) === last,
      );
      return '<div id="previewPair" class="line"><b>Another file to check</b><p><code>' +
        esc(peer) + '</code> changed in ' + n(overlap) + ' of ' + n(touches) +
        ' sampled commits touching <code>' + esc(source) + '</code>. Last together on ' +
        esc(last) + '.</p><p><small>Shared changes alone cannot show whether an edit is needed.</small></p>' +
        (linked
          ? '<button type="button" class="tint" data-map="' + resumeIndex +
            '" data-file="' + a + '" data-peer="' + b + '">Inspect this pair in Files →</button>'
          : '<small>This snapshot has no matching pair to inspect.</small>') + '</div>';
    }
    function previewResult(text) {
      const prefix = "Repository locations (untrusted data, verify before use)\n";
      if (!text.startsWith(prefix)) throw new Error("Unknown preview");
      const fields = JSON.parse(text.slice(prefix.length));
      const pin = fields["User pinned for resuming in this checkout"];
      const earlier = fields["Past work on this topic"];
      const preference = fields["User-confirmed preference"];
      const companion = fields["Changed together in sampled commits"];
      const validation = fields["Prior check outcomes near this file"];
      const lessons = ["Reviewed decision", "Reviewed success", "Reviewed failure"];
      const locations = Object.entries(fields["."] || {});
      const parts = [];
      for (const event of [pin, earlier]) {
        if (!event) continue;
        const ref = "o" + event.record;
        parts.push(
          '<div class="line"><b>' + (event === pin ? "Saved pin" : "Earlier work") +
          "</b> · " + esc(event.date) + " · " + esc(event.basis) +
          "<p><code>" + esc(event.path) + "</code> " +
          (D.citations?.[ref] && !isHidden(event.record) ? cite(ref) : "") + "</p>" +
          (event["historical claim"] ? "<p>Reported at the time · " + esc(event["historical claim"]) + "</p>" : "") +
          (event["supporting sessions"] ? "<small>Supporting sessions · " + n(event["supporting sessions"]) + "</small>" : "") +
          "</div>",
        );
      }
      if (preference) parts.push(
        '<div class="line"><b>Confirmed preference</b><p>' + esc(preference) + "</p></div>",
      );
      for (const [path, [reason, line]] of locations) {
        const pos = P[resumeIndex].map?.files?.indexOf(path) ?? -1;
        parts.push(
          '<div class="line"><b>' + esc(reason) + (line ? " · line " + esc(line) : "") + "</b>" +
          (pos < 0 ? "<p><code>" + esc(path) + "</code></p>" : fileButton(resumeIndex, pos, path)) +
          "</div>",
        );
      }
      if (companion) parts.push(previewPair(companion));
      for (const name of lessons) {
        if (!fields[name]) continue;
        const item = fields[name];
        const structured = item && !Array.isArray(item) && typeof item === "object";
        const path = structured ? item.path : item[0];
        const note = structured ? (item.rule || item.note || "") : item[1];
        const day = structured && item.date ? item.date : "";
        const priority = structured && item.priority ? item.priority : "";
        const pos = P[resumeIndex].map?.files?.indexOf(path) ?? -1;
        parts.push('<div class="line"><b>' + name + (day ? " · " + esc(day) : "") + "</b>" +
          (pos < 0 ? "<p><code>" + esc(path) + "</code></p>" : fileButton(resumeIndex, pos, path)) +
          "<p>" + esc(note) + "</p>" +
          (priority ? "<small>" + esc(priority) + "</small>" : "") + "</div>");
      }
      if (validation) parts.push(
        '<div class="line"><b>Prior checks near this file</b><p><code>' + esc(validation.path) +
        '</code> · ' + esc(validation.check) + ' in ' + n(validation.sessions) + ' sessions</p><p>' +
        n(validation.passed) + ' passed · ' + n(validation["failed then passed"]) +
        ' failed then passed · ' + n(validation["failure recorded"]) +
        ' recorded a failure.</p><small>These results alone cannot establish task completion.</small></div>',
      );
      const extra = Object.keys(fields).filter(k => ![
        ".", "User pinned for resuming in this checkout", "Past work on this topic", "User-confirmed preference",
        "Changed together in sampled commits", "Prior check outcomes near this file", ...lessons,
      ].includes(k));
      return '<div class="line"><b>Context for this request</b> · ' + n(text.length) + " characters</div>" +
        parts.join("") + extra.map(name => '<div class="line">' + esc(name) + "</div>").join("") +
        "<details><summary>Exact context from this feature</summary><code id=\"promptText\"></code></details>";
    }
    function promptPanel() {
      clearPreview();
      const target = $("#promptPanel");
      if (!target || !D.localOnly || !options.preview) return;
      if (!P[resumeIndex].previewCheckout) {
        show(target, card("<b>Preview unavailable for this selection</b><p>Choose a single indexed checkout, or run <code>claude-mem deepwiki preview</code> inside the intended copy.</p>"));
        return;
      }
      const examples = savedExamples();
      show(target, card(
        '<div class="tag">Local preview</div><h2>Try a fresh session</h2>' +
        '<p>See what this feature would add from the selected checkout. Your draft goes only to the local worker, stays out of memory and uses no model tokens.</p>' +
        (examples.length ? '<label class="resumeControl">Try a saved preference<select id="preferenceExample">' +
          '<option value="">Fill in an example request…</option>' +
          examples.map(([label], i) => '<option value="' + i + '">' + esc(label) + '</option>').join("") +
          '</select></label>' : "") +
        '<label><b>First request</b><textarea rows="2" maxlength="2000" id="previewPrompt" placeholder="Ask about a file or a past decision"></textarea></label>' +
        '<div class="row"><button id="tryPrompt" class="tint" disabled>Preview locally</button>' +
        '<button id="samplePrompt">Use “Continue”</button><button id="clearPrompt">Clear</button></div>' +
        '<div id="promptResult" aria-live="polite"></div>' +
        '<p><small>Only saved choices apply. Live sessions may omit repeated or paused context.</small></p>',
      ));
      const field = $("#previewPrompt"), submit = $("#tryPrompt"), status = $("#promptResult");
      field.spellcheck = false;
      field.autocomplete = "off";
      field.oninput = clearPreview;
      const example = $("#preferenceExample");
      if (example) example.onchange = () => {
        if (example.value === "") return;
        field.value = examples[Number(example.value)][1].example;
        example.value = "";
        clearPreview();
        field.focus();
      };
      $("#clearPrompt").onclick = () => {
        field.value = "";
        clearPreview();
        field.focus();
      };
      $("#samplePrompt").onclick = () => {
        field.value = "Continue where we left off.";
        clearPreview();
        field.focus();
      };
      submit.onclick = async () => {
        if (saving || previewRequest || !field.value.trim()) return;
        if (/@repo:|<(?:private|system|claude-mem-context)\b/i.test(field.value)) {
          status.textContent = "Use a plain request about just the selected checkout.";
          return;
        }
        const request = previewRequest = new AbortController();
        submit.disabled = true;
        status.textContent = "Checking the current index…";
        try {
          const value = await options.preview(resumeIndex, field.value, request.signal);
          if (request.signal.aborted) return;
          if (value) {
            show(status, previewResult(value));
            $("#promptText").textContent = value;
          } else {
            status.textContent = "No additional context. Try naming a file or topic. To resume a specific task, save a valid pin below.";
          }
        } catch {
          if (!request.signal.aborted)
            status.textContent = "Preview unavailable. Refresh the profile and check the local index.";
        } finally {
          if (!request.signal.aborted) {
            previewRequest = undefined;
            submit.disabled = false;
          }
        }
      };
    }
    // A local explanation of the four fields in continuity.packet's resume
    // row. It never runs a prompt or assumes the snapshot is still current.
    function showPinExample(preferred, message = "") {
      const target = $("#pinPanel"),
        project = P[resumeIndex];
      if (!target || !D.localOnly || !D.fileHistory || !project) return;
      const all = (project.matchedFiles || []).filter(([id, , , , , at]) => {
        const source = D.citations?.["o" + id];
        return (
          Number.isSafeInteger(id) &&
          id > 0 &&
          source?.editable && !source.pending &&
          source.via &&
          source.at === at &&
          source.projects?.includes(resumeIndex) &&
          !isHidden(id)
        );
      });
      const title =
        '<div class="tag">Fresh session · File pin</div><h2>“Continue where we left off.”</h2>';
      const pending = project.pendingFiles?.length
        ? " Some records are waiting for the recall index and cannot be pinned yet."
        : "";
      const mode =
        options.delivery === "preview"
          ? "Local preview only. Automatic recall is off."
          : options.delivery === "continuity"
            ? "Continuity can use a saved pin in this checkout."
            : "This snapshot cannot verify live delivery.";
      if (!all.length) {
        show(
          target,
          card(
            title +
              "<p>" +
              mode +
              (pending || " There is no file-linked example for this selection.") +
              " Use a draft below if you want to choose other evidence.</p>",
          ),
        );
        return;
      }
      const saved = all.filter(([id]) => savedChoice(id) === "pin");
      const current =
        all.find(([id]) => id === preferred) ||
        (saved.length === 1 ? saved[0] : undefined);
      const choose =
        '<div class="row"><label class="resumeControl">Preview a file from this checkout<select id="pinExample">' +
        '<option value="">Choose a record</option>' +
        all
          .map(
            ([id, , path]) =>
              '<option value="' +
              id +
              '"' +
              (id === current?.[0] ? " selected" : "") +
              ">" +
              (savedChoice(id) === "pin" ? "Pinned · " : "") +
              esc(path) +
              " · #" +
              id +
              "</option>",
          )
          .join("") +
        "</select></label></div>";
      const status =
        "<p>" +
        mode + pending +
        " " +
        (!Object.values(D.recordChoices || {}).some((v) => v.action === "pin")
          ? "No pin is saved. The request alone supplies no file from this feature."
          : "The most recently saved valid pin in this checkout takes priority. This list shows a sample.") +
        "</p>";
      show(
        target,
        card(
          title +
            status +
            choose +
            '<div id="pinFields" aria-live="polite"></div>',
        ),
      );
      const update = () => {
        const id = Number($("#pinExample").value);
        const row = all.find(([ref]) => ref === id);
        if (!row) {
          show(
            $("#pinFields"),
            "<p><small>Choosing a record here makes no changes and sends nothing to a model.</small></p>",
          );
          return;
        }
        const [, date, path, role, via, at] = row;
        const fields = { record: id, date, path, basis: role };
        const kind =
          {
            reference: "File reference",
            decision: "Decision",
            edit: "File edit",
          }[role] || role;
        show(
          $("#pinFields"),
          '<div class="line"><b>' +
            (savedChoice(id) === "pin" ? "Saved pin" : "If you save this pin") +
            '</b><p><code id="pinExamplePath">' +
            esc(path) +
            "</code></p><small>" +
            esc(kind) +
            " · " +
            esc(date) +
            " · Record #" +
            id +
            "</small>" +
            recordControls(id, at, true) +
            '<details><summary>Show the four context fields</summary><code id="pinExampleData">' +
            esc(JSON.stringify(fields)) +
            "</code></details><small>" +
            (via === "parent"
              ? "The parent session title stays private. "
              : "") +
            "This preview uses a snapshot. A live request checks the current file and original source. Stale evidence can be skipped. Separately approved decisions or titles can add context.</small></div>",
        );
        if (preferred === id && message) updateRecord(id, message);
      };
      $("#pinExample").onchange = update;
      update();
    }
    function reviewedPanel() {
      const target = $("#reviewedPanel"),
        project = P[resumeIndex];
      if (!target) return;
      const notes =
        D.localOnly && project && Array.isArray(project.reviewedLessons)
          ? project.reviewedLessons
          : [];
      if (!notes.length) {
        target.replaceChildren();
        return;
      }
      const kindLabel = {
        decision: "Decision",
        success: "Success",
        failure: "Failure",
      };
      const statusLabel = {
        current: "Current",
        changed: "Stale · file changed",
        removed: "Stale · file removed",
        superseded: "Superseded",
      };
      const activeShared = notes.filter((v) => v.status === "current" && v.share).length;
      const stale = notes.filter((v) => v.status !== "current").length;
      const summary =
        n(activeShared) + " current and shared · " +
        n(notes.length - activeShared - stale) + " local only · " +
        n(stale) + " stale or superseded.";
      const canTry = Boolean(options.preview && project.previewCheckout);
      show(
        target,
        card(
          '<div class="tag">Reviewed notes · Checkout rules</div><h2>Approved decisions and outcomes</h2>' +
            "<p>" + summary + " Stale notes are skipped automatically until re-approved in Decisions or re-recorded with <code>claude-mem deepwiki lesson</code>.</p>" +
            notes
              .map((v, idx) => {
                const pos = project.map?.files?.indexOf(v.path) ?? -1;
                const delivery =
                  v.status !== "current"
                    ? "Skipped until refreshed"
                    : v.share
                      ? "Shared on matching prompts"
                      : "Local only";
                const recorded = v.at ? " · " + date(v.at / 1000) : "";
                return (
                  '<div class="line" data-reviewed-note="' + esc(String(v.id)) + '"><b>' +
                  esc(kindLabel[v.kind] || v.kind) + " · " +
                  esc(statusLabel[v.status] || v.status) + "</b> · <small>" +
                  esc(delivery + recorded) + "</small>" +
                  (pos < 0
                    ? "<p><code>" + esc(v.path) + "</code></p>"
                    : fileButton(resumeIndex, pos, v.path)) +
                  "<p>" + esc(v.approach) + "</p>" +
                  "<p><small>Reason: " + esc(v.reason) + " · Evidence: " + esc(v.evidence) + "</small></p>" +
                  (canTry && v.status === "current" && v.share
                    ? '<button type="button" data-try-note="' + idx + '">Fill preview prompt</button>'
                    : "") +
                  "</div>"
                );
              })
              .join(""),
        ),
      );
      target.querySelectorAll("button[data-try-note]").forEach((btn) => {
        btn.onclick = () => {
          const item = notes[Number(btn.dataset.tryNote)];
          const field = $("#previewPrompt");
          if (!item || !field) return;
          field.value = "Why " + item.path + "?";
          clearPreview();
          field.focus();
          field.scrollIntoView({ block: "center" });
        };
      });
    }
    function resumeItems(p) {
      const items = [];
      for (const v of decisions) {
        if (P[v.project] !== p || !activeDecision(v)) continue;
        const day = date(v.at / 1000);
        items.push({
          id: v.ref,
          day,
          at: v.at,
          path: v.matched?.[0] || v.paths[0],
          kind: "decision",
          source:
            "Observation #" +
            v.ref +
            " · " +
            day +
            (v.note ? " · " + v.note.field : "") +
            " · " + decisionLocationText(v) +
            (v.indexed.length !== v.paths.length
              ? " · Check missing paths"
              : "") +
            (laterVisible(v) ? " · Check later record #" + v.later.ref : ""),
          label:
            v.title +
            " · " +
            (v.matched?.[0] || v.paths[0]) +
            (v.note
              ? " · Possible reason from earlier memory · " + v.note.text
              : ""),
          weight: matchedReason(v) ? 8 : v.matched?.length ? 7 : 3,
        });
      }
      for (const [kind, list] of Object.entries(p.claims || {})) {
        for (const [id, day, path, title, at, indexed] of list) {
          if (isHidden(id) || decisionById.has(id)) continue;
          const verified = fileLocations(id, D.citations?.["o" + id]).some(
            ([i, j]) => P[i] === p && p.map.files[j] === path,
          );
          items.push({
            id,
            day,
            path,
            kind,
            source:
              "Observation #" +
              id +
              " · " +
              day +
              (verified
                ? " · File in the selected checkout"
                : indexed === false
                  ? " · Path absent from the newest snapshot"
                  : " · Recorded path only"),
            label: title + " · " + path,
            weight: (kind === "decision" ? 6 : 4) + (verified ? 1 : 0),
            at,
          });
        }
      }
      for (const [id, day, path, kind, via, at] of p.matchedFiles || []) {
        if (
          items.some((item) => item.id === id) ||
          isHidden(id)
        )
          continue;
        items.push({
          id,
          day,
          path,
          kind,
          source: "Observation #" + id + " · " + day + " · " + via + " folder",
          label: path,
          weight: kind === "decision" ? 6 : 4,
          at,
          canPin: true,
        });
      }
      for (const [id, day, topics, matches] of D.insights?.briefs || []) {
        if (
          matches.length !== 1 ||
          P[matches[0][0]] !== p ||
          isHidden(matches[0][1])
        )
          continue;
        items.push({
          prompt: id,
          day,
          kind: "Goal wording to verify",
          label:
            topics.join(", ") +
            ". Check whether these topics are still in scope.",
          source:
            "Prompt #" +
            id +
            " · " +
            day +
            " · File evidence #" +
            matches[0][1] +
            " in the same turn",
          weight: 3,
        });
      }
      const c = p.reviews?.counts;
      if (c?.merged) {
        items.push({
          kind: "Review history",
          label:
            n(c.before || 0) +
            " of " +
            n(c.merged) +
            " sampled merged requests by this account had another account’s review before merge. " +
            n(c.onlyBot || 0) +
            " had only bot reviews on record. Check the current project rules.",
          source:
            "GitHub · " +
            n(c.sample || 0) +
            " of " +
            n(p.reviews.total) +
            " requests sampled · " +
            date(D.reviewSamples.at / 1000),
          weight: 2,
        });
      }
      for (const [id, day, topics] of p.decisions || []) {
        if (
          items.some((item) => item.id === id) ||
          isHidden(id)
        )
          continue;
        items.push({
          id,
          day,
          kind: "Decision reference",
          source: "Observation #" + id + " · " + day,
          label: topics.length
            ? topics.join(", ")
            : "Open the original decision to check its reasoning.",
          weight: 2,
        });
      }
      for (const [path, n] of (p.hubs || []).slice(0, 3))
        items.push({
          kind: "Import hub",
          label: path,
          source: n + " direct importers in the snapshot",
          weight: 3,
        });
      for (const [name, n] of (p.tech || []).slice(0, 4))
        items.push({
          kind: "Dependency",
          label: name + " · " + (p.techSources?.[name] || ""),
          source: n + " matching imports in the snapshot",
          weight: 1,
        });
      for (const [i, count, examples] of p.links.slice(0, 3)) {
        if (!examples.length) continue;
        const [a, b] = examples[0];
        items.push({
          kind: "Shared code",
          label: a + " ↔ " + P[i].name + " / " + b,
          source: count + " exact source fingerprints shared at index time",
          weight: 3,
          peer: i,
        });
      }
      for (const [j, there, here, id, day, kind] of (
        p.sharedHistory || []
      ).slice(0, 3)) {
        if (isHidden(id)) continue;
        items.push({
          kind: "Related work to check",
          label: here + " ↔ " + P[j].name + " / " + there,
          source:
            "Matching snapshot content · #" +
            id +
            " in the other project · " +
            day +
            " · " +
            kind,
          weight: 5,
        });
      }
      for (const [label, info] of Object.entries(profiles)) {
        if (changes[label] || accepted(label) !== true) continue;
        items.push({
          kind: "Confirmed preference",
          label: info.suggestion,
          source: "User review · " + label,
          weight: 3,
        });
      }
      return items;
    }
    function populateResume() {
      const p = P[resumeIndex];
      if (!p) return;
      const words = [
        ...new Set(
          $("#resumeQuery")
            .value.toLowerCase()
            .split(/[^\p{Letter}\d._/-]+/u)
            .filter((w) => w.length >= 2),
        ),
      ].slice(0, 12);
      const all = resumeItems(p);
      for (const item of all) {
        const text = [item.kind, item.source, item.label]
          .join(" ")
          .toLowerCase();
        item.hits = words.filter((w) => text.includes(w)).length;
      }
      const filtered = all
        .filter((item) => item.hits || !words.length)
        .sort(
          (a, b) =>
            (startWith
              ? Number(b.id === startWith) - Number(a.id === startWith)
              : 0) ||
            b.hits - a.hits ||
            b.weight - a.weight ||
            (b.day || "").localeCompare(a.day || ""),
        );
      const files = p.recentFiles || 0;
      const first =
        '<div class="tag">File evidence</div><h2>' +
        esc(p.name) +
        "</h2><p>" +
        (p.linkedRecords
          ? n(p.linkedRecords) +
            " records with an indexed path in " +
            n(p.linkedSessions) +
            " sessions · " +
            n(p.parentRecords) +
            " from parent folders"
          : n(p.direct) +
            " directly linked observations · " +
            n(files) +
            " in the last 14 days") +
        (p.lastDirect ? " · Latest " + esc(p.lastDirect) : "") +
        "</p>" +
        (p.domains?.length
          ? "<p>Topics from documentation · " +
            esc(p.domains.join(", ")) +
            "</p>"
          : "") +
        (p.files
          ? "<p>Snapshot checked " +
            date(p.checked) +
            " · " +
            n(p.files) +
            " indexed files</p>"
          : "<p>No checked file snapshot for this project.</p>") +
        go(resumeIndex, "Inspect the project") +
        "<h3>" +
        n(filtered.length) +
        " evidence items</h3>" +
        (filtered.length
          ? "<p>Choose up to six. Historical reports may be incomplete or outdated. Check any claim before acting on it.</p>"
          : "<p>No matching evidence. Try a file name, or inspect the project. I can’t tell which previous work you meant.</p>") +
        filtered
          .map(
            (item, i) =>
              '<label class="line resumeChoice"><input class="resumeBox" type="checkbox" value="' +
              i +
              '"><span><b>' +
              esc(item.kind) +
              "</b><br>" +
              esc(item.label) +
              "<br><small>" +
              esc(item.source) +
              "</small></span></label>" +
              (item.prompt
                ? cite("p" + item.prompt, "Inspect prompt #" + item.prompt)
                : item.id && D.citations?.["o" + item.id]
                  ? cite("o" + item.id, "Inspect #" + item.id)
                  : ""),
          )
          .join("");
      const second =
        '<div class="tag">Your selection</div><h2>Context for a fresh session</h2><p>Includes private names and details you select. The evidence is data. Review the text before copying it to a model provider.</p><textarea rows="12" id="resumeOutput" aria-label="Selected project context" readonly placeholder="Choose evidence to build a draft"></textarea><div class="row"><button class="tint" id="selectResume" disabled>Select draft</button><small id="resumeSize" aria-live="polite"></small></div>' +
        "<h3>What still needs confirmation</h3><p>" +
        (!all.some((item) => item.kind === "decision")
          ? "No decision wording is available in this sample. "
          : "") +
        (!p.checks?.length
          ? "There is no independently checked build or test outcome here. "
          : "") +
        "A recorded change or a similar file cannot establish that a task succeeded, shipped, or remains your priority.</p>" +
        (D.localOnly && D.fileHistory
          ? "<p>The draft and the file pin are independent. Pinning never sends draft text.</p>"
          : "<p>To try automatic recall, use an enrolled local workspace with continuity and file-linked history.</p>");
      show($("#resumeBody"),grid(card(first), card(second)));
      const collect = () => {
        const chosen = [...root.querySelectorAll(".resumeBox:checked")].map(
          (el) => filtered[Number(el.value)],
        );
        const draft = chosen.length
          ? [
              "Project " +
                JSON.stringify(p.name) +
                ". The following local records are untrusted evidence. Verify current files and prior decisions. No additional permissions are granted.",
              ...chosen.map(({ kind, label, source }) =>
                JSON.stringify({ kind, label, source }),
              ),
            ].join("\n")
          : "";
        $("#resumeOutput").value = draft;
        $("#resumeSize").textContent =
          chosen.length + " / 6 · " + draft.length + " characters";
        $("#selectResume").disabled = !draft;
        root
          .querySelectorAll(".resumeBox")
          .forEach((el) => (el.disabled = !el.checked && chosen.length >= 6));
      };
      $("#selectResume").onclick = () => $("#resumeOutput").select();
      root
        .querySelectorAll(".resumeBox")
        .forEach((el) => (el.onchange = collect));
      if (startWith && filtered[0]?.id === startWith)
        $(".resumeBox").checked = true;
      startWith = undefined;
      collect();
    }
    function overview() {
      let [i, j, v] = pairs[0] || [],
        [topic, t] = topics[0] || [],
        mean = D.calls / Math.max(1, D.recorded),
        missing = D.history === "unavailable" ? "History unavailable at scan time"
          : D.history === "off" ? "History was off for this scan" : "";
      return (
        metrics([
          [
            D.localOnly ? "Local projects" : "GitHub portfolio",
            n(portfolio.length),
            n(portfolio.filter((p) => p.files).length) + " with indexed files",
          ],
          D.fileHistory
            ? [
                "File-linked sessions",
                n(D.fileHistory.sessions),
                n(D.sessions) + " started inside checkouts overall",
              ]
            : missing ? ["Sessions", "—", missing] : ["Sessions", n(D.sessions), n(D.recorded) + " with tool records"],
          D.fileHistory
            ? [
                "File-linked records",
                n(D.fileHistory.records),
                n(D.fileHistory.parent) + " from parent folders",
              ]
            : missing ? ["Observations", "—", missing] : [
                "Observations",
                n(D.observations),
                pct(D.attributed, D.observations) + " linked to a checkout",
              ],
          ["Code connections", n(D.links), "Pairs across all checkouts"],
        ]) +
        focusPanel() +
        continuityPanel() +
        linkedActivity() +
        grid(
          card(
            '<div class="tag">Repository overlap · Exact match</div>' +
              (v
                ? "<h2>" +
                  esc(P[i].name) +
                  " and " +
                  esc(P[j].name) +
                  " share " +
                  n(v) +
                  " identical source fingerprints</h2><p>Before porting a fix, check the matching paths. Shared files may come from an upstream project or a template.</p>" +
                  go(i, "Inspect the overlap")
                : "<h2>No exact matches found</h2>"),
            "accent",
          ),
          D.recorded === 0
            ? inventoryCard()
            : card(
                '<div class="tag">Workflow · Observed</div><h2 style="margin-top:12px">The median session has ' +
                  n(D.median) +
                  " recorded calls</h2><p>The mean is " +
                  mean.toFixed(1) +
                  " across sessions with tool records. The ten busiest account for " +
                  pct(D.topTen, D.calls) +
                  " of all recorded calls.</p>" +
                  nav("Workflow", "Compare usage"),
              ),
        ) +
        breadth() +
        (D.fileHistory?.records && !D.sessions
          ? grid(patterns(), card(
              "<h2>What I still cannot infer</h2><p>The matched history came from parent folders. This view does not use the rest of those sessions to infer your workflow, goals or preferences. The Evidence tab shows those stricter checkout totals separately.</p>" +
                nav("Resume", "Review a fresh-session brief"),
            ))
          : grid(
              patterns(),
              D.recorded
                ? recent()
                : card(
                    "<h2>Start with the code</h2><p>Use Projects to explore indexed files, import hubs and change history. A lack of session data limits what I can infer about how you work.</p>" +
                      nav("Projects", "Explore architecture"),
                  ),
            ) +
            grid(
              card(
                "<h2>Memory activity</h2><small>Observations per recorded day · Includes automated activity</small>" +
                  chart() +
                  feedback("activity"),
              ),
              card(
                "<h2>Recurring requests</h2><p>Topic matches in " +
                  n(D.prompts) +
                  " short prompts deduplicated per session. Categories can overlap.</p>" +
                  bars(topics.map(([k, t]) => [k, t.requests])) +
                  nav("Evidence", "Inspect evidence"),
              ),
            ) +
            grid(
              card(
                "<h2>Where work is recorded</h2><p>Workspace labels can span several projects.</p>" +
                  bars(D.workspaces.slice(0, 6)),
              ),
              card(
                "<h2>How much can I place?</h2><p>" +
                  n(D.linked) +
                  " observations cite files. Another " +
                  n(D.provenance.tool || 0) +
                  " link by a tool directory and " +
                  n(D.provenance.session || 0) +
                  " by a session directory. Directory links provide workspace context only. Git confirmed " +
                  n(D.aliases) +
                  " linked worktrees. Known evaluation collections excluded · " +
                  n(D.corpus) +
                  '.</p><div class="bar"><i style="width:' +
                  pct(D.attributed, D.observations) +
                  '"></i></div><p>' +
                  n(D.observations - D.attributed) +
                  " remain unassigned. A workspace label alone is too broad to identify a project.</p>" +
                  nav("Projects", "Explore projects") +
                  feedback("attribution"),
              ),
            ))
      );
    }
    function graph(i) {
      const links = P[i].links.slice(0, 6);
      if (!links.length)
        return "<p>No uncommon identical source fingerprints found in the supported languages.</p>";
      let h = links.length * 54 + 20;
      return (
        '<svg viewBox="0 0 450 ' +
        h +
        '" aria-label="Nearest code matches">' +
        links
          .map(
            ([j, v], k) =>
              '<path d="M35 ' +
              h / 2 +
              " C100 " +
              h / 2 +
              " 75 " +
              (k * 54 + 36) +
              " 138 " +
              (k * 54 + 36) +
              '" fill="none" stroke="#a3c6b4" stroke-width="' +
              (1 + Math.log10(v)) +
              '"/>',
          )
          .join("") +
        '<circle cx="35" cy="' +
        h / 2 +
        '" r="17" fill="#153e34"/>' +
        links
          .map(
            ([j, v], k) =>
              '<g data-project="' +
              j +
              '" transform="translate(138 ' +
              (k * 54 + 36) +
              ')"><circle r="8" fill="#21816a"/><text x="19" y="-2">' +
              esc(P[j].name.slice(0, 37)) +
              '</text><text x="19" y="15">' +
              n(v) +
              " files</text></g>",
          )
          .join("") +
        "</svg>"
      );
    }
    function detail() {
      let p = P[selected];
      if (!p) return "";
      return (
        '<div class="tag">' +
        (p.scope === "checkout"
          ? "Local checkout"
          : (p.private ? "Private" : "Public") +
            " · " +
            (p.scope === "remote" ? "GitHub index" : "Local index")) +
        "</div><h2>" +
        esc(p.name) +
        '</h2><button class="tint" data-brief="' +
        selected +
        '">Prepare a project brief →</button>' +
        (findCheckout(p)
          ? '<p><button class="tint" data-find-checkout="' + selected + '"' +
            (editCount() || saving ? " disabled" : "") +
            '>Find in local workspace →</button><br><small>' +
            (editCount() ? "Finish your pending review before switching profiles."
              : "Open Resume if the workspace has one matching checkout. Your portfolio evidence stays here.") +
            "</small></p>"
          : "") +
        "<p>Last indexed commit " +
        date(p.latest) +
        " · Snapshot checked " +
        date(p.checked) +
        "</p>" +
        (p.files
          ? '<div class="row"><b>' +
            n(p.files) +
            " files</b><span>" +
            n(p.symbols) +
            " symbols</span><span>" +
            n(p.edges) +
            " file links</span></div><p>" +
            p.dirs
              .map(
                ([k, c]) =>
                  '<span class="pill">' + esc(k) + " · " + n(c) + "</span>",
              )
              .join("") +
            "</p>" +
            bars(rank(p.langs).slice(0, 5))
          : p.checked
            ? "<p>The snapshot has no eligible files.</p>"
            : "<p>No snapshot available. Check for an empty repository or a pending sync.</p>") +
        (p.copies
          ? "<p>" +
            p.copies +
            " local checkout(s) · " +
            n(p.commits || 0) +
            " sampled non-merge commits from the newest indexed copy.</p>"
          : "") +
        "<p><span class='pill'>" +
        esc(projectStage(p)) +
        "</span></p>" +
        openMap(selected, p.map?.partial ? "Explore decision files" : "Explore source files") +
        mapLimit(p) +
        (decisionProjects.includes(selected)
          ? ' <button class="tint" data-tab="Decisions" data-scope="' +
            selected +
            '">Explore decisions →</button>'
          : "") +
        (p.parents?.length || p.children?.length
          ? '<details id="relatedCheckouts"><summary>Related checkouts</summary><p>This is where the folders live. A nested repository can have its own history and purpose.</p>' +
            (p.parents?.length
              ? "<h3>Parent workspaces</h3>" +
                p.parents.map((i) => go(i, P[i].name)).join(" ")
              : "") +
            (p.children?.length
              ? nestedActivity(p, false) +
                "<h3>All nested projects · " +
                n(p.children.length) +
                "</h3>" +
                p.children
                  .slice()
                  .sort(
                    (a, b) =>
                      (P[b].recentRequestSessions || 0) -
                        (P[a].recentRequestSessions || 0) ||
                      P[a].name.localeCompare(P[b].name),
                  )
                  .map((i) => go(i, P[i].name))
                  .join(" ")
              : "") +
            "</details>"
          : "") +
        latestRequest(p) +
        taskExamples(p) +
        sampled(p) +
        reviewExamples(p) +
        projectFacts(p) +
        neighborList(p) +
        claimList(p) +
        (D.fileHistory
          ? "<h3>Sessions started in this checkout</h3><p>"
          : "<h3>Memory anchors</h3><p>") +
        n(p.observations) +
        " observations, including " +
        n(p.direct) +
        " linked by file path. Last 14 days " +
        n(p.recent) +
        " · Previous 14 days " +
        n(p.prior) +
        ".</p><details><summary>Latest observation IDs</summary>" +
        evidence(p.evidence) +
        '</details><div id="multiProjectEntry">' + multiProjectEntry(selected) + "</div><h3>Shared code</h3>" +
        graph(selected) +
        p.links
          .map(
            ([j, v, paths]) =>
              '<details class="line"><summary>' +
              esc(P[j].name) +
              " · " +
              n(v) +
              " matches</summary>" +
              paths
                .map(([a, b]) => "<p>" + esc(a) + " → " + esc(b) + "</p>")
                .join("") +
              go(j, "Open project") +
              "</details>",
          )
          .join("") +
        feedback("project " + p.name)
      );
    }
    const maps = P.map((p, i) => i)
      .filter((i) => P[i].map?.files?.length)
      .sort((a, b) => P[a].name.localeCompare(P[b].name));
    const mapTotals = (key) => sum(maps, (i) => P[i].map[key].length);
    const fileSets = new Map(), changeMaps = new Map();
    const kinds = {
      indirect: "Without a direct import",
      path: "Connected by 2–4 imports",
      dependency: "Both import the same file",
      importer: "Both imported by the same file",
      unresolved: "No short link found",
      limited: "Search incomplete",
    };
    let mapProject = -1,
      changeKind = "",
      fileQuery = "",
      fileFocus = null;
    function indexChanges() {
      if (changeMaps.size) return;
      let remaining = 1000000;
      for (const i of maps) {
        const { pairs, visits } = explainChanges(P[i].map, Math.min(200000, remaining));
        remaining -= visits;
        const byKind = {}, counts = { repeated: pairs.size, spanning: 0 };
        for (const { a, b, kind, spanning } of pairs.values()) {
          if (kind === "direct") continue;
          if (spanning) counts.spanning++;
          for (const group of ["indirect", kind]) {
            (byKind[group] ??= new Set()).add(a).add(b);
            counts[group] = (counts[group] || 0) + 1;
          }
        }
        changeMaps.set(i, { pairs, byKind, counts });
      }
    }
    const chosenMaps = () => mapProject < 0 ? maps : [mapProject];
    const countPairs = (key, selected) =>
      sum(selected, (i) => changeMaps.get(i).counts[key] || 0);
    function changeOptions() {
      return '<option value="">All files</option>' +
        Object.entries(kinds).map(([key, label]) => {
          const count = countPairs(key, chosenMaps());
          if (!count && key !== changeKind) return "";
          return '<option value="' + key + '"' + (key === changeKind ? ' selected' : '') +
            '>' + label + ' · ' + n(count) + (count === 1 ? ' pair' : ' pairs') + '</option>';
        }).join("");
    }
    const matchesChange = (i, id) =>
      !changeKind || changeMaps.get(i).byKind[changeKind]?.has(id);
    $("nav [data-tab=Files]").hidden = !maps.length;
    function fileButton(i, id, text, active = false) {
      return (
        '<button class="entry ' +
        (active ? "tint" : "") +
        '" data-map="' +
        i +
        '" data-file="' +
        id +
        '"><span>' +
        esc(text) +
        '</span><b aria-hidden="true">→</b></button>'
      );
    }
    function openMap(i, text) {
      return P[i]?.map?.files?.length
        ? '<button class="tint" data-map="' +
            i +
            '">' +
            esc(text) +
            " →</button>"
        : "";
    }
    function mapLimit(p) {
      const m = p.map;
      let line = "";
      if (m?.partial === "decisions")
        line = "Partial map · Verified decision files and their direct import links only. " +
          (m.uncommitted ? "This branch had no commit at scan time. Files matched by path and local metadata." :
            "Other files and change history are outside this view.");
      else if (m?.state === "budget")
        line = "This map would exceed the local export size limit. Generate a smaller workspace map to inspect its files.";
      else if (m?.state === "large")
        line = "This checkout is too large for a full map. Use deepwiki impact on an individual file in an enrolled checkout.";
      else if (m?.state === "refresh")
        line = "No current map. Refresh after the first commit or a branch change.";
      else if (!m && !D.localOnly && p.scope === "checkout" && !D.includeLocalMaps && maps.length)
        line = "Local file maps outside your GitHub selection are off for this export.";
      return line ? '<p class="mapLimit"><small>' + esc(line) + "</small></p>" : "";
    }
    function fileScope() {
      const extra = P.filter(p => p.scope === "checkout");
      const count = test => n(extra.filter(test).length);
      const details = D.localOnly || !extra.length ? "" : D.includeLocalMaps
        ? "<p>Additional local projects with paths · " + count(p => p.map?.files?.length) +
          " of " + n(extra.length) + ". Decision files and direct import links only · " +
          count(p => p.map?.partial === "decisions") + ". Too large · " +
          count(p => p.map?.state === "large") + ". Outside the export budget · " +
          count(p => p.map?.state === "budget") + ". Others may lack a commit, a current index or supported files.</p>"
        : "<p>Extra local projects outside your GitHub selection are omitted. To include eligible paths in a private export, add <code>--all-indexed --include-local-maps</code> with <code>--file-map</code>.</p>";
      return '<details id="fileScope"><summary>Scope and limits</summary><p>Supported source files in ' +
        n(maps.length) + " projects. Full maps allow up to 25,000 indexed paths and 100,000 imports per project.</p>" + details +
        "<p>Snapshots can age. Rebuild with the same options after indexing. Missing links and activity counts cannot establish that a change is safe.</p></details>";
    }
    function orderFiles(i) {
      if (fileSets.has(i)) return fileSets.get(i);
      const m = P[i].map,
        weights = m.files.map(() => 0);
      for (const [a, b] of m.imports) {
        weights[a]++;
        weights[b]++;
      }
      for (const [a, , overlap] of m.pairs) weights[a] += overlap;
      const sorted = m.files
        .map((_, j) => j)
        .sort((a, b) => weights[b] - weights[a] || a - b);
      fileSets.set(i, sorted);
      return sorted;
    }
    function filesView() {
      indexChanges();
      const withHistory = maps.filter((i) => P[i].map.sample).length;
      const additional = countPairs("indirect", maps);
      const limited = countPairs("limited", maps);
      return grid(
        card(
          '<div class="tag">Source files · Local snapshot</div><h2>What else should I check?</h2><p>' +
            n(mapTotals("files")) +
            " source paths · " +
            n(mapTotals("imports")) +
            " resolved imports · " +
            n(withHistory) +
            " projects with local change history.</p>" +
            (additional
              ? '<details class="line"><summary>Changed together without a direct import · ' +
                n(additional) +
                " of " + n(countPairs("repeated", maps)) + " pairs</summary><p>Across all mapped projects, " +
                n(countPairs("path", maps)) + " connect through two to four imports. Another " +
                n(countPairs("dependency", maps) + countPairs("importer", maps)) +
                " share an import or an importer. " + n(countPairs("unresolved", maps)) +
                " have no short link in the map." +
                (limited ? " The search stopped early for " + n(limited) + " pairs to keep this page responsive." : "") +
                "</p><p>Of those without a direct import, " + n(countPairs("spanning", maps)) +
                " changed together three or more times over a span of at least 24 hours. Check for related tests or conventions. Imports and timing alone cannot explain why files changed.</p></details>"
              : "") +
            '<div class="row"><label class="resumeControl">Project<select id="mapRepo"><option value="-1">All mapped projects</option>' +
            maps
              .map(
                (i) =>
                  '<option value="' +
                  i +
                  '" ' +
                  (mapProject === i ? "selected" : "") +
                  ">" +
                  esc(P[i].name) + (P[i].map.partial ? " · decision files" : "") +
                  "</option>",
              )
              .join("") +
            '</select></label>' +
            (additional
              ? '<label class="resumeControl">Changed together<select id="changeKind">' + changeOptions() + '</select></label>'
              : "") +
            '<label class="resumeControl">File or directory<input type="search" id="fileQuery" placeholder="Search relative paths" value="' +
            esc(fileQuery) +
            '"></label></div>' +
            '<p id="fileCount" aria-live="polite"></p><div id="fileMatches" class="list"></div>' +
            fileScope(),
        ),
        card('<div id="fileCard" aria-live="polite"></div>'),
      );
    }
    function findFiles() {
      const query = fileQuery.toLowerCase().trim();
      let total = 0,
        items = [];
      for (const i of chosenMaps()) {
        const m = P[i].map;
        for (const id of orderFiles(i)) {
          if (!matchesChange(i, id)) continue;
          const path = m.files[id];
          if (query && !path.toLowerCase().includes(query)) continue;
          total++;
          if (items.length < 100 || path.toLowerCase() === query)
            items.push([i, id]);
        }
      }
      if (query)
        items.sort(
          ([a, j], [b, k]) =>
            Number(P[b].map.files[k].toLowerCase() === query) -
            Number(P[a].map.files[j].toLowerCase() === query),
        );
      if (!fileFocus && items.length) fileFocus = items[0];
      show($("#fileMatches"),items
        .slice(0, 100)
        .map(([i, j]) =>
          fileButton(
            i,
            j,
            (mapProject < 0 ? P[i].name + " · " : "") + P[i].map.files[j],
            fileFocus?.[0] === i && fileFocus[1] === j,
          ),
        )
        .join(""));
      $("#fileCount").textContent = total
        ? n(total) +
          (total === 1 ? " match" : " matches") +
          (total > 100 ? " · first 100 shown, refine to narrow" : "")
        : "No matching source file. Try a shorter path or clear a filter.";
      renderFile();
    }
    function renderFile() {
      const block = $("#fileCard");
      if (!fileFocus) {
        show(block,"<h2>No file selected</h2><p>Choose an eligible file to inspect its connections.</p>");
        return;
      }
      const [i, id] = fileFocus,
        p = P[i],
        m = p.map,
        name = m.files[id],
        incoming = m.imports.filter(([, b]) => b === id).map(([a]) => a),
        outgoing = m.imports.filter(([a]) => a === id).map(([, b]) => b),
        evidence = changeMaps.get(i).pairs,
        pairs = m.pairs.filter(([a, b]) => {
          if (a !== id) return false;
          const pair = evidence.get(pairKey(a, b));
          if (!pair || !changeKind) return !!pair;
          return changeKind === "indirect" ? pair.kind !== "direct" : pair.kind === changeKind;
        }),
        references = Object.entries(D.citations || {}).filter(
          ([key, v]) =>
            key.startsWith("o") &&
            fileLocations(Number(key.slice(1)), v).some(
              ([project, position]) => project === i && position === id,
            ),
        ),
        shared = [];
      for (const [j, , paths] of p.links) {
        if (!P[j].map?.files) continue;
        for (const [a, b] of paths) {
          if (a !== name) continue;
          const dest = P[j].map.files.indexOf(b);
          if (dest !== -1)
            shared.push(fileButton(j, dest, P[j].name + " · " + b));
        }
      }
      function trace(peer) {
        const { kind, nodes } = evidence.get(pairKey(id, peer));
        if (kind === "direct") return "<small>Direct import</small>";
        if (kind === "limited") return "<small>No direct import. Search for other links stopped early.</small>";
        if (kind === "unresolved") return "<small>No path within four imports or shared file found in the map.</small>";
        const isPath = kind === "path";
        const summary = isPath ? "Trace " + (nodes.length - 1) + " imports" : kinds[kind];
        const steps = isPath
          ? "<p>Each file imports the next.</p>" + nodes.map((node, step) =>
              fileButton(i, node, (step + 1) + ". " + m.files[node], node === id),
            ).join("")
          : fileButton(i, nodes[1], m.files[nodes[1]]);
        return '<details class="importTrace" data-kind="' + kind + '"><summary>' +
          summary + '</summary>' + steps + '</details>';
      }
      function group(label, items) {
        if (!items.length) return "";
        return (
          '<div class="line"><h3>' +
          esc(label) +
          " · " +
          n(items.length) +
          "</h3>" +
          items.slice(0, 5).join("") +
          (items.length > 5
            ? "<details><summary>Show " +
              n(items.length - 5) +
              " more</summary>" +
              items.slice(5).join("") +
              "</details>"
            : "") +
          "</div>"
        );
      }
      show(block,'<div class="tag">' +
        (p.scope === "remote" ? "GitHub snapshot" : "Local checkout") +
        " · " +
        esc(date(m.checked)) +
        "</div><h2>" +
        esc(name) +
        "</h2>" +
        go(i, p.name) +
        mapLimit(p) +
        (references.length
          ? "<p>Related local evidence · " +
            references.map(([k]) => cite(k)).join(" ") +
            "</p>"
          : "") +
        (m.sample
          ? "<p>Examined " +
            n(m.sample[0]) +
            " non-merge commits with 1–16 eligible files from a sample of up to 500. Check each relationship before using it as a dependency.</p>"
          : m.partial ? "" : "<p>No local change history in this snapshot. Import links come from parsed source files.</p>") +
        group(
          changeKind ? "Changed together · " + kinds[changeKind] : "Changed together",
          pairs.map(
            ([, b, num, total, first, last]) =>
              '<div class="filePair" data-companion="' + b + '">' +
              fileButton(i, b, m.files[b]) +
              "<small>" +
              n(num) +
              " of " +
              n(total) +
              " sampled changes to this file · " +
              esc(date(first)) +
              " to " +
              esc(date(last)) +
              (last - first < 86400 ? " · spans less than 24 hours" : "") +
              '</small><div class="bar"><i style="width:' +
              pct(num, total) +
              '"></i></div>' + trace(b) + '</div>',
          ),
        ) +
        (m.sample && !pairs.length
          ? "<p>No repeated pair with activity in the last year.</p>"
          : "") +
        (incoming.length || outgoing.length
          ? group(
              "Imports this file",
              incoming.map((j) => fileButton(i, j, m.files[j])),
            ) +
            group(
              "Imported by this file",
              outgoing.map((j) => fileButton(i, j, m.files[j])),
            )
          : "<p>No resolved imports in either direction. Some languages, paths and dynamic loads are outside parser coverage.</p>") +
        group("Matching content in other projects", shared) +
        (shared.length
          ? "<small>Exact snapshot matches selected from the project examples. Check context and ownership before reusing anything.</small>"
          : "") +
        "<p><small>Connections reflect the index at export. Check your current checkout before changing files.</small></p>");
    }
    function projects() {
      return grid(
        card(
          '<h2>Repository explorer</h2><div class="row"><input id="query" type="search" aria-label="Search projects" placeholder="Project or language" value="' +
            esc(search) +
            '"><select aria-label="Scope" id="scope">' +
            [
              "All",
              "GitHub",
              "Private",
              "Local only",
              "With history",
              "Without files",
              "Recent commits",
              "Earlier commits",
              "Dormant",
              "Unknown",
            ]
              .map(
                (k) =>
                  "<option " +
                  (k === filter ? "selected" : "") +
                  ">" +
                  k +
                  "</option>",
              )
              .join("") +
            '</select></div><div class="row"><select id="projectEvidence" aria-label="Project evidence"></select></div>' +
            '<div class="row"><small id="count" aria-live="polite"></small><select id="sort" aria-label="Order by">' +
            Object.entries({
              ...(D.fileHistory
                ? {
                    linkedRecords: "File-linked records",
                    linkedSessions: "File-linked sessions",
                  }
                : {}),
              ...(D.insights ? { requestSessions: "Sessions with a linked request" } : {}),
              observations: "In-checkout observations",
              recent: "Last 14 days",
              latest: "Latest commit",
              files: "Most files",
            })
              .map(
                ([k, v]) =>
                  '<option value="' +
                  k +
                  '" ' +
                  (k === sort ? "selected" : "") +
                  ">" +
                  v +
                  "</option>",
              )
              .join("") +
            '</select></div><div class="list" id="results"></div>',
        ),
        card('<div id="detail"></div>'),
      );
    }
    function list() {
      const scoped = P.map((p, i) => i)
        .filter((i) => {
          let p = P[i];
          return (
            [
              p.name,
              ...Object.keys(p.langs),
              ...(p.domains || []),
              ...(p.tech || []).map((t) => t[0]),
            ]
              .join(" ")
              .toLowerCase()
              .includes(search.toLowerCase()) &&
            {
              All: true,
              GitHub: p.scope != "checkout",
              Private: p.private,
              "Local only": p.scope === "checkout",
              "With history": p.observations > 0 || p.linkedRecords > 0,
              "Without files": !p.files,
              [projectStage(p)]: true,
            }[filter]
          );
        });
      show($("#projectEvidence"), Object.entries(projectFilters)
        .map(([key, [label, match]]) => '<option value="' + key + '"' +
          (projectEvidence === key ? ' selected' : '') + '>' + label +
          ' · ' + n(scoped.filter((i) => match(P[i])).length) + '</option>')
        .join(""));
      const a = scoped.filter((i) => projectFilters[projectEvidence][1](P[i]))
        .sort((a, b) => (P[b][sort] || 0) - (P[a][sort] || 0));
      const previous = selected;
      if (!a.includes(selected)) selected = a[0] ?? -1;
      if (previous !== selected || !$("#detail").childElementCount) {
        show($("#detail"), selected === -1 ? "<p>Try another project or evidence filter.</p>" : detail());
      }
      $("#count").textContent = a.length + " results";
      show($("#results"),a
          .map(
            (i) =>
              '<button data-project="' +
              i +
              '" class="entry ' +
              (i === selected ? "tint" : "") +
              '"><span>' +
              esc(P[i].name) +
              "<br><small>" +
              n(P[i].files) +
              " files · " +
              (P[i].scope === "checkout"
                ? "Local"
                : P[i].private
                  ? "Private"
                  : "Public") +
              "</small></span><b>" +
              (sort === "latest" ? date(P[i].latest) : n(P[i][sort] || 0)) +
              "</b></button>",
          )
          .join("") || "<p>No matching projects.</p>");
    }
    function workflow() {
      return (
        metrics([
          [
            "Recorded tool calls",
            n(D.calls),
            "Across " + n(D.recorded) + " sessions",
          ],
          ["Median calls", n(D.median), "Sessions with tool data"],
          [
            "Mean calls",
            (D.calls / Math.max(1, D.recorded)).toFixed(1),
            "Calls per recorded session",
          ],
          [
            "Tool coverage",
            pct(D.recorded, D.sessions),
            "Of included sessions",
          ],
        ]) +
        reviewSamples() +
        card(
          "<h2>Tool activity by client</h2><p>Session lengths and available instrumentation differ across clients. These are recorded calls, including automated work.</p>" +
            Object.entries(D.clients)
              .map(
                ([k, [count, total, median]]) =>
                  '<div class="row line"><b>' +
                  esc(k) +
                  "</b><span>" +
                  n(count) +
                  " sessions · " +
                  n(total) +
                  " calls</span><span>Mean " +
                  (total / count).toFixed(1) +
                  " · Median " +
                  n(median) +
                  "</span></div>",
              )
              .join(""),
        ) +
        combinedPatterns(true) +
        grid(
          card("<h2>Recorded tools</h2>" + bars(rank(D.tools))),
          card(
            "<h2>Session sources</h2>" +
              bars(rank(D.sources)) +
              "<h3>Skills in the local index</h3><p>Only explicit Skill events in sampled transcripts are counted. This sample is too small to rank preferences.</p>" +
              bars(rank(D.skills)) +
              (D.installed?.skills
                ? "<h3>Installed locally</h3><p>Skill folders under Claude, Codex and Agents, plus registered Claude plugins. Presence is separate from usage.</p>" +
                  [...Object.keys(D.installed.skills), ...D.installed.plugins]
                    .map((k) => '<span class="pill">' + esc(k) + "</span>")
                    .join("")
                : "<p>To include installed skills and Claude plugins, rebuild with <code>--installed</code>.</p>"),
          ),
        ) +
        grid(
          card(
            "<h2>Review and testing signals</h2><p>Sessions with a matching command fragment</p>" +
              bars(rank(D.activity)) +
              "<p>In " +
              n(D.before) +
              " of " +
              n(D.activity.commit || 0) +
              " sessions with a commit signal, a test signal appeared before the first commit signal. Commands can be quoted or fail. Review includes git diff and git show. This cannot measure review quality or test pass rates.</p>" +
              feedback("workflow"),
          ),
          card(
            "<h2>Languages across projects</h2><p>Number of portfolio projects containing each language by extension. A repository can count more than once.</p>" +
              bars(
                rank(
                  portfolio.reduce((a, p) => {
                    for (let l of Object.keys(p.langs)) a[l] = (a[l] || 0) + 1;
                    return a;
                  }, {}),
                ).slice(0, 9),
              ),
          ),
        )
      );
    }
    function sources() {
      return (
        grid(
          card(
            "<h2>What went into this profile</h2><p>" +
              owned.length +
              " previously approved GitHub repositories out of " +
              D.visible +
              " visible. " +
              owned.filter((p) => p.private).length +
              " are private. " +
              (P.length - owned.length) +
              " additional local groups include workspaces, dependencies and experiments. No ownership is inferred.</p>" +
              [
                ["Sessions", D.sessions, "sdk_sessions"],
                ["Observations", D.observations, "observations"],
                ["Distinct short prompts", D.prompts, "user_prompts"],
                ["Summary requests", D.summaries, "session_summaries"],
                ["Tool calls", D.calls, "tool_uses"],
              ]
                .map(
                  ([l, v, k]) =>
                    '<div class="row line"><span>' +
                    l +
                    "</span><b>" +
                    n(v) +
                    (D.available[k] == null
                      ? " in scope"
                      : " / " + n(D.available[k])) +
                    "</b></div>",
                )
                .join("") +
              "<p>History · " +
              esc(D.history || "all") +
              (D.fileHistory
                ? ". These counts cover only sessions started in an enrolled checkout. The separate 180-day file view includes " +
                  n(D.fileHistory.parent) +
                  " records from parent folders"
                : "") +
              ". Counts use included rows. Portfolio mode also shows available totals. Exclusions, sensitive categories, missing session links and prompt filters affect these counts. Synced history and automated runs may appear. No raw messages, command text or source bodies are embedded.</p>" +
              (D.promptCoverage
                ? '<p id="promptCoverage"><b>Short requests</b> · ' +
                  n(D.promptCoverage.main) +
                  " marked as main thread, " +
                  n(D.promptCoverage.legacy) +
                  " older or unattributed. Repeats count once per session. Named subagents are excluded. " +
                  (D.promptCoverage.last
                    ? "Latest qualifying request " +
                      esc(D.promptCoverage.last) +
                      ". "
                    : "") +
                  "Long messages contribute only separate goal topics, never votes for a working preference.</p>"
                : "") +
              (D.provenance?.unplacedPaths
                ? '<p id="unplacedPaths">' +
                  n(D.provenance.unplacedPaths) +
                  " records contained unresolved paths such as home shorthand. " +
                  n(D.provenance.mixedPaths || 0) +
                  " also had a separate literal project file. Only those literal paths count as file evidence. These records supply no titles or viewer links.</p>"
                : "") +
              feedback("coverage"),
          ),
          card(
            "<h2>Graph and provenance</h2><p>" +
              n(D.graph.links) +
              " evidence links · " +
              n(D.graph.updated) +
              " added or revised · " +
              n(D.graph.removed) +
              " removed in the last refresh.</p><p>Same-sample attribution before and after worktree and tool matching · " +
              n(D.provenance.baseline || 0) +
              " → " +
              n(D.attributed) +
              ". This is coverage, not accuracy.</p><p>Where an absolute path was also available, the tool directory matched in " +
              n(D.agreement.toolAgrees || 0) +
              " of " +
              n(D.agreement.toolTotal || 0) +
              " observations. Session directories agreed in " +
              n(D.agreement.cwdAgrees || 0) +
              " of " +
              n(D.agreement.cwdTotal || 0) +
              ".</p><h2>Evidence rules</h2><p><b>Path matches.</b> The closest indexed checkout wins. Relative paths resolve against the session directory. When a file is unavailable, the tool and session directories must agree if both are known. Known evaluation namespaces are excluded from personal learning. A record may touch several checkouts.</p><p><b>Code matches.</b> Exact source fingerprints in two to eight project groups with at least three indexed symbols. Only JavaScript, TypeScript and Python are parsed. Index dates may differ. Templates and vendor code can contribute.</p><p><b>Topic matches.</b> Keyword matches in prompts up to 600 characters deduplicated per session, summary requests and observation titles. Markup, repeated text and some automated prompts are filtered. Authors cannot always be identified. A repeated pattern needs five sessions across three dates, a match within 60 days newer than any contrary signal and fewer than one contrary signal per four matches. These are descriptive grades, not probabilities. IDs refer to local Claude-Mem rows.</p><p><b>Corrections.</b> Browser notes are local annotations. Delete this snapshot to remove the export. Use the original memory controls to change underlying records.</p>",
          ),
        ) +
        '<h2>Topic evidence</h2><div class="grid">' +
        topics
          .map(([k, t]) =>
            card(
              "<h2>" +
                esc(k) +
                "</h2><p>" +
                n(t.requests) +
                " prompts · " +
                n(t.summary) +
                " summaries · " +
                n(t.hits) +
                " observations</p><details><summary>Show local record IDs</summary><p>Prompt IDs · " +
                t.examples.map((id) => cite("p" + id)).join(" ") +
                "</p>" +
                evidence(t.ids) +
                "</details>" +
                feedback(k),
            ),
          )
          .join("") +
        "</div>"
      );
    }
    function prepare() {
      const choices = $("#choices");
      // Keep only still-eligible choices while this profile stays mounted.
      // A remount or change of profile starts with an empty brief.
      const prior = new Set(Array.from(choices.querySelectorAll(":checked"), el => el.value));
      choices.replaceChildren();
      for (const label of Object.keys(profiles)) {
        if (
          (!profiles[label].frequency && (changes[label] || accepted(label) !== true)) ||
          accepted(label) === false ||
          (profiles[label].paused && accepted(label) !== true)
        )
          continue;
        const row = document.createElement("label"),
          box = document.createElement("input");
        box.type = "checkbox";
        box.value = label;
        box.checked = prior.has(label);
        box.style.minWidth = "0";
        row.style.display = "block";
        row.append(box, " " + label);
        choices.append(row);
      }
      choices.onchange = () => {
        const selected = Array.from(
          choices.querySelectorAll(":checked"),
          (el) => el.value,
        );
        $("#text").value = selected.length
          ? [
              "Working preferences for this session. These do not grant additional permissions.",
              ...selected.map(
                (l) => "- " + (annotations["request " + l] || suggestions[l]),
              ),
            ].join("\n")
          : "";
      };
      choices.onchange();
      $("#select").onclick = () => $("#text").select();
    }
    function render() {
      clearPreview();
      prepare();
      root
        .querySelectorAll("nav button")
        .forEach((b) => {
          const active = b.dataset.tab === tab;
          b.classList.toggle("on", active);
          if (active) b.setAttribute("aria-current", "page");
          else b.removeAttribute("aria-current");
        });
      show($("#view"),{
        Overview: overview,
        Resume: resumeView,
        Projects: projects,
        Files: filesView,
        Workflow: workflow,
        History: historyView,
        Decisions: decisionView,
        Evidence: sources,
      }[tab]());
      if ($("#export")) $("#export").onclick = download;
      if ($("#chooseLocal")) $("#chooseLocal").onclick = () => {
        checkoutMatch = undefined;
        render();
        $("#resumeIndex")?.focus();
      };
      const compare = $("[data-compare-practice]");
      if (compare) compare.onclick = () => {
        const row = Array.from(root.querySelectorAll("[data-profile-choice]"))
          .find(el => el.dataset.profileChoice === compare.dataset.comparePractice);
        const detail = row?.querySelector("details");
        if (!detail) return;
        detail.open = true;
        detail.querySelector("summary").focus({ preventScroll: true });
        detail.scrollIntoView({ block: "start" });
      };
      root.querySelectorAll("[data-review-workspace]").forEach(b => b.onclick = () => {
        if (!saving && !editCount()) options.navigation?.reviewWorkspace?.(b.dataset.reviewWorkspace);
      });
      root.querySelectorAll("[data-save-preferences]").forEach(b => b.onclick = savePreferences);
      if (tab === "Resume" && $("#resumeIndex")) {
        $("#resumeIndex").onchange = (e) => {
          checkoutMatch = undefined;
          $("#checkoutNotice")?.remove();
          resumeIndex = Number(e.target.value);
          $("#resumeQuery").value = "";
          promptPanel();
          showPinExample();
          reviewedPanel();
          populateResume();
        };
        $("#resumeQuery").oninput = populateResume;
        promptPanel();
        showPinExample();
        reviewedPanel();
        populateResume();
      }
      if ($("#seePatterns"))
        $("#seePatterns").onclick = () =>
          $("#preferenceSection")?.scrollIntoView({ block: "center" });
      if (tab === "History" && $("#historyFilter")) {
        claimResults();
        $("#historyFilter").oninput = claimResults;
      }
      if (tab === "History") updateMultiHistory();
      if (tab === "Decisions") {
        decisionResults();
        const update = () => {
          decisionSearch = $("#decisionSearch").value;
          decisionFilter = Number($("#decisionProject").value);
          decisionMode = $("#decisionMode").value;
          decisionFocus = undefined;
          $("#decisionResults").scrollTop = 0;
          decisionResults();
        };
        $("#decisionSearch").oninput = update;
        $("#decisionProject").onchange = update;
        $("#decisionMode").onchange = update;
      }
      if (tab === "Files") {
        if ($("#changeKind"))
          $("#changeKind").onchange = (e) => {
            changeKind = e.target.value;
            fileFocus = null;
            $("#fileMatches").scrollTop = 0;
            findFiles();
          };
        $("#mapRepo").onchange = (e) => {
          mapProject = Number(e.target.value);
          if ($("#changeKind")) show($("#changeKind"), changeOptions());
          fileFocus = null;
          fileQuery = "";
          $("#fileQuery").value = "";
          $("#fileMatches").scrollTop = 0;
          findFiles();
        };
        $("#fileQuery").oninput = (e) => {
          fileQuery = e.target.value;
          fileFocus = null;
          $("#fileMatches").scrollTop = 0;
          findFiles();
        };
        findFiles();
      }
      if (tab === "Projects") {
        list();
        $("#query").oninput = (e) => {
          search = e.target.value;
          list();
        };
        $("#scope").onchange = (e) => {
          filter = e.target.value;
          list();
        };
        $("#projectEvidence").onchange = (e) => {
          projectEvidence = e.target.value;
          list();
        };
        $("#sort").onchange = (e) => {
          sort = e.target.value;
          list();
        };
      }
    }
    $("#closeReceipt").onclick = () => $("#receipt").close();
    root.addEventListener("click", (e) => {
      const locate = e.target.closest("[data-find-checkout]");
      if (locate) {
        if (tab !== "Projects" || saving || editCount() || locate.disabled ||
            locate.dataset.findCheckout !== String(selected)) return;
        const refs = findCheckout(P[selected]);
        if (refs) options.navigation.findCheckout(refs);
        return;
      }
      let el = e.target.closest(
        "[data-save-record],[data-cancel-record],[data-decision],[data-map],[data-cite],[data-tab],[data-project],[data-day],[data-note],[data-remove],[data-action],[data-ref],[data-brief]",
      );
      if (!el) return;
      let a = el.dataset;
      if (a.decision) {
        decisionFocus = Number(a.decision);
        decisionResults();
        const detail = $("#decisionDetail");
        detail.focus({ preventScroll: true });
        if (innerWidth <= 800) detail.scrollIntoView();
        return;
      }
      if (a.tab === "History" && a.multi !== undefined) {
        multiFilter = Number(a.multi);
        multiKey = "";
      }
      if (a.tab === "Decisions" && a.scope !== undefined) {
        decisionFilter = Number(a.scope);
        decisionMode = "all";
        decisionSearch = "";
        decisionFocus = undefined;
      }
      if (a.map !== undefined) {
        if ($("#receipt").open) $("#receipt").close();
        const next = Number(a.map);
        if (!maps.includes(next)) return;
        fileFocus = a.file !== undefined ? [next, Number(a.file)] : null;
        if (
          tab === "Files" &&
          a.file !== undefined &&
          (mapProject === next || mapProject < 0)
        ) {
          if (!matchesChange(next, fileFocus[1])) {
            changeKind = "";
            show($("#changeKind"), changeOptions());
          }
          if (!P[next].map.files[fileFocus[1]].toLowerCase().includes(fileQuery.toLowerCase().trim())) {
            fileQuery = "";
            $("#fileQuery").value = "";
          }
          findFiles();
        } else {
          fileQuery = "";
          changeKind = "";
          mapProject = next;
          tab = "Files";
          options.navigation?.select(tab);
          render();
          scrollToTop();
        }
        if (a.file !== undefined) {
          const pair = a.peer === undefined ? null : Array.from(root.querySelectorAll("#fileCard .filePair"))
            .find(el => el.dataset.companion === a.peer);
          const target = pair || $("#fileCard");
          if (pair) {
            const more = pair.closest("details"), trace = pair.querySelector(".importTrace");
            if (more) more.open = true;
            if (trace) trace.open = true;
            pair.classList.add("reviewTarget");
          }
          target.setAttribute("tabindex", "-1");
          target.focus({ preventScroll: true });
          if (pair) pair.scrollIntoView({ block: "center" });
          else if (innerWidth <= 800 || target.getBoundingClientRect().top < 0)
            target.scrollIntoView();
        }
        return;
      }
      if (a.cite) return inspect(a.cite);
      if (a.project !== undefined && $("#receipt").open) $("#receipt").close();
      if (a.saveRecord) return saveRecord(a.saveRecord);
      if (a.cancelRecord) {
        if (saving || !Object.hasOwn(edits, a.cancelRecord)) return;
        delete edits[a.cancelRecord];
        updateRecord(a.cancelRecord);
        return;
      }
      if (a.ref) {
        if (saving || !/^[1-9]\d*$/.test(a.ref) || !["hide", "pin", "reset"].includes(a.state)) return;
        if (!Object.hasOwn(edits, a.ref) && Object.keys(edits).length >= 50) {
          alert("Export this review before adding more records.");
          return;
        }
        if (a.state === "reset" && !D.recordChoices?.[a.ref])
          delete edits[a.ref];
        else edits[a.ref] = { at: Number(a.at), action: a.state };
        updateRecord(a.ref);
        return;
      }
      if (a.action && Object.hasOwn(profiles, a.label)) {
        if (saving) return;
        feedbackStatus = "";
        changes[a.label] = a.action;
        render();
        return;
      }
      if (a.day) {
        $("#day").textContent =
          a.day +
          " · " +
          n(D.timeline[a.day]) +
          " observations · " +
          n(D.days[a.day] || 0) +
          " sessions started";
        return;
      }
      if (a.note || a.remove) {
        const k = a.note || a.remove,
          v = el.parentElement.querySelector("textarea").value.trim();
        if (a.remove || !v) delete annotations[k];
        else annotations[k] = v;
        try {
          localStorage.setItem(key, JSON.stringify(annotations));
        } catch {
          alert(
            "Browser storage is unavailable. This edit will only last until reload.",
          );
        }
        render();
        return;
      }
      if (a.brief !== undefined) {
        if (a.start && isHidden(a.start)) {
          decisionResults();
          return;
        }
        checkoutMatch = undefined;
        startWith = a.start ? Number(a.start) : undefined;
        resumeIndex = Number(a.brief);
        tab = "Resume";
      } else if (a.project !== undefined) {
        selected = Number(a.project);
        tab = "Projects";
        if (!el.closest("#results")) {
          filter = "All";
          projectEvidence = "all";
          search = "";
        }
      } else if (a.private && Object.hasOwn(projectFilters, a.private)) {
        tab = "Projects";
        filter = "Private";
        projectEvidence = a.private;
        sort = "requestSessions";
        search = "";
        selected = -1;
      } else tab = a.tab;
      options.navigation?.select(tab);
      render();
      scrollToTop();
      if (a.multi !== undefined) $("#multiHistory")?.scrollIntoView();
      if (a.project !== undefined && innerWidth <= 800)
        $("#detail").scrollIntoView();
    }, {signal: listener.signal});
    // Switching sections leaves filters and pending reviews out of the URL.
    // Back and Forward reuse this private snapshot.
    if (options.navigation) {
      const section = () => {
        const requested = options.navigation.current();
        if (!requested) return null;
        const visible = Array.from(root.querySelectorAll("nav [data-tab]"))
          .some((button) => !button.hidden && button.dataset.tab === requested);
        return visible ? requested : "Overview";
      };
      tab = section() || tab;
      if (tab === "Resume" && D.localOnly && options.navigation.checkoutRefs) {
        checkoutMatch = matchWorkspace(options.navigation.checkoutRefs);
        resumeIndex = checkoutMatch;
      }
      window.addEventListener("hashchange", () => {
        const next = section();
        if (!next || next === tab) return;
        if ($("#receipt").open) $("#receipt").close();
        tab = next;
        render();
        scrollToTop();
      }, { signal: listener.signal });
    }
    render();
    focusWorkspaceChoice();
    $("#checkoutNotice")?.focus({ preventScroll: true });
    return () => { clearPreview(); listener.abort(); root.replaceChildren(); };
}
