# Gets cli-baton on Windows, from one line in PowerShell (5.1 or 7).
#
#   irm https://raw.githubusercontent.com/blakpantherg2127-debug/cli-baton/main/scripts/install.ps1 | iex
#
# It clones cli-baton into %USERPROFILE%\.cli-baton\app, installs what it needs to run, links the
# `cli-baton` command into npm's global folder, and runs `cli-baton setup`. Running it again
# updates that install. It changes no npm, PATH or other settings. Without Node.js or git it asks
# whether to install them with winget, Windows' own installer, and does so only on a yes.
#
# Settings (environment variables): CLI_BATON_HOME (the app folder), CLI_BATON_REPO (the git
# repository), CLI_BATON_REF (branch or tag, default main), CLI_BATON_YES=1 (answer yes to setup's
# question), CLI_BATON_NO_SETUP=1 (skip setup).
# Run as a script block, so an error stops the install without closing a window it was piped into.
& {
$ErrorActionPreference = 'Stop'

function Fail($msg) { throw "cli-baton install: $msg" }
function Run($exe, [string[]]$argv, $where) {
  Push-Location $where
  # Out-Host: the program's output goes to the screen, not into this function's return value.
  try { & $exe @argv | Out-Host; if ($LASTEXITCODE -ne 0) { return $false } } finally { Pop-Location }
  return $true
}

$Repo = if ($env:CLI_BATON_REPO) { $env:CLI_BATON_REPO } else { 'https://github.com/blakpantherg2127-debug/cli-baton.git' }
$Ref = if ($env:CLI_BATON_REF) { $env:CLI_BATON_REF } else { 'main' }
# Not %LOCALAPPDATA%: apps from the Microsoft Store (Claude desktop among them) get a private copy of
# it, so an install made from their terminal would be invisible to every other terminal (D-196).
$App = if ($env:CLI_BATON_HOME) { $env:CLI_BATON_HOME } else { Join-Path $env:USERPROFILE '.cli-baton\app' }
# Where installs went before D-196: still works, but the command now points at the new one.
$OldApp = if ($env:CLI_BATON_HOME -or -not $env:LOCALAPPDATA) { $null } else { Join-Path $env:LOCALAPPDATA 'cli-baton\app' }
$Marker = Join-Path $App '.cli-baton-install.json'

# 1. What it needs: Node 22.13+, npm and git.
$missing = @()
if (-not (Get-Command node -ErrorAction SilentlyContinue)) { $missing += , @('Node.js', 'OpenJS.NodeJS.LTS') }
if (-not (Get-Command git -ErrorAction SilentlyContinue)) { $missing += , @('git', 'Git.Git') }
$winget = Get-Command winget -ErrorAction SilentlyContinue | Select-Object -First 1
if ($missing.Count -and $winget) {
  $names = ($missing | ForEach-Object { $_[0] }) -join ' and '
  Write-Host "cli-baton needs $names, which this computer doesn't have."
  Write-Host 'winget, the installer that comes with Windows, can install that now. Windows may ask for your permission.'
  # Nobody there to answer (a script, a scheduled task) counts as a no.
  $answer = try { Read-Host 'Install now? (y/N)' } catch { '' }
  if ($answer -match '^\s*y(es)?\s*$') {
    foreach ($m in $missing) {
      Write-Host "Installing $($m[0]) ..."
      # A process of its own on this window, so that winget can show its progress and ask its own questions.
      $p = Start-Process -FilePath $winget.Source -ArgumentList 'install', '--id', $m[1], '-e', '--source', 'winget' -NoNewWindow -PassThru
      $p.WaitForExit()
    }
    # A terminal keeps the PATH it was opened with: read the new one, for this window only.
    $env:Path = @($env:Path, [Environment]::GetEnvironmentVariable('Path', 'Machine'), [Environment]::GetEnvironmentVariable('Path', 'User')) -join ';'
  }
}
if (-not (Get-Command node -ErrorAction SilentlyContinue)) { Fail 'Node.js is not installed. Install Node 22.13 or newer from https://nodejs.org (or: winget install OpenJS.NodeJS.LTS), then open a new terminal and run this again.' }
# npm.cmd, never plain npm: PowerShell would take npm.ps1, and Windows as it comes runs no script files (D-261).
if (-not (Get-Command npm.cmd -ErrorAction SilentlyContinue)) { Fail 'npm is not on your PATH. It comes with Node.js: reinstall Node from https://nodejs.org.' }
if (-not (Get-Command git -ErrorAction SilentlyContinue)) { Fail 'git is not installed. Install it from https://git-scm.com (or: winget install Git.Git), then open a new terminal and run this again.' }
$nodeVersion = [version]((& node -v).TrimStart('v'))
if ($nodeVersion -lt [version]'22.13.0') { Fail "cli-baton needs Node 22.13 or newer; this is $(& node -v). Update Node from https://nodejs.org, then run this again." }

# 2. The app folder: a new clone, or an update of the one this script made before.
if ((Test-Path $App) -and (Test-Path $Marker)) {
  Write-Host "Updating cli-baton in $App"
  if (-not (Run git @('fetch', '--quiet', 'origin', $Ref) $App)) { Fail "could not fetch $Ref." }
  if (-not (Run git @('checkout', '--quiet', $Ref) $App)) { if (-not (Run git @('checkout', '--quiet', '-b', $Ref, "origin/$Ref") $App)) { Fail "could not switch to $Ref." } }
  if (-not (Run git @('merge', '--ff-only', '--quiet', "origin/$Ref") $App)) { Fail "$App has changes of its own, so it wasn't updated. Remove the folder and run this again for a fresh install." }
} elseif ((Test-Path $App) -and (Get-ChildItem -Force $App | Select-Object -First 1)) {
  Fail "$App already exists and wasn't made by this installer. Set CLI_BATON_HOME to another folder, or remove it."
} else {
  Write-Host "Installing cli-baton into $App"
  New-Item -ItemType Directory -Force -Path (Split-Path $App) | Out-Null
  & git clone --quiet --branch $Ref $Repo $App
  if ($LASTEXITCODE -ne 0) { Fail "could not clone $Repo ($Ref)." }
}

# 3. What it needs to run (no dev tools), then the command.
if (-not (Run npm.cmd @('ci', '--omit=dev', '--no-audit', '--no-fund', '--loglevel=error') $App)) { Fail "npm ci failed in $App (see above)." }
if (-not (Run npm.cmd @('install', '-g', '.\packages\core', '--no-audit', '--no-fund', '--loglevel=error') $App)) { Fail 'could not link the cli-baton command (see above).' }

# npm makes the command in two forms. Where PowerShell runs no script files, it would pick the one that is
# a script file and refuse it: without that one it takes cli-baton.cmd, and no Windows setting changes (D-261).
$globalBin = (& npm.cmd prefix -g)
$shim = Join-Path $globalBin 'cli-baton.ps1'
# Windows PowerShell started from PowerShell 7 can't load this command. Then it counts as "runs none": the
# other form works with any setting.
$policies = try { Get-ExecutionPolicy -List } catch { @() }
$now = ($policies | Where-Object { $_.Scope -eq 'Process' }).ExecutionPolicy
$usual = $policies | Where-Object { $_.Scope -ne 'Process' -and $_.ExecutionPolicy -ne 'Undefined' } | Select-Object -First 1
if (($now -in 'Restricted', 'AllSigned') -or -not $usual -or ($usual.ExecutionPolicy -in 'Restricted', 'AllSigned')) { if (Test-Path $shim) { Remove-Item -Force $shim } }

# 4. Record how it was installed (upgrade and uninstall go by this), then the first-run setup.
$Bin = Join-Path $App 'packages\core\bin\cli-baton.js'
& node $Bin setup --record-install $App --ref $Ref --repo $Repo
if ($LASTEXITCODE -ne 0) { Fail 'could not record the install.' }
Write-Host "cli-baton $(& node $Bin version) installed"
if ($OldApp -and (Test-Path (Join-Path $OldApp '.cli-baton-install.json'))) {
  Write-Host "An earlier install is in $OldApp. The cli-baton command now runs this one, in $App; delete the old folder when nothing runs from it."
}
if (-not (Get-Command cli-baton -ErrorAction SilentlyContinue)) {
  Write-Host ''
  Write-Host "The command was linked into $globalBin, which isn't on your PATH in this terminal. Open a new terminal; if it's still missing, add that folder to your PATH."
}
if ($env:CLI_BATON_NO_SETUP -ne '1') {
  Write-Host ''
  $env:CLI_BATON_NO_TIP = '1'
  if ($env:CLI_BATON_YES -eq '1') { & node $Bin setup --yes } else { & node $Bin setup }
}
}
