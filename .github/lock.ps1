# Hold each newly staged program open for 20 s, readable but not movable, as some security programs do.
$seen = @{}; $held = @()
$dirs = "$HOME\.bun\bin", "$HOME\.local\bin"
while ($true) {
  foreach ($d in $dirs) {
    foreach ($s in [IO.Directory]::Exists($d) ? [IO.Directory]::GetDirectories($d, '.runtime-*') : @()) {
      foreach ($f in [IO.Directory]::Exists($s) ? [IO.Directory]::GetFiles($s, '*.exe') : @()) {
        if (!$seen[$f]) { try { $h = [IO.File]::Open($f, 'Open', 'Read', 'Read'); $seen[$f] = 1; $held += @{ h = $h; until = (Get-Date).AddSeconds(20) }; Write-Output "holding $f" } catch {} }
      }
    }
  }
  foreach ($x in $held) { if ($x.h -and (Get-Date) -gt $x.until) { $x.h.Dispose(); $x.h = $null } }
  Start-Sleep -Milliseconds 5
}
