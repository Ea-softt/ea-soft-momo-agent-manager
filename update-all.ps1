[CmdletBinding()]
param(
    [ValidateSet('debug', 'release', 'none')]
    [string]$AndroidBuild = 'debug',
    [switch]$SkipTests,
    [switch]$SkipFrontend
)

$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$app = Join-Path $root 'react-momo-agent'
$android = Join-Path $app 'android'

function Step([string]$message) { Write-Host "`n==> $message" -ForegroundColor Cyan }
function Run([scriptblock]$command, [string]$failure) {
    & $command
    if ($LASTEXITCODE -ne 0) { throw $failure }
}

if (-not $SkipFrontend) {
    Push-Location $app
    try {
        if (-not $SkipTests) {
            Step 'Running frontend tests'
            Run { npm test } 'Frontend tests failed.'
        }
        Step 'Building frontend and syncing to Android'
        Run { npm run cap:sync:android } 'Frontend build or Capacitor sync failed.'
    } finally { Pop-Location }

    if ($AndroidBuild -ne 'none') {
        Push-Location $android
        try {
            if (-not $SkipTests) {
                Step 'Running Android unit tests'
                Run { .\gradlew.bat testDebugUnitTest } 'Android unit tests failed.'
            }
            if ($AndroidBuild -eq 'release') {
                Step 'Building Android release bundle (AAB)'
                Run { .\gradlew.bat bundleRelease } 'Android release build failed.'
                Write-Host "Bundle: $android\app\build\outputs\bundle\release"
            } else {
                Step 'Building Android debug APK'
                Run { .\gradlew.bat assembleDebug } 'Android debug build failed.'
                Write-Host "APK: $android\app\build\outputs\apk\debug\app-debug.apk"
            }
        } finally { Pop-Location }
    }
}

Step 'Offline app update completed'
