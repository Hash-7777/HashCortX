# Installs the finished setup file as a person would get it, opens it, looks, and takes it off again.
param([string]$New, [string]$Old, [string]$Shots)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
Add-Type -Name U -Namespace W -MemberDefinition '[DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr FindWindow(string c, string t); [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint p); [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h); [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l); [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h); [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r); [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y); [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint x, uint y, uint d, UIntPtr e); public struct RECT { public int L, T, R, B; }'
New-Item -ItemType Directory -Force $Shots | Out-Null
$bad = 0
function Say($ok, $what) { if ($ok) { "  ok    $what" } else { "  FAIL  $what"; $script:bad++ } }
function Entry { Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*', 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*' -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName -eq 'HashCortx' } | Select-Object -First 1 }
function Shot($name) {
  $b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds; $i = New-Object System.Drawing.Bitmap $b.Width, $b.Height
  $g = [System.Drawing.Graphics]::FromImage($i); $g.CopyFromScreen(0, 0, 0, 0, $i.Size)
  $lit = 0; $n = 0; for ($y = 60; $y -lt $b.Height - 60; $y += 4) { for ($x = 0; $x -lt $b.Width; $x += 4) { $p = $i.GetPixel($x, $y); $n++; if ([Math]::Max($p.R, [Math]::Max($p.G, $p.B)) -ge 90) { $lit++ } } }
  $i.Save((Join-Path $Shots "$name.png")); $script:print = (Get-FileHash (Join-Path $Shots "$name.png")).Hash; $g.Dispose(); $i.Dispose(); [Math]::Round(100 * $lit / $n, 2)
}
function Install($file, $tag) {
  $p = Start-Process $file -ArgumentList '/S' -PassThru; if (-not $p.WaitForExit(180000)) { throw 'the installer did not finish' }
  $e = Entry; Say ($p.ExitCode -eq 0 -and $e) "$tag installs quietly: version $($e.DisplayVersion), in $($e.InstallLocation)"
  $script:exe = Get-ChildItem ($e.InstallLocation.Trim('"')) -Filter *.exe | Where-Object { $_.Name -notmatch 'uninstall' } | Select-Object -First 1
  "        $($exe.Name), $([Math]::Round($exe.Length / 1MB, 1)) MB, file version $($exe.VersionInfo.FileVersion)"
}
# The app's own window: the visible one with its name, belonging to the program just started.
function Window($p) {
  $h = [W.U]::FindWindow([NullString]::Value, 'HashCortx'); $of = [uint32]0
  if ($h -eq [IntPtr]::Zero) { return $h }
  [W.U]::GetWindowThreadProcessId($h, [ref]$of) | Out-Null
  if ($of -eq $p.Id -and [W.U]::IsWindowVisible($h)) { $h } else { [IntPtr]::Zero }
}
function Open($tag) {
  $p = Start-Process $exe.FullName -PassThru; $h = [IntPtr]::Zero
  for ($i = 0; $i -lt 60 -and $h -eq [IntPtr]::Zero; $i++) { Start-Sleep 1; $p.Refresh(); if ($p.HasExited) { break }; $h = Window $p }
  Say ($h -ne [IntPtr]::Zero) "$tag opens its window ($i s)"
  if ($h -eq [IntPtr]::Zero) { Shot "$tag-0-no-window" | Out-Null; return }
  Start-Sleep 8; [W.U]::SetForegroundWindow($h) | Out-Null; $a = Shot "$tag-1-opening"; $before = $print
  $r = New-Object W.U+RECT; [W.U]::GetWindowRect($h, [ref]$r) | Out-Null
  [W.U]::SetCursorPos([int](($r.L + $r.R) / 2), [int](($r.T + $r.B) / 2)) | Out-Null; [W.U]::mouse_event(2, 0, 0, 0, [UIntPtr]::Zero); [W.U]::mouse_event(4, 0, 0, 0, [UIntPtr]::Zero)
  Start-Sleep 9; $c = Shot "$tag-2-app"; $p.Refresh()
  Say (-not $p.HasExited -and $p.Responding) "$tag is running and answering, $c% of the screen lit (opening screen $a%), window $($r.R - $r.L)x$($r.B - $r.T)"
  Say ($print -ne $before) "$tag goes on from its opening screen when it is clicked"
  [W.U]::PostMessage($h, 0x10, [IntPtr]::Zero, [IntPtr]::Zero) | Out-Null
  $gone = $p.WaitForExit(15000); Say $gone "$tag ends when its window is closed"; if (-not $gone) { Shot "$tag-3-still-open" | Out-Null; Stop-Process -Id $p.Id -Force }
  Start-Sleep 2
}
# The agent's sandbox, from the app as it is installed: its program is the one that starts each command.
function Inside([string[]]$line) {
  $o = Join-Path $env:TEMP 'inside-out.txt'; $e = Join-Path $env:TEMP 'inside-err.txt'
  $p = Start-Process $exe.FullName -ArgumentList $line -PassThru -Wait -WorkingDirectory $env:TEMP -RedirectStandardOutput $o -RedirectStandardError $e
  @{ code = $p.ExitCode; text = "$(Get-Content $o -Raw)$(Get-Content $e -Raw)" }
}
function Fence {
  $ssh = Join-Path $env:USERPROFILE '.ssh'; New-Item -ItemType Directory -Force $ssh | Out-Null; $f = Join-Path $ssh 'installed-check.txt'; 'only-the-account' | Set-Content $f
  $r = Inside @('--agent-command-prepare'); Say ($r.code -eq 0) "the agent's sandbox works on this Windows ($($r.code)) $($r.text)"
  $r = Inside @('--agent-command', 'cmd', '/d', '/c', 'echo hello & exit 7'); Say ($r.code -eq 7 -and $r.text -match 'hello') "a command in it answers and ends as it ended ($($r.code)) $($r.text)"
  $r = Inside @('--agent-command', 'cmd', '/d', '/c', 'type', $f); Say ($r.text -notmatch 'only-the-account') "it cannot read a private key's folder: $($r.text)"
  Say ((Get-Content $f -Raw) -match 'only-the-account') 'the account itself still can'; Remove-Item $f
}
function Needs($file) {
  $vs = & "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe" -latest -products * -find '**\Hostx64\x64\dumpbin.exe' | Select-Object -First 1
  if ($vs) { ((& $vs /dependents $file | Out-String) -split 'delay load dependencies')[0] -split '\r?\n' | Select-String '^\s+(\S+\.dll)\s*$' | ForEach-Object { $_.Matches[0].Groups[1].Value.ToLower() } | Sort-Object -Unique } }
