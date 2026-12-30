# Builds the cli-baton app for Windows into one folder (D-331). Needs only Windows, Node and npm (for the
# engine's own pinned packages): the window is compiled with the C# compiler that ships inside Windows'
# .NET Framework, and the two downloads (Node and the WebView2 SDK) are checked against windows/pins.json.
#
#   powershell -ExecutionPolicy Bypass -File windows\build.ps1 -Out dist\app
#
# The folder it makes:
#   cli-baton.exe, cli-baton.exe.config      the window and the icon by the clock
#   Microsoft.Web.WebView2.*.dll, WebView2Loader.dll
#   node\node.exe (+ its LICENSE)            the app's own Node
#   engine\packages\core, engine\node_modules  cli-baton itself, from this checkout, with its pinned packages
param(
  [Parameter(Mandatory = $true)][string]$Out,
  [string]$Cache = (Join-Path $env:TEMP "cli-baton-build-cache")
)
$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"
$repo = Resolve-Path (Join-Path $PSScriptRoot "..")
$pins = Get-Content (Join-Path $PSScriptRoot "pins.json") -Raw | ConvertFrom-Json
New-Item -ItemType Directory -Force -Path $Out, $Cache | Out-Null
$Out = (Resolve-Path $Out).Path

function Get-Pinned($pin, $name) {
  $file = Join-Path $Cache $name
  if (-not (Test-Path $file) -or (Get-FileHash $file -Algorithm SHA256).Hash.ToLower() -ne $pin.sha256) {
    Write-Host "download $($pin.url)"
    Invoke-WebRequest -Uri $pin.url -OutFile $file -UseBasicParsing
  }
  $hash = (Get-FileHash $file -Algorithm SHA256).Hash.ToLower()
  if ($hash -ne $pin.sha256) { Remove-Item $file -Force; throw "checksum of $name is $hash, pinned $($pin.sha256): refused" }
  Write-Host "ok $name ($hash)"
  return $file
}

Add-Type -AssemblyName System.IO.Compression.FileSystem
function Expand-Entries($zip, $map) {
  $z = [System.IO.Compression.ZipFile]::OpenRead($zip)
  try {
    foreach ($k in $map.Keys) {
      $e = $z.Entries | Where-Object { $_.FullName -eq $k } | Select-Object -First 1
      if (-not $e) { throw "$k is not in $zip" }
      $dest = $map[$k]
      New-Item -ItemType Directory -Force -Path (Split-Path $dest) | Out-Null
      [System.IO.Compression.ZipFileExtensions]::ExtractToFile($e, $dest, $true)
    }
  } finally { $z.Dispose() }
}

# 1. The two downloads.
$nodeZip = Get-Pinned $pins.node "node-v$($pins.node.version)-win-x64.zip"
$wvPkg = Get-Pinned $pins.webview2 "microsoft.web.webview2.$($pins.webview2.version).nupkg"
$n = "node-v$($pins.node.version)-win-x64"
Expand-Entries $nodeZip @{ "$n/node.exe" = (Join-Path $Out "node\node.exe"); "$n/LICENSE" = (Join-Path $Out "node\LICENSE") }
Expand-Entries $wvPkg @{
  "lib/net462/Microsoft.Web.WebView2.Core.dll" = (Join-Path $Out "Microsoft.Web.WebView2.Core.dll")
  "lib/net462/Microsoft.Web.WebView2.WinForms.dll" = (Join-Path $Out "Microsoft.Web.WebView2.WinForms.dll")
  "runtimes/win-x64/native/WebView2Loader.dll" = (Join-Path $Out "WebView2Loader.dll")
  "LICENSE.txt" = (Join-Path $Out "licenses\WebView2-LICENSE.txt")
}

