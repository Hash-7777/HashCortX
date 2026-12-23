# The setup file that finds a processor too old for it: with nobody to ask it ends with 3, and with
# somebody it says so in a window of its own. Either way nothing is installed.
param([string]$Setup, [string]$Shots)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
New-Item -ItemType Directory -Force $Shots | Out-Null
$bad = 0
function Say($ok, $what) { if ($ok) { "  ok    $what" } else { "  FAIL  $what"; $script:bad++ } }
function Installed { [bool](Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*' -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName -eq 'HashCortx' }) }
$p = Start-Process $Setup -ArgumentList '/S' -PassThru; $ended = $p.WaitForExit(60000)
Say ($ended -and $p.ExitCode -eq 3 -and -not (Installed)) "with nobody to ask it installs nothing and ends with 3 (it ended with $($p.ExitCode))"
$p = Start-Process $Setup -PassThru; Start-Sleep 6
$b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds; $i = New-Object System.Drawing.Bitmap $b.Width, $b.Height
[System.Drawing.Graphics]::FromImage($i).CopyFromScreen(0, 0, 0, 0, $i.Size); $i.Save((Join-Path (Resolve-Path $Shots) 'old-processor.png'))
Say (-not $p.HasExited) 'opened by a person, it is waiting for an answer'
[System.Windows.Forms.SendKeys]::SendWait('{ENTER}')   # No is the answer already chosen
Say ($p.WaitForExit(15000) -and -not (Installed)) 'and No leaves the computer as it was'
if (-not $p.HasExited) { Stop-Process -Id $p.Id -Force }
"$(if ($bad) { "$bad FAILED" } else { 'all passed' })"; exit $bad
