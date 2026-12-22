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
    <div class="brand">
      <span class="brand-title">CMEM Memory Hub</span>
      <span id="hub-health-badge" class="badge">Connecting…</span>
    </div>
    <div class="toolbar-actions">
      <button id="hub-refresh-btn" type="button">Refresh</button>
    </div>
  </header>

  <nav class="tabs" role="tablist">
    <button class="tab-btn active" type="button" data-tab="timeline">Timeline &amp; Search</button>
    <button class="tab-btn" type="button" data-tab="workstate">Work State</button>
    <button class="tab-btn" type="button" data-tab="teambrain">TeamBrain</button>
    <button class="tab-btn" type="button" data-tab="health">Worker &amp; Cloud Sync</button>
  </nav>

  <main class="content">
    <div id="hub-banner" class="banner hidden"></div>

    <section id="tab-timeline">
      <div class="controls-row" style="margin-bottom:8px;">
        <input id="hub-query" type="search" placeholder="Search cross-harness memory (decisions, fixes, files)…" aria-label="Search query" />
        <select id="hub-platform" aria-label="Platform source">
          <option value="all">All platforms</option>
          <option value="antigravity-cli">antigravity-cli</option>
          <option value="claude">claude</option>
          <option value="codex">codex</option>
          <option value="cursor">cursor</option>
        </select>
        <select id="hub-project" aria-label="Project">
          <option value="">All projects</option>
        </select>
        <button id="hub-search-btn" class="primary" type="button">Search</button>
      </div>

      <div id="timeline-anchor-bar" class="banner hidden" style="margin-bottom:8px;display:flex;justify-content:space-between;align-items:center;">
        <span id="timeline-anchor-label"></span>
        <button id="timeline-clear-btn" type="button">Back to Results</button>
      </div>

      <div id="timeline-context-box" class="card hidden" style="margin-bottom:8px;">
        <div class="card-title">Chronological Timeline Context</div>
        <div id="timeline-context-body" class="card-body mono"></div>
      </div>

      <div id="hub-results" style="display:flex;flex-direction:column;gap:8px;"></div>
    </section>

    <section id="tab-workstate" class="hidden">
      <div class="card">
        <div class="card-title">Project Work State &amp; My Work</div>
        <div id="workstate-body" class="card-body">Loading work state…</div>
      </div>
    </section>

    <section id="tab-teambrain" class="hidden">
      <div class="card">
        <div class="card-title">TeamBrain Shared Memory</div>
        <div id="teambrain-body" class="card-body">Loading TeamBrain status…</div>
      </div>
      <div id="teambrain-list" style="display:flex;flex-direction:column;gap:8px;margin-top:8px;"></div>
    </section>

    <section id="tab-health" class="hidden">
      <div id="health-stats-grid" class="stat-grid"></div>
      <div class="card" style="margin-top:10px;">
        <div class="card-title">Worker &amp; Cloud Sync Diagnostics</div>
        <div id="health-details" class="card-body mono"></div>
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
    mode: 'worker',
    status: 'connecting',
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
    detailsById: {}
  };

  var badge = document.getElementById('hub-health-badge');
  var banner = document.getElementById('hub-banner');
  var queryInput = document.getElementById('hub-query');
  var platformSelect = document.getElementById('hub-platform');
  var projectSelect = document.getElementById('hub-project');
  var resultsEl = document.getElementById('hub-results');
  var anchorBar = document.getElementById('timeline-anchor-bar');
  var anchorLabel = document.getElementById('timeline-anchor-label');
  var timelineBox = document.getElementById('timeline-context-box');
  var timelineBody = document.getElementById('timeline-context-body');
  var workstateBody = document.getElementById('workstate-body');
  var teambrainBody = document.getElementById('teambrain-body');
  var teambrainList = document.getElementById('teambrain-list');
  var healthGrid = document.getElementById('health-stats-grid');
  var healthDetails = document.getElementById('health-details');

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
    var body = raw.narrative || raw.text || raw.content || raw.learned || raw.completed || raw.prompt_text || '';
    return {
      kind: kind || 'observation',
      id: id,
      title: String(title),
      body: String(body),
      type: String(raw.type || raw.kind || kind || 'observation'),
      project: String(raw.project || raw.projectId || ''),
      platform: String(raw.platformSource || raw.platform_source || ''),
      createdAt: raw.created_at ? String(raw.created_at) : app.formatEpoch(raw.created_at_epoch || raw.createdAtEpoch)
    };
  }

  function renderBadge() {
    var h = state.health || {};
    var st = h.status || state.status || 'unknown';
    if (st === 'ok' || st === 'healthy') {
      badge.className = 'badge ok';
      badge.textContent = state.mode === 'server' ? 'Server OK' : (state.mode === 'cloud' ? 'Cloud OK' : 'Worker OK');
    } else if (st === 'unavailable' || st === 'unreachable' || st === 'degraded') {
      badge.className = 'badge err';
      badge.textContent = st === 'degraded' ? 'Degraded' : 'Offline';
    } else {
      badge.className = 'badge warn';
      badge.textContent = String(st);
    }
  }

  function renderProjects() {
    var current = projectSelect.value;
    var options = ['<option value="">All projects</option>'];
    var list = (state.projects || []).slice(0, 300);
    list.forEach(function (p) {
      var name = typeof p === 'string' ? p : (p && p.name ? p.name : '');
      if (!name) return;
      options.push('<option value="' + esc(name) + '">' + esc(name) + '</option>');
    });
    projectSelect.innerHTML = options.join('');
    if (current) projectSelect.value = current;
  }

  function renderTimeline() {
    if (state.anchor && state.timeline) {
      anchorBar.classList.remove('hidden');
      anchorLabel.textContent = 'Timeline centered on #' + String(state.anchor);
      timelineBox.classList.remove('hidden');
      timelineBody.textContent = typeof state.timeline === 'string'
        ? state.timeline
        : JSON.stringify(state.timeline, null, 2);
    } else {
      anchorBar.classList.add('hidden');
      timelineBox.classList.add('hidden');
    }

    var rows = []
      .concat((state.observations || []).map(function (r) { return normalizeRow(r, 'observation'); }))
      .concat((state.sessions || []).map(function (r) { return normalizeRow(r, 'session'); }))
      .concat((state.prompts || []).map(function (r) { return normalizeRow(r, 'prompt'); }))
      .filter(Boolean);

    if (rows.length === 0) {
      resultsEl.innerHTML = '<div class="empty-state">No matching memories found.</div>';
      return;
    }

    resultsEl.innerHTML = rows.map(function (row) {
      var key = row.kind + ':' + String(row.id);
      var detail = state.detailsById[key];
      var snippet = row.body.length > 320 ? row.body.slice(0, 320) + '…' : row.body;
      var actions = [];
      if (row.kind === 'observation' && row.id !== undefined) {
        actions.push('<button type="button" data-action="inspect" data-id="' + esc(row.id) + '" data-kind="' + esc(row.kind) + '">' + (detail ? 'Hide' : 'Inspect') + '</button>');
        actions.push('<button type="button" data-action="timeline" data-id="' + esc(row.id) + '">Timeline Context</button>');
        if (client.getHostCapabilities().updateModelContext) {
          actions.push('<button type="button" data-action="attach" data-id="' + esc(row.id) + '" data-kind="' + esc(row.kind) + '">Attach</button>');
        }
        if (state.canForget) {
          actions.push('<button type="button" class="danger" data-action="forget" data-id="' + esc(row.id) + '">Forget</button>');
        }
      }
      return (
        '<article class="card">' +
          '<div class="card-head">' +
            '<div class="card-title">#' + esc(row.id) + ' · ' + esc(row.title) + '</div>' +
            '<span class="pill">' + esc(row.type) + '</span>' +
          '</div>' +
          '<div class="card-meta">' +
            (row.project ? '<span>' + esc(row.project) + '</span>' : '') +
            (row.platform ? '<span class="pill">' + esc(row.platform) + '</span>' : '') +
            (row.createdAt ? '<span>' + esc(row.createdAt) + '</span>' : '') +
          '</div>' +
          (snippet ? '<div class="card-body">' + esc(snippet) + '</div>' : '') +
          (detail ? '<div class="detail-box">' + esc(detail) + '</div>' : '') +
          (actions.length ? '<div class="card-actions">' + actions.join('') + '</div>' : '') +
        '</article>'
      );
    }).join('');
  }

  function renderWorkState() {
    var ws = state.workState;
    if (!ws) {
      workstateBody.textContent = 'Work state is disabled or unavailable in the current runtime.';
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
      teambrainBody.textContent = (tb && tb.message) || 'TeamBrain is not configured on this install. Join a team via npx claude-mem teambrain join <invite-link>.';
      teambrainList.innerHTML = '';
      return;
    }
    teambrainBody.textContent = 'TeamBrain connected' + (tb.selectedTeamId ? ' (Team ' + tb.selectedTeamId + ')' : '') + '.';
    var items = Array.isArray(tb.memories) ? tb.memories : [];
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
    var sync = state.sync || {};
    var boxes = [
      { label: 'Runtime Mode', value: state.mode || 'worker' },
      { label: 'Observations', value: db.observations !== undefined ? db.observations : state.observations.length },
      { label: 'Sessions', value: db.sessions !== undefined ? db.sessions : '—' },
      { label: 'Active Sessions', value: wk.activeSessions !== undefined ? wk.activeSessions : '—' },
      { label: 'Cloud Sync', value: sync.configured ? (sync.state || 'configured') : 'off' },
      { label: 'Worker Version', value: (state.health && state.health.version) || wk.version || '—' }
    ];
    healthGrid.innerHTML = boxes.map(function (b) {
      return '<div class="stat-box"><div class="stat-label">' + esc(b.label) + '</div><div class="stat-value">' + esc(b.value) + '</div></div>';
    }).join('');
    healthDetails.textContent = JSON.stringify({
      health: state.health,
      stats: state.stats,
      sync: state.sync
    }, null, 2);
  }

  function applyHubPayload(payload) {
    if (!payload || typeof payload !== 'object') return;
    if (payload.mode) state.mode = payload.mode;
    if (payload.status) state.status = payload.status;
    if (Array.isArray(payload.observations)) state.observations = payload.observations;
    else if (Array.isArray(payload.items)) state.observations = payload.items;
    if (Array.isArray(payload.sessions)) state.sessions = payload.sessions;
    if (Array.isArray(payload.prompts)) state.prompts = payload.prompts;
    if (Array.isArray(payload.projects)) state.projects = payload.projects;
    if (payload.timeline !== undefined) state.timeline = payload.timeline;
    if (payload.anchor !== undefined) state.anchor = payload.anchor;
    if (payload.workState !== undefined) state.workState = payload.workState;
    if (payload.teamBrain !== undefined) state.teamBrain = payload.teamBrain;
    if (payload.health) state.health = payload.health;
    if (payload.stats) state.stats = payload.stats;
    if (payload.sync) state.sync = payload.sync;
    if (typeof payload.canForget === 'boolean') state.canForget = payload.canForget;
    if (payload.reason && payload.status === 'unavailable') showBanner(payload.reason, 'warn');

    renderBadge();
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
      else if (res && res.isError && res.text) showBanner(res.text, 'err');
    }
  });

  function runSearch(extra) {
    var args = {
      limit: 30,
      tab: state.tab
    };
    var q = queryInput.value.trim();
    var pf = platformSelect.value;
    var pr = projectSelect.value;
    if (q) args.query = q;
    if (pf && pf !== 'all') args.platformSource = pf;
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
        showBanner(res.text || 'Search failed', 'err');
        return;
      }
      if (res.data) applyHubPayload(res.data);
    }).catch(function (err) {
      showBanner(err.message || 'Unable to reach CMEM MCP server', 'err');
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

  resultsEl.addEventListener('click', function (ev) {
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
        state.detailsById[key] = res.text || JSON.stringify(res.data || {}, null, 2);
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
      var text = state.detailsById[key] || ('[CMEM #' + id + ']');
      client.updateModelContext(text).then(function () {
        showBanner('Attached record #' + id + ' to prompt context.', 'ok');
      }).catch(function (err) {
        showBanner(err.message, 'err');
      });
      return;
    }

    if (action === 'forget') {
      btn.disabled = true;
      client.callServerTool('cmem_ui_forget_observation', { id: id }).then(function (res) {
        if (res.isError || (res.data && res.data.deleted === false)) {
          showBanner((res.data && res.data.error) || res.text || 'Could not forget observation', 'err');
          btn.disabled = false;
          return;
        }
        state.observations = (state.observations || []).filter(function (o) {
          return String(o.id !== undefined ? o.id : o.observation_id) !== String(id);
        });
        delete state.detailsById[key];
        renderTimeline();
        showBanner('Deleted observation #' + id + '.', 'ok');
      }).catch(function (err) {
        showBanner(err.message, 'err');
        btn.disabled = false;
      });
    }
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
  platformSelect.addEventListener('change', function () { runSearch(); });
  projectSelect.addEventListener('change', function () { runSearch(); });

  client.initialize().then(function () {
    if (!client.hasHost()) return;
    setTimeout(function () {
      if (!receivedToolResult) runSearch();
    }, 350);
  }).catch(function (err) {
    state.status = 'unavailable';
    renderBadge();
    renderTimeline();
    showBanner((err && err.message) || 'Unable to connect to Antigravity MCP App host', 'err');
  });
})();
</script>
</body>
</html>`;
}
