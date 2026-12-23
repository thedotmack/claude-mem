import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const repoRoot = join(import.meta.dir, '../..');
const ps1Path = join(repoRoot, 'plugin/skills/cloud-sync/scripts/windows-panel.ps1');
const xamlPath = join(repoRoot, 'plugin/skills/cloud-sync/scripts/windows-panel.xaml');

const ps1 = readFileSync(ps1Path, 'utf8');
const xaml = readFileSync(xamlPath, 'utf8');

function validateXmlTags(xml: string) {
  const stack: string[] = [];
  const tagRe = /<\/?([A-Za-z_][\w.:-]*)\b([^>]*?)\/?>/g;
  let match: RegExpExecArray | null;
  while ((match = tagRe.exec(xml)) !== null) {
    const raw = match[0];
    const tag = match[1];
    if (raw.startsWith('</')) {
      const top = stack.pop();
      expect(top).toBe(tag);
    } else if (!raw.endsWith('/>')) {
      stack.push(tag);
    }
  }
  expect(stack).toEqual([]);
}

test('XAML is well-formed and matches locked non-activating visual & mascot spec', () => {
  validateXmlTags(xaml);

  // Non-activating transparent top-most window
  for (const attr of [
    'ShowActivated="False"',
    'ShowInTaskbar="False"',
    'WindowStyle="None"',
    'Topmost="True"',
    'ResizeMode="NoResize"',
    'AllowsTransparency="True"',
    'Background="Transparent"',
    'UseLayoutRounding="True"',
  ]) {
    expect(xaml).toContain(attr);
  }

  // Exact locked colors, typography, and geometry
  expect(xaml).toContain('Margin="0,26,0,0"');
  expect(xaml).toContain('Background="#1c1c1b"');
  expect(xaml).toContain('BorderBrush="#383836"');
  expect(xaml).toContain('BorderThickness="1"');
  expect(xaml).toContain('CornerRadius="16"');
  expect(xaml).toContain('Width="22"');
  expect(xaml).toContain('Height="22"');
  expect(xaml).toContain('Foreground="#f0eee9"');
  expect(xaml).toContain('FontSize="15"');
  expect(xaml).toContain('Foreground="#7c7a74"');
  expect(xaml).toContain('Foreground="#c8c5bd"');
  expect(xaml).toContain('Foreground="#82807a"');
  expect(xaml).toContain('Foreground="#a8a59e"');
  expect(xaml).toContain('Value="#363634"');
  expect(xaml).toContain('Value="#eceae4"');
  expect(xaml).toContain('Value="#181817"');
  expect(xaml).toContain('CornerRadius="9"');

  // Required named elements
  for (const name of [
    'Root', 'Card', 'CardGrid', 'Mark', 'Headline',
    'Bullet1Bold', 'Bullet1Rest', 'Bullet2Bold', 'Bullet2Rest', 'Bullet3Bold', 'Bullet3Rest',
    'Footer', 'FooterPrefix', 'BillingLink', 'BillingLinkText', 'FooterSuffix',
    'ButtonsPanel', 'DismissBtn', 'CtaBtn', 'MascotBox', 'Mascot',
  ]) {
    expect(xaml).toContain(`Name="${name}"`);
  }

  // Perched 23x17 mascot scaled to 42x31 at top-right 24pt from right edge
  expect(xaml).toContain('Width="42"');
  expect(xaml).toContain('Height="31"');
  expect(xaml).toContain('Margin="0,0,24,0"');
  expect(xaml).toContain('<Canvas Name="Mascot" Width="23" Height="17">');
  for (const rect of [
    '<Rectangle Canvas.Left="7" Canvas.Top="1" Width="9" Height="4" Fill="#f0eee9"/>',
    '<Rectangle Canvas.Left="9" Canvas.Top="0" Width="5" Height="1" Fill="#f0eee9"/>',
    '<Rectangle Canvas.Left="6" Canvas.Top="2" Width="11" Height="3" Fill="#f0eee9"/>',
    '<Rectangle Canvas.Left="8" Canvas.Top="3" Width="3" Height="1" Fill="#d97757"/>',
    '<Rectangle Canvas.Left="6" Canvas.Top="7" Width="10" Height="7" Fill="#d97757"/>',
    '<Rectangle Canvas.Left="4" Canvas.Top="9" Width="2" Height="3" Fill="#d97757"/>',
    '<Rectangle Canvas.Left="16" Canvas.Top="9" Width="2" Height="2" Fill="#d97757"/>',
    '<Rectangle Canvas.Left="8" Canvas.Top="9" Width="1" Height="2" Fill="#1c1c1b"/>',
    '<Rectangle Canvas.Left="13" Canvas.Top="9" Width="1" Height="2" Fill="#1c1c1b"/>',
    '<Rectangle Canvas.Left="7" Canvas.Top="14" Width="2" Height="3" Fill="#c26344"/>',
    '<Rectangle Canvas.Left="10" Canvas.Top="14" Width="2" Height="3" Fill="#c26344"/>',
    '<Rectangle Canvas.Left="13" Canvas.Top="14" Width="2" Height="3" Fill="#c26344"/>',
  ]) {
    expect(xaml).toContain(rect);
  }
});

