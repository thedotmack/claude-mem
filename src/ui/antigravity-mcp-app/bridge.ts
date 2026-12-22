/**
 * Lightweight MCP App JSON-RPC 2.0 postMessage bridge injected inline into
 * ui://cmem/panel.html and ui://cmem/hub.html.
 *
 * Security & CSP invariants:
 * - Communicates exclusively with the host via window.parent.postMessage.
 * - Zero direct HTTP calls, zero localhost URLs, zero external CDN assets.
 * - Includes strict HTML escaping for all rendered memory payloads.
 */
export const MCP_APP_BRIDGE_SCRIPT = `
(function () {
  'use strict';

  var HTML_ESCAPE_MAP = {
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  };

  function escapeHtml(value) {
    if (value === null || value === undefined) return '';
    return String(value).replace(/[&<>"']/g, function (ch) {
      return HTML_ESCAPE_MAP[ch] || ch;
    });
  }

  function safeParseJson(value) {
    if (typeof value !== 'string') return value;
    var trimmed = value.trim();
    if (!trimmed || (trimmed[0] !== '{' && trimmed[0] !== '[')) return value;
    try {
      return JSON.parse(trimmed);
    } catch (_err) {
      return value;
    }
  }

  function formatEpoch(epoch) {
    if (typeof epoch !== 'number' || !isFinite(epoch)) return '';
    var ms = epoch < 1000000000000 ? epoch * 1000 : epoch;
    try {
      var d = new Date(ms);
      if (!isFinite(d.getTime())) return '';
      return d.toISOString().slice(0, 16).replace('T', ' ');
    } catch (_err) {
      return '';
    }
  }

  function extractResultPayload(result) {
    if (!result || typeof result !== 'object') return { data: null, text: '', isError: false };
    var isError = Boolean(result.isError);
    var text = '';
    if (Array.isArray(result.content)) {
      text = result.content
        .filter(function (c) { return c && c.type === 'text' && typeof c.text === 'string'; })
        .map(function (c) { return c.text; })
        .join('\\n');
    }
    if (result.structuredContent && typeof result.structuredContent === 'object') {
      return { data: result.structuredContent, text: text, isError: isError };
    }
    var parsed = safeParseJson(text);
    if (parsed && typeof parsed === 'object') {
      return { data: parsed, text: text, isError: isError };
    }
    return { data: null, text: text, isError: isError };
  }

  function applyHostContext(hostContext) {
    if (!hostContext || typeof hostContext !== 'object') return;
    var root = document.documentElement;
    if (typeof hostContext.theme === 'string' && (hostContext.theme === 'dark' || hostContext.theme === 'light')) {
      root.setAttribute('data-theme', hostContext.theme);
    }
    var styles = hostContext.styles;
    if (styles && typeof styles === 'object' && styles.variables && typeof styles.variables === 'object') {
      var vars = styles.variables;
      Object.keys(vars).forEach(function (key) {
        var val = vars[key];
        if (typeof val === 'string' && key.indexOf('--') === 0) {
          root.style.setProperty(key, val);
        }
      });
    }
  }

  function createMcpAppClient(options) {
    var nextId = 1;
    var pending = {};
    var initialized = false;
    var hostCapabilities = {};
    var hasParent = typeof window !== 'undefined' && window.parent && window.parent !== window;

    function postRaw(payload) {
      if (!hasParent) return;
      window.parent.postMessage(payload, '*');
    }

    function sendRequest(method, params, timeoutMs) {
      var id = nextId++;
      var limit = typeof timeoutMs === 'number' ? timeoutMs : 15000;
      return new Promise(function (resolve, reject) {
        if (!hasParent) {
          reject(new Error('No MCP App host parent window available'));
          return;
        }
        var timer = setTimeout(function () {
          delete pending[id];
          reject(new Error('MCP App RPC timed out for ' + method));
        }, limit);
        pending[id] = {
          resolve: function (res) { clearTimeout(timer); resolve(res); },
          reject: function (err) { clearTimeout(timer); reject(err); }
        };
        postRaw({
          jsonrpc: '2.0',
          id: id,
          method: method,
          params: params || {}
        });
      });
    }

    function sendNotification(method, params) {
      postRaw({
        jsonrpc: '2.0',
        method: method,
        params: params || {}
      });
    }

    window.addEventListener('message', function (event) {
      var msg = event && event.data;
      if (!msg || typeof msg !== 'object') return;

      if (msg.id !== undefined && msg.id !== null && pending[msg.id]) {
        var entry = pending[msg.id];
        delete pending[msg.id];
        if (msg.error) {
          entry.reject(new Error(msg.error.message || 'MCP App RPC error'));
        } else {
          entry.resolve(msg.result);
        }
        return;
      }

      if (msg.method === 'ping' && msg.id !== undefined) {
        postRaw({ jsonrpc: '2.0', id: msg.id, result: {} });
        return;
      }

      if (msg.method === 'ui/resource-teardown' && msg.id !== undefined) {
        postRaw({ jsonrpc: '2.0', id: msg.id, result: {} });
        return;
      }

      if (msg.method === 'ui/notifications/host-context-changed') {
        applyHostContext(msg.params);
        if (options && typeof options.onHostContextChanged === 'function') {
          options.onHostContextChanged(msg.params);
        }
        return;
      }

      if (msg.method === 'ui/notifications/tool-input') {
        if (options && typeof options.onToolInput === 'function') {
          options.onToolInput(msg.params);
        }
        return;
      }

      if (msg.method === 'ui/notifications/tool-result') {
        if (options && typeof options.onToolResult === 'function') {
          options.onToolResult(extractResultPayload(msg.params));
        }
      }
    });

    function initialize() {
      if (!hasParent) {
        return Promise.resolve({ standalone: true });
      }
      return sendRequest('ui/initialize', {
        appInfo: {
          name: (options && options.name) || 'cmem-mcp-app',
          version: (options && options.version) || '1.0.0'
        },
        appCapabilities: {},
        protocolVersion: '2026-01-26'
      }, 10000).then(function (result) {
        initialized = true;
        if (result && result.hostCapabilities && typeof result.hostCapabilities === 'object') {
          hostCapabilities = result.hostCapabilities;
        }
        if (result && result.hostContext) {
          applyHostContext(result.hostContext);
        }
        sendNotification('ui/notifications/initialized', {});
        return result;
      });
    }

    function callServerTool(name, args) {
      return sendRequest('tools/call', {
        name: name,
        arguments: args || {}
      }, 20000).then(extractResultPayload);
    }

    function updateModelContext(text) {
      return sendRequest('ui/update-model-context', {
        content: [{ type: 'text', text: String(text || '') }]
      }, 10000);
    }

    function toggleAuxPane(open) {
      var params = typeof open === 'boolean' ? { open: open } : {};
      return sendRequest('com.google.antigravity/toggle-aux-pane', params, 5000);
    }

    return {
      isInitialized: function () { return initialized; },
      hasHost: function () { return hasParent; },
      getHostCapabilities: function () { return hostCapabilities; },
      initialize: initialize,
      callServerTool: callServerTool,
      updateModelContext: updateModelContext,
      toggleAuxPane: toggleAuxPane
    };
  }

  function parseJsonArrayField(val) {
    if (Array.isArray(val)) return val.map(function (x) { return String(x); }).filter(Boolean);
    if (typeof val === 'string' && val.trim().indexOf('[') === 0) {
      var parsed = safeParseJson(val);
      if (Array.isArray(parsed)) return parsed.map(function (x) { return String(x); }).filter(Boolean);
    }
    return [];
  }

  function renderObservationDetailHtml(res) {
    var raw = (res && res.data) || safeParseJson(res && res.text ? res.text : '');
    var rec = Array.isArray(raw) ? raw[0] : (raw && Array.isArray(raw.observations) ? raw.observations[0] : raw);
    if (!rec || typeof rec !== 'object' || (!rec.narrative && !rec.facts && !rec.text && !rec.files_read && !rec.files_modified)) {
      var fallback = (res && res.text) || (raw ? JSON.stringify(raw, null, 2) : 'No additional details.');
      return '<div class="detail-box">' + escapeHtml(fallback) + '</div>';
    }
    var parts = [];
    var narrative = rec.narrative || rec.text || rec.content || '';
    if (narrative) {
      parts.push('<div style="margin-bottom:8px;">' + escapeHtml(narrative) + '</div>');
    }
    var facts = parseJsonArrayField(rec.facts);
    if (facts.length > 0) {
      parts.push(
        '<div style="font-size:11px;font-weight:600;color:var(--cmem-muted);text-transform:uppercase;letter-spacing:0.04em;margin:6px 0 4px;">Key Facts</div>' +
        '<ul style="margin:0 0 8px 16px;padding:0;display:flex;flex-direction:column;gap:3px;">' +
          facts.map(function (f) { return '<li>' + escapeHtml(f) + '</li>'; }).join('') +
        '</ul>'
      );
    }
    var filesRead = parseJsonArrayField(rec.files_read);
    var filesMod = parseJsonArrayField(rec.files_modified);
    if (filesMod.length > 0 || filesRead.length > 0) {
      var chips = filesMod.map(function (f) {
        return '<span class="pill type-change mono" title="Modified: ' + escapeHtml(f) + '">✎ ' + escapeHtml(f.split('/').slice(-2).join('/')) + '</span>';
      }).concat(filesRead.slice(0, 8).map(function (f) {
        return '<span class="pill mono" title="Read: ' + escapeHtml(f) + '">' + escapeHtml(f.split('/').slice(-2).join('/')) + '</span>';
      }));
      parts.push('<div class="chip-bar" style="margin-top:4px;"><span class="chip-group-label">Files</span>' + chips.join('') + '</div>');
    }
    return '<div class="detail-box">' + parts.join('') + '</div>';
  }

  function parseMarkdownTimeline(text, anchorId) {
    if (typeof text !== 'string' || !text.trim()) return [];
    var lines = text.split('\\n');
    var items = [];
    var currentDate = '';
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i].trim();
      if (!line) continue;
      if (line.indexOf('### ') === 0) {
        currentDate = line.slice(4).trim();
        continue;
      }
      if (line.indexOf('| #') === 0) {
        var cols = line.split('|').map(function (c) { return c.trim(); }).filter(Boolean);
        if (cols.length >= 4) {
          var idStr = cols[0].replace(/^#/, '');
          var timeStr = cols[1] === '"' ? '' : cols[1];
          var rawTitle = cols[3];
          var isAnchor = rawTitle.indexOf('ANCHOR') >= 0 || (anchorId !== undefined && String(idStr) === String(anchorId));
          var cleanTitle = rawTitle.replace(/\\s*<-\\s*\\*\\*ANCHOR\\*\\*\\s*/g, '').trim();
          items.push({ id: idStr, time: timeStr || currentDate, badge: cols[2] || 'note', title: cleanTitle, isAnchor: isAnchor });
        }
        continue;
      }
      if (line.indexOf('**💬') === 0 || line.indexOf('**🎯') === 0) {
        var cleanHead = line.replace(/\\*\\*/g, '').trim();
        var quote = (i + 1 < lines.length && lines[i + 1].trim().indexOf('> ') === 0) ? lines[++i].trim().slice(2).trim() : '';
        items.push({ id: '', time: currentDate, badge: line.indexOf('💬') >= 0 ? 'prompt' : 'session', title: quote || cleanHead, subtitle: quote ? cleanHead : '', isAnchor: false });
      }
    }
    return items;
  }

  window.CMEM_APP = {
    escapeHtml: escapeHtml,
    safeParseJson: safeParseJson,
    formatEpoch: formatEpoch,
    extractResultPayload: extractResultPayload,
    renderObservationDetailHtml: renderObservationDetailHtml,
    parseMarkdownTimeline: parseMarkdownTimeline,
    createMcpAppClient: createMcpAppClient
  };
})();
`;
