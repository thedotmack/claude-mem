import { MCP_APP_BRIDGE_SCRIPT } from './bridge.js';
import { SHARED_APP_CSS } from './styles.js';

/**
 * Renders the single-file self-contained HTML for ui://cmem/hub.html (global).
 * Action-first Briefing Home (Pick up where you left off, Decisions & Preferences,
 * Cross-Agent Continuity) + full Search & Feed, Work State, TeamBrain, and Worker/Sync tabs.
 */
export function renderHubHtml(): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>CMEM Memory Hub</title>
<style>${SHARED_APP_CSS}</style>
</head>
<body>
<div class="app-shell">
  <header class="topbar">
    <div class="topbar-inner">
      <div class="brand">
        <span class="brand-mark" aria-hidden="true">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M12 2a7 7 0 0 0-7 7c0 2.6 1.4 4.8 3.5 6v2.5A2.5 2.5 0 0 0 11 20h2a2.5 2.5 0 0 0 2.5-2.5V15c2.1-1.2 3.5-3.4 3.5-6a7 7 0 0 0-7-7z"/>
            <path d="M9.5 22h5"/>
          </svg>
        </span>
        <div class="brand-text">
          <span class="brand-title">CMEM Memory Hub</span>
          <span class="brand-subtitle">What your agents remember across Antigravity, Claude Code, Codex &amp; Cursor</span>
        </div>
        <span id="hub-health-badge" class="badge"><span class="badge-dot"></span>Connecting…</span>
      </div>
      <div class="toolbar-actions">
        <button id="hub-save-toggle-btn" class="primary" type="button">+ Teach CMEM</button>
        <button id="hub-refresh-btn" type="button">Refresh</button>
        <button id="hub-github-btn" class="gh-repo-btn" type="button" title="View open-source repository on GitHub (thedotmack/claude-mem)" aria-label="124,000 stars on GitHub — open repository">
          <span>124,000</span>
          <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
            <path d="M12 0.5C5.37 0.5 0 5.87 0 12.5c0 5.3 3.44 9.8 8.21 11.39.6.11.82-.26.82-.58 0-.29-.01-1.05-.02-2.06-3.34.73-4.04-1.61-4.04-1.61-.55-1.39-1.33-1.76-1.33-1.76-1.09-.74.08-.73.08-.73 1.2.08 1.84 1.24 1.84 1.24 1.07 1.83 2.81 1.3 3.49 1 .11-.78.42-1.3.76-1.6-2.67-.3-5.47-1.33-5.47-5.93 0-1.31.47-2.38 1.24-3.22-.12-.3-.54-1.52.12-3.18 0 0 1.01-.32 3.3 1.23a11.5 11.5 0 0 1 6.01 0c2.29-1.55 3.3-1.23 3.3-1.23.66 1.66.24 2.88.12 3.18.77.84 1.24 1.91 1.24 3.22 0 4.61-2.81 5.62-5.48 5.92.43.37.81 1.1.81 2.22 0 1.6-.01 2.9-.01 3.29 0 .32.22.7.83.58C20.57 22.3 24 17.8 24 12.5 24 5.87 18.63 0.5 12 0.5Z"/>
          </svg>
        </button>
      </div>
    </div>
  </header>

  <div class="tabs-wrap">
    <nav class="tabs" role="tablist">
      <button class="tab-btn active" type="button" data-tab="overview">Briefing</button>
      <button class="tab-btn" type="button" data-tab="timeline">Search &amp; Feed <span id="tab-count-timeline" class="tab-count">—</span></button>
      <button class="tab-btn" type="button" data-tab="workstate">Work State</button>
      <button class="tab-btn" type="button" data-tab="teambrain">TeamBrain <span id="tab-count-teambrain" class="tab-count hidden"></span></button>
      <button class="tab-btn" type="button" data-tab="health">Worker &amp; Sync</button>
    </nav>
  </div>

  <main class="content">
    <div id="hub-banner" class="banner hidden"></div>

    <section id="hub-save-drawer" class="save-drawer hidden">
      <div class="card-head">
        <div>
          <div id="hub-save-heading" class="card-title">Teach CMEM Something Durable</div>
          <div class="brand-subtitle">Saved decisions and preferences carry automatically into future Antigravity, Claude Code &amp; Codex chats</div>
        </div>
        <button id="hub-save-close-btn" class="ghost" type="button">Close</button>
      </div>
      <div class="teach-presets">
        <span class="chip-group-label">Quick fill</span>
        <button class="chip" type="button" data-teach-preset="stack">Package &amp; Tests</button>
        <button class="chip" type="button" data-teach-preset="convention">Coding Rule</button>
        <button class="chip" type="button" data-teach-preset="gotcha">Bug Gotcha</button>
        <button class="chip" type="button" data-teach-preset="style">Reply Style</button>
      </div>
      <div class="controls-grid">
        <input id="hub-save-title" type="text" placeholder="Short title (e.g., Always use pnpm and vitest --pool=forks)" />
        <input id="hub-save-project" type="text" placeholder="Project name (optional)" />
      </div>
      <textarea id="hub-save-text" rows="3" placeholder="Write the decision, preference, correction, or verified fix you want your agents to remember…"></textarea>
      <div style="display:flex;justify-content:flex-end;gap:8px;">
        <button id="hub-save-cancel-btn" type="button">Cancel</button>
        <button id="hub-save-submit-btn" class="primary" type="button">Save Memory</button>
      </div>
    </section>

    <section id="hub-rule-drawer" class="rule-drawer hidden">
      <div class="card-head">
        <div>
          <div id="rule-drawer-title" class="card-title">Turn Memories into a Project Rule</div>
          <div id="rule-drawer-sub" class="brand-subtitle">Compiles your saved decisions, verified fixes, and project context into a clean rule file you can share or drop into your repo</div>
        </div>
        <button id="rule-close-btn" class="ghost" type="button">Close</button>
      </div>
      <div class="rule-options-bar">
        <div class="rule-checks">
          <label class="rule-check"><input id="rule-inc-decisions" type="checkbox" checked /> Decisions &amp; Preferences <span id="rule-cnt-decisions" class="tab-count">0</span></label>
          <label class="rule-check"><input id="rule-inc-fixes" type="checkbox" checked /> Verified Fixes &amp; Gotchas <span id="rule-cnt-fixes" class="tab-count">0</span></label>
          <label class="rule-check"><input id="rule-inc-context" type="checkbox" checked /> Recent Key Context <span id="rule-cnt-context" class="tab-count">0</span></label>
        </div>
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          <select id="rule-project-select" aria-label="Rule target project">
            <option value="">All projects (Global)</option>
          </select>
          <select id="rule-format-select" aria-label="Rule format">
            <option value="agents-md">AGENTS.md / Project Rule</option>
            <option value="antigravity-rule">Antigravity Rule (.antigravity/rules/)</option>
          </select>
        </div>
      </div>
      <textarea id="rule-preview-text" class="rule-textarea" spellcheck="false" aria-label="Generated project rule markdown"></textarea>
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
        <span id="rule-meta-hint" class="brand-subtitle">Edit freely before copying or saving to your workspace.</span>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <button id="rule-download-btn" type="button">Download .md</button>
          <button id="rule-learn-btn" type="button">Copy /learn Prompt</button>
          <button id="rule-copy-btn" class="primary" type="button">Copy Rule Markdown</button>
        </div>
      </div>
    </section>

    <!-- TAB 1: ACTIONABLE BRIEFING HOME -->
    <section id="tab-overview" style="display:flex;flex-direction:column;gap:18px;">
      <div id="hub-continuity-hero" class="continuity-hero">
        <div class="continuity-copy">
          <div class="continuity-title">Your memory follows you across every AI tool</div>
          <div id="continuity-desc" class="continuity-desc">Loading active cross-agent context…</div>
          <div id="continuity-tools" class="continuity-tools"></div>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <button id="hero-setup-btn" type="button">Quick Setup</button>
          <button id="hero-search-btn" type="button">Search All Memory</button>
          <button id="hero-teach-btn" class="primary" type="button">+ Save a Preference</button>
        </div>
      </div>

      <section id="hub-onboarding-card" class="onboarding-card hidden">
        <div class="card-head">
          <div>
            <div id="onboarding-title" class="card-title">Make CMEM useful in 30 seconds</div>
            <div class="brand-subtitle">Pick a few starter preferences or connect existing history so your very next Antigravity chat already knows how you work</div>
          </div>
          <button id="onboarding-dismiss-btn" class="ghost" type="button">Close</button>
        </div>
        <div class="onboarding-grid">
          <div class="setup-pane">
            <div class="card-title">1. Starter Preferences</div>
            <div class="setup-label">Package Manager</div>
            <div class="chip-bar" id="setup-pkg-chips">
              <button class="chip" type="button" data-setup-pkg="pnpm">pnpm</button>
              <button class="chip" type="button" data-setup-pkg="bun">bun</button>
              <button class="chip" type="button" data-setup-pkg="npm">npm</button>
              <button class="chip" type="button" data-setup-pkg="yarn">yarn</button>
              <button class="chip" type="button" data-setup-pkg="uv">uv (Python)</button>
              <button class="chip" type="button" data-setup-pkg="cargo">cargo</button>
            </div>
            <div class="setup-label">How agents should work with you</div>
            <div class="chip-bar" id="setup-style-chips">
              <button class="chip active" type="button" data-setup-style="Plain, everyday English (skip jargon)">Plain English</button>
              <button class="chip active" type="button" data-setup-style="Keep replies concise and easy to scan">Concise replies</button>
              <button class="chip" type="button" data-setup-style="Make small, focused diffs without unrelated edits">Small diffs</button>
              <button class="chip" type="button" data-setup-style="Always run tests or checks before finishing">Run tests first</button>
              <button class="chip" type="button" data-setup-style="Use strict types and avoid any">Strict types</button>
            </div>
            <div class="controls-grid">
              <input id="setup-test-cmd" type="text" placeholder="Default test command (e.g., bun test)" />
              <input id="setup-project" type="text" placeholder="Project name (leave blank for global)" />
            </div>
            <div style="display:flex;justify-content:flex-end;margin-top:auto;">
              <button id="setup-save-btn" class="primary" type="button">Save Starter Preferences</button>
            </div>
          </div>

          <div class="setup-pane">
            <div class="card-title">2. Bring Existing History &amp; Sync</div>
            <div class="setup-step">
              <div class="setup-step-copy">
                <div class="setup-step-title">Already use Claude Code, Codex, or Cursor?</div>
                <div class="setup-step-desc">CMEM shares one local memory database across all your AI tools automatically once installed.</div>
                <span class="setup-cmd">npx claude-mem install --ide antigravity</span>
              </div>
              <button type="button" class="ghost" data-copy-cmd="npx claude-mem install --ide antigravity">Copy</button>
            </div>
            <div class="setup-step">
              <div class="setup-step-copy">
                <div class="setup-step-title">Sync memory across laptops &amp; devices</div>
                <div id="setup-sync-desc" class="setup-step-desc">Turn on optional Cloud Sync so decisions saved on one machine appear everywhere.</div>
                <span class="setup-cmd">npx claude-mem sync</span>
              </div>
              <button id="setup-sync-copy-btn" type="button" class="ghost" data-copy-cmd="npx claude-mem sync">Copy</button>
            </div>
            <div class="setup-step">
              <div class="setup-step-copy">
                <div class="setup-step-title">Save rules anytime mid-chat</div>
                <div class="setup-step-desc">Type <code>/remember</code> in any Antigravity chat to lock in a decision or fix permanently.</div>
              </div>
              <button type="button" class="ghost" data-copy-cmd="/remember ">Copy</button>
            </div>
          </div>
        </div>
      </section>

      <div id="overview-project-bar" class="project-switcher-bar">
        <div class="project-pills-wrap" id="overview-project-pills">
          <span class="chip-group-label">Project</span>
          <button class="project-pill active" type="button" data-scope-project="">All Projects</button>
        </div>
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          <select id="overview-project-more" class="project-more-select hidden" aria-label="More projects">
            <option value="">More projects…</option>
          </select>
          <button id="overview-rule-btn" type="button" title="Compile this project's decisions and fixes into a clean AGENTS.md or Antigravity rule">Turn into Project Rule</button>
        </div>
      </div>

      <div class="section-block">
        <div class="section-head">
          <div>
            <div id="overview-sessions-title" class="section-title">Pick up where you left off</div>
            <div class="section-sub">Recent sessions across Antigravity, Claude Code, and Codex with next steps ready to resume</div>
          </div>
        </div>
        <div id="overview-sessions" class="resume-grid">
          <div class="skeleton"></div>
          <div class="skeleton"></div>
        </div>
      </div>

      <div class="section-block">
        <div class="section-head">
          <div>
            <div id="overview-decisions-title" class="section-title">Decisions &amp; preferences your agents follow</div>
            <div class="section-sub">Review what's settled, correct anything outdated, or compile into a permanent project rule</div>
          </div>
          <button id="overview-all-decisions-btn" class="ghost" type="button">View all decisions →</button>
        </div>
        <div id="overview-decisions" class="decision-grid">
          <div class="skeleton"></div>
          <div class="skeleton"></div>
        </div>
      </div>

      <div class="section-block">
        <div class="section-head">
          <div>
            <div id="overview-recent-title" class="section-title">Recent fixes &amp; discoveries</div>
            <div class="section-sub">Latest learnings captured automatically so you don't repeat solved bugs</div>
          </div>
          <button id="overview-browse-all-btn" class="ghost" type="button">Browse full feed →</button>
        </div>
        <div id="overview-recent" class="feed-list">
          <div class="skeleton"></div>
        </div>
      </div>
    </section>

    <!-- TAB 2: FULL SEARCH & MEMORY FEED -->
    <section id="tab-timeline" class="hidden" style="display:flex;flex-direction:column;gap:14px;">
      <div class="search-panel">
        <div class="search-row">
          <div class="search-input-wrap">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>
            </svg>
            <input id="hub-query" type="search" placeholder="Search decisions, bugfixes, files, or architectural notes…" aria-label="Search query" />
          </div>
          <select id="hub-project" aria-label="Project">
            <option value="">All projects</option>
          </select>
          <button id="hub-search-btn" class="primary" type="button">Search</button>
          <button id="feed-rule-btn" type="button" title="Compile memories for the selected project into a shareable rule">Export Rule</button>
        </div>

        <div class="chip-bar">
          <span class="chip-group-label">Agent</span>
          <button class="chip active" type="button" data-platform="all">All</button>
          <button class="chip" type="button" data-platform="antigravity-cli">Antigravity</button>
          <button class="chip" type="button" data-platform="claude">Claude Code</button>
          <button class="chip" type="button" data-platform="codex">Codex</button>
          <button class="chip" type="button" data-platform="cursor">Cursor</button>
          <span class="chip-divider"></span>
          <span class="chip-group-label">Type</span>
          <button class="chip active" type="button" data-type="all">All</button>
          <button class="chip" type="button" data-type="decision">Decisions</button>
          <button class="chip" type="button" data-type="change">Changes</button>
          <button class="chip" type="button" data-type="bugfix">Bugfixes</button>
          <button class="chip" type="button" data-type="discovery">Discoveries</button>
          <button class="chip" type="button" data-type="feature">Features</button>
        </div>
      </div>

      <div id="timeline-context-box" class="timeline-drawer hidden">
        <div class="card-head">
          <div>
            <div id="timeline-anchor-label" class="card-title">Chronological Timeline</div>
            <div class="brand-subtitle">Surrounding memories captured before and after this record</div>
          </div>
          <button id="timeline-clear-btn" type="button">Close Timeline</button>
        </div>
        <div id="timeline-context-body"></div>
      </div>

      <div class="feed-header">
        <span id="hub-results-summary">Loading recent memories…</span>
        <span id="hub-active-filters"></span>
      </div>

      <div id="hub-results" class="feed-list">
        <div class="skeleton"></div>
        <div class="skeleton"></div>
      </div>
    </section>

    <!-- TAB 3: WORK STATE -->
    <section id="tab-workstate" class="hidden" style="display:flex;flex-direction:column;gap:12px;">
      <div class="card">
        <div class="card-head">
          <div>
            <div class="card-title">Project Work State &amp; My Work</div>
            <div class="brand-subtitle">Active to-do lists, tracked items, and deliverables across sessions</div>
          </div>
          <label style="display:inline-flex;align-items:center;gap:6px;font-size:12px;color:var(--cmem-fg-secondary);cursor:pointer;">
            <input id="workstate-include-closed" type="checkbox" /> Include closed
          </label>
        </div>
        <div id="workstate-body" class="card-body">Loading work state…</div>
      </div>
    </section>

    <!-- TAB 4: TEAMBRAIN -->
    <section id="tab-teambrain" class="hidden" style="display:flex;flex-direction:column;gap:12px;">
      <div id="teambrain-summary" class="card">
        <div class="card-title">TeamBrain Shared Memory</div>
        <div id="teambrain-body" class="card-body">Loading TeamBrain status…</div>
      </div>
      <div id="teambrain-teams" class="team-grid"></div>
      <div id="teambrain-list" class="feed-list"></div>
    </section>

    <!-- TAB 5: WORKER & SYNC DIAGNOSTICS -->
    <section id="tab-health" class="hidden" style="display:flex;flex-direction:column;gap:12px;">
      <div id="health-stats-grid" class="stat-grid"></div>
      <div class="card">
        <div class="card-title">Runtime &amp; Cloud Sync Diagnostics</div>
        <div id="health-kv" class="kv-list"></div>
        <details class="raw-json">
          <summary>Show raw diagnostics JSON</summary>
          <pre id="health-details"></pre>
        </details>
      </div>
    </section>
  </main>