$os = Get-CimInstance Win32_OperatingSystem; "$($os.Caption), build $($os.BuildNumber)"
Install $New 'new'; $needsNew = Needs $exe.FullName
$older = $New -match 'older'
Say ($(if ($older) { $exe.Length -lt 45MB } else { $exe.Length -gt 50MB })) "the search model is $(if ($older) { 'left out' } else { 'inside' })"
$beside = Get-ChildItem $exe.DirectoryName -Filter *.dll
$lacks = @($needsNew) + @($beside | ForEach-Object { Needs $_.FullName }) | Where-Object { $_ -match '^(msvcp|vcruntime|concrt|vcomp|directml|dxcore)' -and $_ -notin $beside.Name } | Sort-Object -Unique
Say (-not $lacks) "it needs nothing that a new Windows does not have$(if ($lacks) { ": $($lacks -join ', ')" })$(if ($beside) { ", and carries $($beside.Name -join ', ')" })"
# A new Windows has no C++ runtime and this throwaway one does, so here it is put out of reach.
if ($env:GITHUB_ACTIONS) {
  Get-ChildItem "$env:SystemRoot\System32\*" -Include 'msvcp140*.dll', 'vcruntime140*.dll', 'concrt140.dll' | ForEach-Object { try { Rename-Item $_.FullName "$($_.Name).away" -ErrorAction Stop } catch { "        could not be put away: $($_.Exception.Message)" } }
  "        the C++ runtime in Windows itself: $(if (Test-Path "$env:SystemRoot\System32\msvcp140.dll") { 'still there' } else { 'put away' })"
}
Open 'new'
Fence
$shortcut = Get-ChildItem "$env:APPDATA\Microsoft\Windows\Start Menu\Programs", "$env:ProgramData\Microsoft\Windows\Start Menu\Programs" -Recurse -Filter 'HashCortx*.lnk' -ErrorAction SilentlyContinue
Say ($null -ne $shortcut) 'new is in the Start menu'
$un = (Entry).UninstallString.Trim('"'); Start-Process $un -ArgumentList '/S' -Wait; for ($i = 0; $i -lt 30 -and (Entry); $i++) { Start-Sleep 1 }
Say (-not (Entry) -and -not (Test-Path $exe.FullName)) 'new comes off cleanly'
Install $Old 'old-4.5.0'; $needsOld = Needs $exe.FullName; Open 'old-4.5.0'
$data = Join-Path $env:LOCALAPPDATA 'com.hashcortx.app'; $mark = Join-Path $data 'kept.txt'; if (Test-Path $data) { 'kept' | Set-Content $mark }
Install $New 'new-over-old'; Open 'new-over-old'
Say (Test-Path $mark) "an upgrade keeps the person's data folder"
"        system files it needs: $($needsNew -join ', ')"
$extra = $needsNew | Where-Object { $needsOld -notcontains $_ }; "        needed now and not by 4.5.0: $(if ($extra) { $extra -join ', ' } else { 'none' })"
try { $mp = "$env:ProgramFiles\Windows Defender\MpCmdRun.exe"; if (Test-Path $mp) { & $mp -Scan -ScanType 3 -File (Resolve-Path $New).Path -DisableRemediation 2>&1 | Select-Object -Last 4 | ForEach-Object { "        Defender: $_" } } } catch { "        Defender could not be asked: $_" }
"$(if ($bad) { "$bad FAILED" } else { 'all passed' })"; exit $bad
