'use strict';
/*
 * 打一个「用户能直接双击安装」的发布包：
 *   npm run ps:release
 * 产物：build/qingframe-ps-v<版本>.zip
 *
 * 包里只放运行必需的文件 + 两个脚本：
 *   install.bat / uninstall.bat        ← 双击入口（ASCII 文件名，避免压缩包乱码）
 *   tools/install.ps1 / uninstall.ps1  ← 真正的安装逻辑
 *   安装说明.txt                        ← 给用户看的步骤
 *   CSXS css js jsx lib icon.png README.md
 *
 * 刻意不打 ZXP：自签名 ZXP 同样需要 PlayerDebugMode，还要额外的签名工具链；
 * 用户级目录 + 双击脚本是免费面板最省事的路径。
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');            // ps-plugin
const PROJECT = path.resolve(ROOT, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(PROJECT, 'package.json'), 'utf8'));
const VERSION = pkg.version || '0.0.0';

const STAGE = path.join(PROJECT, 'build', 'release', 'qingframe-ps-v' + VERSION);
const OUT = path.join(PROJECT, 'build', 'qingframe-ps-v' + VERSION + '.zip');

const DIRS = ['CSXS', 'css', 'js', 'jsx', 'lib', 'devices', 'assets'];
const FILES = ['icon.png', 'index.html', 'README.md', 'install.bat', 'uninstall.bat'];

const GUIDE = `清框影 · Photoshop 面板 安装说明
================================

支持：Windows 10 / 11 · Photoshop 2022 及以上（CEP 12）

【安装】
1. 先把整个压缩包解压到任意位置（不要在压缩包里直接双击）
2. 双击 install.bat
3. 看到「已安装 → ...」后，重启 Photoshop
4. 菜单栏：窗口 → 扩展功能 → 清框影桥接
   建议把面板拖到右侧停靠，之后每次都能在「扩展功能」里找到

【为什么不需要管理员权限】
面板装在当前用户目录下：
  %APPDATA%\\Adobe\\CEP\\extensions\\com.qingframe.ps.bridge.poc
脚本同时为本机打开「未签名扩展调试模式」：
  HKCU\\Software\\Adobe\\CSXS.9-12 → PlayerDebugMode = 1
只写当前用户，不碰 Photoshop 安装目录，也不改系统设置。

【安全说明】
install.bat / tools\\install.ps1 都是纯文本，可以用记事本打开逐行核对；
它们只做两件事：复制文件、写上面那一个用户级注册表值。
如果被安全软件拦截，选「仍要运行」即可，或者按上面的「手动兜底」自己复制。

【卸载】
双击 uninstall.bat，然后重启 Photoshop。

【常见问题】
· 菜单里找不到：先确认 Photoshop 已完全退出并重启；
  再确认「窗口 → 扩展功能」里没有别的同名项。
· 面板空白或按钮无反应：确认 Photoshop 版本 ≥ 2022；
  关闭面板重新打开，或重启 Photoshop。
· 想装进 Photoshop 安装目录（所有用户可用）：
  install.bat -System   （需要管理员权限）
· 想指定某个 Photoshop 目录：
  install.bat -PSPath "D:\\PS2026\\Adobe Photoshop 2026"

详细功能说明见 README.md。
`;

function copyDir(from, to) {
    fs.mkdirSync(to, { recursive: true });
    fs.cpSync(from, to, { recursive: true });
}

function main() {
    if (fs.existsSync(STAGE)) fs.rmSync(STAGE, { recursive: true, force: true });
    fs.mkdirSync(STAGE, { recursive: true });

    for (const d of DIRS) {
        const from = path.join(ROOT, d);
        if (!fs.existsSync(from)) throw new Error('缺少目录：' + d);
        copyDir(from, path.join(STAGE, d));
    }
    for (const f of FILES) {
        const from = path.join(ROOT, f);
        if (!fs.existsSync(from)) throw new Error('缺少文件：' + f);
        fs.copyFileSync(from, path.join(STAGE, f));
    }
    copyDir(path.join(ROOT, 'tools'), path.join(STAGE, 'tools'));
    // 分发包里只留安装器，测试/打包脚本不出去
    for (const f of fs.readdirSync(path.join(STAGE, 'tools'))) {
        if (!/^(install|uninstall)\.ps1$/.test(f)) {
            fs.rmSync(path.join(STAGE, 'tools', f), { recursive: true, force: true });
        }
    }

    // 打包前自检：index.html 引用的本地脚本/样式、manifest 入口都必须真的进了分发包。
    // 之前漏拷 index.html 时压缩包照样能生成，但安装后 CEP 找不到 MainPath，面板直接起不来。
    if (!fs.existsSync(path.join(STAGE, 'index.html'))) {
        throw new Error('分发包缺少 index.html');
    }
    const html = fs.readFileSync(path.join(STAGE, 'index.html'), 'utf8');
    const refs = Array.from(html.matchAll(/(?:src|href)="([^"]+)"/g))
        .map((m) => m[1]).filter((u) => !/^(https?:|data:|#)/.test(u));
    const need = ['CSXS/manifest.xml', 'jsx/host.jsx'].concat(refs.map((u) => u.split(/[?#]/)[0]));
    const missing = Array.from(new Set(need)).filter((rel) => !fs.existsSync(path.join(STAGE, rel)));
    if (missing.length) throw new Error('分发包缺少文件：' + missing.join(', '));

    // 说明文件用 UTF-8 BOM，记事本/资源管理器预览都不会乱码
    fs.writeFileSync(path.join(STAGE, '安装说明.txt'), '\ufeff' + GUIDE.replace(/\n/g, '\r\n'));

    if (fs.existsSync(OUT)) fs.rmSync(OUT, { force: true });
    fs.mkdirSync(path.dirname(OUT), { recursive: true });
    // Compress-Archive 打包整个 stage 目录 → 解压后是一个完整文件夹
    execFileSync('powershell', [
        '-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command',
        'Compress-Archive -Path ' + JSON.stringify(STAGE) + ' -DestinationPath '
            + JSON.stringify(OUT) + ' -Force'
    ], { stdio: 'inherit' });

    const kb = Math.round(fs.statSync(OUT).size / 1024);
    console.log('\n发布包已生成：' + OUT + '（' + kb + ' KB，v' + VERSION + '）');
    console.log('用户流程：解压 → 双击 install.bat → 重启 Photoshop → 窗口 → 扩展功能');
}

main();