</div>

<script>${MCP_APP_BRIDGE_SCRIPT}</script>
<script>
(function () {
  'use strict';

  var app = window.CMEM_APP;
  var esc = app.escapeHtml;
  var state = {
    tab: 'overview',
    loading: true,
    mode: 'worker',
    status: 'connecting',
    activeProject: '',
    platformFilter: 'all',
    typeFilter: 'all',
    observations: [],
    sessions: [],
    prompts: [],
    recentSessions: [],
    recentDecisions: [],
    recentBugfixes: [],
    projects: [],
    timeline: null,
    anchor: null,
    workState: null,
    teamBrain: null,
    health: null,
    stats: null,
    sync: null,
    canForget: true,
    detailsById: {},
    detailTextById: {},
    confirmForgetId: null,
    setupOpen: false,
    setupDismissed: false,
    setupPkg: '',
    ruleOpen: false,
    ruleProject: '',
    ruleFormat: 'agents-md',
    ruleDecisions: [],
    ruleBugfixes: [],
    ruleContext: [],
    lastBriefingProject: null
  };

  var badge = document.getElementById('hub-health-badge');
  var banner = document.getElementById('hub-banner');
  var continuityDesc = document.getElementById('continuity-desc');
  var continuityTools = document.getElementById('continuity-tools');
  var onboardingCard = document.getElementById('hub-onboarding-card');
  var onboardingTitle = document.getElementById('onboarding-title');
  var setupSyncDesc = document.getElementById('setup-sync-desc');
  var setupTestCmd = document.getElementById('setup-test-cmd');
  var setupProjectInput = document.getElementById('setup-project');
  var overviewProjectPills = document.getElementById('overview-project-pills');
  var overviewProjectMore = document.getElementById('overview-project-more');
  var overviewRuleBtn = document.getElementById('overview-rule-btn');
  var overviewSessionsTitle = document.getElementById('overview-sessions-title');
  var overviewDecisionsTitle = document.getElementById('overview-decisions-title');
  var overviewRecentTitle = document.getElementById('overview-recent-title');
  var overviewSessionsEl = document.getElementById('overview-sessions');
  var overviewDecisionsEl = document.getElementById('overview-decisions');
  var overviewRecentEl = document.getElementById('overview-recent');
  var ruleDrawer = document.getElementById('hub-rule-drawer');
  var ruleDrawerTitle = document.getElementById('rule-drawer-title');
  var ruleProjectSelect = document.getElementById('rule-project-select');
  var ruleFormatSelect = document.getElementById('rule-format-select');
  var ruleIncDecisions = document.getElementById('rule-inc-decisions');
  var ruleIncFixes = document.getElementById('rule-inc-fixes');
  var ruleIncContext = document.getElementById('rule-inc-context');
  var ruleCntDecisions = document.getElementById('rule-cnt-decisions');
  var ruleCntFixes = document.getElementById('rule-cnt-fixes');
  var ruleCntContext = document.getElementById('rule-cnt-context');
  var rulePreviewText = document.getElementById('rule-preview-text');
  var ruleMetaHint = document.getElementById('rule-meta-hint');
  var queryInput = document.getElementById('hub-query');
  var projectSelect = document.getElementById('hub-project');
  var resultsEl = document.getElementById('hub-results');
  var resultsSummary = document.getElementById('hub-results-summary');
  var activeFiltersEl = document.getElementById('hub-active-filters');
  var anchorLabel = document.getElementById('timeline-anchor-label');
  var timelineBox = document.getElementById('timeline-context-box');
  var timelineBody = document.getElementById('timeline-context-body');
  var workstateBody = document.getElementById('workstate-body');
  var teambrainBody = document.getElementById('teambrain-body');
  var teambrainTeams = document.getElementById('teambrain-teams');
  var teambrainList = document.getElementById('teambrain-list');
  var healthGrid = document.getElementById('health-stats-grid');
  var healthKv = document.getElementById('health-kv');
  var healthDetails = document.getElementById('health-details');
  var tabCountTimeline = document.getElementById('tab-count-timeline');
  var tabCountTeamBrain = document.getElementById('tab-count-teambrain');
  var saveDrawer = document.getElementById('hub-save-drawer');
  var saveHeading = document.getElementById('hub-save-heading');
  var saveTitle = document.getElementById('hub-save-title');
  var saveProject = document.getElementById('hub-save-project');
  var saveText = document.getElementById('hub-save-text');

  function formatNumber(n) {
    if (typeof n !== 'number' || !isFinite(n)) return '—';
    return n.toLocaleString('en-US');
  }

  function formatBytes(bytes) {
    if (typeof bytes !== 'number' || !isFinite(bytes) || bytes <= 0) return '—';
    if (bytes >= 1073741824) return (bytes / 1073741824).toFixed(2) + ' GB';
    if (bytes >= 1048576) return (bytes / 1048576).toFixed(1) + ' MB';
    if (bytes >= 1024) return Math.round(bytes / 1024) + ' KB';
    return bytes + ' B';
  }

  function formatUptime(sec) {
    if (typeof sec !== 'number' || !isFinite(sec) || sec < 0) return '—';
    var d = Math.floor(sec / 86400);
    var h = Math.floor((sec % 86400) / 3600);
    var m = Math.floor((sec % 3600) / 60);
    if (d > 0) return d + 'd ' + h + 'h';
    if (h > 0) return h + 'h ' + m + 'm';
    return m + 'm';
  }

  function showBanner(msg, kind) {
    if (!msg) {
      banner.className = 'banner hidden';
      banner.textContent = '';
      return;
    }
    banner.className = 'banner ' + (kind || '');
    banner.textContent = String(msg);
  }

  function switchTab(target, skipFetch) {
    state.tab = target;
    showBanner('', '');
    document.querySelectorAll('.tab-btn[data-tab]').forEach(function (b) {
      b.classList.toggle('active', b.getAttribute('data-tab') === target);
    });
    ['overview', 'timeline', 'workstate', 'teambrain', 'health'].forEach(function (id) {
      document.getElementById('tab-' + id).classList.toggle('hidden', id !== target);
    });
    if (!skipFetch && client.hasHost()) {
      if (target === 'workstate' || target === 'teambrain' || target === 'health') {
        runSearch();
      } else if (target === 'overview' && state.lastBriefingProject !== state.activeProject) {
        runSearch();
      }
    }
  }

  function openTeachDrawer(prefill) {
    closeRuleDrawer();
    saveHeading.textContent = (prefill && prefill.heading) || 'Teach CMEM Something Durable';
    saveTitle.value = (prefill && prefill.title) || '';
    saveProject.value = (prefill && prefill.project !== undefined) ? prefill.project : (state.activeProject || projectSelect.value || '');
    saveText.value = (prefill && prefill.text) || '';
    saveDrawer.classList.remove('hidden');
    if (prefill && prefill.focusText) saveText.focus();
    else saveTitle.focus();
  }

  function closeRuleDrawer() {
    state.ruleOpen = false;
    ruleDrawer.classList.add('hidden');
  }

  function isNoisyProject(name) {
    if (!name) return true;
    var low = String(name).toLowerCase();
    return low.indexOf('tmp') === 0 ||
      low.indexOf('acp-oneshot-') === 0 ||
      low.indexOf('claude-mem-test') >= 0 ||
      low.indexOf('ag-bench-') === 0 ||
      low.indexOf('cmem-bench-') === 0 ||
      low.indexOf('scratch-20') === 0;
  }

  function getCleanProjects() {
    var seen = {};
    var prioritized = [];
    var add = function (raw) {
      var name = typeof raw === 'string' ? raw.trim() : (raw && raw.name ? String(raw.name).trim() : '');
      if (!name || seen[name] || isNoisyProject(name)) return;
      seen[name] = true;
      prioritized.push(name);
    };
    (state.recentSessions || []).forEach(function (s) { if (s && s.project) add(s.project); });
    (state.recentDecisions || []).forEach(function (d) { if (d && d.project) add(d.project); });
    (state.observations || []).forEach(function (o) { if (o && o.project) add(o.project); });
    (state.projects || []).forEach(add);
    return prioritized;
  }

  function syncProjectSelectValue(sel, value) {
    if (!sel) return;
    if (value) {
      var found = false;
      for (var i = 0; i < sel.options.length; i++) {
        if (sel.options[i].value === value) { found = true; break; }
      }
      if (!found) {
        var opt = document.createElement('option');
        opt.value = value;
        opt.textContent = value;
        sel.appendChild(opt);
      }
    }
    sel.value = value || '';
  }

  function renderProjectSwitcher() {
    var clean = getCleanProjects();
    var top = clean.slice(0, 7);
    if (state.activeProject && top.indexOf(state.activeProject) === -1) {
      top = [state.activeProject].concat(top.slice(0, 6));
    }
    var rest = clean.filter(function (name) { return top.indexOf(name) === -1; });

    var html = '<span class="chip-group-label">Project</span>';
    html += '<button class="project-pill' + (state.activeProject === '' ? ' active' : '') + '" type="button" data-scope-project="">All Projects</button>';
    top.forEach(function (name) {
      var active = state.activeProject === name;
      html += '<button class="project-pill' + (active ? ' active' : '') + '" type="button" data-scope-project="' + esc(name) + '">' + esc(name) + '</button>';
    });
    overviewProjectPills.innerHTML = html;

    if (rest.length > 0) {
      overviewProjectMore.classList.remove('hidden');
      overviewProjectMore.innerHTML = '<option value="">More (' + rest.length + ')…</option>' +
        rest.slice(0, 120).map(function (name) {
          return '<option value="' + esc(name) + '">' + esc(name) + '</option>';
        }).join('');
    } else {
      overviewProjectMore.classList.add('hidden');
    }

    overviewRuleBtn.textContent = state.activeProject
      ? ('Rule for ' + (state.activeProject.length > 22 ? state.activeProject.slice(0, 22) + '…' : state.activeProject))
      : 'Turn into Project Rule';
  }

  function renderOnboarding() {
    var db = (state.stats && state.stats.database) || {};
    var sync = state.sync || {};
    var totalObs = typeof db.observations === 'number' ? db.observations : null;
    var isEmptyInstall = !state.loading && (
      totalObs === 0 ||
      (totalObs === null && (state.observations || []).length === 0 && (state.recentSessions || []).length === 0 && (state.recentDecisions || []).length === 0)
    );
    var shouldShow = (isEmptyInstall && !state.setupDismissed) || state.setupOpen;
    onboardingCard.classList.toggle('hidden', !shouldShow);
    onboardingTitle.textContent = isEmptyInstall
      ? 'Welcome to CMEM — make your agents smarter in 30 seconds'
      : 'Quick Setup — Starter Preferences & Cross-Tool Sync';
    setupSyncDesc.textContent = sync.configured
      ? 'Cloud Sync is already active on this machine — your memories automatically carry across devices.'
      : 'Turn on optional Cloud Sync so decisions saved on one machine appear everywhere.';
    if (state.activeProject && !setupProjectInput.value) {
      setupProjectInput.placeholder = 'Project name (current: ' + state.activeProject + ')';
    }
  }

  function cleanBulletText(row) {
    var title = String(row.title || '').replace(/\\s+/g, ' ').trim();
    var detail = String(row.subtitle || row.body || '').replace(/\\s+/g, ' ').trim();
    if (detail.length > 220) detail = detail.slice(0, 220).trim() + '…';
    if (!title && !detail) return '';
    if (!detail || detail.toLowerCase() === title.toLowerCase()) return '- **' + title + '**';
    return '- **' + title + '** — ' + detail;
  }

  function dedupeNormalized(rawList, limit) {
    var seen = {};
    var out = [];
    (rawList || []).forEach(function (item) {
      if (out.length >= limit) return;
      var row = normalizeRow(item, 'observation');
      if (!row || !row.title) return;
      var key = row.title.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
      if (!key || seen[key]) return;
      seen[key] = true;
      out.push(row);
    });
    return out;
  }

  function compileRuleMarkdown() {
    var proj = state.ruleProject || '';
    var scopeLabel = proj ? proj : 'Global Workspace';
    var decisions = dedupeNormalized(state.ruleDecisions, 12);
    var fixes = dedupeNormalized(state.ruleBugfixes, 10);
    var context = dedupeNormalized(state.ruleContext, 8).filter(function (r) {
      return r.type !== 'decision' && r.type !== 'bugfix';
    });

    ruleCntDecisions.textContent = String(decisions.length);
    ruleCntFixes.textContent = String(fixes.length);
    ruleCntContext.textContent = String(context.length);
    ruleDrawerTitle.textContent = proj ? ('Project Rule for "' + proj + '"') : 'Turn Memories into a Project Rule';

    var lines = [];
    if (state.ruleFormat === 'antigravity-rule') {
      lines.push('---');
      lines.push('description: Project memory rule compiled from CMEM for ' + scopeLabel);
      lines.push('alwaysApply: true');
      lines.push('---');
      lines.push('');
    }
    lines.push('# ' + (proj ? (proj + ' — Project Rules') : 'Agent Working Rules'));
    lines.push('');
    lines.push('> Compiled from durable CMEM memories. Review, trim, and commit to keep every AI session aligned.');

    var totalIncluded = 0;
    if (ruleIncDecisions.checked && decisions.length > 0) {
      lines.push('');
      lines.push('## Standing Decisions & Preferences');
      decisions.forEach(function (row) {
        var b = cleanBulletText(row);
        if (b) { lines.push(b); totalIncluded++; }
      });
    }
    if (ruleIncFixes.checked && fixes.length > 0) {
      lines.push('');
      lines.push('## Verified Fixes & Gotchas');
      fixes.forEach(function (row) {
        var b = cleanBulletText(row);
        if (b) { lines.push(b); totalIncluded++; }
      });
    }
    if (ruleIncContext.checked && context.length > 0) {
      lines.push('');
      lines.push('## Recent Key Context');
      context.forEach(function (row) {
        var b = cleanBulletText(row);
        if (b) { lines.push(b); totalIncluded++; }
      });
    }

    if (totalIncluded === 0) {
      lines.push('');
      lines.push('- No memories matched the selected sections for ' + scopeLabel + ' yet. Use **+ Teach CMEM** or **Quick Setup** to add your first conventions.');
    }

    rulePreviewText.value = lines.join('\\n') + '\\n';
    ruleMetaHint.textContent = totalIncluded > 0
      ? ('Compiled ' + totalIncluded + ' memories into a ' + (state.ruleFormat === 'antigravity-rule' ? '.antigravity/rules/' : 'AGENTS.md') + ' rule. Edit freely before copying.')
      : 'Pick another project or enable more sections above.';
  }

  function openRuleBuilder(targetProj) {
    closeSaveDrawer();
    state.ruleOpen = true;
    state.ruleProject = targetProj !== undefined ? targetProj : (state.activeProject || projectSelect.value || '');
    syncProjectSelectValue(ruleProjectSelect, state.ruleProject);
    ruleFormatSelect.value = state.ruleFormat;
    ruleDrawer.classList.remove('hidden');
    rulePreviewText.value = 'Compiling memories for ' + (state.ruleProject || 'all projects') + '…';
    ruleMetaHint.textContent = 'Fetching decisions, verified fixes, and context…';

    var args = {
      tab: 'overview',
      includePlaybook: true,
      limit: 20
    };
    if (state.ruleProject) args.project = state.ruleProject;

    client.callServerTool('cmem_ui_hub_search', args).then(function (res) {
      if (res.isError || !res.data) {
        state.ruleDecisions = state.recentDecisions || [];
        state.ruleBugfixes = state.recentBugfixes || [];
        state.ruleContext = state.observations || [];
        compileRuleMarkdown();
        return;
      }
      state.ruleDecisions = Array.isArray(res.data.recentDecisions) ? res.data.recentDecisions : [];
      state.ruleBugfixes = Array.isArray(res.data.recentBugfixes) ? res.data.recentBugfixes : [];
      state.ruleContext = Array.isArray(res.data.observations) ? res.data.observations : [];
      compileRuleMarkdown();
    }).catch(function () {
      state.ruleDecisions = state.recentDecisions || [];
      state.ruleBugfixes = state.recentBugfixes || [];
      state.ruleContext = state.observations || [];
      compileRuleMarkdown();
    });
  }

  function normalizeRow(raw, kind) {
    if (!raw || typeof raw !== 'object') return null;
    var meta = raw.metadata && typeof raw.metadata === 'object' ? raw.metadata : {};
    var id = raw.id !== undefined ? raw.id : raw.observation_id;
    var title = raw.title || meta.title || raw.request || raw.prompt_text || ('Record #' + (id !== undefined ? id : '?'));
    var subtitle = raw.subtitle || meta.subtitle || '';
    var body = raw.narrative || raw.text || raw.content || raw.learned || raw.completed || raw.prompt_text || '';
    var epoch = raw.created_at_epoch || raw.createdAtEpoch;
    var createdIso = raw.created_at ? String(raw.created_at) : app.formatEpoch(epoch);
    return {
      kind: kind || 'observation',
      id: id,
      title: String(title),
      subtitle: subtitle ? String(subtitle) : '',
      body: String(body),
      type: String(raw.type || raw.kind || kind || 'observation'),
      project: String(raw.project || raw.projectId || ''),
      platform: String(raw.platformSource || raw.platform_source || ''),
      createdAt: createdIso,
      relativeTime: app.formatRelativeTime(createdIso, epoch)
    };
  }

  function renderBadge() {
    var h = state.health || {};
    var st = h.status || state.status || 'unknown';
    var dot = '<span class="badge-dot"></span>';
    if (st === 'ok' || st === 'healthy') {
      badge.className = 'badge ok';
      badge.innerHTML = dot + esc(state.sync && state.sync.configured ? 'Synced & Live' : (state.mode === 'cloud' ? 'Cloud Active' : 'Memory Active'));
    } else if (st === 'unavailable' || st === 'unreachable' || st === 'degraded') {
      badge.className = 'badge err';
      badge.innerHTML = dot + esc(st === 'degraded' ? 'Degraded' : 'Offline');
    } else {
      badge.className = 'badge warn';
      badge.innerHTML = dot + esc(String(st));
    }
  }

  function renderOverview() {
    var sync = state.sync || {};
    var db = (state.stats && state.stats.database) || {};
    var platformsSeen = {};
    []
      .concat(state.observations || [])
      .concat(state.recentSessions || [])
      .concat(state.recentDecisions || [])
      .forEach(function (r) {
        var label = app.formatPlatform(r && (r.platform_source || r.platformSource));
        if (label) platformsSeen[label] = true;
      });
    var toolNames = Object.keys(platformsSeen);
    if (toolNames.length === 0) toolNames = ['Antigravity'];

    var obsCountText = db.observations ? formatNumber(db.observations) + ' memories' : 'Live memory';
    continuityDesc.textContent = sync.configured
      ? obsCountText + ' synced automatically across your tools — decisions and fixes carry straight into new Antigravity chats.'
      : obsCountText + ' stored locally on this machine — enable Cloud Sync anytime to carry context across devices.';

    continuityTools.innerHTML = toolNames.map(function (name) {
      return '<span class="tool-dot-pill"><span class="badge-dot" style="color:var(--cmem-ok);"></span>' + esc(name) + '</span>';
    }).concat([
      '<span class="tool-dot-pill">' + esc(sync.configured ? 'Cloud Sync On' : 'Local-First SQLite') + '</span>'
    ]).join('');

    if (state.loading) return;

    renderOnboarding();
    renderProjectSwitcher();

    var scopeSuffix = state.activeProject ? (' · ' + state.activeProject) : '';
    overviewSessionsTitle.textContent = 'Pick up where you left off' + scopeSuffix;
    overviewDecisionsTitle.textContent = 'Decisions & preferences your agents follow' + scopeSuffix;
    overviewRecentTitle.textContent = 'Recent fixes & discoveries' + scopeSuffix;

    // 1. Pick up where you left off (Recent Sessions)
    var sessions = (state.recentSessions || []).slice(0, 4);
    var canMessage = Boolean(client.getHostCapabilities().message);
    if (sessions.length === 0) {
      overviewSessionsEl.innerHTML =
        '<div class="empty-state"><div class="empty-title">' +
          esc(state.activeProject ? ('No recent sessions for "' + state.activeProject + '" yet') : 'No recent sessions yet') +
        '</div><div>Start chatting in Antigravity, Claude Code, or Codex — session summaries with next steps will appear here automatically.</div></div>';
    } else {
      overviewSessionsEl.innerHTML = sessions.map(function (s, idx) {
        var req = String(s.request || 'Recent session').trim();
        var title = req.length > 110 ? req.slice(0, 110).trim() + '…' : req;
        var completed = s.completed ? String(s.completed).trim() : '';
        var nextSteps = s.next_steps ? String(s.next_steps).trim() : '';
        var plat = app.formatPlatform(s.platform_source || s.platformSource);
        var rel = app.formatRelativeTime(s.created_at, s.created_at_epoch);
        var proj = s.project || '';
        return (
          '<article class="resume-card">' +
            '<div class="card-meta">' +
              (plat ? '<span class="pill platform">' + esc(plat) + '</span>' : '') +
              (proj ? '<button type="button" class="pill clickable" data-filter-project="' + esc(proj) + '">' + esc(proj) + '</button>' : '') +
              (rel ? '<span>' + esc(rel) + '</span>' : '') +
            '</div>' +
            '<div class="card-title">' + esc(title) + '</div>' +
            (completed ? '<div class="card-subtitle">' + esc(completed.length > 180 ? completed.slice(0, 180).trim() + '…' : completed) + '</div>' : '') +
            (nextSteps
              ? '<div class="next-step-callout"><span class="next-step-label">Suggested Next Step</span>' + esc(nextSteps.length > 180 ? nextSteps.slice(0, 180).trim() + '…' : nextSteps) + '</div>'
              : '') +
            '<div class="card-actions">' +
              '<div class="card-actions-left">' +
                '<button type="button" class="primary" data-resume-idx="' + idx + '">' + (canMessage ? 'Continue in Antigravity' : 'Copy Resume Brief') + '</button>' +
              '</div>' +
              '<div class="card-actions-right">' +
                (proj ? '<button type="button" class="ghost" data-filter-project="' + esc(proj) + '">Project Feed</button>' : '') +
              '</div>' +
            '</div>' +
          '</article>'
        );
      }).join('');
    }

    // 2. Decisions & Preferences your agents follow
    var decisions = (state.recentDecisions || []).map(function (r) { return normalizeRow(r, 'observation'); }).filter(Boolean).slice(0, 6);
    if (decisions.length === 0) {
      overviewDecisionsEl.innerHTML =
        '<div class="empty-state">' +
          '<div class="empty-title">' + esc(state.activeProject ? ('No standing decisions for "' + state.activeProject + '" yet') : 'No standing decisions captured yet') + '</div>' +
          '<div>Use <strong>+ Teach CMEM</strong>, <strong>Quick Setup</strong>, or <code>/remember</code> to save coding conventions and architectural choices.</div>' +
        '</div>';
    } else {
      overviewDecisionsEl.innerHTML = decisions.map(function (d) {
        var plat = app.formatPlatform(d.platform);
        var desc = d.subtitle || (d.body.length > 180 ? d.body.slice(0, 180).trim() + '…' : d.body);
        return (
          '<article class="card obs-card type-decision">' +
            '<div class="card-head">' +
              '<div class="card-title">' + esc(d.title) + '</div>' +
              '<span class="pill type-decision">decision</span>' +
            '</div>' +
            (desc ? '<div class="card-subtitle">' + esc(desc) + '</div>' : '') +
            '<div class="card-meta">' +
              (plat ? '<span class="pill platform">' + esc(plat) + '</span>' : '') +
              (d.project ? '<button type="button" class="pill clickable" data-filter-project="' + esc(d.project) + '">' + esc(d.project) + '</button>' : '') +
              (d.relativeTime ? '<span>' + esc(d.relativeTime) + '</span>' : '') +
            '</div>' +
            '<div class="card-actions">' +
              '<div class="card-actions-left">' +
                '<button type="button" class="ghost" data-teach-update="' + esc(d.id) + '" data-title="' + esc(d.title) + '" data-project="' + esc(d.project) + '">Correct / Update</button>' +
                '<button type="button" class="ghost" data-copy-rule="' + esc(d.id) + '" data-title="' + esc(d.title) + '" data-body="' + esc(desc) + '">Copy as Rule</button>' +
              '</div>' +
              '<div class="card-actions-right">' +
                '<button type="button" class="ghost" data-open-in-feed="' + esc(d.id) + '">Timeline</button>' +
              '</div>' +
            '</div>' +
          '</article>'
        );
      }).join('');
    }

    // 3. Recent fixes & discoveries (compact preview of top 4)
    var recent = (state.observations || []).map(function (r) { return normalizeRow(r, 'observation'); }).filter(Boolean).slice(0, 4);
    if (recent.length === 0) {
      overviewRecentEl.innerHTML = '<div class="empty-state">No recent activity yet.</div>';
    } else {
      overviewRecentEl.innerHTML = recent.map(function (row) {
        var tClass = app.typeClass(row.type);
        var plat = app.formatPlatform(row.platform);
        return (
          '<article class="card obs-card ' + tClass + '">' +
            '<div class="card-head">' +
              '<div class="card-title">' + esc(row.title) + '</div>' +
              '<span class="pill ' + tClass + '">' + esc(row.type) + '</span>' +
            '</div>' +
            (row.subtitle ? '<div class="card-subtitle">' + esc(row.subtitle) + '</div>' : '') +
            '<div class="card-meta">' +
              (plat ? '<span class="pill platform">' + esc(plat) + '</span>' : '') +
              (row.project ? '<button type="button" class="pill clickable" data-filter-project="' + esc(row.project) + '">' + esc(row.project) + '</button>' : '') +
              (row.relativeTime ? '<span>' + esc(row.relativeTime) + '</span>' : '') +
              '<span class="obs-id">#' + esc(row.id) + '</span>' +
            '</div>' +
          '</article>'
        );
      }).join('');
    }
  }

  function renderProjects() {
    var current = state.activeProject || projectSelect.value;
    var cleaned = getCleanProjects();
    var options = ['<option value="">All projects</option>'];
    cleaned.slice(0, 200).forEach(function (name) {
      options.push('<option value="' + esc(name) + '">' + esc(name) + '</option>');
    });
    projectSelect.innerHTML = options.join('');
    syncProjectSelectValue(projectSelect, current);

    var ruleCurrent = state.ruleProject || '';
    var ruleOptions = ['<option value="">All projects (Global)</option>'];
    cleaned.slice(0, 200).forEach(function (name) {
      ruleOptions.push('<option value="' + esc(name) + '">' + esc(name) + '</option>');
    });
    ruleProjectSelect.innerHTML = ruleOptions.join('');
    syncProjectSelectValue(ruleProjectSelect, ruleCurrent);
    renderProjectSwitcher();
  }

  function renderTimelineContext() {
    if (!state.anchor || !state.timeline) {
      timelineBox.classList.add('hidden');
      return;
    }
    timelineBox.classList.remove('hidden');
    anchorLabel.textContent = 'Timeline centered on #' + String(state.anchor);

    var raw = state.timeline;
    var list = Array.isArray(raw)
      ? raw
      : (raw && Array.isArray(raw.observations) ? raw.observations : null);

    if (list && list.length > 0) {
      timelineBody.innerHTML = '<div class="timeline-rail">' + list.map(function (item) {
        var r = normalizeRow(item, 'observation');
        if (!r) return '';
        var isAnchor = String(r.id) === String(state.anchor);
        return (
          '<div class="timeline-node' + (isAnchor ? ' anchor' : '') + '">' +
            '<div style="display:flex;justify-content:space-between;gap:8px;align-items:center;">' +
              '<strong>' + esc(r.title) + '</strong>' +
              '<span class="pill ' + app.typeClass(r.type) + '">' + esc(r.type) + '</span>' +
            '</div>' +
            '<div class="card-meta" style="margin-top:3px;">' +
              '<span class="obs-id">#' + esc(r.id) + '</span>' +
              (r.project ? '<span>' + esc(r.project) + '</span>' : '') +
              (r.relativeTime ? '<span>' + esc(r.relativeTime) + '</span>' : '') +
            '</div>' +
          '</div>'
        );
      }).join('') + '</div>';
      return;
    }

    var parsedMd = typeof raw === 'string' ? app.parseMarkdownTimeline(raw, state.anchor) : [];
    if (parsedMd.length > 0) {
      timelineBody.innerHTML = '<div class="timeline-rail">' + parsedMd.map(function (item) {
        return (
          '<div class="timeline-node' + (item.isAnchor ? ' anchor' : '') + '">' +
            '<div style="display:flex;justify-content:space-between;gap:8px;align-items:center;">' +
              '<strong>' + esc(item.title) + '</strong>' +
              '<span class="pill">' + esc(item.badge) + '</span>' +
            '</div>' +
            '<div class="card-meta" style="margin-top:3px;">' +
              (item.id ? '<span class="obs-id">#' + esc(item.id) + '</span>' : '') +
              (item.subtitle ? '<span>' + esc(item.subtitle) + '</span>' : '') +
              (item.time ? '<span>' + esc(item.time) + '</span>' : '') +
            '</div>' +
          '</div>'
        );
      }).join('') + '</div>';
      return;
    }

    var text = typeof raw === 'string' ? raw : JSON.stringify(raw, null, 2);
    timelineBody.innerHTML = '<div class="detail-box mono">' + esc(text) + '</div>';
  }

  function renderTimeline() {
    renderTimelineContext();

    if (state.loading) {
      resultsSummary.textContent = 'Loading memories…';
      resultsEl.innerHTML = '<div class="skeleton"></div><div class="skeleton"></div>';
      return;
    }

    var rows = []
      .concat((state.observations || []).map(function (r) { return normalizeRow(r, 'observation'); }))
      .concat((state.sessions || []).map(function (r) { return normalizeRow(r, 'session'); }))
      .concat((state.prompts || []).map(function (r) { return normalizeRow(r, 'prompt'); }))
      .filter(Boolean);

    tabCountTimeline.textContent = String(rows.length);
    resultsSummary.textContent = 'Showing ' + rows.length + ' ' + (rows.length === 1 ? 'memory' : 'memories') + (queryInput.value.trim() ? ' for "' + queryInput.value.trim() + '"' : '');

    var activeParts = [];
    if (state.platformFilter !== 'all') activeParts.push(app.formatPlatform(state.platformFilter));
    if (state.typeFilter !== 'all') activeParts.push(state.typeFilter);
    if (projectSelect.value) activeParts.push(projectSelect.value);
    activeFiltersEl.textContent = activeParts.length ? 'Filtered by: ' + activeParts.join(' · ') : '';

    if (rows.length === 0) {
      resultsEl.innerHTML =
        '<div class="empty-state">' +
          '<div class="empty-title">No matching memories</div>' +
          '<div>Try broadening your search query, clearing a filter chip, or clicking + Teach CMEM.</div>' +
        '</div>';
      return;
    }

    var canAttach = Boolean(client.getHostCapabilities().updateModelContext);

    resultsEl.innerHTML = rows.map(function (row) {
      var key = row.kind + ':' + String(row.id);
      var detail = state.detailsById[key];
      var tClass = app.typeClass(row.type);
      var platformLabel = app.formatPlatform(row.platform);
      var snippet = row.body && row.body !== row.subtitle
        ? (row.body.length > 260 ? row.body.slice(0, 260).trim() + '…' : row.body)
        : '';

      var leftActions = [];
      var rightActions = [];
      if (row.kind === 'observation' && row.id !== undefined) {
        leftActions.push('<button type="button" class="ghost" data-action="inspect" data-id="' + esc(row.id) + '" data-kind="' + esc(row.kind) + '">' + (detail ? 'Hide Details' : 'Inspect') + '</button>');
        leftActions.push('<button type="button" class="ghost" data-action="timeline" data-id="' + esc(row.id) + '">Timeline</button>');
        leftActions.push('<button type="button" class="ghost" data-teach-update="' + esc(row.id) + '" data-title="' + esc(row.title) + '" data-project="' + esc(row.project) + '">Correct</button>');
        if (canAttach) {
          leftActions.push('<button type="button" class="ghost" data-action="attach" data-id="' + esc(row.id) + '" data-kind="' + esc(row.kind) + '">Attach</button>');
        }
        if (state.canForget) {
          if (state.confirmForgetId === String(row.id)) {
            rightActions.push('<button type="button" class="danger" data-action="forget-confirm" data-id="' + esc(row.id) + '">Confirm Delete</button>');
            rightActions.push('<button type="button" class="ghost" data-action="forget-cancel" data-id="' + esc(row.id) + '">Cancel</button>');
          } else {
            rightActions.push('<button type="button" class="ghost danger" data-action="forget" data-id="' + esc(row.id) + '">Forget</button>');
          }
        }
      }

      return (
        '<article class="card obs-card ' + tClass + '">' +
          '<div class="card-head">' +
            '<div class="card-title">' + esc(row.title) + '</div>' +
            '<span class="pill ' + tClass + '">' + esc(row.type) + '</span>' +
          '</div>' +
          (row.subtitle ? '<div class="card-subtitle">' + esc(row.subtitle) + '</div>' : '') +
          '<div class="card-meta">' +
            (platformLabel ? '<span class="pill platform">' + esc(platformLabel) + '</span>' : '') +
            (row.project ? '<button type="button" class="pill clickable" data-filter-project="' + esc(row.project) + '">' + esc(row.project) + '</button>' : '') +
            (row.relativeTime ? '<span title="' + esc(row.createdAt) + '">' + esc(row.relativeTime) + '</span>' : '') +
            '<span class="obs-id">#' + esc(row.id) + '</span>' +
          '</div>' +
          (snippet && !detail ? '<div class="card-body">' + esc(snippet) + '</div>' : '') +
          (detail ? detail : '') +
          ((leftActions.length || rightActions.length)
            ? '<div class="card-actions"><div class="card-actions-left">' + leftActions.join('') + '</div><div class="card-actions-right">' + rightActions.join('') + '</div></div>'
            : '') +
        '</article>'
      );
    }).join('');
  }

  function renderWorkState() {
    var ws = state.workState;
    if (!ws) {
      workstateBody.textContent = 'No active work state lists right now. Use work_state_write in any session to track ongoing tasks and deliverables here.';
      return;
    }
    if (typeof ws === 'string') {
      workstateBody.textContent = ws;
      return;
    }
    workstateBody.textContent = ws.text || JSON.stringify(ws, null, 2);
  }

  function renderTeamBrain() {
    var tb = state.teamBrain;
    if (!tb || tb.configured === false) {
      tabCountTeamBrain.classList.add('hidden');
      teambrainBody.textContent = (tb && tb.message) || 'TeamBrain is not configured on this install. Join a team via npx claude-mem teambrain join <invite-link>.';
      teambrainTeams.innerHTML = '';
      teambrainList.innerHTML = '';
      return;
    }

    var teams = Array.isArray(tb.teams) ? tb.teams : [];
    var primaryTeam = teams[0];
    if (primaryTeam && primaryTeam.name) {
      tabCountTeamBrain.textContent = primaryTeam.name;
      tabCountTeamBrain.classList.remove('hidden');
      teambrainBody.textContent = 'Connected to ' + primaryTeam.name + (tb.scopedBrief ? ' with project-scoped session briefs enabled.' : '.');
    } else {
      teambrainBody.textContent = 'TeamBrain connected.';
    }

    teambrainTeams.innerHTML = teams.map(function (t) {
      var projects = Array.isArray(t.projects) ? t.projects : [];
      return (
        '<div class="card">' +
          '<div class="card-head">' +
            '<div class="card-title">' + esc(t.name || t.id) + '</div>' +
            '<span class="badge ok"><span class="badge-dot"></span>' + esc(t.broadcasting ? 'Broadcasting' : 'Quiet') + '</span>' +
          '</div>' +
          '<div class="card-meta">' +
            (t.role ? '<span class="pill">' + esc(t.role) + '</span>' : '') +
            (t.seatsUsed !== undefined && t.seatLimit !== undefined ? '<span class="pill">' + esc(t.seatsUsed + ' / ' + t.seatLimit + ' seats') + '</span>' : '') +
          '</div>' +
          (projects.length
            ? '<div class="chip-bar" style="margin-top:4px;"><span class="chip-group-label">Shared projects:</span>' + projects.map(function (pr) {
                return '<span class="pill">' + esc(pr) + '</span>';
              }).join('') + '</div>'
            : '') +
        '</div>'
      );
    }).join('');

    var items = Array.isArray(tb.memories) ? tb.memories : [];
    if (items.length === 0) {
      teambrainList.innerHTML = '<div class="empty-state"><div class="empty-title">No shared observations loaded yet</div><div>Teammate insights will appear here as they sync into your team scope.</div></div>';
      return;
    }
    teambrainList.innerHTML = items.map(function (m) {
      var title = (m && (m.title || m.summary || m.id)) || 'Shared memory';
      var body = (m && (m.narrative || m.text || m.content)) || '';
      var author = (m && (m.author || m.author_name || m.user_id)) || '';
      return (
        '<div class="card">' +
          '<div class="card-title">' + esc(title) + '</div>' +
          (author ? '<div class="card-meta"><span>by ' + esc(author) + '</span></div>' : '') +
          (body ? '<div class="card-body">' + esc(body) + '</div>' : '') +
        '</div>'
      );
    }).join('');
  }

  function renderHealth() {
    var db = (state.stats && state.stats.database) || {};
    var wk = (state.stats && state.stats.worker) || {};
    var h = state.health || {};
    var sync = state.sync || {};
    var boxes = [
      { label: 'Runtime Mode', value: state.mode || 'worker' },
      { label: 'Observations', value: db.observations !== undefined ? formatNumber(db.observations) : formatNumber(state.observations.length) },
      { label: 'Sessions', value: db.sessions !== undefined ? formatNumber(db.sessions) : '—' },
      { label: 'Database Size', value: db.size !== undefined ? formatBytes(db.size) : '—' },
      { label: 'Uptime', value: wk.uptime !== undefined ? formatUptime(wk.uptime) : '—' },
      { label: 'Worker Version', value: h.version || wk.version || '—' }
    ];
    healthGrid.innerHTML = boxes.map(function (b) {
      return '<div class="stat-box"><div class="stat-label">' + esc(b.label) + '</div><div class="stat-value">' + esc(b.value) + '</div></div>';
    }).join('');

    var pendingObs = sync.pending && typeof sync.pending.observations === 'number' ? sync.pending.observations : 0;
    var kvPairs = [
      { k: 'Worker Port', v: wk.port ? '127.0.0.1:' + wk.port : 'Local' },
      { k: 'Active Sessions', v: wk.activeSessions !== undefined ? String(wk.activeSessions) : '—' },
      { k: 'Observer AI Provider', v: (h.ai && h.ai.provider) || '—' },
      { k: 'Cloud Sync', v: sync.configured ? ('Enabled · ' + pendingObs + ' pending') : 'Off (Local Only)' },
      { k: 'First Memory Recorded', v: db.firstObservationAt ? String(db.firstObservationAt).slice(0, 10) : '—' },
      { k: 'Sync Device ID', v: sync.deviceId ? String(sync.deviceId).slice(0, 12) + '…' : '—' }
    ];
    healthKv.innerHTML = kvPairs.map(function (item) {
      return '<div class="kv-row"><div class="kv-key">' + esc(item.k) + '</div><div class="kv-val">' + esc(item.v) + '</div></div>';
    }).join('');

    healthDetails.textContent = JSON.stringify({
      health: state.health,
      stats: state.stats,
      sync: state.sync
    }, null, 2);
  }

  function applyHubPayload(payload) {
    if (!payload || typeof payload !== 'object') return;
    state.loading = false;
    if (payload.mode) state.mode = payload.mode;
    if (payload.status) state.status = payload.status;
    if (payload.anchor === undefined || payload.anchor === null) {
      if (Array.isArray(payload.observations)) state.observations = payload.observations;
      else if (Array.isArray(payload.items)) state.observations = payload.items;
      if (Array.isArray(payload.sessions)) state.sessions = payload.sessions;
      if (Array.isArray(payload.prompts)) state.prompts = payload.prompts;
    }
    if (Array.isArray(payload.recentSessions)) {
      state.recentSessions = payload.recentSessions;
      state.lastBriefingProject = payload.project ? String(payload.project) : '';
    }
    if (Array.isArray(payload.recentDecisions)) {
      state.recentDecisions = payload.recentDecisions;
    }
    if (Array.isArray(payload.recentBugfixes)) {
      state.recentBugfixes = payload.recentBugfixes;
    }
    if (payload.timeline !== undefined) state.timeline = payload.timeline;
    if (payload.anchor !== undefined) state.anchor = payload.anchor;
    if (payload.workState !== undefined && payload.workState !== null) state.workState = payload.workState;
    if (payload.teamBrain !== undefined && payload.teamBrain !== null) state.teamBrain = payload.teamBrain;
    if (payload.health) state.health = payload.health;
    if (payload.stats) state.stats = payload.stats;
    if (payload.sync) state.sync = payload.sync;
    if (Array.isArray(payload.projects) && payload.projects.length > 0) state.projects = payload.projects;
    if (typeof payload.canForget === 'boolean') state.canForget = payload.canForget;
    if (payload.reason && payload.status === 'unavailable') showBanner(payload.reason, 'warn');

    renderBadge();
    renderOverview();
    renderProjects();
    renderTimeline();
    renderWorkState();
    renderTeamBrain();
    renderHealth();
  }

  var receivedToolResult = false;
  var client = app.createMcpAppClient({
    name: 'cmem-memory-hub',
    version: '1.0.0',
    onToolResult: function (res) {
      receivedToolResult = true;
      if (res && res.data) applyHubPayload(res.data);
      else if (res && res.isError && res.text) {
        state.loading = false;
        showBanner(res.text, 'err');
        renderOverview();
        renderTimeline();
      }
    }
  });

  function runSearch(extra) {
    var args = {
      limit: 30,
      tab: state.tab
    };
    var incClosedEl = document.getElementById('workstate-include-closed');
    if (state.tab === 'workstate' && incClosedEl && incClosedEl.checked) {
      args.includeClosed = true;
    }
    var q = queryInput.value.trim();
    var pf = state.platformFilter;
    var tf = state.typeFilter;
    var pr = state.tab === 'overview' ? state.activeProject : projectSelect.value;
    if (q && state.tab !== 'overview') args.query = q;
    if (pf && pf !== 'all' && state.tab !== 'overview') args.platformSource = pf;
    if (tf && tf !== 'all' && state.tab !== 'overview') args.type = tf;
    if (pr) args.project = pr;
    if (extra && extra.anchor !== undefined) {
      args.anchor = extra.anchor;
      args.depth_before = 5;
      args.depth_after = 5;
    } else {
      state.anchor = null;
      state.timeline = null;
    }
    showBanner('', '');
    return client.callServerTool('cmem_ui_hub_search', args).then(function (res) {
      if (res.isError) {
        state.loading = false;
        showBanner(res.text || 'Search failed', 'err');
        renderTimeline();
        return;
      }
      if (res.data) applyHubPayload(res.data);
    }).catch(function (err) {
      state.loading = false;
      showBanner((err && err.message) || 'Unable to reach CMEM MCP server', 'err');
      renderTimeline();
    });
  }

  function setActiveProject(proj, stayOnOverview) {
    state.activeProject = proj || '';
    syncProjectSelectValue(projectSelect, state.activeProject);
    renderProjectSwitcher();
    if (!stayOnOverview) {
      switchTab('timeline', true);
    }
    runSearch();
  }

  function filterByProjectAndOpenFeed(proj) {
    if (!proj) return;
    setActiveProject(proj, false);
  }

  document.querySelectorAll('.tab-btn[data-tab]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      switchTab(btn.getAttribute('data-tab'));
    });
  });

  document.getElementById('hero-setup-btn').addEventListener('click', function () {
    state.setupOpen = !state.setupOpen;
    state.setupDismissed = false;
    renderOnboarding();
  });
  document.getElementById('onboarding-dismiss-btn').addEventListener('click', function () {
    state.setupOpen = false;
    state.setupDismissed = true;
    renderOnboarding();
  });

  document.querySelectorAll('button[data-setup-pkg]').forEach(function (chip) {
    chip.addEventListener('click', function () {
      var val = chip.getAttribute('data-setup-pkg') || '';
      state.setupPkg = state.setupPkg === val ? '' : val;
      document.querySelectorAll('button[data-setup-pkg]').forEach(function (c) {
        c.classList.toggle('active', c.getAttribute('data-setup-pkg') === state.setupPkg);
      });
    });
  });
  document.querySelectorAll('button[data-setup-style]').forEach(function (chip) {
    chip.addEventListener('click', function () {
      chip.classList.toggle('active');
    });
  });
  document.getElementById('setup-save-btn').addEventListener('click', function () {
    var styles = [];
    document.querySelectorAll('button[data-setup-style].active').forEach(function (c) {
      styles.push(c.getAttribute('data-setup-style'));
    });
    var testCmd = setupTestCmd.value.trim();
    var proj = setupProjectInput.value.trim() || state.activeProject || '';
    var parts = [];
    if (state.setupPkg) parts.push('Preferred package manager: ' + state.setupPkg + '.');
    if (testCmd) parts.push('Default test/verify command: ' + testCmd + '.');
    if (styles.length > 0) parts.push('Working & reply preferences: ' + styles.join('; ') + '.');
    if (parts.length === 0) {
      showBanner('Pick at least one preference or enter a test command to save.', 'warn');
      return;
    }
    var btn = document.getElementById('setup-save-btn');
    btn.disabled = true;
    client.callServerTool('save_memory', {
      title: proj ? (proj + ' starter workflow preferences') : 'Starter developer workflow preferences',
      text: parts.join(' '),
      project: proj || undefined
    }).then(function (res) {
      btn.disabled = false;
      if (res.isError) {
        showBanner(res.text || 'Could not save starter preferences', 'err');
        return;
      }
      state.setupOpen = false;
      state.setupDismissed = true;
      setupTestCmd.value = '';
      renderOnboarding();
      showBanner('Starter preferences saved — your next Antigravity chat will follow them automatically.', 'ok');
      runSearch();
    }).catch(function (err) {
      btn.disabled = false;
      showBanner((err && err.message) || 'Save failed', 'err');
    });
  });

  var TEACH_PRESETS = {
    stack: { title: 'Package manager & test command', text: 'Always use [pnpm/bun/npm] in this repo and run [test command] before finishing changes.' },
    convention: { title: 'Coding convention', text: 'Follow this pattern across the codebase: ' },
    gotcha: { title: 'Gotcha / verified fix', text: 'Avoid this pitfall: [what broke]. Instead, always [verified fix].' },
    style: { title: 'Communication & diff preference', text: 'Keep explanations in plain, concise English and keep code diffs narrowly scoped.' }
  };
  document.querySelectorAll('button[data-teach-preset]').forEach(function (chip) {
    chip.addEventListener('click', function () {
      var p = TEACH_PRESETS[chip.getAttribute('data-teach-preset')];
      if (!p) return;
      saveTitle.value = p.title;
      saveText.value = p.text;
      saveText.focus();
    });
  });

  overviewProjectMore.addEventListener('change', function () {
    var val = overviewProjectMore.value;
    if (!val) return;
    setActiveProject(val, true);
    overviewProjectMore.value = '';
  });

  overviewRuleBtn.addEventListener('click', function () {
    openRuleBuilder(state.activeProject);
  });
  document.getElementById('feed-rule-btn').addEventListener('click', function () {
    openRuleBuilder(projectSelect.value);
  });
  document.getElementById('rule-close-btn').addEventListener('click', closeRuleDrawer);
  ruleProjectSelect.addEventListener('change', function () {
    openRuleBuilder(ruleProjectSelect.value);
  });
  ruleFormatSelect.addEventListener('change', function () {
    state.ruleFormat = ruleFormatSelect.value;
    compileRuleMarkdown();
  });
  ruleIncDecisions.addEventListener('change', compileRuleMarkdown);
  ruleIncFixes.addEventListener('change', compileRuleMarkdown);
  ruleIncContext.addEventListener('change', compileRuleMarkdown);

  document.getElementById('rule-copy-btn').addEventListener('click', function () {
    app.copyText(rulePreviewText.value).then(function () {
      showBanner('Copied compiled project rule Markdown — paste into AGENTS.md or .antigravity/rules/.', 'ok');
    });
  });
  document.getElementById('rule-learn-btn').addEventListener('click', function () {
    var target = state.ruleProject ? ('for project "' + state.ruleProject + '" ') : '';
    var learnPrompt = '/learn Save the following CMEM project rule ' + target + 'into our workspace rules:\\n\\n' + rulePreviewText.value;
    app.copyText(learnPrompt).then(function () {
      showBanner('Copied /learn prompt — paste it into chat to apply this rule directly to your workspace.', 'ok');
    });
  });
  document.getElementById('rule-download-btn').addEventListener('click', function () {
    var text = rulePreviewText.value || '';
    var slug = (state.ruleProject || 'global').toLowerCase().replace(/[^a-z0-9-_]+/g, '-').replace(/^-+|-+$/g, '') || 'project';
    var filename = state.ruleFormat === 'antigravity-rule' ? ('cmem-' + slug + '-rules.md') : 'AGENTS.md';
    try {
      var blob = new Blob([text], { type: 'text/markdown;charset=utf-8' });
      var url = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
      showBanner('Downloaded ' + filename + '.', 'ok');
    } catch (_) {
      app.copyText(text).then(function () {
        showBanner('Copied ' + filename + ' to clipboard (direct file downloads are restricted in this view).', 'ok');
      });
    }
  });

  document.getElementById('hero-search-btn').addEventListener('click', function () {
    switchTab('timeline', true);
    queryInput.focus();
  });
  document.getElementById('hero-teach-btn').addEventListener('click', function () {
    openTeachDrawer();
  });
  document.getElementById('overview-all-decisions-btn').addEventListener('click', function () {
    state.typeFilter = 'decision';
    document.querySelectorAll('.chip[data-type]').forEach(function (c) {
      c.classList.toggle('active', c.getAttribute('data-type') === 'decision');
    });
    switchTab('timeline', true);
    runSearch();
  });
  document.getElementById('overview-browse-all-btn').addEventListener('click', function () {
    switchTab('timeline', true);
  });

  document.querySelectorAll('.chip[data-platform]').forEach(function (chip) {
    chip.addEventListener('click', function () {
      state.platformFilter = chip.getAttribute('data-platform') || 'all';
      document.querySelectorAll('.chip[data-platform]').forEach(function (c) {
        c.classList.toggle('active', c === chip);
      });
      runSearch();
    });
  });

  document.querySelectorAll('.chip[data-type]').forEach(function (chip) {
    chip.addEventListener('click', function () {
      state.typeFilter = chip.getAttribute('data-type') || 'all';
      document.querySelectorAll('.chip[data-type]').forEach(function (c) {
        c.classList.toggle('active', c === chip);
      });
      runSearch();
    });
  });

  document.querySelector('main.content').addEventListener('click', function (ev) {
    var scopeProjBtn = ev.target && ev.target.closest ? ev.target.closest('button[data-scope-project]') : null;
    if (scopeProjBtn) {
      setActiveProject(scopeProjBtn.getAttribute('data-scope-project') || '', true);
      return;
    }

    var copyCmdBtn = ev.target && ev.target.closest ? ev.target.closest('button[data-copy-cmd]') : null;
    if (copyCmdBtn) {
      var cmd = copyCmdBtn.getAttribute('data-copy-cmd') || '';
      app.copyText(cmd).then(function () {
        showBanner('Copied: ' + cmd, 'ok');
      });
      return;
    }

    var openFileBtn = ev.target && ev.target.closest ? ev.target.closest('button[data-open-file]') : null;
    if (openFileBtn) {
      var fp = openFileBtn.getAttribute('data-open-file');
      client.openFile(fp).catch(function () {
        app.copyText(fp).then(function () { showBanner('Copied file path: ' + fp, 'ok'); });
      });
      return;
    }

    var resumeBtn = ev.target && ev.target.closest ? ev.target.closest('button[data-resume-idx]') : null;
    if (resumeBtn) {
      var idx = Number(resumeBtn.getAttribute('data-resume-idx'));
      var s = (state.recentSessions || [])[idx];
      if (!s) return;
      var plat = app.formatPlatform(s.platform_source || s.platformSource) || 'a prior session';
      var promptText = 'Continue where we left off from ' + plat +
        (s.project ? ' on project "' + s.project + '"' : '') + ':\\n\\n' +
        'Goal: ' + (s.request || '') + '\\n' +
        (s.completed ? 'Already done: ' + s.completed + '\\n' : '') +
        (s.next_steps ? 'Next step: ' + s.next_steps + '\\n' : '') +
        '\\nUse CMEM search if you need additional details from session #' + (s.id || '') + '.';
      if (client.getHostCapabilities().message) {
        client.sendMessage(promptText, { target: 'new' }).then(function () {
          showBanner('Started a new Antigravity chat briefed with session #' + (s.id || '') + '.', 'ok');
        }).catch(function () {
          app.copyText(promptText).then(function () { showBanner('Copied resume brief — paste it into any Antigravity chat.', 'ok'); });
        });
      } else {
        app.copyText(promptText).then(function () {
          showBanner('Copied resume brief — paste it into any Antigravity chat to pick up right where you left off.', 'ok');
        });
      }
      return;
    }

    var teachBtn = ev.target && ev.target.closest ? ev.target.closest('button[data-teach-update]') : null;
    if (teachBtn) {
      var tid = teachBtn.getAttribute('data-teach-update');
      openTeachDrawer({
        heading: 'Correct or Update Memory #' + tid,
        title: 'Update: ' + (teachBtn.getAttribute('data-title') || ''),
        project: teachBtn.getAttribute('data-project') || '',
        text: 'Supersedes #' + tid + ': ',
        focusText: true
      });
      return;
    }

    var ruleBtn = ev.target && ev.target.closest ? ev.target.closest('button[data-copy-rule]') : null;
    if (ruleBtn) {
      var ruleText = '/learn ' + (ruleBtn.getAttribute('data-title') || '') + (ruleBtn.getAttribute('data-body') ? ' — ' + ruleBtn.getAttribute('data-body') : '');
      app.copyText(ruleText).then(function () {
        showBanner('Copied /learn rule command — paste into chat to make this a permanent workspace rule.', 'ok');
      });
      return;
    }

    var openFeedBtn = ev.target && ev.target.closest ? ev.target.closest('button[data-open-in-feed]') : null;
    if (openFeedBtn) {
      var oid = openFeedBtn.getAttribute('data-open-in-feed');
      state.anchor = oid;
      switchTab('timeline', true);
      runSearch({ anchor: /^[1-9]\\d*$/.test(oid) ? Number(oid) : oid });
      return;
    }

    var projChip = ev.target && ev.target.closest ? ev.target.closest('button[data-filter-project]') : null;
    if (projChip) {
      filterByProjectAndOpenFeed(projChip.getAttribute('data-filter-project') || '');
      return;
    }

    var btn = ev.target && ev.target.closest ? ev.target.closest('button[data-action]') : null;
    if (!btn) return;
    var action = btn.getAttribute('data-action');
    var id = btn.getAttribute('data-id');
    var kind = btn.getAttribute('data-kind') || 'observation';
    var key = kind + ':' + id;

    if (action === 'inspect') {
      if (state.detailsById[key]) {
        delete state.detailsById[key];
        renderTimeline();
        return;
      }
      var numId = /^[1-9]\\d*$/.test(id) ? Number(id) : id;
      client.callServerTool('get_observations', { ids: [numId] }).then(function (res) {
        state.detailsById[key] = app.renderObservationDetailHtml(res);
        state.detailTextById[key] = res.text || JSON.stringify(res.data || {}, null, 2);
        renderTimeline();
      }).catch(function (err) {
        showBanner(err.message, 'err');
      });
      return;
    }

    if (action === 'timeline') {
      state.anchor = id;
      runSearch({ anchor: /^[1-9]\\d*$/.test(id) ? Number(id) : id });
      return;
    }

    if (action === 'attach') {
      var text = state.detailTextById[key] || ('[CMEM #' + id + ']');
      client.updateModelContext(text, 'CMEM #' + id).then(function () {
        showBanner('Attached record #' + id + ' to prompt context.', 'ok');
      }).catch(function (err) {
        showBanner(err.message, 'err');
      });
      return;
    }

    if (action === 'forget') {
      state.confirmForgetId = String(id);
      renderTimeline();
      return;
    }

    if (action === 'forget-cancel') {
      state.confirmForgetId = null;
      renderTimeline();
      return;
    }

    if (action === 'forget-confirm') {
      btn.disabled = true;
      client.callServerTool('cmem_ui_forget_observation', { id: id }).then(function (res) {
        state.confirmForgetId = null;
        if (res.isError || (res.data && res.data.deleted === false)) {
          showBanner((res.data && res.data.error) || res.text || 'Could not forget observation', 'err');
          renderTimeline();
          return;
        }
        state.observations = (state.observations || []).filter(function (o) {
          return String(o.id !== undefined ? o.id : o.observation_id) !== String(id);
        });
        delete state.detailsById[key];
        renderTimeline();
        showBanner('Deleted observation #' + id + '.', 'ok');
      }).catch(function (err) {
        state.confirmForgetId = null;
        showBanner(err.message, 'err');
        renderTimeline();
      });
    }
  });

  function closeSaveDrawer() {
    saveDrawer.classList.add('hidden');
  }
  document.getElementById('hub-save-toggle-btn').addEventListener('click', function () {
    if (saveDrawer.classList.contains('hidden')) openTeachDrawer();
    else closeSaveDrawer();
  });
  document.getElementById('hub-save-close-btn').addEventListener('click', closeSaveDrawer);
  document.getElementById('hub-save-cancel-btn').addEventListener('click', closeSaveDrawer);
  document.getElementById('hub-save-submit-btn').addEventListener('click', function () {
    var text = saveText.value.trim();
    var title = saveTitle.value.trim();
    var proj = saveProject.value.trim();
    if (!text) {
      showBanner('Enter what you want CMEM to remember before saving.', 'warn');
      return;
    }
    client.callServerTool('save_memory', {
      text: text,
      title: title || undefined,
      project: proj || undefined
    }).then(function (res) {
      if (res.isError) {
        showBanner(res.text || 'Save failed', 'err');
        return;
      }
      saveTitle.value = '';
      saveText.value = '';
      closeSaveDrawer();
      showBanner('Saved — your agents will remember this across future chats.', 'ok');
      runSearch();
    }).catch(function (err) {
      showBanner(err.message, 'err');
    });
  });

  document.getElementById('hub-search-btn').addEventListener('click', function () { runSearch(); });
  document.getElementById('hub-refresh-btn').addEventListener('click', function () { runSearch(); });
  document.getElementById('hub-github-btn').addEventListener('click', function () {
    client.openLink('https://github.com/thedotmack/claude-mem');
  });
  document.getElementById('timeline-clear-btn').addEventListener('click', function () {
    state.anchor = null;
    state.timeline = null;
    renderTimeline();
  });
  queryInput.addEventListener('keydown', function (ev) {
    if (ev.key === 'Enter') runSearch();
  });
  projectSelect.addEventListener('change', function () {
    state.activeProject = projectSelect.value;
    renderProjectSwitcher();
    runSearch();
  });
  var incClosedBox = document.getElementById('workstate-include-closed');
  if (incClosedBox) incClosedBox.addEventListener('change', function () { runSearch(); });

  client.initialize().then(function () {
    if (!client.hasHost()) return;
    setTimeout(function () {
      if (!receivedToolResult) runSearch();
    }, 350);
  }).catch(function (err) {
    state.loading = false;
    state.status = 'unavailable';
    renderBadge();
    renderOverview();
    renderTimeline();
    showBanner((err && err.message) || 'Unable to connect to Antigravity MCP App host', 'err');
  });
})();
</script>
</body>
</html>`;
}
