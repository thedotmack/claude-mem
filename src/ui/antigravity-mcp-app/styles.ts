/**
 * Shared inline CSS for CMEM Antigravity MCP App surfaces.
 * Binds natively to Antigravity's MCP Apps CSS variables (--color-*, --font-sans)
 * with refined light/dark fallbacks so both the Side Panel and Memory Hub feel first-party.
 */
export const SHARED_APP_CSS = `
:root {
  color-scheme: light dark;
  --cmem-bg: var(--color-background-primary, #ffffff);
  --cmem-surface: var(--color-background-secondary, #f7f8fa);
  --cmem-surface-alt: var(--color-background-tertiary, #eef0f4);
  --cmem-fg: var(--color-text-primary, #18181b);
  --cmem-fg-secondary: var(--color-text-secondary, #52525b);
  --cmem-muted: var(--color-text-tertiary, #71717a);
  --cmem-border: var(--color-border-primary, rgba(24, 24, 27, 0.11));
  --cmem-border-subtle: var(--color-border-secondary, rgba(24, 24, 27, 0.07));
  --cmem-accent: var(--color-ring-primary, #2563eb);
  --cmem-accent-soft: var(--color-background-info, rgba(37, 99, 235, 0.10));
  --cmem-accent-fg: #ffffff;
  --cmem-ok: var(--color-text-success, #15803d);
  --cmem-ok-bg: var(--color-background-success, rgba(21, 128, 61, 0.10));
  --cmem-ok-solid: #ecfdf5;
  --cmem-warn: var(--color-text-warning, #b45309);
  --cmem-warn-bg: var(--color-background-warning, rgba(180, 83, 9, 0.11));
  --cmem-warn-solid: #fffbeb;
  --cmem-danger: var(--color-text-danger, #dc2626);
  --cmem-danger-bg: var(--color-background-danger, rgba(220, 38, 38, 0.10));
  --cmem-danger-solid: #fef2f2;
  --cmem-info: var(--color-text-info, #1d4ed8);
  --cmem-info-bg: var(--color-background-info, rgba(29, 78, 216, 0.10));
  --cmem-purple: #7c3aed;
  --cmem-purple-bg: rgba(124, 58, 237, 0.11);
  --cmem-teal: #0f766e;
  --cmem-teal-bg: rgba(15, 118, 110, 0.11);
  --cmem-radius-sm: 6px;
  --cmem-radius: 10px;
  --cmem-radius-lg: 14px;
  --cmem-shadow: 0 1px 2px rgba(0, 0, 0, 0.04), 0 1px 3px rgba(0, 0, 0, 0.03);
  --cmem-shadow-hover: 0 4px 12px rgba(0, 0, 0, 0.06), 0 1px 3px rgba(0, 0, 0, 0.04);
  --cmem-font: var(--font-sans, -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", Roboto, sans-serif);
  --cmem-mono: ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, monospace;
}

@media (prefers-color-scheme: dark) {
  :root:not([data-theme="light"]) {
    --cmem-bg: var(--color-background-primary, #0f1115);
    --cmem-surface: var(--color-background-secondary, #161920);
    --cmem-surface-alt: var(--color-background-tertiary, #1f242e);
    --cmem-fg: var(--color-text-primary, #f4f4f5);
    --cmem-fg-secondary: var(--color-text-secondary, #a1a1aa);
    --cmem-muted: var(--color-text-tertiary, #71717a);
    --cmem-border: var(--color-border-primary, rgba(255, 255, 255, 0.11));
    --cmem-border-subtle: var(--color-border-secondary, rgba(255, 255, 255, 0.06));
    --cmem-accent: var(--color-ring-primary, #60a5fa);
    --cmem-accent-soft: var(--color-background-info, rgba(96, 165, 250, 0.14));
    --cmem-accent-fg: #0b1120;
    --cmem-ok: var(--color-text-success, #4ade80);
    --cmem-ok-bg: var(--color-background-success, rgba(74, 222, 128, 0.13));
    --cmem-ok-solid: #11281d;
    --cmem-warn: var(--color-text-warning, #fbbf24);
    --cmem-warn-bg: var(--color-background-warning, rgba(251, 191, 36, 0.14));
    --cmem-warn-solid: #2c200b;
    --cmem-danger: var(--color-text-danger, #f87171);
    --cmem-danger-bg: var(--color-background-danger, rgba(248, 113, 113, 0.14));
    --cmem-danger-solid: #2d1417;
    --cmem-info: var(--color-text-info, #60a5fa);
    --cmem-info-bg: var(--color-background-info, rgba(96, 165, 250, 0.14));
    --cmem-purple: #a78bfa;
    --cmem-purple-bg: rgba(167, 139, 250, 0.15);
    --cmem-teal: #2dd4bf;
    --cmem-teal-bg: rgba(45, 212, 191, 0.14);
    --cmem-shadow: 0 1px 2px rgba(0, 0, 0, 0.25);
    --cmem-shadow-hover: 0 6px 18px rgba(0, 0, 0, 0.35);
  }
}

:root[data-theme="dark"] {
  --cmem-bg: var(--color-background-primary, #0f1115);
  --cmem-surface: var(--color-background-secondary, #161920);
  --cmem-surface-alt: var(--color-background-tertiary, #1f242e);
  --cmem-fg: var(--color-text-primary, #f4f4f5);
  --cmem-fg-secondary: var(--color-text-secondary, #a1a1aa);
  --cmem-muted: var(--color-text-tertiary, #71717a);
  --cmem-border: var(--color-border-primary, rgba(255, 255, 255, 0.11));
  --cmem-border-subtle: var(--color-border-secondary, rgba(255, 255, 255, 0.06));
  --cmem-accent: var(--color-ring-primary, #60a5fa);
  --cmem-accent-soft: var(--color-background-info, rgba(96, 165, 250, 0.14));
  --cmem-accent-fg: #0b1120;
  --cmem-ok: var(--color-text-success, #4ade80);
  --cmem-ok-bg: var(--color-background-success, rgba(74, 222, 128, 0.13));
  --cmem-ok-solid: #11281d;
  --cmem-warn: var(--color-text-warning, #fbbf24);
  --cmem-warn-bg: var(--color-background-warning, rgba(251, 191, 36, 0.14));
  --cmem-warn-solid: #2c200b;
  --cmem-danger: var(--color-text-danger, #f87171);
  --cmem-danger-bg: var(--color-background-danger, rgba(248, 113, 113, 0.14));
  --cmem-danger-solid: #2d1417;
  --cmem-info: var(--color-text-info, #60a5fa);
  --cmem-info-bg: var(--color-background-info, rgba(96, 165, 250, 0.14));
  --cmem-purple: #a78bfa;
  --cmem-purple-bg: rgba(167, 139, 250, 0.15);
  --cmem-teal: #2dd4bf;
  --cmem-teal-bg: rgba(45, 212, 191, 0.14);
  --cmem-shadow: 0 1px 2px rgba(0, 0, 0, 0.25);
  --cmem-shadow-hover: 0 6px 18px rgba(0, 0, 0, 0.35);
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
  line-height: 1.5;
  -webkit-font-smoothing: antialiased;
}

.app-shell {
  display: flex;
  flex-direction: column;
  min-height: 100vh;
}

.hub-container {
  width: 100%;
  max-width: 1080px;
  margin: 0 auto;
}

.topbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 16px;
  border-bottom: 1px solid var(--cmem-border-subtle);
  background: var(--cmem-bg);
  position: sticky;
  top: 0;
  z-index: 20;
}

.topbar.panel-topbar {
  padding: 10px 12px;
  gap: 8px;
  flex-wrap: wrap;
}

.icon-btn {
  padding: 6px 8px;
}

.topbar-inner {
  width: 100%;
  max-width: 1080px;
  margin: 0 auto;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.brand {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}

.brand-mark {
  width: 28px;
  height: 28px;
  border-radius: 8px;
  background: linear-gradient(135deg, #2563eb 0%, #7c3aed 100%);
  color: #fff;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  box-shadow: 0 1px 3px rgba(37, 99, 235, 0.3);
}

.brand-text {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.brand-title {
  font-weight: 600;
  font-size: 14px;
  letter-spacing: -0.01em;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.brand-subtitle {
  font-size: 11px;
  color: var(--cmem-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.badge {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 3px 9px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 500;
  border: 1px solid var(--cmem-border);
  color: var(--cmem-fg-secondary);
  background: var(--cmem-surface);
  white-space: nowrap;
}

.badge-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: currentColor;
  flex-shrink: 0;
}

.badge.ok { color: var(--cmem-ok); background: var(--cmem-ok-bg); border-color: transparent; }
.badge.warn { color: var(--cmem-warn); background: var(--cmem-warn-bg); border-color: transparent; }
.badge.err { color: var(--cmem-danger); background: var(--cmem-danger-bg); border-color: transparent; }

.toolbar-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

button, input, select, textarea {
  font-family: inherit;
  font-size: 12.5px;
  color: var(--cmem-fg);
}

button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  background: var(--cmem-surface);
  border: 1px solid var(--cmem-border);
  border-radius: 8px;
  padding: 6px 11px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
  transition: background 120ms ease, border-color 120ms ease, transform 80ms ease;
}

button:hover:not(:disabled) {
  background: var(--cmem-surface-alt);
}

button:active:not(:disabled) {
  transform: translateY(0.5px);
}

button:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

button.primary {
  background: var(--cmem-accent);
  color: var(--cmem-accent-fg);
  border-color: transparent;
}

button.primary:hover:not(:disabled) {
  filter: brightness(1.06);
  background: var(--cmem-accent);
}

button.ghost {
  background: transparent;
  border-color: transparent;
  color: var(--cmem-fg-secondary);
  padding: 4px 8px;
  font-size: 12px;
}

button.ghost:hover:not(:disabled) {
  background: var(--cmem-surface-alt);
  color: var(--cmem-fg);
}

button.danger {
  color: var(--cmem-danger);
}

button.danger:hover:not(:disabled) {
  background: var(--cmem-danger-bg);
  border-color: transparent;
}

.gh-repo-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 5px 10px;
  border-radius: 999px;
  background: var(--cmem-surface);
  border: 1px solid var(--cmem-border);
  color: var(--cmem-fg);
  font-size: 12px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  text-decoration: none;
  cursor: pointer;
}

.gh-repo-btn:hover:not(:disabled) {
  background: var(--cmem-surface-alt);
  border-color: var(--cmem-fg-secondary);
}

.gh-repo-btn svg {
  flex-shrink: 0;
}

input, select, textarea {
  background: var(--cmem-bg);
  border: 1px solid var(--cmem-border);
  border-radius: 8px;
  padding: 7px 10px;
  outline: none;
  transition: border-color 120ms ease, box-shadow 120ms ease;
}

input:focus, select:focus, textarea:focus {
  border-color: var(--cmem-accent);
  box-shadow: 0 0 0 2px var(--cmem-accent-soft);
}

.tabs-wrap {
  border-bottom: 1px solid var(--cmem-border-subtle);
  background: var(--cmem-bg);
  padding: 0 16px;
}

.tabs {
  display: flex;
  align-items: center;
  gap: 4px;
  max-width: 1080px;
  margin: 0 auto;
  padding: 8px 0;
  overflow-x: auto;
}

.tab-btn {
  border: 1px solid transparent;
  border-radius: 8px;
  padding: 6px 12px;
  background: transparent;
  color: var(--cmem-fg-secondary);
  font-size: 12.5px;
  font-weight: 500;
}

.tab-btn:hover:not(:disabled) {
  background: var(--cmem-surface);
  color: var(--cmem-fg);
}

.tab-btn.active {
  background: var(--cmem-surface-alt);
  color: var(--cmem-fg);
  font-weight: 600;
}

.tab-count {
  font-size: 11px;
  font-weight: 500;
  color: var(--cmem-muted);
  background: var(--cmem-bg);
  padding: 1px 6px;
  border-radius: 999px;
  font-variant-numeric: tabular-nums;
}

.content {
  padding: 16px;
  display: flex;
  flex-direction: column;
  gap: 14px;
  width: 100%;
  max-width: 1080px;
  margin: 0 auto;
}

.kpi-strip {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
  gap: 10px;
}

.kpi-card {
  background: var(--cmem-surface);
  border: 1px solid var(--cmem-border-subtle);
  border-radius: var(--cmem-radius);
  padding: 11px 14px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.kpi-label {
  font-size: 11px;
  font-weight: 500;
  color: var(--cmem-muted);
  text-transform: uppercase;
  letter-spacing: 0.04em;
}

.kpi-value {
  font-size: 20px;
  font-weight: 650;
  letter-spacing: -0.02em;
  font-variant-numeric: tabular-nums;
}

.kpi-sub {
  font-size: 11px;
  color: var(--cmem-fg-secondary);
}

.search-panel {
  background: var(--cmem-surface);
  border: 1px solid var(--cmem-border-subtle);
  border-radius: var(--cmem-radius-lg);
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.search-row {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  align-items: center;
}

.search-input-wrap {
  position: relative;
  flex: 1 1 260px;
  min-width: 0;
  display: flex;
  align-items: center;
}

.search-input-wrap svg {
  position: absolute;
  left: 10px;
  color: var(--cmem-muted);
  pointer-events: none;
}

.search-input-wrap input {
  width: 100%;
  padding-left: 32px;
  padding-right: 10px;
  height: 34px;
}

.search-row select {
  height: 34px;
  max-width: 220px;
}

.chip-bar {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.chip-group-label {
  font-size: 11px;
  color: var(--cmem-muted);
  font-weight: 500;
  margin-right: 2px;
}

.chip {
  padding: 3px 10px;
  border-radius: 999px;
  font-size: 11.5px;
  font-weight: 500;
  border: 1px solid var(--cmem-border);
  background: var(--cmem-bg);
  color: var(--cmem-fg-secondary);
  cursor: pointer;
}

.chip:hover:not(:disabled) {
  background: var(--cmem-surface-alt);
  color: var(--cmem-fg);
}

.chip.active {
  background: var(--cmem-accent-soft);
  border-color: transparent;
  color: var(--cmem-accent);
  font-weight: 600;
}

.chip-divider {
  width: 1px;
  height: 16px;
  background: var(--cmem-border);
  margin: 0 4px;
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

.feed-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 12px;
  color: var(--cmem-muted);
  padding: 0 2px;
}

.feed-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.card {
  background: var(--cmem-surface);
  border: 1px solid var(--cmem-border-subtle);
  border-radius: var(--cmem-radius);
  padding: 13px 15px;
  display: flex;
  flex-direction: column;
  gap: 7px;
  box-shadow: var(--cmem-shadow);
  transition: border-color 140ms ease, box-shadow 140ms ease;
}

.card:hover {
  border-color: var(--cmem-border);
  box-shadow: var(--cmem-shadow-hover);
}

.obs-card {
  border-left: 3px solid var(--cmem-accent);
}
.obs-card.type-decision { border-left-color: var(--cmem-warn); }
.obs-card.type-bugfix { border-left-color: var(--cmem-danger); }
.obs-card.type-change { border-left-color: var(--cmem-ok); }
.obs-card.type-feature { border-left-color: var(--cmem-purple); }
.obs-card.type-discovery { border-left-color: var(--cmem-info); }
.obs-card.type-refactor { border-left-color: var(--cmem-teal); }
.obs-card.type-warning { border-left-color: var(--cmem-danger); }

.card-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
}

.card-title {
  font-weight: 600;
  font-size: 13.5px;
  line-height: 1.35;
  letter-spacing: -0.005em;
  word-break: break-word;
}

.card-subtitle {
  font-size: 12.5px;
  color: var(--cmem-fg-secondary);
  line-height: 1.45;
  word-break: break-word;
}

.card-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  font-size: 11.5px;
  color: var(--cmem-muted);
}

.pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  border-radius: 999px;
  border: 1px solid var(--cmem-border-subtle);
  background: var(--cmem-bg);
  color: var(--cmem-fg-secondary);
  font-size: 11px;
  font-weight: 500;
  white-space: nowrap;
}

.pill.clickable {
  cursor: pointer;
}
.pill.clickable:hover {
  border-color: var(--cmem-accent);
  color: var(--cmem-accent);
}

.pill.type-decision { background: var(--cmem-warn-bg); color: var(--cmem-warn); border-color: transparent; }
.pill.type-bugfix { background: var(--cmem-danger-bg); color: var(--cmem-danger); border-color: transparent; }
.pill.type-change { background: var(--cmem-ok-bg); color: var(--cmem-ok); border-color: transparent; }
.pill.type-feature { background: var(--cmem-purple-bg); color: var(--cmem-purple); border-color: transparent; }
.pill.type-discovery { background: var(--cmem-info-bg); color: var(--cmem-info); border-color: transparent; }
.pill.type-refactor { background: var(--cmem-teal-bg); color: var(--cmem-teal); border-color: transparent; }
.pill.type-warning { background: var(--cmem-danger-bg); color: var(--cmem-danger); border-color: transparent; }

.pill.platform {
  background: var(--cmem-surface-alt);
  border-color: transparent;
  color: var(--cmem-fg-secondary);
}

.obs-id {
  font-family: var(--cmem-mono);
  font-size: 11px;
  color: var(--cmem-muted);
}

.card-body {
  font-size: 12.5px;
  color: var(--cmem-fg-secondary);
  line-height: 1.5;
  white-space: pre-wrap;
  word-break: break-word;
}

.card-actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding-top: 6px;
  border-top: 1px solid var(--cmem-border-subtle);
  margin-top: 2px;
}

.card-actions-left,
.card-actions-right {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-wrap: wrap;
}

.detail-box {
  margin-top: 4px;
  padding: 11px 12px;
  border-radius: 8px;
  background: var(--cmem-bg);
  border: 1px solid var(--cmem-border);
  font-size: 12.5px;
  line-height: 1.55;
  white-space: pre-wrap;
  word-break: break-word;
}

.timeline-drawer {
  background: var(--cmem-surface);
  border: 1px solid var(--cmem-accent);
  border-radius: var(--cmem-radius-lg);
  padding: 14px 16px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.timeline-rail {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-left: 14px;
  border-left: 2px solid var(--cmem-border);
}

.timeline-node {
  position: relative;
  padding: 7px 10px;
  border-radius: 8px;
  background: var(--cmem-bg);
  border: 1px solid var(--cmem-border-subtle);
  font-size: 12px;
}

.timeline-node::before {
  content: "";
  position: absolute;
  left: -20px;
  top: 12px;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--cmem-muted);
  border: 2px solid var(--cmem-surface);
}

.timeline-node.anchor {
  border-color: var(--cmem-accent);
  background: var(--cmem-accent-soft);
}

.timeline-node.anchor::before {
  background: var(--cmem-accent);
  width: 10px;
  height: 10px;
  left: -21px;
}

.banner {
  position: sticky;
  top: 56px;
  z-index: 15;
  padding: 9px 12px;
  border-radius: 8px;
  border: 1px solid var(--cmem-border);
  background: var(--cmem-surface);
  font-size: 12.5px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  box-shadow: var(--cmem-shadow-hover);
}

.banner.ok { background: var(--cmem-ok-solid); border-color: var(--cmem-ok); color: var(--cmem-ok); }
.banner.warn { background: var(--cmem-warn-solid); border-color: var(--cmem-warn); color: var(--cmem-warn); }
.banner.err { background: var(--cmem-danger-solid); border-color: var(--cmem-danger); color: var(--cmem-danger); }

.stat-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
  gap: 10px;
}

.stat-box {
  background: var(--cmem-surface);
  border: 1px solid var(--cmem-border-subtle);
  border-radius: var(--cmem-radius);
  padding: 12px 14px;
}

.stat-label {
  font-size: 11px;
  color: var(--cmem-muted);
  text-transform: uppercase;
  letter-spacing: 0.04em;
}

.stat-value {
  font-size: 18px;
  font-weight: 650;
  margin-top: 3px;
  font-variant-numeric: tabular-nums;
}

.save-drawer {
  background: var(--cmem-surface);
  border: 1px solid var(--cmem-accent);
  border-radius: var(--cmem-radius-lg);
  padding: 14px 16px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.team-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(260px, 1fr));
  gap: 10px;
}

.kv-list {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(210px, 1fr));
  gap: 8px;
}

.kv-row {
  background: var(--cmem-bg);
  border: 1px solid var(--cmem-border-subtle);
  border-radius: 8px;
  padding: 9px 11px;
}

.kv-key {
  font-size: 11px;
  color: var(--cmem-muted);
}

.kv-val {
  font-size: 13px;
  font-weight: 600;
  margin-top: 2px;
  word-break: break-word;
}

details.raw-json {
  margin-top: 8px;
}

details.raw-json summary {
  cursor: pointer;
  font-size: 12px;
  color: var(--cmem-muted);
  user-select: none;
}

details.raw-json pre {
  margin: 8px 0 0;
  padding: 10px;
  border-radius: 8px;
  background: var(--cmem-bg);
  border: 1px solid var(--cmem-border-subtle);
  font-family: var(--cmem-mono);
  font-size: 11.5px;
  overflow-x: auto;
  max-height: 300px;
}

.skeleton {
  height: 78px;
  border-radius: var(--cmem-radius);
  background: linear-gradient(90deg, var(--cmem-surface) 25%, var(--cmem-surface-alt) 50%, var(--cmem-surface) 75%);
  background-size: 200% 100%;
  animation: cmem-shimmer 1.4s infinite linear;
}

@keyframes cmem-shimmer {
  0% { background-position: 200% 0; }
  100% { background-position: -200% 0; }
}

.mono {
  font-family: var(--cmem-mono);
}

.empty-state {
  padding: 32px 16px;
  text-align: center;
  color: var(--cmem-muted);
  border: 1px dashed var(--cmem-border);
  border-radius: var(--cmem-radius-lg);
  background: var(--cmem-surface);
}

.empty-title {
  font-weight: 600;
  color: var(--cmem-fg);
  margin-bottom: 4px;
}

.continuity-hero {
  background: linear-gradient(135deg, var(--cmem-accent-soft) 0%, var(--cmem-surface) 65%);
  border: 1px solid var(--cmem-border);
  border-radius: var(--cmem-radius-lg);
  padding: 16px 18px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  flex-wrap: wrap;
}

.continuity-copy {
  display: flex;
  flex-direction: column;
  gap: 4px;
  max-width: 680px;
}

.continuity-title {
  font-size: 15px;
  font-weight: 650;
  letter-spacing: -0.015em;
}

.continuity-desc {
  font-size: 12.5px;
  color: var(--cmem-fg-secondary);
}

.continuity-tools {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  margin-top: 4px;
}

.tool-dot-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3px 9px;
  border-radius: 999px;
  background: var(--cmem-bg);
  border: 1px solid var(--cmem-border);
  font-size: 11.5px;
  font-weight: 500;
  color: var(--cmem-fg);
}

.section-block {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.section-head {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}

.section-title {
  font-size: 14px;
  font-weight: 650;
  letter-spacing: -0.01em;
}

.section-sub {
  font-size: 12px;
  color: var(--cmem-muted);
}

.resume-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(380px, 1fr));
  gap: 12px;
  align-items: stretch;
}

.resume-card {
  background: var(--cmem-surface);
  border: 1px solid var(--cmem-border-subtle);
  border-radius: var(--cmem-radius);
  padding: 13px 15px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  height: 100%;
  box-shadow: var(--cmem-shadow);
}

.resume-card .card-actions,
.decision-grid .card .card-actions {
  margin-top: auto;
}

.resume-card:hover {
  border-color: var(--cmem-border);
  box-shadow: var(--cmem-shadow-hover);
}

.next-step-callout {
  padding: 7px 10px;
  border-radius: 8px;
  background: var(--cmem-bg);
  border-left: 3px solid var(--cmem-accent);
  font-size: 12px;
  color: var(--cmem-fg-secondary);
  line-height: 1.45;
}

.next-step-label {
  font-size: 10.5px;
  font-weight: 650;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--cmem-accent);
  display: block;
  margin-bottom: 2px;
}

.decision-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(380px, 1fr));
  gap: 12px;
  align-items: stretch;
}

.panel-pulse {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 10px;
  border-radius: 8px;
  background: var(--cmem-surface);
  border: 1px solid var(--cmem-border-subtle);
  font-size: 11.5px;
  color: var(--cmem-fg-secondary);
}

.file-warning-section {
  background: var(--cmem-warn-bg);
  border: 1px solid var(--cmem-border);
  border-radius: var(--cmem-radius);
  padding: 10px 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.project-switcher-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  padding: 10px 14px;
  border-radius: var(--cmem-radius-lg);
  background: var(--cmem-surface);
  border: 1px solid var(--cmem-border-subtle);
}

.project-pills-wrap {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  flex: 1 1 320px;
  min-width: 0;
}

.project-pill {
  padding: 4px 11px;
  border-radius: 999px;
  font-size: 12px;
  font-weight: 500;
  background: var(--cmem-bg);
  border: 1px solid var(--cmem-border);
  color: var(--cmem-fg-secondary);
}

.project-pill:hover:not(:disabled) {
  background: var(--cmem-surface-alt);
  color: var(--cmem-fg);
}

.project-pill.active {
  background: var(--cmem-accent);
  color: var(--cmem-accent-fg);
  border-color: transparent;
  font-weight: 600;
}

.project-pill.active:hover:not(:disabled) {
  background: var(--cmem-accent);
  filter: brightness(1.06);
}

.project-more-select {
  padding: 4px 8px;
  font-size: 12px;
  border-radius: 999px;
  max-width: 170px;
  background: var(--cmem-bg);
  color: var(--cmem-fg-secondary);
}

.rule-drawer {
  background: var(--cmem-surface);
  border: 1px solid var(--cmem-accent);
  border-radius: var(--cmem-radius-lg);
  padding: 16px;
  display: flex;
  flex-direction: column;
  gap: 12px;
  box-shadow: var(--cmem-shadow-hover);
}

.rule-options-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  padding: 8px 12px;
  border-radius: 8px;
  background: var(--cmem-bg);
  border: 1px solid var(--cmem-border-subtle);
}

.rule-checks {
  display: flex;
  align-items: center;
  gap: 14px;
  flex-wrap: wrap;
}

.rule-check {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--cmem-fg);
  cursor: pointer;
  user-select: none;
}

.rule-textarea {
  width: 100%;
  min-height: 210px;
  resize: vertical;
  font-family: var(--cmem-mono);
  font-size: 12px;
  line-height: 1.55;
  padding: 12px;
  border-radius: 8px;
  background: var(--cmem-bg);
  color: var(--cmem-fg);
  border: 1px solid var(--cmem-border);
}

.onboarding-card {
  border-radius: var(--cmem-radius-lg);
  border: 1px solid var(--cmem-accent);
  background: var(--cmem-surface);
  padding: 16px;
  display: flex;
  flex-direction: column;
  gap: 14px;
  box-shadow: var(--cmem-shadow);
}

.onboarding-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(320px, 1fr));
  gap: 14px;
  align-items: stretch;
}

.setup-pane {
  background: var(--cmem-bg);
  border: 1px solid var(--cmem-border-subtle);
  border-radius: var(--cmem-radius);
  padding: 14px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.setup-label {
  font-size: 11px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--cmem-muted);
}

.setup-step {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
  padding: 9px 10px;
  border-radius: 8px;
  background: var(--cmem-surface);
  border: 1px solid var(--cmem-border-subtle);
}

.setup-step-copy {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}

.setup-step-title {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--cmem-fg);
}

.setup-step-desc {
  font-size: 11.5px;
  color: var(--cmem-fg-secondary);
  line-height: 1.45;
}

.setup-cmd {
  font-family: var(--cmem-mono);
  font-size: 11px;
  color: var(--cmem-accent);
  word-break: break-all;
}

.teach-presets {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.hidden {
  display: none !important;
}
`;
