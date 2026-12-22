import { MCP_APP_BRIDGE_SCRIPT } from './bridge.js';
import { SHARED_APP_CSS } from './styles.js';

/**
 * Renders the single-file self-contained HTML for ui://cmem/hub.html (global).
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
          <span class="brand-subtitle">Cross-agent memory across Antigravity, Claude Code, Codex &amp; Cursor</span>
        </div>
        <span id="hub-health-badge" class="badge"><span class="badge-dot"></span>Connecting…</span>
      </div>
      <div class="toolbar-actions">
        <button id="hub-save-toggle-btn" class="primary" type="button">+ Save Memory</button>
        <button id="hub-refresh-btn" type="button">Refresh</button>
      </div>
    </div>
  </header>

  <div class="tabs-wrap">
    <nav class="tabs" role="tablist">
      <button class="tab-btn active" type="button" data-tab="timeline">Memory Feed <span id="tab-count-timeline" class="tab-count">—</span></button>
      <button class="tab-btn" type="button" data-tab="workstate">Work State</button>
      <button class="tab-btn" type="button" data-tab="teambrain">TeamBrain <span id="tab-count-teambrain" class="tab-count hidden"></span></button>
      <button class="tab-btn" type="button" data-tab="health">Worker &amp; Sync</button>
    </nav>
  </div>

  <main class="content">
    <div id="hub-banner" class="banner hidden"></div>

    <section id="hub-save-drawer" class="save-drawer hidden">
      <div class="card-head">
        <div class="card-title">Save Durable Memory</div>
        <button id="hub-save-close-btn" class="ghost" type="button">Close</button>
      </div>
      <div class="controls-grid">
        <input id="hub-save-title" type="text" placeholder="Short title (e.g., Auth token refresh policy)" />
        <input id="hub-save-project" type="text" placeholder="Project name (optional)" />
      </div>
      <textarea id="hub-save-text" rows="3" placeholder="Write the decision, preference, or verified fix to remember across future sessions…"></textarea>
      <div style="display:flex;justify-content:flex-end;gap:8px;">
        <button id="hub-save-cancel-btn" type="button">Cancel</button>
        <button id="hub-save-submit-btn" class="primary" type="button">Save to CMEM</button>
      </div>
    </section>

    <section id="tab-timeline" style="display:flex;flex-direction:column;gap:14px;">
      <div id="hub-kpi-strip" class="kpi-strip"></div>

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
        <div class="skeleton"></div>
      </div>
    </section>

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

    <section id="tab-teambrain" class="hidden" style="display:flex;flex-direction:column;gap:12px;">
      <div id="teambrain-summary" class="card">
        <div class="card-title">TeamBrain Shared Memory</div>
        <div id="teambrain-body" class="card-body">Loading TeamBrain status…</div>
      </div>
      <div id="teambrain-teams" class="team-grid"></div>
      <div id="teambrain-list" class="feed-list"></div>
    </section>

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
    tab: 'timeline',
    loading: true,
    mode: 'worker',
    status: 'connecting',
    platformFilter: 'all',
    typeFilter: 'all',
    observations: [],
    sessions: [],
    prompts: [],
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
    confirmForgetId: null
  };

  var badge = document.getElementById('hub-health-badge');
  var banner = document.getElementById('hub-banner');
  var kpiStrip = document.getElementById('hub-kpi-strip');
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

  function formatPlatform(raw) {
    var p = String(raw || '').toLowerCase();
    if (!p) return '';
    if (p.indexOf('antigravity') === 0 || p === 'agy') return 'Antigravity';
    if (p === 'claude' || p === 'claude-code') return 'Claude Code';
    if (p === 'codex' || p === 'codex-cli') return 'Codex';
    if (p === 'cursor') return 'Cursor';
    if (p === 'opencode') return 'OpenCode';
    return raw;
  }

  function typeClass(rawType) {
    var t = String(rawType || '').toLowerCase();
    if (t.indexOf('decision') >= 0) return 'type-decision';
    if (t.indexOf('bug') >= 0 || t.indexOf('fix') >= 0) return 'type-bugfix';
    if (t.indexOf('change') >= 0) return 'type-change';
    if (t.indexOf('feature') >= 0) return 'type-feature';
    if (t.indexOf('refactor') >= 0) return 'type-refactor';
    if (t.indexOf('warn') >= 0 || t.indexOf('overconf') >= 0 || t.indexOf('alert') >= 0 || t.indexOf('security') >= 0) return 'type-warning';
    return 'type-discovery';
  }

  function formatRelativeTime(createdAt, epoch) {
    var ms = 0;
    if (typeof epoch === 'number' && isFinite(epoch)) {
      ms = epoch < 1000000000000 ? epoch * 1000 : epoch;
    } else if (createdAt) {
      var parsed = Date.parse(createdAt);
      if (isFinite(parsed)) ms = parsed;
    }
    if (!ms) return createdAt ? String(createdAt) : '';
    var diffSec = Math.floor((Date.now() - ms) / 1000);
    if (diffSec < 60) return 'Just now';
    if (diffSec < 3600) return Math.floor(diffSec / 60) + 'm ago';
    if (diffSec < 86400) return Math.floor(diffSec / 3600) + 'h ago';
    if (diffSec < 604800) return Math.floor(diffSec / 86400) + 'd ago';
    try {
      return new Date(ms).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
    } catch (_err) {
      return app.formatEpoch(ms);
    }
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
      relativeTime: formatRelativeTime(createdIso, epoch)
    };
  }

  function renderBadge() {
    var h = state.health || {};
    var st = h.status || state.status || 'unknown';
    var dot = '<span class="badge-dot"></span>';
    if (st === 'ok' || st === 'healthy') {
      badge.className = 'badge ok';
      badge.innerHTML = dot + esc(state.mode === 'server' ? 'Server Connected' : (state.mode === 'cloud' ? 'Cloud Sync Active' : 'Worker Live'));
    } else if (st === 'unavailable' || st === 'unreachable' || st === 'degraded') {
      badge.className = 'badge err';
      badge.innerHTML = dot + esc(st === 'degraded' ? 'Degraded' : 'Offline');
    } else {
      badge.className = 'badge warn';
      badge.innerHTML = dot + esc(String(st));
    }
  }

  function renderKpis() {
    var db = (state.stats && state.stats.database) || {};
    var wk = (state.stats && state.stats.worker) || {};
    var sync = state.sync || {};
    var obsTotal = db.observations !== undefined ? formatNumber(db.observations) : formatNumber((state.observations || []).length);
    var sessionsTotal = db.sessions !== undefined ? formatNumber(db.sessions) : '—';
    var activeSub = wk.activeSessions !== undefined ? wk.activeSessions + ' active right now' : 'Local SQLite store';
    var dbSize = db.size !== undefined ? formatBytes(db.size) : '—';
    var uptimeSub = wk.uptime !== undefined ? 'Uptime ' + formatUptime(wk.uptime) : (wk.version ? 'v' + wk.version : 'Ready');
    var syncVal = sync.configured ? 'Connected' : 'Local Only';
    var pendingCount = sync.pending && typeof sync.pending.observations === 'number' ? sync.pending.observations : 0;
    var syncSub = sync.configured ? (pendingCount === 0 ? 'All synced' : pendingCount + ' pending') : 'Opt-in via CMEM Pro';

    kpiStrip.innerHTML =
      '<div class="kpi-card"><div class="kpi-label">Memories</div><div class="kpi-value">' + esc(obsTotal) + '</div><div class="kpi-sub">Indexed observations</div></div>' +
      '<div class="kpi-card"><div class="kpi-label">Sessions</div><div class="kpi-value">' + esc(sessionsTotal) + '</div><div class="kpi-sub">' + esc(activeSub) + '</div></div>' +
      '<div class="kpi-card"><div class="kpi-label">Database</div><div class="kpi-value">' + esc(dbSize) + '</div><div class="kpi-sub">' + esc(uptimeSub) + '</div></div>' +
      '<div class="kpi-card"><div class="kpi-label">Cloud Sync</div><div class="kpi-value">' + esc(syncVal) + '</div><div class="kpi-sub">' + esc(syncSub) + '</div></div>';
  }

  function renderProjects() {
    var current = projectSelect.value;
    var options = ['<option value="">All projects</option>'];
    var seen = {};
    var cleaned = [];
    (state.projects || []).forEach(function (p) {
      var name = typeof p === 'string' ? p : (p && p.name ? p.name : '');
      if (!name || seen[name]) return;
      if (name.indexOf('tmp') === 0 || name.indexOf('claude-mem-test') >= 0) return;
      seen[name] = true;
      cleaned.push(name);
    });
    cleaned.slice(0, 200).forEach(function (name) {
      options.push('<option value="' + esc(name) + '">' + esc(name) + '</option>');
    });
    projectSelect.innerHTML = options.join('');
    if (current) projectSelect.value = current;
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
              '<span class="pill ' + typeClass(r.type) + '">' + esc(r.type) + '</span>' +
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
      resultsEl.innerHTML = '<div class="skeleton"></div><div class="skeleton"></div><div class="skeleton"></div>';
      return;
    }

    var rows = []
      .concat((state.observations || []).map(function (r) { return normalizeRow(r, 'observation'); }))
      .concat((state.sessions || []).map(function (r) { return normalizeRow(r, 'session'); }))
      .concat((state.prompts || []).map(function (r) { return normalizeRow(r, 'prompt'); }))
      .filter(Boolean);

    var filtered = rows.filter(function (row) {
      if (state.typeFilter !== 'all') {
        var t = row.type.toLowerCase();
        if (t.indexOf(state.typeFilter) < 0) return false;
      }
      return true;
    });

    tabCountTimeline.textContent = String(filtered.length);
    resultsSummary.textContent = 'Showing ' + filtered.length + ' ' + (filtered.length === 1 ? 'memory' : 'memories') + (queryInput.value.trim() ? ' for "' + queryInput.value.trim() + '"' : '');

    var activeParts = [];
    if (state.platformFilter !== 'all') activeParts.push(formatPlatform(state.platformFilter));
    if (state.typeFilter !== 'all') activeParts.push(state.typeFilter);
    if (projectSelect.value) activeParts.push(projectSelect.value);
    activeFiltersEl.textContent = activeParts.length ? 'Filtered by: ' + activeParts.join(' · ') : '';

    if (filtered.length === 0) {
      resultsEl.innerHTML =
        '<div class="empty-state">' +
          '<div class="empty-title">No matching memories</div>' +
          '<div>Try broadening your search query, clearing a filter chip, or saving a new durable memory.</div>' +
        '</div>';
      return;
    }

    var canAttach = Boolean(client.getHostCapabilities().updateModelContext);

    resultsEl.innerHTML = filtered.map(function (row) {
      var key = row.kind + ':' + String(row.id);
      var detail = state.detailsById[key];
      var tClass = typeClass(row.type);
      var platformLabel = formatPlatform(row.platform);
      var snippet = row.body && row.body !== row.subtitle
        ? (row.body.length > 260 ? row.body.slice(0, 260).trim() + '…' : row.body)
        : '';

      var leftActions = [];
      var rightActions = [];
      if (row.kind === 'observation' && row.id !== undefined) {
        leftActions.push('<button type="button" class="ghost" data-action="inspect" data-id="' + esc(row.id) + '" data-kind="' + esc(row.kind) + '">' + (detail ? 'Hide Details' : 'Inspect') + '</button>');
        leftActions.push('<button type="button" class="ghost" data-action="timeline" data-id="' + esc(row.id) + '">Timeline</button>');
        if (canAttach) {
          leftActions.push('<button type="button" class="ghost" data-action="attach" data-id="' + esc(row.id) + '" data-kind="' + esc(row.kind) + '">Attach to Chat</button>');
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
    renderKpis();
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
    var pr = projectSelect.value;
    if (q) args.query = q;
    if (pf && pf !== 'all') args.platformSource = pf;
    if (tf && tf !== 'all') args.type = tf;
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

  document.querySelectorAll('.tab-btn[data-tab]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      var target = btn.getAttribute('data-tab');
      state.tab = target;
      document.querySelectorAll('.tab-btn[data-tab]').forEach(function (b) {
        b.classList.toggle('active', b.getAttribute('data-tab') === target);
      });
      ['timeline', 'workstate', 'teambrain', 'health'].forEach(function (id) {
        document.getElementById('tab-' + id).classList.toggle('hidden', id !== target);
      });
      if (client.hasHost()) runSearch();
    });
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

  resultsEl.addEventListener('click', function (ev) {
    var projChip = ev.target && ev.target.closest ? ev.target.closest('button[data-filter-project]') : null;
    if (projChip) {
      var proj = projChip.getAttribute('data-filter-project') || '';
      if (proj) {
        var found = false;
        for (var i = 0; i < projectSelect.options.length; i++) {
          if (projectSelect.options[i].value === proj) { found = true; break; }
        }
        if (!found) {
          var opt = document.createElement('option');
          opt.value = proj;
          opt.textContent = proj;
          projectSelect.appendChild(opt);
        }
        projectSelect.value = proj;
        runSearch();
      }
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
      client.updateModelContext(text).then(function () {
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
    saveDrawer.classList.toggle('hidden');
    if (!saveDrawer.classList.contains('hidden')) {
      if (!saveProject.value && projectSelect.value) saveProject.value = projectSelect.value;
      saveTitle.focus();
    }
  });
  document.getElementById('hub-save-close-btn').addEventListener('click', closeSaveDrawer);
  document.getElementById('hub-save-cancel-btn').addEventListener('click', closeSaveDrawer);
  document.getElementById('hub-save-submit-btn').addEventListener('click', function () {
    var text = saveText.value.trim();
    var title = saveTitle.value.trim();
    var proj = saveProject.value.trim();
    if (!text) {
      showBanner('Enter memory text before saving.', 'warn');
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
      showBanner('Saved durable memory to CMEM.', 'ok');
      runSearch();
    }).catch(function (err) {
      showBanner(err.message, 'err');
    });
  });

  document.getElementById('hub-search-btn').addEventListener('click', function () { runSearch(); });
  document.getElementById('hub-refresh-btn').addEventListener('click', function () { runSearch(); });
  document.getElementById('timeline-clear-btn').addEventListener('click', function () {
    state.anchor = null;
    state.timeline = null;
    renderTimeline();
  });
  queryInput.addEventListener('keydown', function (ev) {
    if (ev.key === 'Enter') runSearch();
  });
  projectSelect.addEventListener('change', function () { runSearch(); });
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
    renderKpis();
    renderTimeline();
    showBanner((err && err.message) || 'Unable to connect to Antigravity MCP App host', 'err');
  });
})();
</script>
</body>
</html>`;
}
