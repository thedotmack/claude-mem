# Load the packaged controls and handlers without requiring a foreground agent.
# Use a fresh PowerShell process for each case. No browser or global input.
param([string]$Client, [string]$Layout, [string]$Action, [switch]$FocusRecap, [switch]$Handshake, [string]$FrameSeen, [string]$Look = 'wrapped')
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName PresentationCore
# Hosted runners can lack a hardware compositor. Keep the real window and
# routed events but use WPF's software renderer in this test process.
[Windows.Media.RenderOptions]::ProcessRenderMode = [Windows.Interop.RenderMode]::SoftwareOnly
$panel = Join-Path $PSScriptRoot '..\..\plugin\skills\2026\scripts\windows-panel.ps1'
if (!$Handshake) { [Console]::WriteLine("Loading $Client $Layout $Action") }
$ready = . $panel -Client $Client -Layout $Layout -CheckLayout -FocusRecap:$FocusRecap -ConfirmStart:$Handshake -Look $Look -Headline $(if ($Look -eq 'wrapped') { 'Wrapped' } else { 'Want your AI to know you?' }) -Summary $(if ($Look -eq 'wrapped') { '12 memories' } else { 'A private memory of you, on your computer.' })
$window.Width = 738
$window.Height = $ui.Card.Height
try {
    if ($Handshake) {
        # This test window never owns desktop focus. Supply foreground states
        # only to the packaged writer on an actual WPF ContentRendered event.
        $window.Topmost = $false
        if ($window.ShowActivated) { throw 'Test panel would activate' }
        $window.Left = -32000
        $window.Top = -32000
        $loop = [Windows.Threading.DispatcherFrame]::new()
        $deadline = [Windows.Threading.DispatcherTimer]::new()
        $deadline.Interval = [TimeSpan]::FromSeconds(8)
        $deadline.Add_Tick({ $loop.Continue = $false })
        $window.Add_ContentRendered({
            Confirm-WrappedRender $false
            if ($display.Shown) { throw 'Background frame was counted' }
            Confirm-WrappedRender $true
            Confirm-WrappedRender $true
            $loop.Continue = $false
        })
        $deadline.Start()
        $window.Show()
        [Windows.Threading.Dispatcher]::PushFrame($loop)
        $deadline.Stop()
        if (!$display.Shown) { throw 'No rendered frame' }
        if ($window.IsActive) { throw 'Panel took focus' }
        # The parent must observe the frame before exit can flush stdout.
        $watch = [Diagnostics.Stopwatch]::StartNew()
        while (![IO.File]::Exists($FrameSeen) -and $watch.ElapsedMilliseconds -lt 5000) { Start-Sleep -Milliseconds 10 }
        if (![IO.File]::Exists($FrameSeen)) { throw 'Parent did not see a live frame' }
        $window.Close()
        Write-Output 'shown'
        return
    }
    [Console]::WriteLine('Showing window')
    $window.Show()
    $window.UpdateLayout()
    Update-WrappedWindow $true $false
    if ($window.IsVisible) { throw 'Background panel visible' }
    Update-WrappedWindow $true $true
    $window.UpdateLayout()
    if (!$window.IsVisible) { throw 'Panel did not return to owner' }
    [Console]::WriteLine('Testing controls')
    if ($Look -ne 'wrapped') {
        if ($ui.Recap.Content -ne 'Open mine' -or $ui.Card.BorderBrush -ne $window.Resources['Warm']) { throw 'Incorrect look' }
        # The longest words this panel shows, without the space it has for them.
        foreach ($text in $ui.Heading, $ui.Count) {
            $text.Width = [double]::NaN
            $text.TextTrimming = 'None'
            $text.Measure([Windows.Size]::new([double]::PositiveInfinity, [double]::PositiveInfinity))
            if ($text.DesiredSize.Width -gt $(if ($text -eq $ui.Count) { 340 } elseif ($Layout -eq 'compact') { 102 } else { 345 })) { throw "No room for $($text.Text)" }
        }
    }
    if ($FocusRecap) {
        if ($ui.Thread.IsVisible -or $ui.Recap.Content -ne 'Reveal my 2026') { throw 'Incorrect primary action' }
        $focusEvent = [Windows.Input.KeyboardFocusChangedEventArgs]::new([Windows.Input.Keyboard]::PrimaryDevice, 0, $null, $ui.Keys)
        $focusEvent.RoutedEvent = [Windows.Input.Keyboard]::GotKeyboardFocusEvent
        $ui.Keys.RaiseEvent($focusEvent)
        $window.UpdateLayout()
    }
    foreach ($control in $ui.Thread, $ui.Recap, $ui.Dismiss, $ui.Keys) {
        if (!$control.IsVisible -or $control.ActualWidth -le 0 -or $control.ActualHeight -le 0) {
            throw "Missing visible control $($control.Name) in $Layout"
        }
    }
    if ($Layout -eq 'startup') {
        $button = @{ thread = $ui.Thread; open = $ui.Recap; dismiss = $ui.Dismiss }[$Action]
        $button.RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.Primitives.ButtonBase]::ClickEvent))
    } else {
        $source = [Windows.PresentationSource]::FromVisual($window)
        $key = if ($Action -eq 'dismiss') { [Windows.Input.Key]::Escape } else { [Windows.Input.Key]::Return }
        if ($Action -eq 'open') { $ui.Keys.Text = $words.Command }
        $keyEvent = [Windows.Input.KeyEventArgs]::new([Windows.Input.Keyboard]::PrimaryDevice, $source, 0, $key)
        $keyEvent.RoutedEvent = [Windows.UIElement]::PreviewKeyDownEvent
        $keyEvent.Source = $ui.Keys
        [Console]::WriteLine("Dispatch $($keyEvent.Key) modifiers=$($keyEvent.KeyboardDevice.Modifiers) source=$($keyEvent.OriginalSource.Name)")
        $ui.Keys.RaiseEvent($keyEvent)
        [Console]::WriteLine("Handled=$($keyEvent.Handled) result=$($window.Tag) visible=$($window.IsVisible)")
    }
    if ($window.IsVisible -or $window.Tag -ne $Action) { throw "Failed $Layout action $Action" }
    Write-Output "$ready $($window.Tag)"
} finally {
    if ($window.IsVisible) { $window.Close() }
}
