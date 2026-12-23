# Local WPF view for CMEM Cloud Sync. Keep the agent in focus until an explicit click.
param(
    [switch]$ConfirmStart,
    [ValidateSet('Claude','Codex')][string]$Client,
    [int]$ParentId,
    [ValidateSet('billing','connect')][string]$Track = 'billing',
    [ValidateSet('H1','H2')][string]$HeaderArm = 'H1',
    [ValidateSet('keep_syncing','add_card')][string]$CtaArm = 'keep_syncing',
    [int]$Memories = 0,
    [int]$DaysLeft = 0,
    [string]$EndsAtDate = '',
    [switch]$CheckLayout
)
$ErrorActionPreference = 'Stop'
# The detached helper can distinguish a failed start from a lost result.
if ($ConfirmStart) {
    [Console]::Out.WriteLine('ready')
    [Console]::Out.Flush()
    if ([Console]::In.ReadLine() -cne 'proceed') { exit 1 }
}
# Only report failures known to precede Show(). Never copy exception details,
# policy text or paths into the helper protocol. CheckLayout keeps test errors.
$startupPhase = 'load'
trap {
    if ($CheckLayout -or !$startupPhase) { break }
    [Console]::WriteLine("failed $startupPhase")
    [Console]::Out.Flush()
    exit 1
}
Add-Type -AssemblyName PresentationFramework, PresentationCore, WindowsBase, System.Windows.Forms
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class CloudSyncWindow {
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr window, out uint owner);
    [DllImport("kernel32.dll")] private static extern IntPtr OpenProcess(uint access, bool inherit, uint id);
    [DllImport("kernel32.dll")] private static extern bool CloseHandle(IntPtr handle);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
    private static extern int GetPackageFamilyName(IntPtr process, ref uint size, System.Text.StringBuilder name);

    public static string PackageFamily(uint id) {
        const uint PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
        IntPtr process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, id);
        if (process == IntPtr.Zero) return null;
        try {
            uint size = 65;
            var name = new System.Text.StringBuilder((int)size);
            return GetPackageFamilyName(process, ref size, name) == 0 ? name.ToString() : null;
        } finally {
            CloseHandle(process);
        }
    }
}
'@
function Get-CloudSyncOwnerFamily([uint32]$Id) {
    [CloudSyncWindow]::PackageFamily($Id)
}
function Test-CloudSyncOwner([string]$Expected, [string]$Actual, [uint32]$Id) {
    if (!$Id -or !$Expected -or !$Actual) { return $false }
    if ($Actual -eq $Expected) { return $true }
    # The Windows Store Codex update renamed its desktop executable to ChatGPT.
    # Only accept this alias for the Codex package that owns the foreground HWND.
    if ($Expected -ne 'Codex' -or $Actual -ne 'ChatGPT') { return $false }
    try { return (Get-CloudSyncOwnerFamily $Id) -ceq 'OpenAI.Codex_2p2nqsd0c76g0' }
    catch { return $false }
}
function Format-CloudSyncEndDate([string]$IsoDate) {
    if (!$IsoDate) { return '' }
    try {
        $dt = [DateTime]::ParseExact(
            $IsoDate,
            'yyyy-MM-dd',
            [Globalization.CultureInfo]::InvariantCulture,
            [Globalization.DateTimeStyles]::AssumeUniversal -bor [Globalization.DateTimeStyles]::AdjustToUniversal
        )
        return $dt.ToString('MMM d', [Globalization.CultureInfo]::InvariantCulture)
    } catch {
        return $IsoDate
    }
}
function Format-CloudSyncDaysLeft([int]$Days) {
    if ($Days -le 0) { return 'ends today' }
    if ($Days -eq 1) { return '1 day left' }
    return "$Days days left"
}
function Get-CloudSyncPlacement([double]$BoundsLeft, [double]$BoundsTop, [double]$BoundsWidth, [double]$BoundsBottom, [double]$Scale, [double]$PanelHeight) {
    $availWidth = [Math]::Floor($BoundsWidth * $Scale - 40)
    if ($availWidth -lt 320) { return $null }
    $panelWidth = [Math]::Min(738.0, $availWidth)
    $left = ($BoundsLeft + $BoundsWidth / 2) * $Scale - $panelWidth / 2
    $top = $BoundsBottom * $Scale - $PanelHeight - 84
    if ($top -lt ($BoundsTop * $Scale)) { return $null }
    return @{
        Width = $panelWidth
        Left = $left
        Top = $top
        Wide = ($panelWidth -ge 680)
    }
}

