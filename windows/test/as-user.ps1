# One step of an evening, run as a second Windows user (CI makes one whose name has a space and non-English
# letters): install, start the window, a relay with stand-in agents, the installer again as an update, and
# uninstall. Each step writes what happened to <Out>\<Step>.txt, which the runner's own user reads.
param([string]$Step, [string]$Setup, [string]$Out)
$ErrorActionPreference = "Stop"
$said = @("user: $env:USERNAME", "home: $env:USERPROFILE")
$dir = Join-Path $env:LOCALAPPDATA "Programs\cli-baton"
$said += "start menu folder: " + [Environment]::GetFolderPath("Programs")
$err = Join-Path $Out "$Step-said.txt"
function Wait-Exit($p, [int]$s) { $null = $p.Handle; if (-not $p.WaitForExit($s * 1000)) { $p.Kill(); throw "it didn't finish within $s s" }; return $p.ExitCode }
try {
  switch ($Step) {
    "install" {
      $code = Wait-Exit (Start-Process $Setup -ArgumentList "--silent", "--no-start", "--no-autostart" -PassThru -RedirectStandardError $err) 300
      $said += "exit: $code"; $said += "it said: " + (Get-Content $err -Raw -ErrorAction SilentlyContinue); $said += "installed in: $dir"; $said += "app: $(Test-Path "$dir\cli-baton.exe")"
      $said += "start menu: $(Test-Path "$env:APPDATA\Microsoft\Windows\Start Menu\Programs\cli-baton.lnk")"
      $said += "installed apps entry: $(Test-Path 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\cli-baton')"
    }
    "start" {
      $code = Wait-Exit (Start-Process "$dir\cli-baton.exe" -ArgumentList "--smoke-test", "`"$Out\smoke.json`"", "--smoke-shot", "`"$Out\window.png`"" -PassThru) 180
      $said += "exit: $code"; $said += "smoke: " + (Get-Content "$Out\smoke.json" -Raw)
    }
    "relay" {
      # A small project in this user's home, and stand-in Claude Code and Codex that finish the task and check it.
      $root = Join-Path $env:USERPROFILE "work here"; $p = Join-Path $root "shop"
      New-Item -ItemType Directory -Force $p | Out-Null
      $node = "$dir\node\node.exe"; $cli = "$dir\engine\packages\core\bin\cli-baton.js"; $fake = "$dir\engine\packages\core\src\testing\fake-cli.mjs"
      $verdict = @{ requirements = @(@{ id = "R1"; met = $true; evidence = @(@{ file = "notes.txt"; line = 1; quote = "fake step" }) }); approve = $true; issues = @() } | ConvertTo-Json -Depth 8 -Compress
      $ok = @{ mode = "ok"; append = "notes.txt"; text = $verdict }
      @{ claude = @{ default = $ok }; codex = @{ default = $ok } } | ConvertTo-Json -Depth 8 -Compress | Set-Content "$root\scenario.json" -Encoding ascii
      $env:CLAUDE_BIN = $fake; $env:CODEX_BIN = $fake; $env:FAKE_CLI_STATE = "$root\fake"; $env:FAKE_CLI_SCENARIO = "$root\scenario.json"; $env:CLI_BATON_NO_TIP = "1"; $env:NO_COLOR = "1"
      Set-Content "$p\package.json" '{"name":"shop","private":true,"scripts":{"test":"node test.js"}}' -Encoding ascii
      Set-Content "$p\test.js" "console.log('ok 1 - checkout'); console.log('# pass 1'); console.log('# fail 0');" -Encoding ascii
      Push-Location $p
      git init -q; git add -A; git -c user.name=shop -c user.email=shop@example.invalid commit -qm start
      $r = cmd /c "`"$node`" `"$cli`" relay `"Show the delivery date at checkout.`" 2>&1"
      $said += "relay exit: $LASTEXITCODE"; $said += ($r | Select-Object -Last 15)
      $states = @(Get-ChildItem -Recurse -Path "$p\.clibaton" -Filter *.json -ErrorAction SilentlyContinue | Where-Object { $_.Name -eq "relay.json" -or $_.Directory.Name -eq "relays" })
      $said += "relay status: " + (($states | ForEach-Object { (Get-Content $_.FullName -Raw | ConvertFrom-Json).status }) -join ", ")
      Pop-Location
    }
    "update" {
      $code = Wait-Exit (Start-Process $Setup -ArgumentList "--silent", "--no-start", "--no-autostart" -PassThru -RedirectStandardError $err) 300
      $said += "exit: $code"; $said += "it said: " + (Get-Content $err -Raw -ErrorAction SilentlyContinue); $said += "app: $(Test-Path "$dir\cli-baton.exe")"
    }
    "uninstall" {
      $code = Wait-Exit (Start-Process "$dir\cli-baton.exe" -ArgumentList "--uninstall", "--quiet", "--purge" -PassThru) 120
      for ($i = 0; $i -lt 360 -and (Get-Process | Where-Object { $_.Path -like "*\cli-baton-uninstall-*" }); $i++) { Start-Sleep -Milliseconds 250 }
      Start-Sleep -Seconds 2
      $said += "exit: $code"; $said += "gone: $(-not (Test-Path $dir))"
      $said += "the app's log: " + ((Get-Content (Join-Path $env:LOCALAPPDATA "cli-baton-app\app.log") -Tail 8 -ErrorAction SilentlyContinue) -join " / ")
      $said += "installed apps entry gone: $(-not (Test-Path 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\cli-baton'))"
    }
  }
} catch { $said += "error: $($_.Exception.Message)" }
Set-Content -Path (Join-Path $Out "$Step.txt") -Value $said -Encoding UTF8
