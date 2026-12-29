# Makes the one installer .exe from the folder windows\build.ps1 built (D-332): the folder goes inside the
# installer as a zip, and the installer is compiled with the C# compiler inside Windows. Writes its SHA-256
# beside it, which the app's update check needs from a release.
#
#   powershell -ExecutionPolicy Bypass -File windows\package.ps1 -App dist\app -Out dist\cli-baton-setup.exe
param(
  [Parameter(Mandatory = $true)][string]$App,
  [Parameter(Mandatory = $true)][string]$Out
)
$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.IO.Compression.FileSystem
$App = (Resolve-Path $App).Path
New-Item -ItemType Directory -Force -Path (Split-Path $Out) | Out-Null
$zip = Join-Path $env:TEMP ("cli-baton-payload-" + [guid]::NewGuid().ToString("n") + ".zip")
[System.IO.Compression.ZipFile]::CreateFromDirectory($App, $zip, [System.IO.Compression.CompressionLevel]::Optimal, $false)
$csc = Join-Path $env:WINDIR "Microsoft.NET\Framework64\v4.0.30319\csc.exe"
$fw = Join-Path $env:WINDIR "Microsoft.NET\Framework64\v4.0.30319"
& $csc /nologo /target:winexe /optimize+ /platform:anycpu "/out:$Out" "/win32manifest:$(Join-Path $PSScriptRoot 'setup\setup.manifest')" "/win32icon:$(Join-Path $App 'cli-baton.ico')" `
  /r:System.dll /r:System.Core.dll /r:System.Drawing.dll /r:System.Windows.Forms.dll /r:Microsoft.CSharp.dll `
  "/r:$fw\System.IO.Compression.dll" "/r:$fw\System.IO.Compression.FileSystem.dll" "/resource:$zip,payload.zip" (Join-Path $PSScriptRoot "setup\Setup.cs")
$code = $LASTEXITCODE
Remove-Item $zip -Force
if ($code -ne 0) { throw "the installer didn't compile" }
$hash = (Get-FileHash $Out -Algorithm SHA256).Hash.ToLower()
Set-Content -Path "$Out.sha256" -Value "$hash  $(Split-Path $Out -Leaf)" -Encoding ASCII
Write-Host ("installer {0} ({1:N1} MB), sha256 {2}" -f $Out, ((Get-Item $Out).Length / 1MB), $hash)
