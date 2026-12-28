# Local WPF view. Keep the agent in focus until an explicit click.
param(
    [ValidateSet('Claude','Codex','WindowsTerminal','wezterm-gui')][string]$Client,
    [string]$Headline, [string]$Summary,
    [ValidateSet('startup','compact')][string]$Layout,
    [ValidateSet('wrapped','personal-ai')][string]$Look = 'wrapped',
    [int]$ParentId,
    [ValidatePattern('^([\w-]{11})?$')][string]$Film = '',
    [ValidateRange(0,65535)][int]$WorkerPort = 0,
    [switch]$FocusRecap,
    [switch]$ConfirmStart,
    [switch]$CheckLayout
)
$ErrorActionPreference = 'Stop'
# The detached helper can distinguish a failed start from a lost result.
# Direct invocations and older launchers do not use a control pipe.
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
public static class WrappedWindow {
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
            // PACKAGE_FAMILY_NAME_MAX_LENGTH plus the terminator.
            uint size = 65;
            var name = new System.Text.StringBuilder((int)size);
            return GetPackageFamilyName(process, ref size, name) == 0 ? name.ToString() : null;
        } finally {
            CloseHandle(process);
        }
    }
}
'@
function Get-WrappedOwnerFamily([uint32]$Id) {
    [WrappedWindow]::PackageFamily($Id)
}
function Test-WrappedOwner([string]$Expected, [string]$Actual, [uint32]$Id) {
    if (!$Id -or !$Expected -or !$Actual) { return $false }
    if ($Actual -eq $Expected) { return $true }
    # The Windows Store Codex update renamed its desktop executable. Only
    # accept this alias for the Codex package that owns the foreground HWND.
    if ($Expected -ne 'Codex' -or $Actual -ne 'ChatGPT') { return $false }
    try { return (Get-WrappedOwnerFamily $Id) -ceq 'OpenAI.Codex_2p2nqsd0c76g0' }
    catch { return $false }
}
$ownerWindow = [WrappedWindow]::GetForegroundWindow()
if (!$CheckLayout) {
    [uint32]$ownerId = 0
    [void][WrappedWindow]::GetWindowThreadProcessId($ownerWindow, [ref]$ownerId)
    # The owner can exit between the window lookup and Get-Process.
    if (!$ownerId -or !$Client) { return 'not_foreground' }
    $ownerName = (Get-Process -Id $ownerId -ErrorAction SilentlyContinue).ProcessName
    if (!(Test-WrappedOwner $Client $ownerName $ownerId)) { return 'not_foreground' }
}
# Only static packaged markup is loaded. User counts are assigned as plain text.
$startupPhase = 'layout'
$window = [Windows.Markup.XamlReader]::Parse([IO.File]::ReadAllText((Join-Path $PSScriptRoot 'windows-panel.xaml')))
$ui = @{}
foreach ($name in 'Card','Heading','Art','Stats','Count','Keys','Thread','Recap','Dismiss') {
    $ui[$name] = $window.FindName($name)
    if (!$ui[$name]) { throw "Missing element $name" }
}
# What each invitation looks like and says on its controls. This file stays
# ASCII: Windows PowerShell reads a script without a BOM in the local code page.
$enter = [string][char]0x21b5
$leave = [string][char]0x2197
$words = if ($Look -eq 'personal-ai') { @{
    Command = '/me'; Codex = '$claude-mem:me'; Strip = 'Personal AI'; Accent = 'Warm'; Quiet = '#eadbd0'; Mark = 'picture-cards.json'
    Dots = '#ff8a4c', '#fff6ea', '#6fae8f'
    Open = 'Open mine'; OpenKeys = "Open /me $enter"; Thread = "Watch  $leave"; ThreadKeys = "Watch  $enter"
} } else { @{
    Command = '/2026'; Codex = '$claude-mem:2026'; Strip = ([string][char]0x2744) + '  Wrapped'; Accent = 'Foil'; Quiet = '#cfd4e6'; Mark = 'winter-mark.json'
    Dots = '#ff9430', '#ffffff', '#7affb3'
    Open = 'View recap'; OpenKeys = "Recap /2026 $enter"; Thread = "Our year on X  $leave"; ThreadKeys = "Open X  $enter"
} }
$accent = $window.Resources[$words.Accent]
if ($Look -eq 'personal-ai') {
    # The markup holds Wrapped's look. Change only colors and words.
    $window.Title = 'Claude-Mem Personal AI'
    $ui.Card.BorderBrush = $accent
    $ui.Card.Background = $window.Resources['Ember']
    $ui.Count.Foreground = $accent
    $ui.Count.TextTrimming = 'CharacterEllipsis'
    $ui.Recap.Background = $accent
    $ui.Recap.Foreground = '#2a1410'
    $ui.Thread.Foreground = '#ffbd7a'
    $ui.Thread.Content = $words.Thread
    $ui.Thread.ToolTip = 'Watch what a Personal AI is (Enter)'
    $ui.Recap.ToolTip = 'Make your private folder and open your page (/me then Enter)'
    $ui.Dismiss.ToolTip = 'Hide this invitation for good on this profile (Esc)'
    $ui.Keys.ToolTip = 'Click for shortcuts. Enter opens the video, /me then Enter opens yours, Esc hides this for good.'
    [Windows.Automation.AutomationProperties]::SetName($ui.Dismiss, 'Hide this invitation permanently')
    [Windows.Automation.AutomationProperties]::SetName($ui.Keys, 'Personal AI shortcuts. Enter opens the video, /me then Enter opens yours, Escape hides this permanently.')
}
$ui.Heading.Text = $Headline
$ui.Count.Text = $Summary
$compact = $Layout -eq 'compact'
if ($compact) {
    $ui.Card.Height = 52
    $ui.Heading.Text = $words.Strip
    $ui.Heading.Foreground = $accent
    $ui.Heading.FontSize = 14
    $ui.Heading.Width = 102
    [Windows.Controls.Canvas]::SetLeft($ui.Heading, 15)
    [Windows.Controls.Canvas]::SetTop($ui.Heading, 13)
    $ui.Count.Foreground = $words.Quiet
    [Windows.Controls.Canvas]::SetLeft($ui.Stats, 119)
    [Windows.Controls.Canvas]::SetTop($ui.Stats, 10)
    [Windows.Controls.Canvas]::SetTop($ui.Dismiss, 9)
    foreach ($button in $ui.Recap,$ui.Thread) {
        $button.Height = 32
        [Windows.Controls.Canvas]::SetTop($button, 7)
    }
} else {
    $dots = [IO.File]::ReadAllText((Join-Path $PSScriptRoot "..\assets\$($words.Mark)")) | ConvertFrom-Json
    $colors = @($accent) + $words.Dots
    $layers = foreach ($color in $colors) {
        $layer = [Windows.Shapes.Path]::new()
        $layer.Fill = $color
        $layer.Data = [Windows.Media.GeometryGroup]::new()
        $layer.Data.FillRule = 'Nonzero'
        [void]$ui.Art.Children.Add($layer)
        $layer
    }
    foreach ($dot in $dots) {
        $r = [Windows.Rect]::new(2+$dot[0], 1+$dot[1], 1.15, 1.15)
        $layers[$dot[2]].Data.Children.Add([Windows.Media.RectangleGeometry]::new($r))
    }
    foreach ($layer in $layers) { $layer.Data.Freeze() }
    if ([Windows.SystemParameters]::ClientAreaAnimation) {
        $ui.Art.RenderTransform = [Windows.Media.TranslateTransform]::new()
        $bob = [Windows.Media.Animation.DoubleAnimation]::new()
        $bob.From = -3; $bob.To = 3; $bob.Duration = [TimeSpan]::FromSeconds(0.56)
        $bob.AutoReverse = $true; $bob.RepeatBehavior = [Windows.Media.Animation.RepeatBehavior]::Forever
        $bob.EasingFunction = [Windows.Media.Animation.SineEase]::new()
        $ui.Art.RenderTransform.BeginAnimation([Windows.Media.TranslateTransform]::YProperty,$bob)
        for ($i = 0; $Look -eq 'wrapped' -and $i -lt 9; $i++) {
            $flake = [Windows.Controls.TextBlock]::new()
            $flake.Text = if ($i % 3) { '.' } else { [char]0x2744 }
            $flake.Foreground = '#acf0ff'; $flake.FontSize = 9
            [Windows.Controls.Canvas]::SetLeft($flake, -7 + ($i * 29 % 78))
            $fall = [Windows.Media.Animation.DoubleAnimation]::new()
            $fall.From = -4; $fall.To = 70; $fall.Duration = [TimeSpan]::FromSeconds(4.48)
            $fall.BeginTime = [TimeSpan]::FromSeconds(-($i*17 % 74)*4.48/74)
            $fall.RepeatBehavior = [Windows.Media.Animation.RepeatBehavior]::Forever
            $flake.BeginAnimation([Windows.Controls.Canvas]::TopProperty, $fall)
            [void]$ui.Art.Children.Add($flake)
        }
    }
}
$recapTitle = if ($FocusRecap) { 'Reveal my 2026' } else { $words.Open }
$recapSize = if ($FocusRecap) { 13 } else { 14 }
$ui.Recap.Content = $recapTitle
$ui.Recap.FontSize = $recapSize
if ($FocusRecap) { $ui.Thread.Visibility = 'Collapsed' }
# Watch opens a small player where the invitation was. WPF's own web view is
# Internet Explorer, which YouTube refuses, so Edge shows the film in a plain
# window of its own, from a page this computer's worker serves. When that can't
# work, the helper opens the film's page instead. Nothing is loaded before the
# press.
function Start-WrappedFilm {
    try {
        if (!$Film -or !$WorkerPort) { return $false }
        $edge = foreach ($hive in 'HKLM:','HKCU:') {
            (Get-ItemProperty "$hive\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\msedge.exe" -ErrorAction SilentlyContinue).'(default)'
        }
        $edge = @($edge | Where-Object { $_ -and [IO.File]::Exists($_) })[0]
        if (!$edge) { return $false }
        $page = "http://localhost:$WorkerPort/personal-ai/film.html"
        $check = [Net.WebRequest]::Create($page)
        # The worker can still be busy with the session that just started.
        $check.Timeout = 8000; $check.Proxy = $null
        $check.GetResponse().Close()
        $area = [Windows.Forms.Screen]::FromHandle($ownerWindow).WorkingArea
        $wide = [int][Math]::Min(720, $area.Width*$scale-40)
        $high = [int][Math]::Min($wide*9/16+40, $area.Height*$scale-40)
        $left = [int]($window.Left+$window.Width/2-$wide/2)
        $top = [int][Math]::Max($area.Top*$scale+8, $window.Top+$window.Height-$high)
        # A profile of its own, so the size and place hold while Edge is open
        # and no sign-in, history or extension comes along.
        $profile = Join-Path ([IO.Path]::GetTempPath()) 'claude-mem-film'
        [void](Start-Process -FilePath $edge -PassThru -ArgumentList "--app=$page#$Film", "--user-data-dir=`"$profile`"",
            "--window-size=$wide,$high", "--window-position=$left,$top", '--no-first-run', '--no-default-browser-check',
            '--disable-extensions', '--disable-sync', '--autoplay-policy=no-user-gesture-required')
        return $true
    } catch { return $false }
}
function Get-WatchChoice { if (Start-WrappedFilm) { 'watched' } else { 'thread' } }
$ui.Thread.Add_Click({ $window.Tag = Get-WatchChoice; $window.Close() })
$ui.Recap.Add_Click({ $window.Tag = 'open'; $window.Close() })
$ui.Dismiss.Add_Click({ $window.Tag = 'dismiss'; $window.Close() })
$ui.Keys.Add_GotKeyboardFocus({
    $ui.Thread.Visibility = 'Visible'
    $ui.Count.Visibility = 'Hidden'
    $ui.Thread.Content = $words.ThreadKeys
    $ui.Recap.Content = $words.OpenKeys
    $ui.Recap.FontSize = 12
    $ui.Dismiss.Content = 'Esc'; $ui.Dismiss.FontSize = 11
})
$ui.Keys.Add_LostKeyboardFocus({
    $ui.Keys.Clear(); $ui.Count.Visibility = 'Visible'
    $ui.Thread.Content = $words.Thread
    $ui.Recap.Content = $recapTitle; $ui.Recap.FontSize = $recapSize
    $ui.Dismiss.Content = [char]0xd7; $ui.Dismiss.FontSize = 18
})
# Handle the preview before the text editor can consume Return. Only the
# shortcut field owns these keys, never a button or the host's composer.
$window.Add_PreviewKeyDown({
    param($sender, $keyArgs)
    if ($keyArgs.OriginalSource -ne $ui.Keys) { return }
    if ($keyArgs.KeyboardDevice.Modifiers -ne [Windows.Input.ModifierKeys]::None) { return }
    if ($keyArgs.Key -eq [Windows.Input.Key]::Escape) { $window.Tag = 'dismiss' }
    elseif ($keyArgs.Key -eq [Windows.Input.Key]::Return) {
        $keyArgs.Handled = $true
        $typed = $ui.Keys.Text
        if (!$typed) { $window.Tag = Get-WatchChoice }
        elseif ($typed -ceq $words.Command -or ($Client -ne 'Claude' -and $typed -ceq $words.Codex)) { $window.Tag = 'open' }
    }
    if ($window.Tag) { $keyArgs.Handled = $true; $window.Close() }
})
function Update-WrappedWindow([bool]$exists, [bool]$foreground) {
    if (!$exists) { $window.Close(); return }
    if (!$foreground -and $window.IsVisible) { $window.Hide() }
    elseif ($foreground -and !$window.IsVisible) { $window.Show() }
}
$display = @{ Shown = $false }
function Confirm-WrappedRender([bool]$foreground) {
    if (!$display.Shown -and $window.IsVisible -and $foreground) {
        $display.Shown = $true
        [Console]::WriteLine('visible')
        [Console]::Out.Flush()
    }
}
if ($CheckLayout) {
    $window.Content.Measure([Windows.Size]::new(738,$ui.Card.Height))
    return "ready $($ui.Card.Height)"
}
$startupPhase = 'window'
$bounds = [Windows.Forms.Screen]::FromHandle($ownerWindow).WorkingArea
$helper = [Windows.Interop.WindowInteropHelper]::new($window)
$handle = $helper.EnsureHandle()
$scale = [Windows.Interop.HwndSource]::FromHwnd($handle).CompositionTarget.TransformFromDevice.M11
$window.Width = [Math]::Min(738.0,$bounds.Width*$scale-40)
$window.Height = $ui.Card.Height*$window.Width/738
$window.Left = ($bounds.Left+$bounds.Width/2)*$scale-$window.Width/2
$window.Top = $bounds.Bottom*$scale-$window.Height-84
$parentProcess = if ($ParentId) { [Diagnostics.Process]::GetProcessById($ParentId) }
$timer = [Windows.Threading.DispatcherTimer]::new()
$timer.Interval = [TimeSpan]::FromMilliseconds(125)
$timer.Add_Tick({
    [uint32]$currentOwner = 0
    [void][WrappedWindow]::GetWindowThreadProcessId($ownerWindow, [ref]$currentOwner)
    $front = [WrappedWindow]::GetForegroundWindow()
    $exists = $currentOwner -eq $ownerId -and (!$parentProcess -or !$parentProcess.HasExited)
    $foreground = $front -eq $ownerWindow -or ($window.IsVisible -and $front -eq $handle)
    Update-WrappedWindow ($exists -and ($display.Shown -or $foreground)) $foreground
})
$loop = [Windows.Threading.DispatcherFrame]::new()
$window.Add_Closed({ $timer.Stop(); $loop.Continue = $false })
[uint32]$verifiedOwner = 0
[void][WrappedWindow]::GetWindowThreadProcessId($ownerWindow, [ref]$verifiedOwner)
if ($verifiedOwner -ne $ownerId -or [WrappedWindow]::GetForegroundWindow() -ne $ownerWindow) { return 'not_foreground' }
$window.Add_ContentRendered({
    $front = [WrappedWindow]::GetForegroundWindow()
    Confirm-WrappedRender ($front -eq $ownerWindow -or $front -eq $handle)
})
$startupPhase = $null
$window.Show()
$timer.Start()
[Windows.Threading.Dispatcher]::PushFrame($loop)
if ($window.Tag) { Write-Output $window.Tag }
elseif ($display.Shown) { Write-Output 'shown' }
else { Write-Output 'skip' }
