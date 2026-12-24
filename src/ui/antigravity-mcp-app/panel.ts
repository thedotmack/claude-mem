import { MCP_APP_BRIDGE_SCRIPT } from './bridge.js';
import { SHARED_APP_CSS } from './styles.js';

/**
 * Renders the single-file self-contained HTML for ui://cmem/panel.html (aux_pane).
 * Designed as a focused in-chat co-pilot: active context for this conversation,
 * file warnings, one-click labeled Add to Chat pills, clickable File chips, and fast Teach/Correct.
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
  <header class="topbar panel-topbar">
    <div class="brand">
      <span class="brand-mark" aria-hidden="true">
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M12 2a7 7 0 0 0-7 7c0 2.6 1.4 4.8 3.5 6v2.5A2.5 2.5 0 0 0 11 20h2a2.5 2.5 0 0 0 2.5-2.5V15c2.1-1.2 3.5-3.4 3.5-6a7 7 0 0 0-7-7z"/>
          <path d="M9.5 22h5"/>
        </svg>
      </span>
      <div class="brand-text">
        <span class="brand-title">CMEM Co-Pilot</span>
      </div>
      <span id="health-badge" class="badge"><span class="badge-dot"></span>Connecting…</span>
    </div>
    <div class="toolbar-actions">
      <button id="pin-toggle-btn" class="primary" type="button">+ Teach</button>
      <button id="refresh-btn" class="icon-btn" type="button" title="Refresh active memories" aria-label="Refresh active memories">
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M21 12a9 9 0 1 1-2.64-6.36"/>
          <polyline points="21 3 21 9 15 9"/>
        </svg>
      </button>
      <button id="panel-github-btn" class="gh-repo-btn" type="button" title="Open-source on GitHub (thedotmack/claude-mem)" aria-label="124,000 stars on GitHub — open repository">
        <span>124,000</span>
        <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
          <path d="M12 0.5C5.37 0.5 0 5.87 0 12.5c0 5.3 3.44 9.8 8.21 11.39.6.11.82-.26.82-.58 0-.29-.01-1.05-.02-2.06-3.34.73-4.04-1.61-4.04-1.61-.55-1.39-1.33-1.76-1.33-1.76-1.09-.74.08-.73.08-.73 1.2.08 1.84 1.24 1.84 1.24 1.07 1.83 2.81 1.3 3.49 1 .11-.78.42-1.3.76-1.6-2.67-.3-5.47-1.33-5.47-5.93 0-1.31.47-2.38 1.24-3.22-.12-.3-.54-1.52.12-3.18 0 0 1.01-.32 3.3 1.23a11.5 11.5 0 0 1 6.01 0c2.29-1.55 3.3-1.23 3.3-1.23.66 1.66.24 2.88.12 3.18.77.84 1.24 1.91 1.24 3.22 0 4.61-2.81 5.62-5.48 5.92.43.37.81 1.1.81 2.22 0 1.6-.01 2.9-.01 3.29 0 .32.22.7.83.58C20.57 22.3 24 17.8 24 12.5 24 5.87 18.63 0.5 12 0.5Z"/>
        </svg>
      </button>
    </div>
  </header>

  <main class="content" style="padding:12px;">
    <div id="status-banner" class="banner hidden"></div>

    <section id="save-drawer" class="save-drawer hidden">
      <div class="card-head">
        <div id="save-drawer-title" class="card-title">Teach CMEM for Future Chats</div>
        <button id="save-cancel-btn" class="ghost" type="button">Close</button>
      </div>
      <input id="save-title" type="text" placeholder="Short title (e.g., Preferred test command)" />
      <textarea id="save-text" rows="3" placeholder="Write the decision, preference, or fix to remember…"></textarea>
      <div style="display:flex;justify-content:flex-end;gap:6px;">
        <button id="save-submit-btn" class="primary" type="button">Save Memory</button>
      </div>
    </section>

    <div id="panel-pulse" class="panel-pulse">
      <span id="panel-pulse-text">Loading active memories for this chat…</span>
      <span id="obs-count" class="tab-count">0</span>
    </div>

    <div class="controls-grid">
      <input id="query-input" type="search" placeholder="Filter memories…" aria-label="Search memories" />
      <input id="project-input" type="text" placeholder="Project scope" aria-label="Project filter" />
    </div>

    <section id="file-triggers-section" class="file-warning-section hidden">
      <div class="card-title" style="color:var(--cmem-warn);">Prior History on Active File</div>
      <div id="file-triggers-list" class="feed-list"></div>
    </section>

    <div id="observations-list" class="feed-list">
      <div class="skeleton"></div>
      <div class="skeleton"></div>
    </div>
  </main>
</div>

<script>${MCP_APP_BRIDGE_SCRIPT}</script>
<script>
(function () {
  'use strict';

  var app = window.CMEM_APP;
  var esc = app.escapeHtml;
  var state = {
    loading: true,
    mode: 'worker',
    status: 'connecting',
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
    detailTextById: {},
    confirmForgetId: null
  };

  var healthBadge = document.getElementById('health-badge');
  var statusBanner = document.getElementById('status-banner');
  var pulseText = document.getElementById('panel-pulse-text');
  var projectInput = document.getElementById('project-input');
  var queryInput = document.getElementById('query-input');
  var obsList = document.getElementById('observations-list');
  var obsCount = document.getElementById('obs-count');
  var fileSection = document.getElementById('file-triggers-section');
  var fileList = document.getElementById('file-triggers-list');
  var saveDrawer = document.getElementById('save-drawer');
  var saveDrawerTitle = document.getElementById('save-drawer-title');
  var saveTitle = document.getElementById('save-title');
  var saveText = document.getElementById('save-text');

  function showBanner(message, kind) {
    if (!message) {
      statusBanner.className = 'banner hidden';
      statusBanner.textContent = '';
      return;
    }
    statusBanner.className = 'banner ' + (kind || '');
    statusBanner.textContent = String(message);
  }

  function normalizeItem(raw) {
    if (!raw || typeof raw !== 'object') return null;
    var meta = raw.metadata && typeof raw.metadata === 'object' ? raw.metadata : {};
    var id = raw.id !== undefined ? raw.id : (raw.observation_id !== undefined ? raw.observation_id : raw.memoryId);
    var title = raw.title || meta.title || raw.request || ('Observation #' + (id !== undefined ? id : '?'));
    var subtitle = raw.subtitle || meta.subtitle || '';
    var body = raw.narrative || raw.text || raw.content || '';
    var type = raw.type || raw.kind || meta.type || 'observation';
    var project = raw.project || raw.projectId || meta.project || '';
    var platform = raw.platformSource || raw.platform_source || meta.platformSource || '';
    var epoch = raw.created_at_epoch || raw.createdAtEpoch;
    var createdAt = raw.created_at ? String(raw.created_at) : app.formatEpoch(epoch);
    return {
      id: id,
      title: String(title),
      subtitle: subtitle ? String(subtitle) : '',
      body: String(body),
      type: String(type),
      project: String(project),
      platform: String(platform),
      createdAt: createdAt,
      relativeTime: app.formatRelativeTime(createdAt, epoch)
    };
  }

  function renderHealth() {
    var h = state.health || {};
    var st = h.status || state.status || 'unknown';
    var dot = '<span class="badge-dot"></span>';
    if (st === 'ok' || st === 'healthy') {
      healthBadge.className = 'badge ok';
      healthBadge.innerHTML = dot + esc(state.sync && state.sync.configured ? 'Synced' : 'Live');
    } else if (st === 'unavailable' || st === 'unreachable' || st === 'degraded') {
      healthBadge.className = 'badge err';
      healthBadge.innerHTML = dot + esc(st === 'degraded' ? 'Degraded' : 'Offline');
    } else {
      healthBadge.className = 'badge warn';
      healthBadge.innerHTML = dot + esc(String(st));
    }
  }

  function renderObservations() {
    if (state.loading) {
      obsList.innerHTML = '<div class="skeleton"></div><div class="skeleton"></div>';
      return;
    }
    var items = (state.observations || []).map(normalizeItem).filter(Boolean);
    obsCount.textContent = String(items.length);

    var platforms = {};
    items.forEach(function (it) {
      var p = app.formatPlatform(it.platform);
      if (p) platforms[p] = true;
    });
    var pList = Object.keys(platforms);
    pulseText.textContent = items.length > 0
      ? ('Ready to attach · ' + (pList.length ? pList.join(' + ') : 'Active session'))
      : 'No matching memories for this filter';

    if (items.length === 0) {
      obsList.innerHTML =
        '<div class="empty-state">' +
          '<div class="empty-title">Nothing matched</div>' +
          '<div>Clear your filter or click <strong>+ Teach</strong> to save a note for future chats.</div>' +
        '</div>';
      return;
    }

    obsList.innerHTML = items.map(function (item) {
      var key = String(item.id !== undefined ? item.id : item.title);
      var detail = state.detailsById[key];
      var tClass = app.typeClass(item.type);
      var plat = app.formatPlatform(item.platform);
      var snippet = item.body && item.body !== item.subtitle
        ? (item.body.length > 180 ? item.body.slice(0, 180).trim() + '…' : item.body)
        : '';

      var rightActions = '';
      if (state.canForget && item.id !== undefined) {
        if (state.confirmForgetId === key) {
          rightActions =
            '<button type="button" class="danger" data-action="forget-confirm" data-id="' + esc(key) + '">Delete</button>' +
            '<button type="button" class="ghost" data-action="forget-cancel" data-id="' + esc(key) + '">Cancel</button>';
        } else {
          rightActions = '<button type="button" class="ghost danger" data-action="forget" data-id="' + esc(key) + '">Forget</button>';
        }
      }

      return (
        '<article class="card obs-card ' + tClass + '" data-obs-id="' + esc(key) + '">' +
          '<div class="card-head">' +
            '<div class="card-title">' + esc(item.title) + '</div>' +
            '<span class="pill ' + tClass + '">' + esc(item.type) + '</span>' +
          '</div>' +
          (item.subtitle ? '<div class="card-subtitle">' + esc(item.subtitle) + '</div>' : '') +
          '<div class="card-meta">' +
            (plat ? '<span class="pill platform">' + esc(plat) + '</span>' : '') +
            (item.project ? '<span class="pill">' + esc(item.project) + '</span>' : '') +
            (item.relativeTime ? '<span title="' + esc(item.createdAt) + '">' + esc(item.relativeTime) + '</span>' : '') +
            '<span class="obs-id">#' + esc(key) + '</span>' +
          '</div>' +
          (snippet && !detail ? '<div class="card-body">' + esc(snippet) + '</div>' : '') +
          (detail ? detail : '') +
          '<div class="card-actions">' +
            '<div class="card-actions-left">' +
              '<button type="button" class="primary" style="padding:4px 9px;font-size:11.5px;" data-action="attach" data-id="' + esc(key) + '">+ Add to Chat</button>' +
              '<button type="button" class="ghost" data-action="inspect" data-id="' + esc(key) + '">' + (detail ? 'Hide' : 'Inspect') + '</button>' +
              '<button type="button" class="ghost" data-action="pin" data-id="' + esc(key) + '">Correct</button>' +
            '</div>' +
            '<div class="card-actions-right">' + rightActions + '</div>' +
          '</div>' +
        '</article>'
      );
    }).join('');
  }

  function renderFileTriggers() {
    var matches = (state.fileMatches || []).map(normalizeItem).filter(Boolean);
    if (matches.length === 0) {
      fileSection.classList.add('hidden');
      fileList.innerHTML = '';
      return;
    }
    fileSection.classList.remove('hidden');
    fileList.innerHTML = matches.map(function (m) {
      return (
        '<div class="card">' +
          '<div class="card-title">' + esc(m.title) + '</div>' +
          (m.subtitle || m.body ? '<div class="card-subtitle">' + esc((m.subtitle || m.body).slice(0, 160)) + '</div>' : '') +
        '</div>'
      );
    }).join('');
  }

  function applyStatePayload(payload) {
    if (!payload || typeof payload !== 'object') return;
    state.loading = false;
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
      else if (res && res.isError && res.text) {
        state.loading = false;
        showBanner(res.text, 'err');
        renderObservations();
      }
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
        state.loading = false;
        showBanner(res.text || 'Failed to load panel state', 'err');
        renderObservations();
        return;
      }
      if (res.data) applyStatePayload(res.data);
    }).catch(function (err) {
      state.loading = false;
      showBanner((err && err.message) || 'Unable to reach CMEM MCP server', 'err');
      renderObservations();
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
    var openFileBtn = ev.target && ev.target.closest ? ev.target.closest('button[data-open-file]') : null;
    if (openFileBtn) {
      var fp = openFileBtn.getAttribute('data-open-file');
      client.openFile(fp).then(function () {
        showBanner('Opened ' + fp.split('/').slice(-1)[0] + ' in side pane.', 'ok');
      }).catch(function () {
        app.copyText(fp).then(function () { showBanner('Copied path: ' + fp, 'ok'); });
      });
      return;
    }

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
      var detailText = state.detailTextById[id] || (item ? (item.subtitle || item.body) : '');
      var block = '[CMEM #' + id + '] ' + (item ? item.title : '') + (detailText ? '\\n' + detailText : '');
      var pillLabel = 'CMEM: ' + (item ? item.title : '#' + id);
      var shortTitle = item ? (item.title.length > 48 ? item.title.slice(0, 48).trim() + '…' : item.title) : ('#' + id);
      client.updateModelContext(block, pillLabel, item ? item.subtitle : '').then(function () {
        showBanner('Added "' + shortTitle + '" to your next chat message.', 'ok');
      }).catch(function (err) {
        showBanner(err.message, 'err');
      });
      return;
    }

    if (action === 'pin') {
      var pinItem = findItemById(id);
      saveDrawerTitle.textContent = 'Correct or Update #' + id;
      saveDrawer.classList.remove('hidden');
      saveTitle.value = pinItem ? ('Update: ' + pinItem.title) : '';
      saveText.value = 'Supersedes #' + id + ': ';
      saveText.focus();
      return;
    }

    if (action === 'forget') {
      state.confirmForgetId = String(id);
      renderObservations();
      return;
    }

    if (action === 'forget-cancel') {
      state.confirmForgetId = null;
      renderObservations();
      return;
    }

    if (action === 'forget-confirm') {
      btn.disabled = true;
      client.callServerTool('cmem_ui_forget_observation', { id: id }).then(function (res) {
        state.confirmForgetId = null;
        if (res.isError || (res.data && res.data.deleted === false)) {
          showBanner((res.data && res.data.error) || res.text || 'Could not forget observation', 'err');
          renderObservations();
          return;
        }
        state.observations = (state.observations || []).filter(function (o) {
          return String(o.id !== undefined ? o.id : o.observation_id) !== String(id);
        });
        delete state.detailsById[id];
        renderObservations();
        showBanner('Deleted observation #' + id + '.', 'ok');
      }).catch(function (err) {
        state.confirmForgetId = null;
        showBanner(err.message, 'err');
        renderObservations();
      });
    }
  });

  document.getElementById('refresh-btn').addEventListener('click', refresh);
  document.getElementById('panel-github-btn').addEventListener('click', function () {
    client.openLink('https://github.com/thedotmack/claude-mem');
  });
  document.getElementById('pin-toggle-btn').addEventListener('click', function () {
    saveDrawerTitle.textContent = 'Teach CMEM for Future Chats';
    saveDrawer.classList.toggle('hidden');
    if (!saveDrawer.classList.contains('hidden')) saveTitle.focus();
  });
  document.getElementById('save-cancel-btn').addEventListener('click', function () {
    saveDrawer.classList.add('hidden');
  });
  document.getElementById('save-submit-btn').addEventListener('click', function () {
    var text = saveText.value.trim();
    var title = saveTitle.value.trim();
    if (!text) {
      showBanner('Enter what you want CMEM to remember before saving.', 'warn');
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
      showBanner('Saved — your agents will remember this across future chats.', 'ok');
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
    state.loading = false;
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
