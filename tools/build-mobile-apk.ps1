param(
  [string]$JavaHome = '',
  [string]$Out = "$env:USERPROFILE\Desktop\qingframe-mobile.apk"
)

$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$android = Join-Path $root 'mobile\android'

if (-not $JavaHome) {
  $jdk = Get-ChildItem -Path 'C:\Users\lumos\AppData\Local\Temp\opencode' -Directory -Filter 'jdk-21*' -ErrorAction SilentlyContinue | Sort-Object Name -Descending | Select-Object -First 1
  if ($jdk) {
    $JavaHome = $jdk.FullName
  } elseif ($env:JAVA_HOME) {
    $JavaHome = $env:JAVA_HOME
  }
}
if (-not $JavaHome -or -not (Test-Path (Join-Path $JavaHome 'bin\java.exe'))) {
  throw 'JDK 21 not found. Pass -JavaHome.'
}
$env:JAVA_HOME = $JavaHome
$env:PATH = "$JavaHome\bin;$env:PATH"
$env:ANDROID_HOME = 'C:\Users\lumos\AppData\Local\Android\Sdk'

Write-Host "[apk] JAVA_HOME=$JavaHome"
Push-Location $android
try {
  & .\gradlew.bat assembleDebug --no-daemon
  if ($LASTEXITCODE -ne 0) { throw "Gradle build failed ($LASTEXITCODE)" }
} finally {
  Pop-Location
}

$apk = Get-ChildItem -Path (Join-Path $android 'app\build\outputs\apk\debug') -Filter '*.apk' | Sort-Object LastWriteTime -Descending | Select-Object -First 1
if (-not $apk) { throw 'Build succeeded but APK not found' }
Copy-Item -Force $apk.FullName $Out
Write-Host "[apk] Output: $Out"
Get-Item $Out | Select-Object FullName, Length, LastWriteTime
