import { MCP_APP_BRIDGE_SCRIPT } from './bridge.js';
import { SHARED_APP_CSS } from './styles.js';

/**
 * Renders the single-file self-contained HTML for ui://cmem/panel.html (aux_pane).
 */
export function renderPanelHtml(): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>CMEM Memory Panel</title>
<style>${SHARED_APP_CSS}</style>
</head>
<body>
<div class="app-shell">
  <header class="topbar">
    <div class="brand">
      <span class="brand-title">CMEM Panel</span>
      <span id="health-badge" class="badge">Connecting…</span>
    </div>
    <div class="toolbar-actions">
      <button id="pin-toggle-btn" type="button" title="Save durable memory">+ Save</button>
      <button id="refresh-btn" type="button" title="Refresh observations">Refresh</button>
      <button id="pane-toggle-btn" type="button" title="Toggle auxiliary pane">Pane</button>
    </div>
  </header>

  <main class="content">
    <section class="controls-grid">
      <input id="project-input" type="text" placeholder="Project filter…" aria-label="Project filter" />
      <input id="query-input" type="search" placeholder="Filter observations…" aria-label="Query filter" />
    </section>

    <section id="save-drawer" class="card hidden">
      <div class="card-title">Save Durable Memory</div>
      <input id="save-title" type="text" placeholder="Concise title (optional)" />
      <textarea id="save-text" rows="3" placeholder="Preference, architectural decision, or verified fix (no secrets)…"></textarea>
      <div class="card-actions">
        <button id="save-submit-btn" class="primary" type="button">Save Memory</button>
        <button id="save-cancel-btn" type="button">Cancel</button>
      </div>
    </section>

    <div id="status-banner" class="banner hidden"></div>

    <section id="file-triggers-section" class="hidden">
      <div class="card-meta" style="margin-bottom:4px;"><strong>File-Context Triggers</strong></div>
      <div id="file-triggers-list" style="display:flex;flex-direction:column;gap:6px;"></div>
    </section>

    <section>
      <div class="card-meta" style="margin-bottom:6px;justify-content:space-between;">
        <span><strong>Session &amp; Project Observations</strong></span>
        <span id="obs-count" class="mono">0</span>
      </div>
      <div id="observations-list" style="display:flex;flex-direction:column;gap:8px;"></div>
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
    mode: 'worker',
    project: '',
    query: '',
    filePath: '',
    observations: [],
    fileMatches: [],
    health: null,
    stats: null,
    sync: null,
    canForget: true,
    detailsById: {},
    detailTextById: {}
  };

  var healthBadge = document.getElementById('health-badge');
  var projectInput = document.getElementById('project-input');
  var queryInput = document.getElementById('query-input');
  var statusBanner = document.getElementById('status-banner');
  var obsList = document.getElementById('observations-list');
  var obsCount = document.getElementById('obs-count');
  var fileSection = document.getElementById('file-triggers-section');
  var fileList = document.getElementById('file-triggers-list');
  var saveDrawer = document.getElementById('save-drawer');
  var saveTitle = document.getElementById('save-title');
  var saveText = document.getElementById('save-text');

  function showBanner(msg, kind) {
    if (!msg) {
      statusBanner.className = 'banner hidden';
      statusBanner.textContent = '';
      return;
    }
    statusBanner.className = 'banner ' + (kind || '');
    statusBanner.textContent = String(msg);
  }

  function normalizeItem(raw) {
    if (!raw || typeof raw !== 'object') return null;
    var meta = raw.metadata && typeof raw.metadata === 'object' ? raw.metadata : {};
    var id = raw.id !== undefined ? raw.id : raw.observation_id;
    var title = raw.title || meta.title || raw.request || ('Observation #' + (id !== undefined ? id : '?'));
    var body = raw.narrative || raw.text || raw.content || raw.subtitle || '';
    return {
      id: id,
      title: String(title),
      body: String(body),
      type: String(raw.type || raw.kind || 'observation'),
      project: String(raw.project || raw.projectId || ''),
      platform: String(raw.platformSource || raw.platform_source || ''),
      createdAt: raw.created_at ? String(raw.created_at) : app.formatEpoch(raw.created_at_epoch || raw.createdAtEpoch),
      files: raw.files_modified || raw.files_read || null
    };
  }

  function renderHealth() {
    var h = state.health || {};
    var status = h.status || state.status || 'unknown';
    if (status === 'ok' || status === 'healthy') {
      var label = state.mode === 'server' ? 'Server OK' : (state.mode === 'cloud' ? 'Cloud OK' : 'Worker OK');
      healthBadge.className = 'badge ok';
      healthBadge.textContent = label;
    } else if (status === 'unavailable' || status === 'unreachable' || status === 'degraded') {
      healthBadge.className = 'badge err';
      healthBadge.textContent = status === 'degraded' ? 'Degraded' : 'Offline';
    } else {
      healthBadge.className = 'badge warn';
      healthBadge.textContent = String(status);
    }
  }

  function renderObservations() {
    var items = (state.observations || []).map(normalizeItem).filter(Boolean);
    obsCount.textContent = String(items.length);
    if (items.length === 0) {
      obsList.innerHTML = '<div class="empty-state">No observations found for this scope yet.</div>';
      return;
    }
    obsList.innerHTML = items.map(function (item) {
      var key = String(item.id);
      var detail = state.detailsById[key];
      var snippet = item.body.length > 260 ? item.body.slice(0, 260) + '…' : item.body;
      var forgetBtn = state.canForget && item.id !== undefined
        ? '<button type="button" class="ghost danger" data-action="forget" data-id="' + esc(key) + '">Forget</button>'
        : '';
      return (
        '<article class="card obs-card" data-obs-id="' + esc(key) + '">' +
          '<div class="card-head">' +
            '<div class="card-title">' + esc(item.title) + '</div>' +
            '<span class="pill">' + esc(item.type) + '</span>' +
          '</div>' +
          '<div class="card-meta">' +
            (item.project ? '<span class="pill">' + esc(item.project) + '</span>' : '') +
            (item.platform ? '<span class="pill platform">' + esc(item.platform) + '</span>' : '') +
            (item.createdAt ? '<span>' + esc(item.createdAt) + '</span>' : '') +
            '<span class="obs-id">#' + esc(key) + '</span>' +
          '</div>' +
          (snippet && !detail ? '<div class="card-body">' + esc(snippet) + '</div>' : '') +
          (detail ? detail : '') +
          '<div class="card-actions">' +
            '<div class="card-actions-left">' +
              '<button type="button" class="ghost" data-action="inspect" data-id="' + esc(key) + '">' + (detail ? 'Hide Details' : 'Inspect') + '</button>' +
              '<button type="button" class="ghost" data-action="attach" data-id="' + esc(key) + '">Attach</button>' +
              '<button type="button" class="ghost" data-action="pin" data-id="' + esc(key) + '">Pin</button>' +
            '</div>' +
            '<div class="card-actions-right">' + forgetBtn + '</div>' +
          '</div>' +
        '</article>'
      );
    }).join('');
  }

  function renderFileTriggers() {
    var matches = (state.fileMatches || []).map(normalizeItem).filter(Boolean);
    if (matches.length === 0) {
      fileSection.className = 'hidden';
      fileList.innerHTML = '';
      return;
    }
    fileSection.className = '';
    fileList.innerHTML = matches.map(function (m) {
      return (
        '<div class="card">' +
          '<div class="card-title">#' + esc(m.id) + ' · ' + esc(m.title) + '</div>' +
          (m.body ? '<div class="card-body">' + esc(m.body.slice(0, 180)) + '</div>' : '') +
        '</div>'
      );
    }).join('');
  }

  function applyStatePayload(payload) {
    if (!payload || typeof payload !== 'object') return;
    if (payload.mode) state.mode = payload.mode;
    if (payload.status) state.status = payload.status;
    if (typeof payload.project === 'string' && !projectInput.value) {
      state.project = payload.project;
      projectInput.value = payload.project;
    }
    if (Array.isArray(payload.observations)) state.observations = payload.observations;
    else if (Array.isArray(payload.items)) state.observations = payload.items;
    if (Array.isArray(payload.fileMatches)) state.fileMatches = payload.fileMatches;
    if (payload.health) state.health = payload.health;
    if (payload.stats) state.stats = payload.stats;
    if (payload.sync) state.sync = payload.sync;
    if (typeof payload.canForget === 'boolean') state.canForget = payload.canForget;
    if (payload.reason && payload.status === 'unavailable') {
      showBanner(payload.reason, 'warn');
    }
    renderHealth();
    renderFileTriggers();
    renderObservations();
  }

  var receivedToolResult = false;
  var client = app.createMcpAppClient({
    name: 'cmem-memory-panel',
    version: '1.0.0',
    onToolResult: function (res) {
      receivedToolResult = true;
      if (res && res.data) applyStatePayload(res.data);
      else if (res && res.isError && res.text) showBanner(res.text, 'err');
    }
  });

  function refresh() {
    var args = { limit: 20 };
    var p = projectInput.value.trim();
    var q = queryInput.value.trim();
    if (p) args.project = p;
    if (q) args.query = q;
    if (state.filePath) args.filePath = state.filePath;
    showBanner('', '');
    return client.callServerTool('cmem_ui_panel_state', args).then(function (res) {
      if (res.isError) {
        showBanner(res.text || 'Failed to load panel state', 'err');
        return;
      }
      if (res.data) applyStatePayload(res.data);
    }).catch(function (err) {
      showBanner(err.message || 'Unable to reach CMEM MCP server', 'err');
    });
  }

  function findItemById(id) {
    var list = (state.observations || []).map(normalizeItem).filter(Boolean);
    for (var i = 0; i < list.length; i++) {
      if (String(list[i].id) === String(id)) return list[i];
    }
    return null;
  }

  obsList.addEventListener('click', function (ev) {
    var btn = ev.target && ev.target.closest ? ev.target.closest('button[data-action]') : null;
    if (!btn) return;
    var action = btn.getAttribute('data-action');
    var id = btn.getAttribute('data-id');
    if (!action || !id) return;

    if (action === 'inspect') {
      if (state.detailsById[id]) {
        delete state.detailsById[id];
        renderObservations();
        return;
      }
      var numId = /^[1-9]\\d*$/.test(id) ? Number(id) : id;
      var obsArgs = { ids: [numId] };
      if (projectInput.value.trim()) {
        if (state.mode === 'server') obsArgs.projectId = projectInput.value.trim();
        else obsArgs.project = projectInput.value.trim();
      }
      client.callServerTool('get_observations', obsArgs).then(function (res) {
        state.detailsById[id] = app.renderObservationDetailHtml(res);
        state.detailTextById[id] = res.text || JSON.stringify(res.data || {}, null, 2);
        renderObservations();
      }).catch(function (err) {
        showBanner(err.message, 'err');
      });
      return;
    }

    if (action === 'attach') {
      var item = findItemById(id);
      var detailText = state.detailTextById[id] || (item ? item.body : '');
      var block = '[CMEM #' + id + '] ' + (item ? item.title : '') + (detailText ? '\\n' + detailText : '');
      client.updateModelContext(block).then(function () {
        showBanner('Attached observation #' + id + ' to prompt context.', 'ok');
      }).catch(function (err) {
        showBanner(err.message, 'err');
      });
      return;
    }

    if (action === 'pin') {
      var pinItem = findItemById(id);
      saveDrawer.classList.remove('hidden');
      saveTitle.value = pinItem ? pinItem.title : '';
      saveText.value = pinItem ? (state.detailsById[id] || pinItem.body) : '';
      saveText.focus();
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
        delete state.detailsById[id];
        renderObservations();
        showBanner('Deleted observation #' + id + '.', 'ok');
      }).catch(function (err) {
        showBanner(err.message, 'err');
        btn.disabled = false;
      });
    }
  });

  document.getElementById('refresh-btn').addEventListener('click', refresh);
  document.getElementById('pane-toggle-btn').addEventListener('click', function () {
    client.toggleAuxPane().catch(function () {});
  });
  document.getElementById('pin-toggle-btn').addEventListener('click', function () {
    saveDrawer.classList.toggle('hidden');
  });
  document.getElementById('save-cancel-btn').addEventListener('click', function () {
    saveDrawer.classList.add('hidden');
  });
  document.getElementById('save-submit-btn').addEventListener('click', function () {
    var text = saveText.value.trim();
    var title = saveTitle.value.trim();
    if (!text) {
      showBanner('Enter memory text before saving.', 'warn');
      return;
    }
    var p = projectInput.value.trim();
    var saveCall = state.mode === 'server'
      ? client.callServerTool('observation_add', { content: text, metadata: title ? { title: title } : undefined })
      : client.callServerTool('save_memory', { text: text, title: title || undefined, project: p || undefined });
    saveCall.then(function (res) {
      if (res.isError) {
        showBanner(res.text || 'Save failed', 'err');
        return;
      }
      saveTitle.value = '';
      saveText.value = '';
      saveDrawer.classList.add('hidden');
      showBanner('Saved durable memory.', 'ok');
      refresh();
    }).catch(function (err) {
      showBanner(err.message, 'err');
    });
  });

  var filterTimer = null;
  function scheduleRefresh() {
    if (filterTimer) clearTimeout(filterTimer);
    filterTimer = setTimeout(refresh, 250);
  }
  projectInput.addEventListener('input', scheduleRefresh);
  queryInput.addEventListener('input', scheduleRefresh);

  client.initialize().then(function () {
    if (!client.hasHost()) return;
    setTimeout(function () {
      if (!receivedToolResult) refresh();
    }, 350);
  }).catch(function (err) {
    state.status = 'unavailable';
    renderHealth();
    renderObservations();
    showBanner((err && err.message) || 'Unable to connect to Antigravity MCP App host', 'err');
  });
})();
</script>
</body>
</html>`;
}
