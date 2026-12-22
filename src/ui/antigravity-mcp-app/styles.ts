/**
 * Shared inline CSS for CMEM Antigravity MCP App surfaces.
 * Binds cleanly to host CSS variables with automatic light/dark fallbacks.
 */
export const SHARED_APP_CSS = `
:root {
  color-scheme: light dark;
  --cmem-bg: var(--vscode-sideBar-background, var(--vscode-editor-background, #ffffff));
  --cmem-surface: var(--vscode-editorWidget-background, var(--vscode-input-background, #f6f8fa));
  --cmem-surface-alt: var(--vscode-list-hoverBackground, #eef2f6);
  --cmem-fg: var(--vscode-foreground, var(--vscode-editor-foreground, #1f2328));
  --cmem-muted: var(--vscode-descriptionForeground, #656d76);
  --cmem-border: var(--vscode-panel-border, var(--vscode-widget-border, #d0d7de));
  --cmem-accent: var(--vscode-button-background, #0969da);
  --cmem-accent-fg: var(--vscode-button-foreground, #ffffff);
  --cmem-danger: #cf222e;
  --cmem-ok: #1a7f37;
  --cmem-warn: #9a6700;
  --cmem-radius: 8px;
  --cmem-font: var(--vscode-font-family, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif);
  --cmem-mono: var(--vscode-editor-font-family, ui-monospace, SFMono-Regular, Menlo, monospace);
}

@media (prefers-color-scheme: dark) {
  :root:not([data-theme="light"]) {
    --cmem-bg: var(--vscode-sideBar-background, var(--vscode-editor-background, #0d1117));
    --cmem-surface: var(--vscode-editorWidget-background, var(--vscode-input-background, #161b22));
    --cmem-surface-alt: var(--vscode-list-hoverBackground, #21262d);
    --cmem-fg: var(--vscode-foreground, var(--vscode-editor-foreground, #e6edf3));
    --cmem-muted: var(--vscode-descriptionForeground, #8b949e);
    --cmem-border: var(--vscode-panel-border, var(--vscode-widget-border, #30363d));
    --cmem-accent: var(--vscode-button-background, #2f81f7);
    --cmem-accent-fg: var(--vscode-button-foreground, #ffffff);
    --cmem-danger: #f85149;
    --cmem-ok: #3fb950;
    --cmem-warn: #d29922;
  }
}

:root[data-theme="dark"] {
  --cmem-bg: var(--vscode-sideBar-background, var(--vscode-editor-background, #0d1117));
  --cmem-surface: var(--vscode-editorWidget-background, var(--vscode-input-background, #161b22));
  --cmem-surface-alt: var(--vscode-list-hoverBackground, #21262d);
  --cmem-fg: var(--vscode-foreground, var(--vscode-editor-foreground, #e6edf3));
  --cmem-muted: var(--vscode-descriptionForeground, #8b949e);
  --cmem-border: var(--vscode-panel-border, var(--vscode-widget-border, #30363d));
  --cmem-accent: var(--vscode-button-background, #2f81f7);
  --cmem-accent-fg: var(--vscode-button-foreground, #ffffff);
  --cmem-danger: #f85149;
  --cmem-ok: #3fb950;
  --cmem-warn: #d29922;
}

* {
  box-sizing: border-box;
}

html, body {
  margin: 0;
  padding: 0;
  background: var(--cmem-bg);
  color: var(--cmem-fg);
  font-family: var(--cmem-font);
  font-size: 13px;
  line-height: 1.45;
}

.app-shell {
  display: flex;
  flex-direction: column;
  min-height: 100vh;
}

.topbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 10px 12px;
  border-bottom: 1px solid var(--cmem-border);
  background: var(--cmem-surface);
  position: sticky;
  top: 0;
  z-index: 10;
}

.brand {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.brand-title {
  font-weight: 600;
  font-size: 13px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.badge {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 7px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 500;
  border: 1px solid var(--cmem-border);
  color: var(--cmem-muted);
  background: var(--cmem-bg);
  white-space: nowrap;
}

.badge.ok { color: var(--cmem-ok); border-color: var(--cmem-ok); }
.badge.warn { color: var(--cmem-warn); border-color: var(--cmem-warn); }
.badge.err { color: var(--cmem-danger); border-color: var(--cmem-danger); }

.toolbar-actions {
  display: flex;
  align-items: center;
  gap: 6px;
}

button, input, select, textarea {
  font-family: inherit;
  font-size: 12px;
  color: var(--cmem-fg);
}

button {
  background: var(--cmem-surface);
  border: 1px solid var(--cmem-border);
  border-radius: 6px;
  padding: 4px 9px;
  cursor: pointer;
  white-space: nowrap;
}

button:hover:not(:disabled) {
  background: var(--cmem-surface-alt);
}

button:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

button.primary {
  background: var(--cmem-accent);
  color: var(--cmem-accent-fg);
  border-color: var(--cmem-accent);
}

button.danger {
  color: var(--cmem-danger);
}

input, select, textarea {
  background: var(--cmem-bg);
  border: 1px solid var(--cmem-border);
  border-radius: 6px;
  padding: 5px 8px;
}

.content {
  padding: 10px 12px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.controls-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 6px;
}

.controls-row {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}

.controls-row > input[type="text"],
.controls-row > input[type="search"] {
  flex: 1 1 140px;
  min-width: 0;
}

.card {
  background: var(--cmem-surface);
  border: 1px solid var(--cmem-border);
  border-radius: var(--cmem-radius);
  padding: 9px 10px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.card-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
}

.card-title {
  font-weight: 600;
  font-size: 13px;
  word-break: break-word;
}

.card-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  font-size: 11px;
  color: var(--cmem-muted);
}

.pill {
  padding: 1px 6px;
  border-radius: 4px;
  border: 1px solid var(--cmem-border);
  background: var(--cmem-bg);
  font-size: 11px;
}

.card-body {
  font-size: 12px;
  color: var(--cmem-fg);
  white-space: pre-wrap;
  word-break: break-word;
}

.card-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 2px;
}

.detail-box {
  margin-top: 4px;
  padding: 8px;
  border-radius: 6px;
  background: var(--cmem-bg);
  border: 1px solid var(--cmem-border);
  font-size: 12px;
  white-space: pre-wrap;
  word-break: break-word;
}

.banner {
  padding: 8px 10px;
  border-radius: 6px;
  border: 1px solid var(--cmem-border);
  background: var(--cmem-surface);
  font-size: 12px;
}

.banner.ok { border-color: var(--cmem-ok); color: var(--cmem-ok); }
.banner.warn { border-color: var(--cmem-warn); color: var(--cmem-warn); }
.banner.err { border-color: var(--cmem-danger); color: var(--cmem-danger); }

.tabs {
  display: flex;
  gap: 4px;
  padding: 6px 12px 0;
  border-bottom: 1px solid var(--cmem-border);
  background: var(--cmem-surface);
  overflow-x: auto;
}

.tab-btn {
  border: 1px solid transparent;
  border-bottom: none;
  border-radius: 6px 6px 0 0;
  padding: 6px 10px;
  background: transparent;
  color: var(--cmem-muted);
}

.tab-btn.active {
  background: var(--cmem-bg);
  color: var(--cmem-fg);
  border-color: var(--cmem-border);
  font-weight: 600;
}

.stat-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(130px, 1fr));
  gap: 8px;
}

.stat-box {
  background: var(--cmem-surface);
  border: 1px solid var(--cmem-border);
  border-radius: var(--cmem-radius);
  padding: 8px 10px;
}

.stat-label {
  font-size: 11px;
  color: var(--cmem-muted);
}

.stat-value {
  font-size: 16px;
  font-weight: 600;
  margin-top: 2px;
}

.mono {
  font-family: var(--cmem-mono);
}

.empty-state {
  padding: 20px 12px;
  text-align: center;
  color: var(--cmem-muted);
  border: 1px dashed var(--cmem-border);
  border-radius: var(--cmem-radius);
}

.hidden {
  display: none !important;
}
`;