# 2. The window, with Windows' own C# compiler.
$csc = Join-Path $env:WINDIR "Microsoft.NET\Framework64\v4.0.30319\csc.exe"
if (-not (Test-Path $csc)) { throw "the .NET Framework 4 C# compiler isn't at $csc" }
node (Join-Path $PSScriptRoot "make-icon.mjs") (Join-Path $Out "cli-baton.ico")
if ($LASTEXITCODE -ne 0) { throw "the icon wasn't drawn" }
$src = Join-Path $PSScriptRoot "app\CliBatonApp.cs"
& $csc /nologo /target:winexe /optimize+ /platform:x64 "/out:$(Join-Path $Out 'cli-baton.exe')" "/win32manifest:$(Join-Path $PSScriptRoot 'app\app.manifest')" "/win32icon:$(Join-Path $Out 'cli-baton.ico')" `
  /r:System.dll /r:System.Drawing.dll /r:System.Windows.Forms.dll `
  "/r:$(Join-Path $Out 'Microsoft.Web.WebView2.Core.dll')" "/r:$(Join-Path $Out 'Microsoft.Web.WebView2.WinForms.dll')" $src
if ($LASTEXITCODE -ne 0) { throw "the window didn't compile" }
Copy-Item (Join-Path $PSScriptRoot "app\cli-baton.exe.config") (Join-Path $Out "cli-baton.exe.config") -Force

# 3. The engine: cli-baton from this checkout, with only its own packages, as the lock file pins them.
$stage = Join-Path $env:TEMP ("cli-baton-engine-" + [guid]::NewGuid().ToString("n"))
New-Item -ItemType Directory -Force -Path $stage | Out-Null
foreach ($f in @("package.json", "package-lock.json")) { Copy-Item (Join-Path $repo $f) $stage }
foreach ($w in @("core", "jobs", "learn")) { New-Item -ItemType Directory -Force -Path (Join-Path $stage "packages\$w") | Out-Null; Copy-Item (Join-Path $repo "packages\$w\package.json") (Join-Path $stage "packages\$w") }
Push-Location $stage
try { npm ci --omit=dev --ignore-scripts --no-audit --no-fund --workspace cli-baton --include-workspace-root=false; if ($LASTEXITCODE -ne 0) { throw "npm ci failed" } } finally { Pop-Location }
$engine = Join-Path $Out "engine"
if (Test-Path $engine) { Remove-Item $engine -Recurse -Force }
New-Item -ItemType Directory -Force -Path (Join-Path $engine "packages\core") | Out-Null
foreach ($d in @("bin", "src", "app", "spec")) { Copy-Item (Join-Path $repo "packages\core\$d") (Join-Path $engine "packages\core\$d") -Recurse }
foreach ($f in @("package.json", "LICENSE", "README.md")) { Copy-Item (Join-Path $repo "packages\core\$f") (Join-Path $engine "packages\core") }
Copy-Item (Join-Path $stage "node_modules") (Join-Path $engine "node_modules") -Recurse
# Workspace links npm made for the other packages are not part of cli-baton.
foreach ($l in @("cli-baton", "cli-baton-jobs", "cli-baton-learn")) { $p = Join-Path $engine "node_modules\$l"; if (Test-Path $p) { Remove-Item $p -Recurse -Force } }
Remove-Item $stage -Recurse -Force
# Tells cli-baton it is the app's copy (D-332): `upgrade` and `uninstall` leave the folder to the app.
$ver = (Get-Content (Join-Path $repo "packages\core\package.json") -Raw | ConvertFrom-Json).version
Set-Content -Path (Join-Path $engine ".cli-baton-app.json") -Value ("{`"app`":`"windows`",`"version`":`"$ver`"}") -Encoding ASCII
Copy-Item (Join-Path $repo "LICENSE") (Join-Path $Out "licenses\cli-baton-LICENSE.txt")

# What cli-baton's own messages look like, read from its source, for Copy a report (D-347). The list needs the
# TypeScript parser, pinned in the lock file with the repository's other tools.
if (-not (Test-Path (Join-Path $repo "node_modules\typescript"))) {
  Push-Location $repo
  try { npm ci --ignore-scripts --no-audit --no-fund; if ($LASTEXITCODE -ne 0) { throw "npm ci failed" } } finally { Pop-Location }
}
node (Join-Path $PSScriptRoot "report-lines.mjs") (Join-Path $Out "report-lines.txt")
if ($LASTEXITCODE -ne 0) { throw "cli-baton's messages weren't listed" }

$size = (Get-ChildItem $Out -Recurse -File | Measure-Object Length -Sum).Sum
Write-Host ("built {0} ({1:N1} MB)" -f $Out, ($size / 1MB))
