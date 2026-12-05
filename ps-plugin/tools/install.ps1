param(
    [string]$PSPath = '',
    [switch]$System,
    [switch]$NoRegistry
)

# 清框影 PS 面板安装脚本
#
# 默认装到「用户级」CEP 目录：%APPDATA%\Adobe\CEP\extensions
# —— 不需要管理员权限，也不动 Photoshop 安装目录。
# 未签名扩展必须打开 PlayerDebugMode（HKCU，用户级），否则 Photoshop 不加载。
#
# 用法：
#   install.bat                 普通安装（推荐）
#   install.bat -System         装到 Photoshop 安装目录（需要管理员）
#   install.bat -PSPath "D:\PS" 指定 Photoshop 目录
#   install.bat -NoRegistry     只复制文件，不写注册表

$ErrorActionPreference = 'Stop'
$ExtId = 'com.qingframe.ps.bridge.poc'
$SourceRoot = Split-Path -Parent $PSScriptRoot

function Write-Info($msg) { Write-Host "  $msg" }
function Write-Ok($msg) { Write-Host "  $msg" -ForegroundColor Green }
function Write-Warn2($msg) { Write-Host "  $msg" -ForegroundColor Yellow }

function Find-Photoshop {
    $found = New-Object System.Collections.Generic.List[string]
    if ($PSPath) {
        if (Test-Path $PSPath) { $found.Add($PSPath) }
        return $found
    }
    foreach ($base in @('HKLM:\SOFTWARE\Adobe\Photoshop', 'HKLM:\SOFTWARE\WOW6432Node\Adobe\Photoshop')) {
        if (-not (Test-Path $base)) { continue }
        Get-ChildItem $base -ErrorAction SilentlyContinue | ForEach-Object {
            $app = (Get-ItemProperty $_.PSPath -ErrorAction SilentlyContinue).ApplicationPath
            if ($app -and (Test-Path $app)) { $found.Add($app) }
        }
    }
    $roots = @("$env:ProgramFiles\Adobe", "${env:ProgramFiles(x86)}\Adobe")
    foreach ($root in $roots) {
        if (-not $root -or -not (Test-Path $root)) { continue }
        Get-ChildItem $root -Directory -Filter 'Adobe Photoshop*' -ErrorAction SilentlyContinue |
            ForEach-Object { $found.Add($_.FullName) }
    }
    $found | Where-Object { Test-Path (Join-Path $_ 'Required') } | Select-Object -Unique
}

Write-Host ''
Write-Host '清框影 · Photoshop 面板安装' -ForegroundColor Cyan
Write-Host '--------------------------------'

if (-not (Test-Path (Join-Path $SourceRoot 'CSXS\manifest.xml'))) {
    Write-Host '  找不到扩展文件（CSXS\manifest.xml）。' -ForegroundColor Red
    Write-Host '  请确认 安装.bat 与 CSXS、js、jsx 等目录在同一个文件夹里。'
    exit 1
}

$psDirs = @(Find-Photoshop)
if ($PSPath -and -not $psDirs.Count) {
    Write-Host "  指定的 Photoshop 目录不存在：$PSPath" -ForegroundColor Red
    exit 1
}

# 目标目录：默认用户级，-System 时装进每个 Photoshop 的安装目录
$targets = @()
if ($System) {
    foreach ($ps in $psDirs) { $targets += (Join-Path $ps 'Required\CEP\extensions') }
    if (-not $targets.Count) {
        Write-Host '  没找到 Photoshop 安装目录，改用用户级安装。' -ForegroundColor Yellow
    }
}
if (-not $targets.Count) {
    $targets = @(Join-Path $env:APPDATA 'Adobe\CEP\extensions')
}

$copied = 0
foreach ($dir in $targets) {
    $dest = Join-Path $dir $ExtId
    try {
        New-Item -ItemType Directory -Force -Path $dir | Out-Null
        if (Test-Path $dest) { Remove-Item $dest -Recurse -Force }
        New-Item -ItemType Directory -Force -Path $dest | Out-Null
        Copy-Item -Path (Join-Path $SourceRoot '*') -Destination $dest -Recurse -Force `
            -Exclude 'tools', 'build', 'node_modules', 'install.bat', 'uninstall.bat'
        if (Test-Path (Join-Path $dest 'CSXS\manifest.xml')) {
            Write-Ok "已安装 → $dest"
            $copied++
        }
    } catch {
        Write-Warn2 "写入失败：$dest"
        Write-Warn2 "  $($_.Exception.Message)"
        if (-not $System) {
            Write-Warn2 '  试试右键「以管理员身份运行」安装.bat，或加 -System 参数。'
        }
    }
}

if (-not $copied) {
    Write-Host ''
    Write-Host '  安装未完成。' -ForegroundColor Red
    Write-Host '  可以手动把整个文件夹复制到：'
    Write-Host "    $env:APPDATA\Adobe\CEP\extensions\$ExtId"
    exit 1
}

if (-not $NoRegistry) {
    $versions = @(9, 10, 11, 12)
    $okReg = 0
    foreach ($v in $versions) {
        $key = "HKCU:\Software\Adobe\CSXS.$v"
        try {
            if (-not (Test-Path $key)) { New-Item -Path $key -Force | Out-Null }
            New-ItemProperty -Path $key -Name 'PlayerDebugMode' -Value '1' `
                -PropertyType String -Force | Out-Null
            $okReg++
        } catch { }
    }
    if ($okReg) {
        Write-Ok "已开启未签名扩展调试模式（CSXS 9-12，用户级注册表）"
    } else {
        Write-Warn2 '注册表写入失败：请手动把 HKCU\Software\Adobe\CSXS.12 的 PlayerDebugMode 设为 1'
    }
}

Write-Host ''
if ($psDirs.Count) {
    Write-Info '检测到 Photoshop：'
    foreach ($ps in $psDirs) { Write-Info ("  - " + $ps) }
} else {
    Write-Warn2 '没检测到 Photoshop 安装（也可以先装面板，之后打开 PS 即可）。'
}

$running = @(Get-Process -Name 'Photoshop' -ErrorAction SilentlyContinue)
if ($running.Count) {
    Write-Warn2 'Photoshop 正在运行：请先退出再重开，面板才会出现。'
}
Write-Host ''
Write-Host '下一步：' -ForegroundColor Cyan
Write-Info '1. 重启 Photoshop'
Write-Info '2. 菜单栏：窗口 → 扩展功能 → 清框影桥接'
Write-Info '3. 把面板拖到右侧停靠，打开一张照片即可开始'
Write-Host ''
Write-Info '卸载：双击 卸载.bat'
Write-Host ''
