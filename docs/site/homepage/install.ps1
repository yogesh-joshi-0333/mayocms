# Mayo installer for Windows (PowerShell 5.1 or newer):
#   irm https://mayo.devyogesh.com/install.ps1 | iex
# It installs into %USERPROFILE%\mayo, needs no administrator rights and changes nothing outside that folder.
# If neither Node.js 24 nor 26 is installed, the official build is downloaded into the folder and checksum-verified.
# Settings (environment variables): MAYO_DIR, MAYO_REF (branch or tag), PORT, MAYO_NO_START=1.
# Everything runs from one function called on the last line, so a half-downloaded script does nothing,
# and it never calls "exit", which would close your window when piped to iex.

function Install-Mayo {
  $ErrorActionPreference = 'Stop'
  $ProgressPreference = 'SilentlyContinue'
  [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

  $repo = 'https://github.com/yogesh-joshi-0333/mayocms.git'
  if ($env:MAYO_REPO) { $repo = $env:MAYO_REPO }
  $ref = $env:MAYO_REF
  $nodeDist = 'https://nodejs.org/dist/latest-v26.x'
  $dir = Join-Path $HOME 'mayo'
  if ($env:MAYO_DIR) { $dir = $env:MAYO_DIR }
  $dir = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($dir)
  # Windows PowerShell mangles a trailing backslash in an argument to git or tar.
  if ($dir -ne [IO.Path]::GetPathRoot($dir)) { $dir = $dir.TrimEnd('\', '/') }

  function Say($text) { Write-Host "`n==> $text" -ForegroundColor Yellow }
  function Stop-Install($text) { throw "Mayo install failed: $text" }
  # npm and git write notices to stderr; some PowerShell hosts would treat those as fatal under 'Stop'.
  function Invoke-Tool([scriptblock]$command) {
    $ErrorActionPreference = 'Continue'
    & $command
  }
  function Test-Command($name) { [bool](Get-Command $name -ErrorAction SilentlyContinue) }
  function Test-Node {
    if (-not ((Test-Command 'node') -and (Test-Command 'npm.cmd'))) { return $false }
    $version = (Invoke-Tool { & node -p 'process.versions.node' }).Split('.')
    return (([int]$version[0] -eq 24 -and [int]$version[1] -ge 11) -or ([int]$version[0] -eq 26 -and [int]$version[1] -ge 13))
  }
  function Test-Mayo {
    $package = Join-Path $dir 'packages\core\package.json'
    return ((Test-Path -LiteralPath $package) -and ((Get-Content -LiteralPath $package -Raw) -match '"name":\s*"mayocms"'))
  }
  # Unpacks a .zip, dropping its single top folder. Windows' own tar copes with long paths.
  function Expand-Flat($zip, $target) {
    New-Item -ItemType Directory -Force -Path $target | Out-Null
    $tar = Join-Path $env:SystemRoot 'System32\tar.exe'
    if (Test-Path $tar) {
      Invoke-Tool { & $tar -xf $zip -C $target --strip-components 1 }
      if ($LASTEXITCODE -ne 0) { Stop-Install "could not unpack $zip." }
    } else {
      $unpacked = Join-Path $tmp ([IO.Path]::GetRandomFileName())
      Expand-Archive -LiteralPath $zip -DestinationPath $unpacked
      Get-ChildItem -LiteralPath (Get-ChildItem -LiteralPath $unpacked | Select-Object -First 1).FullName -Force |
        Move-Item -Destination $target -Force
    }
  }

  $tmp = Join-Path ([IO.Path]::GetTempPath()) ('mayo-install-' + [IO.Path]::GetRandomFileName())
  New-Item -ItemType Directory -Path $tmp | Out-Null
  $oldPath = $env:PATH
  try {
    $git = (Test-Command 'git') -and -not $env:MAYO_NO_GIT
    if (Test-Mayo) {
      if (-not (Test-Path -LiteralPath (Join-Path $dir '.git'))) {
        Say 'This copy was installed without Git, so it is NOT being updated. See the install guide.'
      } elseif (-not $git) {
        Say "Git is not available, so Mayo in $dir is NOT being updated."
      } elseif ($ref) {
        Say "Switching Mayo in $dir to $ref"
        Invoke-Tool { & git -C $dir fetch --quiet --depth 1 origin $ref }
        if ($LASTEXITCODE -ne 0) { Stop-Install "could not download $ref." }
        Invoke-Tool { & git -C $dir checkout --quiet FETCH_HEAD }
        if ($LASTEXITCODE -ne 0) { Stop-Install "could not switch to $ref. Do you have local changes in $dir?" }
      } else {
        Invoke-Tool { & git -C $dir symbolic-ref -q HEAD | Out-Null }
        if ($LASTEXITCODE -eq 0) {
          Say "Updating Mayo in $dir"
          Invoke-Tool { & git -C $dir pull --ff-only --quiet }
          if ($LASTEXITCODE -ne 0) { Stop-Install "could not update $dir. Do you have local changes there?" }
        } else {
          Say "Mayo in $dir is pinned to one version. Set MAYO_REF to change it."
        }
      }
    } else {
      if ((Test-Path -LiteralPath $dir) -and (Get-ChildItem -LiteralPath $dir -Force | Select-Object -First 1)) {
        Stop-Install "$dir exists and is not a Mayo folder. Set MAYO_DIR to another folder."
      }
      Say "Downloading Mayo to $dir"
      # Download into a staging folder and rename it, so an interrupted run never leaves half an install.
      $staging = "$dir.mayo-partial"
      if (Test-Path -LiteralPath $staging) { Remove-Item -LiteralPath $staging -Recurse -Force }
      if ($git) {
        $branch = @()
        if ($ref) { $branch = @('--branch', $ref) }
        Invoke-Tool { & git clone --quiet --depth 1 @branch $repo $staging }
        if ($LASTEXITCODE -ne 0) { Stop-Install 'git could not download Mayo.' }
      } else {
        $name = $ref
        if (-not $name) { $name = 'main' }
        $zip = Join-Path $tmp 'mayo.zip'
        Invoke-WebRequest -UseBasicParsing -Uri (($repo -replace '\.git$', '') + "/archive/$name.zip") -OutFile $zip
        Expand-Flat $zip $staging
      }
      if (Test-Path -LiteralPath $dir) { Remove-Item -LiteralPath $dir -Force }
      Move-Item -LiteralPath $staging -Destination $dir
    }

    $nodeDir = Join-Path $dir '.node'
    if (Test-Path -LiteralPath (Join-Path $nodeDir 'node.exe')) { $env:PATH = "$nodeDir;$env:PATH" }
    if ($env:MAYO_PRIVATE_NODE -or -not (Test-Node)) {
      $arch = $env:PROCESSOR_ARCHITEW6432
      if (-not $arch) { $arch = $env:PROCESSOR_ARCHITECTURE }
      if ($arch -eq 'ARM64') { $arch = 'arm64' } elseif ($arch -eq 'AMD64') { $arch = 'x64' } else {
        Stop-Install "no Node.js download for $arch. Install Node.js 26 yourself, then run this again."
      }
      Say "Downloading Node.js 26 (only for Mayo, in $nodeDir)"
      $sums = (Invoke-WebRequest -UseBasicParsing -Uri "$nodeDist/SHASUMS256.txt").Content
      if ($sums -is [byte[]]) { $sums = [Text.Encoding]::UTF8.GetString($sums) }
      $match = [regex]::Match($sums, "(?m)^([0-9a-f]{64})\s+(node-v26\.\d+\.\d+-win-$arch\.zip)\s*$")
      if (-not $match.Success) { Stop-Install "no Node.js 26 build found for Windows $arch." }
      $file = $match.Groups[2].Value
      $zip = Join-Path $tmp $file
      Invoke-WebRequest -UseBasicParsing -Uri "$nodeDist/$file" -OutFile $zip
      if ((Get-FileHash -Algorithm SHA256 -LiteralPath $zip).Hash -ne $match.Groups[1].Value) {
        Stop-Install 'the Node.js download does not match its checksum.'
      }
      if (Test-Path -LiteralPath $nodeDir) { Remove-Item -LiteralPath $nodeDir -Recurse -Force }
      Expand-Flat $zip $nodeDir
      $env:PATH = "$nodeDir;$oldPath"
      if (-not (Test-Node)) { Stop-Install 'the downloaded Node.js does not run on this system.' }
    }

    Push-Location -LiteralPath $dir
    try {
      Say 'Installing packages (a few minutes the first time)'
      Invoke-Tool { & npm.cmd ci --include=dev --no-audit --no-fund }
      if ($LASTEXITCODE -ne 0) { Stop-Install 'npm could not install the packages.' }
      Say 'Building'
      Invoke-Tool { & npm.cmd run build }
      if ($LASTEXITCODE -ne 0) { Stop-Install 'the build failed.' }
    } finally {
      Pop-Location
    }

    $launcher = @(
      '@echo off',
      'rem Starts Mayo. Another port: set PORT=5000 and run this again.',
      'cd /d "%~dp0"',
      'if exist ".node\node.exe" set "PATH=%~dp0.node;%PATH%"',
      'npm.cmd start'
    )
    Set-Content -LiteralPath (Join-Path $dir 'start.cmd') -Value $launcher -Encoding ascii
    $exclude = Join-Path $dir '.git\info\exclude'
    if ((Test-Path -LiteralPath $exclude) -and -not (Select-String -LiteralPath $exclude -SimpleMatch '/start.cmd' -Quiet)) {
      Add-Content -LiteralPath $exclude -Value @('', '/start.sh', '/start.cmd', '/.node/') -Encoding ascii
    }

    $port = $env:PORT
    if (-not $port) { $port = '4444' }
    Say "Mayo is installed in $dir"
    Write-Host "Start it any time with: $dir\start.cmd"
    Write-Host "Then open: http://localhost:$port/setup"
    if (-not $env:MAYO_NO_START) {
      Say 'Starting Mayo (press Ctrl+C to stop)'
      Invoke-Tool { & (Join-Path $dir 'start.cmd') }
    }
  } finally {
    $env:PATH = $oldPath
    Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue
  }
}

Install-Mayo