$ownerWindow = [CloudSyncWindow]::GetForegroundWindow()
if (!$CheckLayout) {
    [uint32]$ownerId = 0
    [void][CloudSyncWindow]::GetWindowThreadProcessId($ownerWindow, [ref]$ownerId)
    if (!$ownerId -or !$Client) { return 'not_foreground' }
    $ownerName = (Get-Process -Id $ownerId -ErrorAction SilentlyContinue).ProcessName
    if (!(Test-CloudSyncOwner $Client $ownerName $ownerId)) { return 'not_foreground' }
}

$startupPhase = 'layout'
$window = [Windows.Markup.XamlReader]::Parse([IO.File]::ReadAllText((Join-Path $PSScriptRoot 'windows-panel.xaml')))
$ui = @{}
foreach ($name in @(
    'Root','Card','CardGrid','Mark','Headline',
    'Bullet1Bold','Bullet1Rest','Bullet2Bold','Bullet2Rest','Bullet3Bold','Bullet3Rest',
    'Footer','FooterPrefix','BillingLink','BillingLinkText','FooterSuffix',
    'ButtonsPanel','DismissBtn','CtaBtn'
)) {
    $ui[$name] = $window.FindName($name)
    if (!$ui[$name]) { throw "Missing element $name" }
}

$markFile = Join-Path $PSScriptRoot '..\assets\cmem-mark.png'
if ([IO.File]::Exists($markFile)) {
    $bmp = [Windows.Media.Imaging.BitmapImage]::new()
    $bmp.BeginInit()
    $bmp.UriSource = [Uri]::new($markFile, [UriKind]::Absolute)
    $bmp.CacheOption = [Windows.Media.Imaging.BitmapCacheOption]::OnLoad
    $bmp.EndInit()
    $bmp.Freeze()
    $ui.Mark.Source = $bmp
} else {
    $ui.Mark.Visibility = 'Collapsed'
    $ui.Mark.Margin = [Windows.Thickness]::new(0)
}

$clientLabel = if ($Client) { $Client } else { 'Claude' }
$memoriesFormatted = ([Math]::Max(0, $Memories)).ToString('N0', [Globalization.CultureInfo]::InvariantCulture)
$ui.DismissBtn.Content = 'Not now'
[Windows.Automation.AutomationProperties]::SetName($ui.DismissBtn, 'Not now')