test('PowerShell script enforces ASCII CLI contract, ConfirmStart handshake, phase traps, and UWP alias', () => {
  expect(ps1).not.toMatch(/\?from=|utm_|renewal_source=/);
  expect(ps1).not.toContain('skills/2026');
  expect(ps1).not.toContain('WrappedWindow');

  // Exact CLI params
  for (const param of [
    '[switch]$ConfirmStart',
    "[ValidateSet('Claude','Codex')][string]$Client",
    '[int]$ParentId',
    "[ValidateSet('billing','connect')][string]$Track = 'billing'",
    "[ValidateSet('H1','H2')][string]$HeaderArm = 'H1'",
    "[ValidateSet('keep_syncing','add_card')][string]$CtaArm = 'keep_syncing'",
    '[int]$Memories = 0',
    '[int]$DaysLeft = 0',
    "[string]$EndsAtDate = ''",
    '[switch]$CheckLayout',
  ]) {
    expect(ps1).toContain(param);
  }

  // ConfirmStart handshake & pre-show phase traps
  expect(ps1).toContain("[Console]::Out.WriteLine('ready')");
  expect(ps1).toContain("[Console]::In.ReadLine() -cne 'proceed'");
  expect(ps1).toContain("$startupPhase = 'load'");
  expect(ps1).toContain("$startupPhase = 'layout'");
  expect(ps1).toContain("$startupPhase = 'window'");
  expect(ps1).toContain('[Console]::WriteLine("failed $startupPhase")');

  // UWP ChatGPT alias for Codex
  expect(ps1).toContain('GetPackageFamilyName');
  expect(ps1).toContain("if ($Expected -ne 'Codex' -or $Actual -ne 'ChatGPT') { return $false }");
  expect(ps1).toContain("'OpenAI.Codex_2p2nqsd0c76g0'");

  // Asset loading safely falls back if missing without failing load phase
  expect(ps1).toContain("Join-Path $PSScriptRoot '..\\assets\\cmem-mark.png'");
  expect(ps1).toContain('[Windows.Media.Imaging.BitmapCacheOption]::OnLoad');
  expect(ps1).toContain("$ui.Mark.Visibility = 'Collapsed'");

  // Balanced braces in PS1
  let braces = 0;
  for (const ch of ps1) {
    if (ch === '{') braces++;
    else if (ch === '}') braces--;
    expect(braces).toBeGreaterThanOrEqual(0);
  }
  expect(braces).toBe(0);
});

