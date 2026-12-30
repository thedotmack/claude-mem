/*!
 * Claude-Mem connect card. One line draws it wherever HTML can be drawn, a chat included:
 *   <script src="https://unpkg.com/claude-mem/connect.js"></script>
 * Put <claude-mem-connect></claude-mem-connect> where it should sit, or leave that out and it draws in place.
 * Optional attributes: app="cursor" opens that app first, connected="claude,chatgpt" marks apps already done.
 * It loads nothing else, sends nothing anywhere, and holds no codes or keys.
 */
(function () {
  'use strict';
  var TAG = 'claude-mem-connect';
  var MCP = 'https://cmem.ai/api/mcp';
  var DIRECTORY = MCP + '/directory';
  var LOGO = 'data:image/webp;base64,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';

  // link: opens the app. paste: the address it asks for. ide: the installer's name for an app set up on a computer.
  var APPS = [
    { id: 'claude', name: 'Claude', also: 'claude.ai desktop anthropic cowork', link: 'https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=Claude-Mem&connectorUrl=' + encodeURIComponent(DIRECTORY), note: 'Opens with everything filled in. Confirm, then sign in.' },
    { id: 'chatgpt', name: 'ChatGPT', also: 'openai', link: 'https://chatgpt.com/plugins', paste: DIRECTORY, note: 'Choose Add, then Add custom MCP server. Paste this and sign in.' },
    { id: 'gemini', name: 'Gemini', also: 'google', link: 'https://gemini.google.com/apps', paste: MCP, note: 'Paste this under Custom apps, then sign in.' },
    { id: 'cursor', name: 'Cursor', link: 'https://cursor.com/install-mcp?name=Claude-Mem&config=' + btoa(JSON.stringify({ url: MCP })), note: 'Opens with everything filled in. Choose Install, then sign in.' },
    { id: 'claude-code', name: 'Claude Code', also: 'anthropic terminal', ide: 'claude-code' },
    { id: 'codex', name: 'Codex', also: 'openai chatgpt', ide: 'codex-cli' },
    { id: 'vscode', name: 'VS Code', also: 'vscode github copilot microsoft', link: 'https://vscode.dev/redirect?url=' + encodeURIComponent('vscode:mcp/install?' + encodeURIComponent(JSON.stringify({ name: 'Claude-Mem', type: 'http', url: MCP }))), note: 'Opens with everything filled in. Choose Install, then sign in.' },
    { id: 'grok', name: 'Grok', also: 'xai', link: 'https://grok.com/connectors', paste: MCP, note: 'Choose New Connector, then Custom. Paste this and sign in.' },
    { id: 'perplexity', name: 'Perplexity', link: 'https://www.perplexity.ai/plugins', paste: DIRECTORY, note: 'Choose Add custom, then Remote. Paste this and pick OAuth.' },
    { id: 'windsurf', name: 'Windsurf', ide: 'windsurf' },
    { id: 'opencode', name: 'OpenCode', ide: 'opencode' },
    { id: 'antigravity', name: 'Antigravity', also: 'google gemini', ide: 'antigravity' },
    { id: 'copilot-cli', name: 'GitHub Copilot CLI', ide: 'copilot-cli' },
    { id: 'roo-code', name: 'Roo Code', ide: 'roo-code' },
    { id: 'goose', name: 'Goose', ide: 'goose' },
    { id: 'warp', name: 'Warp', ide: 'warp' },
    { id: 'devin', name: 'Devin', ide: 'devin' },
    { id: 'zed', name: 'Zed', ide: 'zed' },
    { id: 'kiro', name: 'Kiro', ide: 'kiro' },
    { id: 'amp', name: 'Amp', ide: 'amp' },
    { id: 'junie', name: 'JetBrains Junie', also: 'intellij pycharm webstorm', ide: 'junie' },
    { id: 'jetbrains-air', name: 'JetBrains Air', ide: 'jetbrains-air' },
    { id: 'kimi', name: 'Kimi Code', ide: 'kimi' },
    { id: 'pi', name: 'Pi', ide: 'pi' },
    { id: 'openclaw', name: 'OpenClaw', ide: 'openclaw' },
    { id: 'hermes', name: 'Hermes', ide: 'hermes' }
  ];
  var ROWS = 5;

  // Claude's own drawing tokens first, then the MCP Apps tokens ChatGPT, VS Code and others share, then our own.
  var CSS = ':host{all:initial;display:block;color-scheme:inherit;' +
    '--t:var(--text-primary,var(--color-text-primary,light-dark(#1b1b1a,#f5f4ef)));' +
    '--s:var(--text-secondary,var(--color-text-secondary,light-dark(#5c5b56,#b8b6ac)));' +
    '--b:var(--surface-2,var(--color-background-primary,light-dark(#fff,#262624)));' +
    '--i:var(--surface-1,var(--color-background-secondary,light-dark(#f6f5f1,#1d1d1b)));' +
    '--l:var(--border-strong,var(--color-border-tertiary,light-dark(#1b1b1a26,#f5f4ef26)));' +
    'font-family:var(--font-sans,system-ui,-apple-system,"Segoe UI",sans-serif);color:var(--t);-webkit-text-size-adjust:100%}' +
    '*{box-sizing:border-box}.card{background:var(--b);border:1px solid var(--l);border-radius:14px;padding:16px;max-width:460px}' +
    '.top{display:flex;align-items:center;gap:12px;margin-bottom:12px}.top img{width:32px;height:32px;object-fit:contain}' +
    'h2{margin:0;font-size:16px;font-weight:600;line-height:1.3}.sub{font-size:14px;line-height:1.4;color:var(--s)}' +
    'ul{list-style:none;margin:0;padding:0}li{border-top:1px solid var(--l)}' +
    'button,input,a{font:inherit;color:inherit}:focus-visible{outline:2px solid var(--t);outline-offset:2px;border-radius:6px}' +
    '.row{display:flex;align-items:center;gap:8px;width:100%;min-height:48px;padding:0;border:0;background:none;text-align:left;font-size:16px;cursor:pointer}' +
    '.row b{flex:1;font-weight:400}.row[aria-expanded=true] b{font-weight:600}.done{font-size:13px;color:var(--s)}' +
    '.row i{width:8px;height:8px;margin:0 4px;border:solid var(--s);border-width:0 1.5px 1.5px 0;transform:rotate(45deg) translate(-2px,-2px)}.row[aria-expanded=true] i{transform:rotate(225deg) translate(-2px,-2px)}' +
    '.open{padding-bottom:16px}.note{margin:0 0 10px;font-size:14px;line-height:1.5;color:var(--s)}' +
    'code{display:block;margin-bottom:10px;padding:10px 12px;border:1px solid var(--l);border-radius:8px;background:var(--i);font:13px/1.45 var(--font-mono,ui-monospace,Menlo,monospace);overflow-wrap:anywhere;-webkit-user-select:all;user-select:all}' +
    '.go{display:flex;align-items:center;justify-content:center;width:100%;min-height:48px;padding:0 14px;border:0;border-radius:10px;background:var(--t);color:var(--b);font-size:16px;font-weight:600;text-decoration:none;cursor:pointer}' +
    'input{width:100%;height:48px;margin-top:4px;padding:0 12px;border:1px solid var(--l);border-radius:10px;background:var(--i);font-size:16px}input::placeholder{color:var(--s);opacity:1}' +
    '.say{font-size:14px;line-height:1.4;color:var(--s)}.say:not(:empty){margin-top:10px}.say code{margin:8px 0 0}.none{padding:14px 0;font-size:14px;color:var(--s)}';

  function make(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text) node.textContent = text;
    return node;
  }
  function find(wanted) {
    var q = String(wanted || '').trim().toLowerCase();
    if (!q) return [];
    function rank(app) {
      var name = app.name.toLowerCase();
      return app.id === q || name === q ? 0 : name.indexOf(q) === 0 ? 1 : name.indexOf(q) > 0 ? 2 : (app.also || '').indexOf(q) > -1 ? 3 : 9;
    }
    return APPS.filter(function (app) { return rank(app) < 9; }).sort(function (a, b) { return rank(a) - rank(b); });
  }
  // Works inside frames that refuse the newer clipboard call.
  function copyNow(text) {
    var area = document.createElement('textarea'), ok = false;
    area.value = text;
    area.readOnly = true;
    area.style.cssText = 'position:absolute;left:-9999px;top:0;font-size:16px';
    document.body.appendChild(area);
    area.select();
    area.setSelectionRange(0, text.length);
    try { ok = document.execCommand('copy'); } catch (_) { ok = false; }
    area.remove();
    return ok;
  }

  class ClaudeMemConnect extends HTMLElement {
    static get observedAttributes() { return ['app', 'connected']; }

    connectedCallback() {
      if (this.shadowRoot) return;
      var self = this, root = this.attachShadow({ mode: 'open' });
      var style = make('style');
      style.textContent = CSS;
      var card = make('section', 'card'), top = make('div', 'top'), logo = make('img'), words = make('div');
      card.setAttribute('aria-label', 'Connect Claude-Mem to another app');
      logo.alt = '';
      logo.src = LOGO;
      words.append(make('h2', '', 'Connect Claude-Mem'), make('div', 'sub', 'Your memories, in the app you use next'));
      top.append(logo, words);
      this.list = make('ul');
      this.search = make('input');
      this.search.type = 'search';
      this.search.placeholder = 'Find another app';
      this.search.setAttribute('aria-label', 'Find another app');
      this.search.autocomplete = 'off';
      this.search.addEventListener('input', function () {
        var first = find(self.search.value)[0];
        self.touched = !!first;
        if (first) self.opened = first.id; else self.suggest();
        self.say.textContent = '';
        self.draw();
      });
      this.say = make('div', 'say');
      this.say.setAttribute('aria-live', 'polite');
      card.append(top, this.list, this.search, this.say);
      root.append(style, card);
      this.suggest();
      this.draw();
    }

    attributeChangedCallback() {
      if (!this.shadowRoot) return;
      // Once someone has picked an app, news from the chat never moves them off it.
      if (!this.touched) this.suggest();
      this.draw();
    }

    done() {
      return (this.getAttribute('connected') || '').split(',').map(function (id) { return id.trim(); }).filter(Boolean);
    }

    /** Opens the app asked for, or the first one not connected yet. */
    suggest() {
      var asked = find(this.getAttribute('app'))[0], done = this.done();
      this.opened = this.lead = (asked || APPS.filter(function (app) { return done.indexOf(app.id) < 0; })[0] || APPS[0]).id;
    }

    /** A chat that opens links itself sets openLink on the card. */
    visit(url) {
      if (typeof this.openLink === 'function') { this.openLink(url); return true; }
      return false;
    }

    /** For a chat that would not open the link: show it, so it can still be opened by hand. */
    showLink(url) {
      this.say.replaceChildren(document.createTextNode('This chat did not open the link. Copy it into your browser:'), make('code', '', url));
    }

    command(app) {
      return 'npx --yes claude-mem@latest install --ide ' + app.ide;
    }

    draw() {
      var self = this, query = this.search.value.trim(), done = this.done();
      var shown = query ? find(query) : APPS.slice(0, ROWS);
      if (!query && !shown.some(function (app) { return app.id === self.lead; })) {
        shown = APPS.filter(function (app) { return app.id === self.lead; }).concat(shown.slice(0, ROWS - 1));
      }
      this.list.replaceChildren.apply(this.list, shown.slice(0, ROWS).map(function (app) {
        var item = make('li'), on = app.id === self.opened, row = make('button', 'row');
        row.type = 'button';
        row.setAttribute('aria-expanded', String(on));
        row.append(make('b', '', app.name));
        if (done.indexOf(app.id) > -1) row.append(make('span', 'done', 'Connected'));
        row.append(make('i'));
        row.addEventListener('click', function () {
          self.touched = true;
          self.opened = on ? '' : app.id;
          self.say.textContent = '';
          self.draw();
          var again = self.list.querySelector('[data-app="' + app.id + '"]');
          if (again) again.focus();
        });
        row.dataset.app = app.id;
        item.append(row);
        if (on) item.append(self.steps(app));
        return item;
      }));
      if (!shown.length) this.list.append(make('li', 'none', 'No match yet. Try another name.'));
    }

    steps(app) {
      var self = this, box = make('div', 'open');
      var text = app.ide ? this.command(app) : app.paste, code, go;
      box.append(make('p', 'note', app.note || 'Run this on the computer where you use ' + app.name + '.'));
      if (text) {
        code = make('code', '', text);
        box.append(code);
      }
      if (app.ide) {
        go = make('button', 'go', 'Copy command');
        go.type = 'button';
        go.addEventListener('click', function () { self.touched = true; self.copy(text, code, 'Copied. Paste it into your terminal.'); });
      } else {
        var label = (app.paste ? 'Copy and open ' : 'Add to ') + app.name;
        go = make('a', 'go', label);
        go.href = app.link;
        go.target = '_blank';
        go.rel = 'noopener';
        var told = false;
        go.addEventListener('click', function (event) {
          self.touched = true;
          if (app.paste) {
            if (copyNow(text)) self.say.textContent = 'Copied. Paste it in ' + app.name + '.';
            else if (!told) {
              // Nothing copied yet: stay here with the address selected, so nobody lands there empty-handed.
              told = true;
              event.preventDefault();
              go.textContent = 'Open ' + app.name;
              self.copy(text, code, 'Copied. Now open ' + app.name + '.');
              return;
            }
          }
          if (self.visit(app.link)) event.preventDefault();
        });
      }
      box.append(go);
      return box;
    }

    copy(text, code, copied) {
      var self = this;
      function byHand() {
        var range = document.createRange(), selection = window.getSelection();
        range.selectNodeContents(code);
        selection.removeAllRanges();
        selection.addRange(range);
        self.say.textContent = 'Press and hold the box above to copy it.';
      }
      if (copyNow(text)) { this.say.textContent = copied; return; }
      if (!navigator.clipboard) { byHand(); return; }
      navigator.clipboard.writeText(text).then(function () { self.say.textContent = copied; }, byHand);
    }
  }

  if (!customElements.get(TAG)) customElements.define(TAG, ClaudeMemConnect);
  // One line is enough: with no tag on the page, the card draws where the script is.
  var script = document.currentScript;
  function place() {
    if (document.querySelector(TAG)) return;
    var card = document.createElement(TAG);
    if (script && script.isConnected && script.parentNode !== document.head) script.after(card);
    else document.body.append(card);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', place); else place();
})();
