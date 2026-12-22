# cli-baton installer for Windows (PowerShell 5.1 or 7).
#
#   irm https://raw.githubusercontent.com/blakpantherg2127-debug/cli-baton/main/scripts/install.ps1 | iex
#
# It clones cli-baton into %USERPROFILE%\.cli-baton\app, installs what it needs to run, links the
# `cli-baton` command into npm's global folder, and runs `cli-baton setup`. Running it again
# updates that install. It changes no npm, PATH or other settings.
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
if (-not (Get-Command node -ErrorAction SilentlyContinue)) { Fail 'Node.js is not installed. Install Node 22.13 or newer from https://nodejs.org (or: winget install OpenJS.NodeJS.LTS), then open a new terminal and run this again.' }
if (-not (Get-Command npm -ErrorAction SilentlyContinue)) { Fail 'npm is not on your PATH. It comes with Node.js: reinstall Node from https://nodejs.org.' }
if (-not (Get-Command git -ErrorAction SilentlyContinue)) { Fail 'git is not installed. Install it (winget install Git.Git), then open a new terminal and run this again.' }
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
if (-not (Run npm @('ci', '--omit=dev', '--no-audit', '--no-fund', '--loglevel=error') $App)) { Fail "npm ci failed in $App (see above)." }
if (-not (Run npm @('install', '-g', '.\packages\core', '--no-audit', '--no-fund', '--loglevel=error') $App)) { Fail 'could not link the cli-baton command (see above).' }

# 4. Record how it was installed (upgrade and uninstall go by this), then the first-run setup.
$Bin = Join-Path $App 'packages\core\bin\cli-baton.js'
& node $Bin setup --record-install $App --ref $Ref --repo $Repo
if ($LASTEXITCODE -ne 0) { Fail 'could not record the install.' }
Write-Host "cli-baton $(& node $Bin version) installed"
if ($OldApp -and (Test-Path (Join-Path $OldApp '.cli-baton-install.json'))) {
  Write-Host "An earlier install is in $OldApp. The cli-baton command now runs this one, in $App; delete the old folder when nothing runs from it."
}
if (-not (Get-Command cli-baton -ErrorAction SilentlyContinue)) {
  $globalBin = (& npm prefix -g)
  Write-Host ''
  Write-Host "The command was linked into $globalBin, which isn't on your PATH in this terminal. Open a new terminal; if it's still missing, add that folder to your PATH."
}
if ($env:CLI_BATON_NO_SETUP -ne '1') {
  Write-Host ''
  $env:CLI_BATON_NO_TIP = '1'
  if ($env:CLI_BATON_YES -eq '1') { & node $Bin setup --yes } else { & node $Bin setup }
}
}