if ($Track -eq 'connect') {
    $ui.Headline.Text = 'Finish connecting this computer'
    $ui.Bullet1Bold.Text = "Sync this computer's local memories"
    $ui.Bullet1Rest.Text = ' — link this install so your work is backed up to Cloud Sync'
    $ui.Bullet2Bold.Text = 'Share context across every agent'
    $ui.Bullet2Rest.Text = ' — search the same timeline in Claude, Codex, ChatGPT, and Work View'
    $ui.Bullet3Bold.Text = 'Takes less than a minute'
    $ui.Bullet3Rest.Text = ' — approve this device in your browser to start syncing automatically'
    $ui.FooterPrefix.Text = 'Your Cloud Sync account is ready · Local memories always stay free.'
    [void]$ui.Footer.Inlines.Remove($ui.BillingLink)
    [void]$ui.Footer.Inlines.Remove($ui.FooterSuffix)
    $ui.CtaBtn.Content = 'Finish connecting'
    $ui.CtaBtn.ToolTip = 'Finish connecting'
    [Windows.Automation.AutomationProperties]::SetName($ui.CtaBtn, 'Finish connecting')
} else {
    $ui.Headline.Text = if ($HeaderArm -eq 'H2') {
        "Give every AI the same $memoriesFormatted memories $clientLabel already has."
    } else {
        "Turn $memoriesFormatted local memories into one brain across every AI."
    }
    $ui.Bullet1Bold.Text = 'Stop re-teaching every AI how you think'
    $ui.Bullet1Rest.Text = ' — your rules, style, and preferences follow you automatically'
    $ui.Bullet2Bold.Text = 'One searchable timeline across all your agents'
    $ui.Bullet2Rest.Text = ' — review every decision and fix in Work View from any browser or phone'
    $ui.Bullet3Bold.Text = 'Own your memory across whatever AI comes next'
    $ui.Bullet3Rest.Text = ' — months of context never stay trapped inside one app or laptop'

    $endLabel = Format-CloudSyncEndDate $EndsAtDate
    $daysLabel = Format-CloudSyncDaysLeft $DaysLeft
    $ui.FooterPrefix.Text = "Trial ends $endLabel ($daysLabel) · Local memories always stay free · `$0 today (`$12/mo after) in "
    $ui.BillingLinkText.Text = 'Billing'
    $ui.FooterSuffix.Text = '.'

    $ctaLabel = if ($CtaArm -eq 'add_card') { 'Add a card' } else { 'Keep syncing' }
    $ui.CtaBtn.Content = $ctaLabel
    $ui.CtaBtn.ToolTip = $ctaLabel
    [Windows.Automation.AutomationProperties]::SetName($ui.CtaBtn, $ctaLabel)
}

function Set-CloudSyncLayout([double]$Width) {
    $wide = $Width -ge 680
    if ($wide) {
        $ui.Card.Padding = [Windows.Thickness]::new(20, 16, 20, 16)
        [Windows.Controls.Grid]::SetColumn($ui.ButtonsPanel, 2)
        [Windows.Controls.Grid]::SetRow($ui.ButtonsPanel, 0)
        $ui.ButtonsPanel.VerticalAlignment = 'Center'
        $ui.ButtonsPanel.HorizontalAlignment = 'Right'
        $ui.ButtonsPanel.Margin = [Windows.Thickness]::new(16, 0, 0, 0)
    } else {
        $ui.Card.Padding = [Windows.Thickness]::new(16, 16, 16, 16)
        [Windows.Controls.Grid]::SetColumn($ui.ButtonsPanel, 1)
        [Windows.Controls.Grid]::SetRow($ui.ButtonsPanel, 1)
        $ui.ButtonsPanel.VerticalAlignment = 'Top'
        $ui.ButtonsPanel.HorizontalAlignment = 'Left'
        $ui.ButtonsPanel.Margin = [Windows.Thickness]::new(0, 14, 0, 0)
    }
}

$ui.CtaBtn.Add_Click({ $window.Tag = 'cta'; $window.Close() })
$ui.DismissBtn.Add_Click({ $window.Tag = 'dismiss'; $window.Close() })
$ui.BillingLink.Add_Click({ $window.Tag = 'billing'; $window.Close() })
$window.Add_PreviewKeyDown({
    param($sender, $keyArgs)
    if ($keyArgs.KeyboardDevice.Modifiers -ne [Windows.Input.ModifierKeys]::None) { return }
    if ($keyArgs.Key -eq [Windows.Input.Key]::Escape) {
        $keyArgs.Handled = $true
        $window.Tag = 'dismiss'
        $window.Close()
    }
})

