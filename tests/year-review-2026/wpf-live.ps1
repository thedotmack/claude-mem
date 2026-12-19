# Load the packaged controls and handlers without requiring a foreground agent.
# Use a fresh PowerShell process for each case. No browser or global input.
param([string]$Client, [string]$Layout, [string]$Action)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName PresentationCore
# Hosted runners can lack a hardware compositor. Keep the real window and
# routed events but use WPF's software renderer in this test process.
[Windows.Media.RenderOptions]::ProcessRenderMode = [Windows.Interop.RenderMode]::SoftwareOnly
$panel = Join-Path $PSScriptRoot '..\..\plugin\skills\2026\scripts\windows-panel.ps1'
[Console]::WriteLine("Loading $Client $Layout $Action")
$ready = . $panel -Client $Client -Layout $Layout -CheckLayout -Headline 'Wrapped' -Summary '12 memories'
$window.Width = 738
$window.Height = $ui.Card.Height
try {
    [Console]::WriteLine('Showing window')
    $window.Show()
    $window.UpdateLayout()
    [Console]::WriteLine('Testing controls')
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
        if ($Action -eq 'open') { $ui.Keys.Text = '/2026' }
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
