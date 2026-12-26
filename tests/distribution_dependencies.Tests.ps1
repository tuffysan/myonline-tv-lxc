$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$gate = Join-Path $PSScriptRoot '../scripts/Test-DistributionDependencies.ps1'
$fixture = Join-Path ([System.IO.Path]::GetTempPath()) ('myonlinetv-dependency-test-' + [guid]::NewGuid().ToString('N'))

function Assert-GateRejects([string]$Expected) {
  $rejected = $false
  try { & $gate -RepoPath $fixture }
  catch {
    if ($_.Exception.Message -notlike "*$Expected*") { throw }
    $rejected = $true
  }
  if (-not $rejected) { throw "Expected dependency gate rejection: $Expected" }
  Write-Host "PASS: rejected $Expected"
}

try {
  New-Item -ItemType Directory -Path (Join-Path $fixture 'scripts') -Force | Out-Null
  $installers = @('install-lxc.sh','update-from-github.sh','scripts/install-local.sh','scripts/update-local.sh')
  foreach ($file in $installers) {
    Set-Content -LiteralPath (Join-Path $fixture $file) -Value '#!/bin/sh' -Encoding UTF8
  }
  & $gate -RepoPath $fixture

  $badScript = Join-Path $fixture 'scripts/added-runtime.sh'
  Set-Content -LiteralPath $badScript -Value ('apt-get install -y ' + 'py' + 'thon3') -Encoding UTF8
  Assert-GateRejects 'Forbidden runtime dependency'
  Remove-Item -LiteralPath $badScript

  $bridge = Join-Path $fixture 'scripts/youtube-bridge'
  New-Item -ItemType Directory -Path $bridge | Out-Null
  Assert-GateRejects 'outside the product distribution'
  Remove-Item -LiteralPath $bridge

  Add-Content -LiteralPath (Join-Path $fixture 'scripts/install-local.sh') -Value 'MYONLINE_YOUTUBE_BRIDGE=1'
  Assert-GateRejects 'must not manage the independent YouTube bridge'
}
finally {
  if (Test-Path -LiteralPath $fixture) { Remove-Item -LiteralPath $fixture -Recurse -Force }
}
Write-Host 'PASS: distribution dependency gate regressions.'
