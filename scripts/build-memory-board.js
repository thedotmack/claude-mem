#!/usr/bin/env node

import * as esbuild from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.join(__dirname, '..');

export async function buildMemoryBoard() {
  const entry = path.join(rootDir, 'src', 'ui', 'memory-board', 'app.ts');
  const outDir = path.join(rootDir, 'plugin', 'ui');
  const outFile = path.join(outDir, 'memory-board.html');

  const result = await esbuild.build({
    entryPoints: [entry],
    bundle: true,
    minify: true,
    format: 'iife',
    target: ['es2022'],
    write: false,
    logLevel: 'error',
  });

  const js = result.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');

  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Claude-Mem Memory Board</title>
  <style>
    :root {
      --bg: var(--color-background-primary, #ffffff);
      --bg-card: var(--color-background-secondary, #f7f8fa);
      --bg-subtle: var(--color-background-tertiary, #eff1f5);
      --fg: var(--color-text-primary, #18181b);
      --fg-muted: var(--color-text-secondary, #64748b);
      --border: var(--color-border-primary, #e4e4e7);
      --accent: var(--color-ring-primary, #3b82f6);
      --danger: var(--color-text-danger, #ef4444);
      --ok: var(--color-text-success, #10b981);
      --font: var(--font-sans, -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif);
    }
    * { box-sizing: border-box; }
    html, body {
      margin: 0;
      padding: 0;
      min-height: 100%;
      background: var(--bg);
      color: var(--fg);
      font-family: var(--font);
      font-size: 14px;
      line-height: 1.5;
    }
    html:lang(ja) { line-break: strict; }
    .shell { max-width: 1080px; margin: 0 auto; padding: 18px 22px 40px; }
    .topbar {
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      align-items: flex-start;
      gap: 12px;
      padding-bottom: 14px;
      border-bottom: 1px solid var(--border);
    }
    .brand-title { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
    .brand-title h1 { margin: 0; font-size: 18px; font-weight: 650; }
    .brand-sub { margin-top: 4px; font-size: 12px; color: var(--fg-muted); }
    .dot { width: 9px; height: 9px; border-radius: 50%; display: inline-block; flex-shrink: 0; }
    .dot-ok { background: var(--ok); box-shadow: 0 0 0 3px color-mix(in srgb, var(--ok) 20%, transparent); }
    .dot-off { background: #f59e0b; }
    .badge {
      font-size: 11px;
      padding: 2px 8px;
      border-radius: 999px;
      background: var(--bg-subtle);
      color: var(--fg-muted);
      border: 1px solid var(--border);
    }
    .actions { display: flex; flex-wrap: wrap; gap: 8px; }
    .btn {
      appearance: none;
      border: 1px solid var(--border);
      background: var(--bg-card);
      color: var(--fg);
      padding: 6px 12px;
      border-radius: 8px;
      font-size: 12.5px;
      cursor: pointer;
      font-family: inherit;
      transition: opacity .15s, border-color .15s;
    }
    .btn:hover:not(:disabled) { border-color: var(--accent); }
    .btn:disabled { opacity: .55; cursor: not-allowed; }
    .btn-primary { background: var(--accent); color: #fff; border-color: var(--accent); font-weight: 500; }
    .btn-primary:hover:not(:disabled) { opacity: .9; }
    .btn-lang {
      appearance: auto;
      padding: 5px 8px;
      min-width: 88px;
      max-width: 168px;
      text-align: left;
    }
    .btn-lang:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
    .btn-lang option { background: var(--bg); color: var(--fg); }
    .stats-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(140px, 1fr));
      gap: 10px;
      margin: 14px 0;
    }
    .stat-card {
      background: var(--bg-card);
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 11px 14px;
      text-align: left;
      color: inherit;
      font-family: inherit;
    }
    .stat-card-btn {
      appearance: none;
      width: 100%;
      cursor: pointer;
      transition: border-color .15s, background-color .15s;
    }
    .stat-card-btn:hover { border-color: var(--accent); }
    .stat-card-btn.active { border-color: var(--accent); }
    .stat-card-btn:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
    .stat-label { font-size: 12px; color: var(--fg-muted); }
    .stat-val { font-size: 21px; font-weight: 700; margin-top: 2px; }
    .stat-ok { font-size: 15px; color: var(--ok); padding-top: 4px; }
    .stat-muted { font-size: 14px; color: var(--fg-muted); font-weight: 600; padding-top: 5px; }
    .toolbar {
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      align-items: center;
      gap: 10px;
      margin-bottom: 14px;
    }
    .tabs {
      display: flex;
      gap: 4px;
      background: var(--bg-card);
      padding: 3px;
      border-radius: 9px;
      border: 1px solid var(--border);
    }
    .tab {
      border: none;
      background: transparent;
      color: var(--fg-muted);
      padding: 5px 12px;
      border-radius: 6px;
      font-size: 13px;
      cursor: pointer;
      font-family: inherit;
    }
    .tab.active {
      background: var(--bg);
      color: var(--fg);
      font-weight: 600;
      box-shadow: 0 1px 2px rgba(0, 0, 0, .08);
    }
    .filters { display: flex; gap: 8px; flex-wrap: wrap; flex: 1; justify-content: flex-end; }
    .input {
      border: 1px solid var(--border);
      background: var(--bg);
      color: var(--fg);
      padding: 6px 10px;
      border-radius: 8px;
      font-size: 13px;
      font-family: inherit;
      outline: none;
    }
    .input:focus { border-color: var(--accent); }
    .search { width: 200px; max-width: 100%; }
    .select { min-width: 136px; max-width: 100%; }
    .select-compact { min-width: 112px; max-width: 100%; }
    .search-group { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; }
    .card-list { display: flex; flex-direction: column; gap: 10px; }
    .mem-card {
      background: var(--bg-card);
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 13px 15px;
    }
    .mem-head {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 8px;
      margin-bottom: 6px;
    }
    .mem-meta { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
    .tag { font-size: 11px; padding: 1px 7px; border-radius: 5px; font-weight: 600; }
    .tag-blue { background: rgba(59, 130, 246, .14); color: #3b82f6; }
    .tag-green { background: rgba(16, 185, 129, .14); color: #10b981; }
    .tag-amber { background: rgba(245, 158, 11, .16); color: #d97706; }
    .tag-purple { background: rgba(139, 92, 246, .14); color: #8b5cf6; }
    .tag-red { background: rgba(239, 68, 68, .14); color: #ef4444; }
    .tag-teal { background: rgba(20, 184, 166, .14); color: #14b8a6; }
    .tag-gray { background: var(--bg-subtle); color: var(--fg-muted); }
    .pill-proj {
      font-size: 11.5px;
      color: var(--fg-muted);
      background: var(--bg-subtle);
      padding: 1px 7px;
      border-radius: 5px;
    }
    .mem-time { font-size: 11.5px; color: var(--fg-muted); }
    .mem-title { margin: 2px 0 4px; font-size: 15px; font-weight: 600; }
    .mem-sub { margin: 0 0 6px; font-size: 12.5px; color: var(--fg-muted); }
    .mem-body { margin: 0; font-size: 13.5px; white-space: pre-wrap; word-break: break-word; }
    .facts { margin: 8px 0 0; padding-left: 18px; font-size: 13px; color: var(--fg-muted); }
    .facts-more { margin: 6px 0 0; font-size: 12px; color: var(--fg-muted); font-style: italic; }
    .concepts { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 9px; }
    .concept-pill {
      appearance: none;
      border: 1px solid var(--border);
      background: var(--bg-subtle);
      color: var(--fg-muted);
      font-size: 11.5px;
      padding: 1px 8px;
      border-radius: 999px;
      cursor: pointer;
      font-family: inherit;
      transition: border-color .15s, color .15s;
    }
    .concept-pill:hover { border-color: var(--accent); color: var(--accent); }
    .load-more-bar {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 10px;
      margin-top: 14px;
      padding-top: 12px;
      border-top: 1px solid var(--border);
    }
    .load-more-meta { font-size: 12.5px; color: var(--fg-muted); }
    .load-more-error {
      margin-top: 8px;
      padding: 8px 12px;
      border-radius: 8px;
      border: 1px solid color-mix(in srgb, var(--danger) 45%, transparent);
      background: color-mix(in srgb, var(--danger) 10%, transparent);
      color: var(--danger);
      font-size: 12.5px;
    }
    .sum-row { font-size: 13px; margin-top: 4px; word-break: break-word; }
    .delete-confirm { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; justify-content: flex-end; }
    .delete-warn { font-size: 11.5px; color: var(--danger); font-weight: 500; }
    .btn-del {
      border: 1px solid transparent;
      background: transparent;
      color: var(--fg-muted);
      font-size: 12px;
      padding: 3px 8px;
      border-radius: 6px;
      cursor: pointer;
      font-family: inherit;
      flex-shrink: 0;
    }
    .btn-del:hover:not(:disabled) {
      color: var(--danger);
      border-color: color-mix(in srgb, var(--danger) 40%, transparent);
    }
    .btn-del.confirming { background: var(--danger); color: #fff; border-color: var(--danger); }
    .error-banner {
      margin: 12px 0 0;
      padding: 10px 14px;
      border-radius: 8px;
      border: 1px solid color-mix(in srgb, var(--danger) 45%, transparent);
      background: color-mix(in srgb, var(--danger) 10%, transparent);
      color: var(--danger);
      font-size: 13px;
    }
    .update-banner {
      margin: 12px 0 0;
      padding: 10px 14px;
      border-radius: 9px;
      border: 1px solid var(--border);
      background: var(--bg-card);
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      font-size: 13px;
    }
    .update-banner--ok {
      border-color: color-mix(in srgb, var(--ok) 45%, transparent);
      background: color-mix(in srgb, var(--ok) 9%, transparent);
    }
    .update-banner--available {
      border-color: color-mix(in srgb, var(--accent) 55%, transparent);
      background: color-mix(in srgb, var(--accent) 10%, transparent);
    }
    .update-banner--error {
      border-color: color-mix(in srgb, var(--danger) 45%, transparent);
      background: color-mix(in srgb, var(--danger) 10%, transparent);
      color: var(--danger);
    }
    .update-banner-main {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px;
    }
    .update-banner-text { flex: 1 1 200px; }
    .update-banner-actions {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
    }
    .update-cmd {
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-size: 12px;
      padding: 2px 7px;
      border-radius: 5px;
      border: 1px solid var(--border);
      background: var(--bg);
      color: var(--fg);
    }
    .modal-error {
      margin: 0 0 10px;
      padding: 8px 10px;
      border-radius: 8px;
      border: 1px solid color-mix(in srgb, var(--danger) 45%, transparent);
      background: color-mix(in srgb, var(--danger) 10%, transparent);
      color: var(--danger);
      font-size: 12.5px;
    }
    .empty-box {
      text-align: center;
      padding: 44px 18px;
      border: 1px dashed var(--border);
      border-radius: 12px;
      color: var(--fg-muted);
    }
    .error-box { border-color: color-mix(in srgb, var(--danger) 45%, transparent); }
    .empty-box h3 { margin: 0 0 6px; color: var(--fg); font-size: 15px; }
    .empty-box p { margin: 0 auto; max-width: 460px; font-size: 13px; }
    .err-text { color: var(--danger); margin-bottom: 12px; }
    .spinner {
      width: 22px;
      height: 22px;
      border: 2px solid var(--border);
      border-top-color: var(--accent);
      border-radius: 50%;
      margin: 0 auto 10px;
      animation: spin .7s linear infinite;
    }
    @keyframes spin { to { transform: rotate(360deg); } }
    .modal-backdrop {
      position: fixed;
      inset: 0;
      background: rgba(0, 0, 0, .45);
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 16px;
      z-index: 50;
    }
    .modal {
      width: 100%;
      max-width: 480px;
      background: var(--bg);
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 18px 20px;
      box-shadow: 0 12px 32px rgba(0, 0, 0, .25);
    }
    .modal-head {
      display: flex;
      justify-content: space-between;
      align-items: center;
      margin-bottom: 12px;
    }
    .modal-head h3 { margin: 0; font-size: 15px; }
    .btn-icon {
      border: none;
      background: transparent;
      color: var(--fg-muted);
      cursor: pointer;
      font-size: 16px;
      padding: 2px 6px;
    }
    .modal-form { display: flex; flex-direction: column; gap: 10px; }
    .modal-form label { display: flex; flex-direction: column; gap: 4px; font-size: 12.5px; color: var(--fg-muted); }
    .form-row { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
    .textarea { resize: vertical; min-height: 90px; }
    .modal-foot { display: flex; justify-content: flex-end; gap: 8px; margin-top: 6px; }
    .toast {
      position: fixed;
      bottom: 20px;
      right: 20px;
      max-width: calc(100vw - 40px);
      background: var(--fg);
      color: var(--bg);
      padding: 8px 14px;
      border-radius: 8px;
      font-size: 13px;
      box-shadow: 0 6px 20px rgba(0, 0, 0, .22);
      z-index: 60;
    }
    @media (max-width: 600px) {
      .shell { padding: 14px 12px 32px; }
      .filters { width: 100%; justify-content: stretch; }
      .select, .select-compact, .search { flex: 1 1 130px; width: auto; }
      .search-group { width: 100%; }
      .form-row { grid-template-columns: 1fr; }
    }
  </style>
</head>
<body>
  <div id="app"></div>
  <script>${js}</script>
</body>
</html>
`;

  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(outFile, html, 'utf-8');
  console.log(`✓ Memory board MCP App built (${(Buffer.byteLength(html, 'utf-8') / 1024).toFixed(2)} KB) → plugin/ui/memory-board.html`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  buildMemoryBoard().catch((err) => {
    console.error('Failed to build memory board MCP App:', err);
    process.exit(1);
  });
}
