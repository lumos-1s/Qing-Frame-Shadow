param(
    [string]$PSPath = '',
    [switch]$System
)

# 清框影 PS 面板卸载脚本：删掉扩展目录。
# 默认清「用户级」目录；加 -System 时连 Photoshop 安装目录里的一起清。
# 不动 PlayerDebugMode（可能还有别的未签名扩展在用）。

$ErrorActionPreference = 'SilentlyContinue'
$ExtId = 'com.qingframe.ps.bridge.poc'

function Find-Photoshop {
    $found = New-Object System.Collections.Generic.List[string]
    if ($PSPath) {
        if (Test-Path $PSPath) { $found.Add($PSPath) }
        return $found
    }
    foreach ($base in @('HKLM:\SOFTWARE\Adobe\Photoshop', 'HKLM:\SOFTWARE\WOW6432Node\Adobe\Photoshop')) {
        if (-not (Test-Path $base)) { continue }
        Get-ChildItem $base | ForEach-Object {
            $app = (Get-ItemProperty $_.PSPath).ApplicationPath
            if ($app -and (Test-Path $app)) { $found.Add($app) }
        }
    }
    $roots = @("$env:ProgramFiles\Adobe", "${env:ProgramFiles(x86)}\Adobe")
    foreach ($root in $roots) {
        if (-not $root -or -not (Test-Path $root)) { continue }
        Get-ChildItem $root -Directory -Filter 'Adobe Photoshop*' |
            ForEach-Object { $found.Add($_.FullName) }
    }
    $found | Where-Object { Test-Path (Join-Path $_ 'Required') } | Select-Object -Unique
}

Write-Host ''
Write-Host '清框影 · Photoshop 面板卸载' -ForegroundColor Cyan
Write-Host '--------------------------------'

$targets = @(Join-Path $env:APPDATA 'Adobe\CEP\extensions')
if ($System) {
    foreach ($ps in @(Find-Photoshop)) {
        $targets += (Join-Path $ps 'Required\CEP\extensions')
    }
}

$removed = 0
foreach ($dir in $targets) {
    $dest = Join-Path $dir $ExtId
    if (Test-Path $dest) {
        Remove-Item $dest -Recurse -Force
        Write-Host "  已删除 → $dest" -ForegroundColor Green
        $removed++
    }
}

if ($removed) {
    Write-Host ''
    Write-Host '  卸载完成，重启 Photoshop 生效。' -ForegroundColor Green
} else {
    Write-Host '  没有找到已安装的面板（可能已经卸载过）。' -ForegroundColor Yellow
}
Write-Host ''
