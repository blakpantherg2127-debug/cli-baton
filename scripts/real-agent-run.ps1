# Runs the real-repo bench with real Claude Code on this PC: each task is a real feature request on
# a real open-source project, given to `cli-baton relay` with the goal alone, then judged in a fresh
# clone (acceptance check, hidden check, full suite, the project's own checks). The number it ends
# with is the one that matters: tasks finished correctly with no one there.
#
# Run it from your cli-baton folder in PowerShell:
#   powershell -ExecutionPolicy Bypass -File scripts\real-agent-run.ps1
#   powershell -ExecutionPolicy Bypass -File scripts\real-agent-run.ps1 -Agents claude,codex
#
# It uses your Claude plan (and Codex, if you add it): one relay per task, up to 20 agent turns
# each. Ctrl+C stops it; the tasks already judged stay in the log.
param(
  [string]$Agents = "claude",
  [string]$Repos = (Join-Path $env:USERPROFILE "cli-baton-bench-repos"),
  [string]$Tasks = ""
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
$python3 = (Has python3) -and ((& python3 --version 2>&1) -match '^Python 3')
$needs = @{ "lunr.js" = @("make", (Has make)); "go-container" = @("go", (Has go)); "gyp-next" = @("python3", $python3) }
$run = @(); $left = @()
foreach ($t in $all) {
  if ($Tasks -and -not ($Tasks.Split(",") -contains $t.id)) { continue }
  $n = $needs[$t.repo]
  if ($n -and -not $n[1]) { $left += "$($t.id) (needs $($n[0]))" } else { $run += $t.id }
}
if ($left.Count) { Write-Host "Left out, tool missing: $($left -join ', ')" -ForegroundColor Yellow }
if (-not $run.Count) { throw "No task can run on this PC." }

$date = Get-Date -Format "yyyy-MM-dd"
$name = "$date-real-$($Agents -replace ',', '-')"
$out = "packages/core/bench/real-repos/results/$name.json"
$log = "packages/core/bench/real-repos/results/$name.log"
Write-Host "Running $($run.Count) tasks with $Agents. Projects are cloned into $Repos the first time (npm install runs there)."
node packages/core/bench/real-repos.mjs --agents $Agents --tasks ($run -join ",") --repos $Repos --out $out 2>&1 | Tee-Object -FilePath $log
Write-Host ""
Write-Host "Results: $($out -replace '\.json$', '.md')  Log: $log"
Write-Host "Send both files back (or commit them on a branch) so the numbers go into the docs."
