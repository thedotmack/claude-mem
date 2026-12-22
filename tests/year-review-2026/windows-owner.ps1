# Check the packaged decision without opening a panel or switching applications.
$ErrorActionPreference = 'Stop'
$panel = Join-Path $PSScriptRoot '..\..\plugin\skills\2026\scripts\windows-panel.ps1'
$ready = . $panel -Client Codex -Layout startup -CheckLayout -Headline 'Wrapped' -Summary '12 memories'

# Exercise the real Windows API on this test process. The Windows PowerShell
# runner is not the Store Codex app, even if passed the renamed process name.
if ((Get-WrappedOwnerFamily $PID) -ceq 'OpenAI.Codex_2p2nqsd0c76g0') { throw 'Unexpected runner owner' }
if (Test-WrappedOwner Codex ChatGPT $PID) { throw 'Unrelated process accepted' }

# Use synthetic identities for the cross-host matrix. No production input
# accepts a package name or can request this substitution.
function Get-WrappedOwnerFamily([uint32]$Id) {
    $script:lookups++
    if ($Id -eq 1) { return 'OpenAI.Codex_2p2nqsd0c76g0' }
    if ($Id -eq 2) { return 'OpenAI.Codex_other' }
    if ($Id -eq 3) { return 'OtherApp_2p2nqsd0c76g0' }
    if ($Id -eq 4) { throw 'Owner exited' }
    return $null
}
foreach ($case in @(
    @('Codex', 'ChatGPT', 1, $true, 1),
    @('Codex', 'ChatGPT', 2, $false, 1),
    @('Codex', 'ChatGPT', 3, $false, 1),
    @('Codex', 'ChatGPT', 4, $false, 1),
    @('Codex', 'ChatGPT', 5, $false, 1),
    @('Codex', 'ChatGPT', 0, $false, 0),
    @('Codex', 'Codex', 2, $true, 0),
    @('Codex', 'Unrelated', 1, $false, 0),
    @('Codex', '', 1, $false, 0),
    @('', 'ChatGPT', 1, $false, 0),
    @('Claude', 'Claude', 1, $true, 0),
    @('Claude', 'ChatGPT', 1, $false, 0),
    @('WindowsTerminal', 'ChatGPT', 1, $false, 0),
    @('WindowsTerminal', 'WindowsTerminal', 1, $true, 0),
    @('wezterm-gui', 'wezterm-gui', 1, $true, 0)
)) {
    $script:lookups = 0
    $matchesOwner = Test-WrappedOwner $case[0] $case[1] $case[2]
    if ($matchesOwner -isnot [bool] -or $matchesOwner -ne $case[3] -or $script:lookups -ne $case[4]) {
        throw "Unexpected owner decision for $case"
    }
}
Write-Output 'owner checks passed'