function Update-CloudSyncWindow([bool]$exists, [bool]$foreground) {
    if (!$exists) { $window.Close(); return }
    if (!$foreground -and $window.IsVisible) { $window.Hide() }
    elseif ($foreground -and !$window.IsVisible) { $window.Show() }
}
$display = @{ Shown = $false }
function Confirm-CloudSyncRender([bool]$foreground) {
    if (!$display.Shown -and $window.IsVisible -and $foreground) {
        $display.Shown = $true
        [Console]::WriteLine('visible')
        [Console]::Out.Flush()
        $script:startupPhase = $null
    }
}

if ($CheckLayout) {
    Set-CloudSyncLayout 738
    $window.Width = 738
    $window.Content.Measure([Windows.Size]::new(738, [double]::PositiveInfinity))
    return "ready $([Math]::Ceiling($ui.Card.DesiredSize.Height))"
}

$startupPhase = 'window'
$bounds = [Windows.Forms.Screen]::FromHandle($ownerWindow).WorkingArea
$helper = [Windows.Interop.WindowInteropHelper]::new($window)
$handle = $helper.EnsureHandle()
$hwndSource = [Windows.Interop.HwndSource]::FromHwnd($handle)
$scale = if ($hwndSource -and $hwndSource.CompositionTarget) {
    $hwndSource.CompositionTarget.TransformFromDevice.M11
} else {
    1.0
}
$availWidth = [Math]::Floor($bounds.Width * $scale - 40)
if ($availWidth -lt 320) { return 'no_window' }
$panelWidth = [Math]::Min(738.0, $availWidth)
Set-CloudSyncLayout $panelWidth
$window.Width = $panelWidth
$window.Content.Measure([Windows.Size]::new($panelWidth, [double]::PositiveInfinity))
$panelHeight = [Math]::Ceiling($window.Content.DesiredSize.Height)
$place = Get-CloudSyncPlacement $bounds.Left $bounds.Top $bounds.Width $bounds.Bottom $scale $panelHeight
if (!$place) { return 'no_window' }
$window.Height = $panelHeight
$window.Left = $place.Left
$window.Top = $place.Top

$parentProcess = $null
if ($ParentId) {
    try {
        $parentProcess = [System.Diagnostics.Process]::GetProcessById($ParentId)
    } catch {
        return 'skip'
    }
}
$timer = [Windows.Threading.DispatcherTimer]::new()
$timer.Interval = [TimeSpan]::FromMilliseconds(125)
$timer.Add_Tick({
    [uint32]$currentOwner = 0
    [void][CloudSyncWindow]::GetWindowThreadProcessId($ownerWindow, [ref]$currentOwner)
    $front = [CloudSyncWindow]::GetForegroundWindow()
    $parentAlive = $true
    if ($parentProcess) {
        try {
            $parentAlive = !$parentProcess.HasExited
        } catch {
            $parentAlive = $false
        }
    }
    $exists = $currentOwner -eq $ownerId -and $parentAlive
    $foreground = $front -eq $ownerWindow -or ($window.IsVisible -and $front -eq $handle)
    Update-CloudSyncWindow ($exists -and ($display.Shown -or $foreground)) $foreground
})
$loop = [Windows.Threading.DispatcherFrame]::new()
$window.Add_Closed({ $timer.Stop(); $loop.Continue = $false })

[uint32]$verifiedOwner = 0
[void][CloudSyncWindow]::GetWindowThreadProcessId($ownerWindow, [ref]$verifiedOwner)
if ($verifiedOwner -ne $ownerId -or [CloudSyncWindow]::GetForegroundWindow() -ne $ownerWindow) { return 'not_foreground' }

$window.Add_ContentRendered({
    $front = [CloudSyncWindow]::GetForegroundWindow()
    Confirm-CloudSyncRender ($front -eq $ownerWindow -or $front -eq $handle)
})
$window.Show()
$timer.Start()
[Windows.Threading.Dispatcher]::PushFrame($loop)
if ($window.Tag) { Write-Output $window.Tag }
elseif ($display.Shown) { Write-Output 'shown' }
else { Write-Output 'skip' }