test('PowerShell script encodes exact Track 1 & Track 2 copy, UTC date formatting, and DPI scaling', () => {
  // Track 1 headers & B1 bullets & CTAs & footer
  expect(ps1).toContain('Turn $memoriesFormatted local memories into one brain across every AI.');
  expect(ps1).toContain('Give every AI the same $memoriesFormatted memories $clientLabel already has.');
  expect(ps1).toContain('Stop re-teaching every AI how you think');
  expect(ps1).toContain('One searchable timeline across all your agents');
  expect(ps1).toContain('Own your memory across whatever AI comes next');
  expect(ps1).toContain('`$0 today (`$12/mo after) in ');
  expect(ps1).toContain("'Keep syncing'");
  expect(ps1).toContain("'Add a card'");
  expect(ps1).toContain("'Not now'");
  expect(ps1).toContain("'Billing'");

  // Track 2 copy & Billing link removal
  expect(ps1).toContain("'Finish connecting this computer'");
  expect(ps1).toContain("Sync this computer's local memories");
  expect(ps1).toContain('Share context across every agent');
  expect(ps1).toContain('Takes less than a minute');
  expect(ps1).toContain("'Your Cloud Sync account is ready · Local memories always stay free.'");
  expect(ps1).toContain("'Finish connecting'");
  expect(ps1).toContain('[void]$ui.Footer.Inlines.Remove($ui.BillingLink)');
  expect(ps1).toContain('[void]$ui.Footer.Inlines.Remove($ui.FooterSuffix)');

  // UTC MMM d & DaysLeft labels
  expect(ps1).toContain("'yyyy-MM-dd'");
  expect(ps1).toContain("[Globalization.DateTimeStyles]::AssumeUniversal -bor [Globalization.DateTimeStyles]::AdjustToUniversal");
  expect(ps1).toContain("$dt.ToString('MMM d', [Globalization.CultureInfo]::InvariantCulture)");
  expect(ps1).toContain("'ends today'");
  expect(ps1).toContain("'1 day left'");
  expect(ps1).toContain('"$Days days left"');

  // DPI scaling & responsive wide/narrow layout
  expect(ps1).toContain('TransformFromDevice.M11');
  expect(ps1).toContain('WorkingArea');
  expect(ps1).toContain('$Width -ge 680');
  expect(ps1).toContain('$availWidth -lt 320');
  expect(ps1).toContain('[Math]::Min(738.0, $availWidth)');
  expect(ps1).toContain('$BoundsBottom * $Scale - $PanelHeight - 84');

  // Exact protocol output tokens
  for (const token of ["'visible'", "'cta'", "'dismiss'", "'billing'", "'shown'", "'skip'", "'not_foreground'", "'no_window'"]) {
    expect(ps1).toContain(token);
  }
});

test('PowerShell script hardens startupPhase clearing, parent process lookup/tick, and CompositionTarget null guard', () => {
  // 1. $startupPhase = 'window' stays active across Show()/Start()/PushFrame() and is cleared
  // ONLY inside Confirm-CloudSyncRender after 'visible' is flushed.
  const confirmMatch = ps1.match(/function Confirm-CloudSyncRender\b[\s\S]*?\n\}/);
  expect(confirmMatch).not.toBeNull();
  const confirmBody = confirmMatch![0];
  const visibleIdx = confirmBody.indexOf("[Console]::WriteLine('visible')");
  const flushIdx = confirmBody.indexOf('[Console]::Out.Flush()');
  const clearMatch = confirmBody.match(/\$(?:script:)?startupPhase\s*=\s*\$null/);
  expect(visibleIdx).toBeGreaterThan(-1);
  expect(flushIdx).toBeGreaterThan(visibleIdx);
  expect(clearMatch).not.toBeNull();
  expect(clearMatch!.index!).toBeGreaterThan(flushIdx);

  // Nowhere else in the script may clear $startupPhase (in particular, never before $window.Show()).
  const allClears = ps1.match(/\$(?:script:)?startupPhase\s*=\s*\$null/g) ?? [];
  expect(allClears).toHaveLength(1);
  const windowPhaseIdx = ps1.indexOf("$startupPhase = 'window'");
  const showIdx = ps1.indexOf('$window.Show()', windowPhaseIdx);
  const pushFrameIdx = ps1.indexOf('[Windows.Threading.Dispatcher]::PushFrame($loop)', windowPhaseIdx);
  expect(windowPhaseIdx).toBeGreaterThan(-1);
  expect(showIdx).toBeGreaterThan(windowPhaseIdx);
  expect(pushFrameIdx).toBeGreaterThan(showIdx);
  expect(ps1.slice(windowPhaseIdx, pushFrameIdx)).not.toMatch(/startupPhase\s*=\s*\$null/);

  // 2. GetProcessById and HasExited are wrapped in try/catch so exited/denied parent closes cleanly with skip/0.
  expect(ps1).toMatch(
    /try\s*\{[\s\S]*?\[System\.Diagnostics\.Process\]::GetProcessById\(\$ParentId\)[\s\S]*?\}\s*catch\s*\{[\s\S]*?return\s+'skip'[\s\S]*?\}/
  );
  const tickMatch = ps1.match(/\$timer\.Add_Tick\(\{[\s\S]*?\n\}\)/);
  expect(tickMatch).not.toBeNull();
  const tickBody = tickMatch![0];
  expect(tickBody).toMatch(
    /try\s*\{[\s\S]*?\$parentProcess\.HasExited[\s\S]*?\}\s*catch\s*\{[\s\S]*?\$parentAlive\s*=\s*\$false[\s\S]*?\}/
  );

  // 3. HwndSource.FromHwnd($handle) and .CompositionTarget are null-guarded with 1.0 fallback.
  expect(ps1).not.toContain('FromHwnd($handle).CompositionTarget.TransformFromDevice');
  expect(ps1).toMatch(/\$hwndSource\s*=\s*\[Windows\.Interop\.HwndSource\]::FromHwnd\(\$handle\)/);
  expect(ps1).toMatch(/\$hwndSource\s*-and\s*\$hwndSource\.CompositionTarget/);
  expect(ps1).toMatch(/else\s*\{\s*1\.0\s*\}/);
});

