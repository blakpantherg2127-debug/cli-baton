# Runs the real-repo bench with real Claude Code on this PC: each task is a real feature request on
# a real open-source project, given to `cli-baton relay` with the goal alone, then judged in a fresh
# clone (acceptance check, hidden check, full suite, the project's own checks). The number it ends
# with is the one that matters: tasks finished correctly with no one there.
#
# Run it from your cli-baton folder in PowerShell:
#   powershell -ExecutionPolicy Bypass -File scripts\real-agent-run.ps1
#   powershell -ExecutionPolicy Bypass -File scripts\real-agent-run.ps1 -Agents claude,codex
#   powershell -ExecutionPolicy Bypass -File scripts\real-agent-run.ps1 -Check
#
# -Check does everything but the run: it checks the tools and the sign-in (one one-word Claude
# call), clones and installs each project, runs each project's tests once, and lists the tasks that
# will run and the ones left out. Run it first: a problem it can find shows up in minutes, not an
# hour into the run.
#
# It uses your Claude plan (and Codex, if you add it): one relay per task, up to 20 agent turns
# each. Ctrl+C stops it; the tasks already judged stay in the results. Run it again with -Resume
# (the same day, or with the same -Name) to skip those and carry on. Each run's branch is kept for
# review under %USERPROFILE%\.cache\cli-baton-real-repos-runs.
param(
  [string]$Agents = "claude",
  [string]$Repos = (Join-Path $env:USERPROFILE "cli-baton-bench-repos"),
  [string]$Tasks = "",
  [string]$Name = "",
  [switch]$Check,
  [switch]$Resume
)
$ErrorActionPreference = "Stop"
Set-Location (Split-Path $PSScriptRoot -Parent)
function Has($name) { [bool](Get-Command $name -ErrorAction SilentlyContinue) }

# What the run needs.
if (-not (Has node)) { throw "Node.js 22 or later is needed: https://nodejs.org" }
$nodeMajor = [int]((node --version) -replace '^v(\d+).*', '$1')
if ($nodeMajor -lt 22) { throw "Node.js 22 or later is needed (this PC has $(node --version))." }
if (-not (Has git)) { throw "Git is needed: https://git-scm.com" }
foreach ($agent in $Agents.Split(",")) {
  if (-not (Has $agent)) { throw "$agent isn't on PATH. Install it, sign in once by running '$agent', then run this again." }
}
if ($Agents.Split(",") -contains "claude") {
  $probe = (claude -p "Reply with the single word ok." --output-format json) | ConvertFrom-Json
  if ($probe.is_error) { throw "Claude Code answered with an error: $($probe.result). Run 'claude' once to sign in, then run this again." }
}

# Each project needs its own tools; tasks whose tools are missing are left out and listed.
$all = (Get-Content packages/core/bench/real-repos/tasks.json -Raw | ConvertFrom-Json).tasks
# The Python project's tests run as `python3`. Windows usually has only `python` (or the Store's
# python3 stand-in, which prints nothing), so for this run alone a python3 that calls your Python 3
# goes on PATH, in a temporary folder. Nothing is installed and no setting changes.
function IsPython3($cmd) { if (-not (Has $cmd)) { return $false }; try { return [bool]((& $cmd --version 2>&1 | Out-String) -match 'Python 3') } catch { return $false } }
$python3 = IsPython3 python3
if (-not $python3) {
  $py = if (IsPython3 python) { "python" } elseif (IsPython3 py) { "py -3" } else { $null }
  if ($py) {
    $shims = Join-Path ([IO.Path]::GetTempPath()) "cli-baton-shims"
    New-Item -ItemType Directory -Force $shims | Out-Null
    Set-Content -Path (Join-Path $shims "python3.cmd") -Value "@$py %*" -Encoding ASCII
    $env:PATH = "$shims;$env:PATH"
    $python3 = $true
  }
}
$needs = @{ "lunr.js" = @("make", (Has make)); "go-container" = @("go", (Has go)); "gyp-next" = @("python3", $python3) }
$run = @(); $left = @()
foreach ($t in $all) {
  if ($Tasks -and -not ($Tasks.Split(",") -contains $t.id)) { continue }
  $n = $needs[$t.repo]
  if ($n -and -not $n[1]) { $left += "$($t.id) (needs $($n[0]))" } else { $run += $t.id }
}
if ($left.Count) { Write-Host "Left out, tool missing: $($left -join ', ')" -ForegroundColor Yellow }
if (-not $run.Count) { throw "No task can run on this PC." }

if ($Check) {
  Write-Host "Checking $($run.Count) tasks. Projects are cloned into $Repos the first time (npm install runs there)."
  $ErrorActionPreference = "Continue"
  node packages/core/bench/real-repos.mjs --preflight --tasks ($run -join ",") --repos $Repos 2>&1 | ForEach-Object { "$_" }
  $code = $LASTEXITCODE
  $ErrorActionPreference = "Stop"
  Write-Host ""
  if ($code) { Write-Host "No task can run on this PC yet; the lines above say why." -ForegroundColor Yellow; exit $code }
  Write-Host "Ready. Run the same command without -Check to start the run." -ForegroundColor Green
  exit 0
}

$date = Get-Date -Format "yyyy-MM-dd"
$name = if ($Name) { $Name } else { "$date-real-$($Agents -replace ',', '-')" }
$out = "packages/core/bench/real-repos/results/$name.json"
$log = "packages/core/bench/real-repos/results/$name.log"
Write-Host "Running $($run.Count) tasks with $Agents. Projects are cloned into $Repos the first time (npm install runs there)."
# Windows PowerShell turns a native program's stderr into errors, which "Stop" would make fatal on
# the first progress line, so the run itself goes through with "Continue" and its exit code decides.
$ErrorActionPreference = "Continue"
# The log is written as UTF-8 line by line (Tee-Object in Windows PowerShell 5.1 writes UTF-16).
$logPath = Join-Path (Get-Location) $log
if (-not $Resume) { [System.IO.File]::WriteAllText($logPath, "") }
# @(...) keeps it an array: Windows PowerShell turns a one-item array from an if into a plain string,
# and splatting a string passes each character as its own argument ("-", "-", "r", …), so --resume
# never reached the bench and every resumed run started over (found for real).
$more = @(if ($Resume) { "--resume" })
node packages/core/bench/real-repos.mjs --agents $Agents --tasks ($run -join ",") --repos $Repos --out $out @more 2>&1 | ForEach-Object { $line = "$_"; Write-Host $line; [System.IO.File]::AppendAllText($logPath, $line + [Environment]::NewLine) }
$code = $LASTEXITCODE
$ErrorActionPreference = "Stop"
Write-Host ""
Write-Host "Results: $($out -replace '\.json$', '.md')  Log: $log"
Write-Host "The rate with its 95% range: node packages/core/bench/compare-runs.mjs $out"
Write-Host "Against an earlier run on the same tasks: node packages/core/bench/compare-runs.mjs <earlier.json> $out"
Write-Host "Send both files back (or commit them on a branch) so the numbers go into the docs."
if ($code) { exit $code }