test.skipIf(process.platform !== 'win32')('Windows PowerShell executes -CheckLayout, -ConfirmStart rejection, DPI math, and owner checks', () => {
  const ps = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');

  for (const args of [
    ['-Track', 'billing', '-Client', 'Claude', '-HeaderArm', 'H1', '-CtaArm', 'keep_syncing', '-Memories', '4210', '-DaysLeft', '6', '-EndsAtDate', '2026-12-31', '-CheckLayout'],
    ['-Track', 'billing', '-Client', 'Codex', '-HeaderArm', 'H2', '-CtaArm', 'add_card', '-Memories', '120', '-DaysLeft', '1', '-EndsAtDate', '2026-12-31', '-CheckLayout'],
    ['-Track', 'connect', '-Client', 'Claude', '-Memories', '0', '-CheckLayout'],
  ]) {
    const res = spawnSync(ps, ['-NoLogo', '-NoProfile', '-NonInteractive', '-STA', '-File', ps1Path, ...args], {
      encoding: 'utf8',
      timeout: 20000,
    });
    expect(res.status).toBe(0);
    expect(res.stdout.trim()).toMatch(/^ready \d+$/);
  }

  // ConfirmStart rejects invalid handshake token
  const denied = spawnSync(ps, ['-NoLogo', '-NoProfile', '-NonInteractive', '-STA', '-File', ps1Path, '-ConfirmStart', '-CheckLayout'], {
    input: 'other\n',
    encoding: 'utf8',
    timeout: 20000,
  });
  expect(denied.status).toBe(1);
  expect(denied.stdout.trim()).toBe('ready');

  // Verify DPI scaling math (100%, 125%, 150%) & UTC date/days formatting & owner checks
  const inlineCheck = `
    $null = . '${ps1Path.replace(/'/g, "''")}' -Client Codex -Track billing -CheckLayout -Memories 4210 -DaysLeft 6 -EndsAtDate '2026-12-31'
    if ((Format-CloudSyncEndDate '2026-12-31') -ne 'Dec 31') { throw 'Date mismatch' }
    if ((Format-CloudSyncDaysLeft 0) -ne 'ends today') { throw '0 days mismatch' }
    if ((Format-CloudSyncDaysLeft 1) -ne '1 day left') { throw '1 day mismatch' }
    if ((Format-CloudSyncDaysLeft 6) -ne '6 days left') { throw '6 days mismatch' }
    $p100 = Get-CloudSyncPlacement 0 0 1920 1040 1.0 210
    $p125 = Get-CloudSyncPlacement 0 0 1920 1040 0.8 210
    $p150 = Get-CloudSyncPlacement 0 0 1920 1040 (1.0/1.5) 210
    $pNarrow = Get-CloudSyncPlacement 0 0 900 1040 (1.0/1.5) 260
    if ($p100.Width -ne 738 -or -not $p100.Wide) { throw '100% DPI failed' }
    if ($p125.Width -ne 738 -or -not $p125.Wide) { throw '125% DPI failed' }
    if ($p150.Width -ne 738 -or -not $p150.Wide) { throw '150% DPI failed' }
    if ($pNarrow.Width -ne 560 -or $pNarrow.Wide) { throw 'Narrow DPI layout failed' }
    Write-Output 'ok'
  `;
  const dpiRes = spawnSync(ps, ['-NoLogo', '-NoProfile', '-NonInteractive', '-STA', '-Command', inlineCheck], {
    encoding: 'utf8',
    timeout: 20000,
  });
  expect(dpiRes.status).toBe(0);
  expect(dpiRes.stdout.trim()).toBe('ok');
}, 60000);
