'use strict';
// 手机版面板能力对齐：预设不支持的滑块/分组必须收起，别让用户对着无效控件拖。
// 用法：node tools/run-electron.js tools/test-mobile-caps.js
const path = require('path');
const { app, BrowserWindow } = require('electron');

process.stdout.on('error', () => {});
process.stderr.on('error', () => {});

const INDEX = path.join(__dirname, '..', 'mobile', 'www', 'index.html');
const fails = [];
const check = (ok, label, extra) => {
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${extra ? ' | ' + extra : ''}`);
    if (!ok) fails.push(label);
};

app.whenReady().then(async () => {
    const win = new BrowserWindow({ width: 390, height: 844, show: false,
        webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true } });
    const errors = [];
    win.webContents.on('console-message', (_e, level, message) => {
        if (/willReadFrequently/.test(message)) return; // getImageData 的常规性能提示，不是错误
        if (level === 2 || /Uncaught|is not defined|Cannot read/i.test(message)) errors.push(message);
    });
    // 上一轮跑完的草稿会带进下一轮（EXIF 开关、手填参数），先清干净再测
    try { await win.webContents.session.clearStorageData({ storages: ['localstorage'] }); } catch (_) {}
    await win.loadFile(INDEX);
    const exec = (x) => win.webContents.executeJavaScript(x, true);
    for (let i = 0; i < 100; i++) { if (await exec('!!window.QF_MOBILE_READY')) break; await new Promise((r) => setTimeout(r, 100)); }

    const r = await exec(`(async () => {
        const wait = ms => new Promise(res => setTimeout(res, ms));
        const out = { err: '' };
        try {
            const ph = document.createElement('canvas'); ph.width = 400; ph.height = 300;
            const pg = ph.getContext('2d'); pg.fillStyle = '#889'; pg.fillRect(0, 0, 400, 300);
            ph.naturalWidth = 400; ph.naturalHeight = 300; ph.complete = true;
            // 第二张带 EXIF：用来验「从其他照片导入参数」
            const ph2 = document.createElement('canvas'); ph2.width = 400; ph2.height = 300;
            ph2.getContext('2d').fillStyle = '#986'; ph2.getContext('2d').fillRect(0, 0, 400, 300);
            ph2.naturalWidth = 400; ph2.naturalHeight = 300; ph2.complete = true;
            window.qfsNative.pickImages = async () => [
                { el: ph, name: 'caps.jpg', w: 400, h: 300, grade: null },
                { el: ph2, name: 'caps2.jpg', w: 400, h: 300, grade: null,
                  exif: { make: 'SONY', model: 'A7M4', shutter: '1/250s', aperture: 'f/2.8',
                      iso: 'ISO400', focal: '50mm', focal35: 75 } }
            ];
            document.getElementById('btnPick').click();
            await wait(420);
            // 回到第一张（没有 EXIF 的那张）
            const t0 = document.querySelector('[data-current="0"]');
            if (t0) t0.click();
            await wait(320);

            const presetBy = (name) => (window.QF_PRESETS || []).findIndex(p => p.templateName === name);
            const apply = async (name) => {
                const i = presetBy(name);
                if (i < 0) throw new Error('missing preset ' + name);
                document.querySelector('#tabbar [data-page="home"]').click();
                await wait(160);
                const card = document.querySelector('[data-home-preset="' + i + '"]');
                if (!card) throw new Error('missing card ' + name);
                card.click();
                await wait(280);
            };
            const openEdit = async (sub) => {
                document.querySelector('[data-tab="edit"]').click();
                await wait(160);
                if (sub === 'style') {
                    document.getElementById('btnHdrMore').click();
                    await wait(200);
                    const row = document.querySelector('#styleModal [data-hmenu="style"]');
                    if (row) row.click();
                } else {
                    const b = document.querySelector('[data-edit-sub="' + sub + '"]');
                    if (b) b.click();
                }
                await wait(220);
            };
            const labels = () => Array.from(document.querySelectorAll('#panel .ctl-row > label'))
                .map(x => x.textContent.trim());
            const groups = () => Array.from(document.querySelectorAll('#panel details > summary'))
                .map(x => x.textContent.trim());
            const hash = () => {
                const cv = document.getElementById('previewCanvas');
                // 纯色测试图上按像素抽样会得到一样的哈希，直接比整幅编码更可靠
                return cv.width + 'x' + cv.height + ':' + cv.toDataURL('image/png').length;
            };
            const toggleBlur = async (on) => {
                const row = Array.from(document.querySelectorAll('#panel .ctl-row')).find((x) => {
                    const l = x.querySelector('label');
                    return l && l.textContent.trim() === '开启背景模糊';
                });
                if (!row) return false;
                const cb = row.querySelector('[data-ctl]');
                cb.checked = !!on;
                cb.dispatchEvent(new Event('change', { bubbles: true }));
                await wait(350);
                return true;
            };

            // 1) 老相册角贴：能力表只认照片圆角 → 边距/缩放不出现
            await apply('老相册角贴');
            await openEdit('border');
            out.albumLabels = labels();
            out.albumGroups = groups();

            // 支持位移的风格：背景模糊-经典要保留「位置微调」
            await apply('背景模糊-经典');
            await openEdit('border');
            out.blurGroups = groups();

            // 2) 相框预设的「开启背景模糊」必须写 signBgBlur 并真的改变画布
            await apply('签名纪念');
            await openEdit('border');
            const frameHash = hash();
            out.frameBlurBefore = Number(window.App.template.signBgBlur) || 0;
            out.frameToggle = await toggleBlur(true);
            out.frameBlurOn = Number(window.App.template.signBgBlur) || 0;
            out.frameBlurChanged = hash() !== frameHash;
            out.frameBlurInt = labels().indexOf('模糊程度') >= 0;
            await toggleBlur(false);
            out.frameBlurOff = Number(window.App.template.signBgBlur) || 0;

            // 3) 赛博故障：五个数值档都支持；相框风格不显示图层四组
            await apply('赛博故障');
            await openEdit('border');
            out.cyberLabels = labels();
            out.cyberGroups = groups();
            out.cyberNote = Array.from(document.querySelectorAll('#panel .panel-note'))
                .map((x) => x.textContent).join(' ');

            // 3) NOMO 是图层模板：填充/描边/边框圆角/阴影都要在
            await apply('NOMO复古相机');
            await openEdit('border');
            out.nomoLabels = labels();
            out.nomoGroups = groups();
            // 打开背景模糊后切到卡片管线，图层四组应立即收起；关掉再回来
            const blurRow = Array.from(document.querySelectorAll('#panel .ctl-row')).find((x) => {
                const l = x.querySelector('label');
                return l && l.textContent.trim() === '开启背景模糊';
            });
            if (blurRow) {
                const cb = blurRow.querySelector('[data-ctl]');
                cb.checked = true;
                cb.dispatchEvent(new Event('change', { bubbles: true }));
                await wait(300);
                out.cardGroups = groups();
                const t2 = Array.from(document.querySelectorAll('#panel .ctl-row')).find((x) => {
                    const l = x.querySelector('label');
                    return l && l.textContent.trim() === '开启背景模糊';
                });
                if (t2) {
                    const cb2 = t2.querySelector('[data-ctl]');
                    cb2.checked = false;
                    cb2.dispatchEvent(new Event('change', { bubbles: true }));
                    await wait(300);
                }
                out.backGroups = groups();
            }
            await openEdit('text');
            out.nomoTextLabels = labels();

            // 4) 签名纪念：署名/头像要有，参数位置不该出现
            await apply('签名纪念');
            await openEdit('text');
            out.signLabels = labels();
            const sigInput = Array.from(document.querySelectorAll('#panel .ctl-row')).find((x) => {
                const l = x.querySelector('label');
                return l && l.textContent.trim() === '署名内容';
            });
            if (sigInput) {
                const inp = sigInput.querySelector('[data-ctl]');
                inp.value = '能力测试署名';
                inp.dispatchEvent(new Event('input', { bubbles: true }));
                await wait(120);
                out.signValue = window.App.template.userSignature;
            }

            // 5) 赛博故障：不画签名，也没有通用 EXIF 参数条
            await apply('赛博故障');
            await openEdit('text');
            out.cyberTextLabels = labels();
            out.cyberTextGroups = groups();

            // 6) 分边边距：图层模板可以只调一条边，拖了要真改画布
            await apply('NOMO复古相机');
            await openEdit('border');
            const chips = Array.from(document.querySelectorAll('#panel [data-edge]'));
            out.edgeChips = chips.map((x) => x.dataset.edge);
            out.edgeLabels = chips.map((x) => x.textContent.replace(/\\s+/g, ''));
            const h0 = hash();
            const m0 = Object.assign({}, window.App.template.baseMargin || {});
            const downChip = chips.find((x) => x.dataset.edge === 'bottom');
            if (downChip) {
                downChip.click();
                await wait(120);
                const sl = document.getElementById('edgeSlider');
                out.edgeSliderStart = sl ? Number(sl.value) : -1;
                sl.value = 160;
                sl.dispatchEvent(new Event('input', { bubbles: true }));
                await wait(1600);
                const m1 = window.App.template.baseMargin || {};
                out.edgeAfterOne = [Number(m1.marginTop), Number(m1.marginBottom), Number(m1.marginLeft)];
                out.edgeOneChanged = hash() !== h0;
                out.edgeChipText = (document.querySelector('#panel [data-edge="bottom"] b') || {}).textContent;
                // 「全部」：四边一起拉到同一个值
                const allChip = chips.find((x) => x.dataset.edge === 'all');
                allChip.click();
                await wait(120);
                sl.value = 90;
                sl.dispatchEvent(new Event('input', { bubbles: true }));
                await wait(340);
                const m2 = window.App.template.baseMargin || {};
                out.edgeAll = [Number(m2.marginTop), Number(m2.marginBottom), Number(m2.marginLeft), Number(m2.marginRight)];
                out.edgeGlobal = Number(m2.globalMargin);
            }
            out.edgeBase = [Number(m0.marginTop), Number(m0.marginBottom)];

            // 7b) 画布比例：点 1:1 画布真的变方（引擎只补边不裁照片）
            await apply('NOMO复古相机');
            await openEdit('border');
            const cvs = document.getElementById('previewCanvas');
            const beforeRatio = cvs.width / cvs.height;
            const ratioChip = document.querySelector('#panel [data-ratio="1:1"]');
            if (ratioChip) ratioChip.click();
            await wait(1600);
            out.ratioAfter = {
                ratio: +(cvs.width / cvs.height).toFixed(2),
                before: +beforeRatio.toFixed(2),
                chip: (document.querySelector('#panel [data-ratio="1:1"]') || {}).className,
                tpl: window.App.template.canvasRatio
            };
            // 切回原图，别影响后面的用例
            const origChip = document.querySelector('#panel [data-ratio="original"]');
            if (origChip) origChip.click();
            await wait(600);

            // 8) 画布直拖整张成片：预览平移（照片+边框+文字一起动），导出不变
            await apply('NOMO复古相机');
            await openEdit('border');
            const off0 = [Number((window.App.template.baseMargin || {}).imgOffsetX) || 0,
                Number((window.App.template.baseMargin || {}).imgOffsetY) || 0];
            const cvEl = document.getElementById('previewCanvas');
            const tf0 = cvEl.style.transform;
            const rr = cvEl.getBoundingClientRect();
            const cx0 = rr.left + rr.width / 2, cy0 = rr.top + rr.height / 2;
            const pev = (type, x, y) => new PointerEvent(type, {
                bubbles: true, pointerId: 31, pointerType: 'touch', isPrimary: true,
                clientX: x, clientY: y, button: 0
            });
            cvEl.dispatchEvent(pev('pointerdown', cx0, cy0));
            await wait(40);
            cvEl.dispatchEvent(pev('pointermove', cx0 + 36, cy0 + 20));
            await wait(60);
            cvEl.dispatchEvent(pev('pointerup', cx0 + 36, cy0 + 20));
            await wait(420);
            const bm2 = window.App.template.baseMargin || {};
            out.panDrag = { t0: tf0, t1: cvEl.style.transform,
                off: [off0, [Number(bm2.imgOffsetX) || 0, Number(bm2.imgOffsetY) || 0]] };
            out.panDragMoved = out.panDrag.t1 !== tf0
                && out.panDrag.off[1][0] === off0[0] && out.panDrag.off[1][1] === off0[1];
            // 把这轮平移复位，别影响后面「双击画布直达文字页」等用例
            const tapPe = (id) => {
                cvEl.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: id,
                    pointerType: 'touch', isPrimary: true, clientX: cx0, clientY: cy0, button: 0 }));
                cvEl.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: id,
                    pointerType: 'touch', isPrimary: true, clientX: cx0, clientY: cy0, button: 0 }));
            };
            tapPe(32);
            await wait(80);
            tapPe(33);
            await wait(260);
            out.panReset = cvEl.style.transform;

            // 9) 相机参数跨风格保留：换预设不该把填好的品牌/光圈清空
            await apply('NOMO复古相机');
            await openEdit('text');
            const setField = async (label, val) => {
                const row = Array.from(document.querySelectorAll('#panel .ctl-row')).find((x) => {
                    const l = x.querySelector('label');
                    return l && l.textContent.trim() === label;
                });
                if (!row) return false;
                const inp = row.querySelector('[data-ctl]');
                if (!inp) return false;
                if (inp.type === 'checkbox') { inp.checked = !!val; inp.dispatchEvent(new Event('change', { bubbles: true })); }
                else { inp.value = String(val); inp.dispatchEvent(new Event('input', { bubbles: true })); }
                await wait(140);
                return true;
            };
            await setField('品牌', 'LEICA');
            await setField('光圈', 'f/1.4');
            await setField('EXIF 参数条', true);
            out.exifBefore = { brand: (window.App.template.manualExif || {}).brand,
                ap: (window.App.template.manualExif || {}).aperture,
                on: Number((window.App.template.decorConfig || {}).exifAutoText) || 0 };
            await apply('极简细线');
            out.exifAfter = { brand: (window.App.template.manualExif || {}).brand,
                ap: (window.App.template.manualExif || {}).aperture,
                on: Number((window.App.template.decorConfig || {}).exifAutoText) || 0 };

            // 10) 双击画布 = 直达文字编辑（签名纪念有署名行）
            await apply('签名纪念');
            await wait(400);
            // 先切到边框页，确保后面看到的「文字」选中态是双击换来的
            const subBorder = document.querySelector('[data-edit-sub="border"]');
            if (subBorder) subBorder.click();
            await wait(300);
            window.__qfTextQuick = null;
            const cv2 = document.getElementById('previewCanvas');
            const r2 = cv2.getBoundingClientRect();
            const tx = r2.left + r2.width / 2, ty = r2.top + r2.height * 0.42;
            const tapAt = (type) => new PointerEvent(type, {
                bubbles: true, pointerId: 77, pointerType: 'touch', isPrimary: true,
                clientX: tx, clientY: ty, button: 0
            });
            cv2.dispatchEvent(tapAt('pointerdown'));
            cv2.dispatchEvent(tapAt('pointerup'));
            await wait(130);
            cv2.dispatchEvent(tapAt('pointerdown'));
            cv2.dispatchEvent(tapAt('pointerup'));
            await wait(620);
            const subText = document.querySelector('[data-edit-sub="text"]');
            out.dblSub = !!subText && subText.classList.contains('active');
            const ae = document.activeElement;
            const aeRow = ae && ae.closest ? ae.closest('.ctl-row') : null;
            out.dblFocus = ae ? ae.tagName + '|' + (aeRow ? (aeRow.querySelector('label') || {}).textContent : '') : '';
            out.dblDebug = window.__qfTextQuick || null;

            // 11) 顶栏 EXIF 打开「EXIF 信息」面板，并能从另一张照片导入参数
            document.getElementById('exifTopBtn').click();
            await wait(380);
            out.exifModal = {
                title: (document.querySelector('#styleModal h2') || {}).textContent,
                state: (document.querySelector('#styleModal .exif-state') || {}).textContent || '',
                rows: document.querySelectorAll('#styleModal .exif-line').length,
                importChip: !!document.querySelector('#styleModal [data-exif-from]')
            };
            const impBtn = document.querySelector('#styleModal [data-exif-from]');
            if (impBtn) {
                impBtn.click();
                await wait(900);
                out.exifImported = (window.App.template.manualExif || {}).brand;
                out.exifImportedState = (document.querySelector('#styleModal .exif-state') || {}).textContent || '';
                // 数据写进 template 还不够：文字页的输入框必须同步刷新，否则用户回去看到的还是空框
                const bRow = Array.from(document.querySelectorAll('#panel .ctl-row')).find((x) => {
                    const l = x.querySelector('label');
                    return l && l.textContent.trim() === '品牌';
                });
                const bInp = bRow && bRow.querySelector('input[type="text"]');
                out.exifImportedInput = bInp ? bInp.value : '(no input)';
            }
            const closeBtn = document.querySelector('#styleModal [data-modal-close]');
            if (closeBtn) closeBtn.click();
            await wait(200);

            // 12) 文字描边：面板暴露的参数要真写进 textLines 并重绘画布
            await openEdit('text');
            const addTxt = document.getElementById('btnAddText');
            if (addTxt) { addTxt.click(); await wait(420); }
            await wait(200);
            const th0 = hash();
            const hasStrokeRow = Array.from(document.querySelectorAll('#panel .ctl-row')).some((x) => {
                const l = x.querySelector('label');
                return l && l.textContent.trim() === '文字描边';
            });
            await setField('文字描边', true);
            await setField('描边宽度', 14);
            await setField('描边颜色', '#ff0000');
            await wait(1600);
            const line0 = ((window.App.template.decorConfig || {}).textLines || [])[0] || {};
            out.textFx = {
                row: hasStrokeRow,
                on: Number(line0.strokeEnable) || 0,
                width: Number(line0.strokeWidth) || 0,
                color: line0.strokeColorHex || '',
                changed: hash() !== th0
            };

            // 13) 恢复预设默认：改乱的参数一键回到预设原样（不继承上一份模板）
            await apply('签名纪念');
            await wait(300);
            window.App.template.userSignature = '改乱了';
            window.App.template.canvasRatio = '1:1';
            await openEdit('style');
            const resetBtn = document.getElementById('btnTplReset');
            if (resetBtn) { resetBtn.click(); await wait(760); }
            out.reset = {
                hasBtn: !!resetBtn,
                sig: window.App.template.userSignature,
                ratio: window.App.template.canvasRatio
            };

            // 14) 背景填充：照片配色 / 图片模糊 要真的写回 fillType 并改画面
            await apply('NOMO复古相机');
            await openEdit('border');
            const findFillSel = () => Array.from(document.querySelectorAll('#panel select')).find((s) => {
                const row = s.closest('.ctl-row');
                const l = row && row.querySelector('label');
                return l && l.textContent.trim() === '填充方式';
            });
            const fillSel = findFillSel();
            out.fillOpts = fillSel ? Array.from(fillSel.options).map((o) => o.value) : [];
            const hashBefore = hash();
            if (fillSel) {
                fillSel.value = 'photo';
                fillSel.dispatchEvent(new Event('change', { bubbles: true }));
                await wait(700);
            }
            const layer0 = (window.App.template.layerList || [])[0] || {};
            out.fillPhoto = {
                type: ((layer0.fillConfig || {}).fillType) || '',
                changed: hash() !== hashBefore,
                hasBlurRow: Array.from(document.querySelectorAll('#panel .ctl-row > label'))
                    .some((l) => l.textContent.trim() === '模糊半径')
            };
            const fillSel2 = findFillSel();
            if (fillSel2) {
                fillSel2.value = 'blur';
                fillSel2.dispatchEvent(new Event('change', { bubbles: true }));
                await wait(700);
            }
            const layer1 = (window.App.template.layerList || [])[0] || {};
            out.fillBlur = {
                type: ((layer1.fillConfig || {}).fillType) || '',
                hasBlurRow: Array.from(document.querySelectorAll('#panel .ctl-row > label'))
                    .some((l) => l.textContent.trim() === '模糊半径')
            };
            // 复原，别影响后面的用例
            const fillSel3 = findFillSel();
            if (fillSel3) {
                fillSel3.value = 'solid';
                fillSel3.dispatchEvent(new Event('change', { bubbles: true }));
                await wait(500);
            }

            // 15) 相机参数组：手动镜头没 EXIF 时存一组，换照片一点就填
            await openEdit('text');
            try { localStorage.removeItem('qfm_cam_lib'); } catch (_) {}
            await openEdit('border');
            await openEdit('text');
            await setField('品牌', 'Nikon');
            await setField('型号', 'FM2');
            await setField('焦距', '50mm');
            await wait(220);
            const saveLib = document.querySelector('#panel [data-camlib-save]');
            if (saveLib) { saveLib.click(); await wait(520); }
            out.camLib = {
                hasSave: !!saveLib,
                chips: Array.from(document.querySelectorAll('#panel [data-camlib]')).map((b) => b.textContent.trim())
            };
            await setField('品牌', '');
            await setField('型号', '');
            await setField('焦距', '');
            await wait(200);
            const chip0 = document.querySelector('#panel [data-camlib="0"]');
            if (chip0) { chip0.click(); await wait(560); }
            const manLib = window.App.template.manualExif || {};
            out.camLibFilled = [manLib.brand || '', manLib.model || '', manLib.focal || ''];

            // 16) 构图参考线：按钮随照片出现、叠加层贴住照片、吸附到三分线/中心
            const gridBtn = document.getElementById('btnGrid');
            out.gridBtnShown = !!gridBtn && !gridBtn.hidden;
            if (gridBtn && !gridBtn.classList.contains('on')) { gridBtn.click(); await wait(360); }
            const ovEl = document.getElementById('gridOverlay');
            const cvEl2 = document.getElementById('previewCanvas');
            const or2 = ovEl.getBoundingClientRect();
            const cr3 = cvEl2.getBoundingClientRect();
            out.grid = {
                on: ovEl.classList.contains('on'),
                fits: Math.abs(or2.width - cr3.width) < 2 && Math.abs(or2.height - cr3.height) < 2,
                left: Math.round(or2.left - cr3.left),
                snapNear: window.__qfSnapToGuide(505, 1000, 12),
                snapFar: window.__qfSnapToGuide(540, 1000, 12),
                snapThird: window.__qfSnapToGuide(1001 / 3, 1000, 12)
            };
            if (gridBtn && gridBtn.classList.contains('on')) { gridBtn.click(); await wait(260); }

            // 16.5) 顶栏「更多」：分屏对比 / 构图参考线 / 复位预览收进弹层
            document.querySelector('[data-tab="edit"]').click();
            await wait(250);
            const moreBtn = document.getElementById('btnHdrMore');
            out.moreShown = !!moreBtn && getComputedStyle(moreBtn).display !== 'none';
            if (moreBtn) moreBtn.click();
            await wait(260);
            const moreMenu = document.getElementById('styleModal');
            out.moreRows = moreMenu
                ? Array.from(moreMenu.querySelectorAll('[data-hmenu]')).map((x) => x.dataset.hmenu) : [];
            const splitRow = moreMenu && moreMenu.querySelector('[data-hmenu="split"]');
            if (splitRow) splitRow.click();
            await wait(320);
            const cmpW = document.getElementById('compareWrap');
            out.moreSplitOpen = !!cmpW && !cmpW.hidden;
            if (cmpW && !cmpW.hidden) {
                document.getElementById('btnSplitCompare').click();
                await wait(240);
            }
            out.moreSplitClosed = !cmpW || cmpW.hidden;

            // 7) EXIF 浮标：有照片就在，点一下直达「文字 › EXIF 参数」
            await apply('NOMO复古相机');
            await wait(300);
            const eb = document.getElementById('exifTopBtn');
            out.exifShown = !!eb && !eb.hidden && getComputedStyle(eb).display !== 'none';
            out.exifNum0 = (document.getElementById('exifTopNum') || {}).textContent;
            const r0 = eb ? eb.getBoundingClientRect() : null;
            out.exifHitSelf = r0 ? (document.elementFromPoint(r0.x + r0.width / 2, r0.y + r0.height / 2) === eb) : false;
            eb.click();
            await wait(420);
            // 顶栏 EXIF 先开信息面板，再从面板进「编辑水印文字」
            const editWater = Array.from(document.querySelectorAll('#styleModal [data-modal-act]'))
                .find((x) => /编辑水印文字/.test(x.textContent));
            out.exifModalOpened = !!document.querySelector('#styleModal');
            if (editWater) editWater.click();
            await wait(620);
            const subBtn = document.querySelector('[data-edit-sub="text"]');
            out.exifSub = !!subBtn && subBtn.classList.contains('active');
            out.exifGroupOpen = Array.from(document.querySelectorAll('#panel details')).some((g) => {
                const s = g.querySelector('summary');
                return s && /EXIF/.test(s.textContent) && g.open;
            });
            const exifRow = Array.from(document.querySelectorAll('#panel .ctl-row')).find((x) => {
                const l = x.querySelector('label');
                return l && l.textContent.trim() === 'EXIF 参数条';
            });
            if (exifRow) {
                const cb = exifRow.querySelector('input');
                // 先关一次拿到基准，再打开，验证角标确实 +1（不管预设自带几项）
                cb.checked = false;
                cb.dispatchEvent(new Event('change', { bubbles: true }));
                await wait(280);
                out.exifNumOff = (document.getElementById('exifTopNum') || {}).textContent;
                cb.checked = true;
                cb.dispatchEvent(new Event('change', { bubbles: true }));
                await wait(320);
                out.exifNum1 = (document.getElementById('exifTopNum') || {}).textContent;
            }
        } catch (e) { out.err = String(e && e.stack || e); }
        return out;
    })()`);

    const has = (list, label) => Array.isArray(list) && list.indexOf(label) >= 0;
    const hasGroup = (list, label) => Array.isArray(list) && list.some((x) => x.indexOf(label) === 0);

    check(!r.err && !has(r.albumLabels, '边距大小') && !has(r.albumLabels, '照片缩放')
        && has(r.albumLabels, '照片圆角') && !hasGroup(r.albumGroups, '位置微调'),
        '老相册角贴：无效的边距/缩放/位移已收起',
        JSON.stringify({ labels: r.albumLabels, groups: r.albumGroups, err: r.err }));
    check(!r.err && hasGroup(r.blurGroups, '位置微调'),
        '背景模糊-经典：支持位移的风格保留位置微调',
        JSON.stringify({ groups: r.blurGroups, err: r.err }));
    check(!r.err && r.frameToggle && r.frameBlurBefore === 0 && r.frameBlurOn === 1
        && r.frameBlurChanged && r.frameBlurInt && r.frameBlurOff === 0,
        '相框预设：背景模糊开关写 signBgBlur 并真的重绘',
        JSON.stringify({ before: r.frameBlurBefore, on: r.frameBlurOn, changed: r.frameBlurChanged,
            intRow: r.frameBlurInt, off: r.frameBlurOff, err: r.err }));
    check(!r.err && has(r.cyberLabels, '边距大小') && has(r.cyberLabels, '照片缩放')
        && !hasGroup(r.cyberGroups, '填充') && !hasGroup(r.cyberGroups, '描边')
        && !hasGroup(r.cyberGroups, '边框圆角') && !hasGroup(r.cyberGroups, '阴影')
        && !hasGroup(r.cyberGroups, '位置微调') && /由预设自己绘制/.test(r.cyberNote || ''),
        '赛博故障：支持的五档保留，图层四组收起并有说明',
        JSON.stringify({ labels: r.cyberLabels, groups: r.cyberGroups, note: r.cyberNote, err: r.err }));
    check(!r.err && hasGroup(r.nomoGroups, '填充') && hasGroup(r.nomoGroups, '描边')
        && hasGroup(r.nomoGroups, '边框圆角') && hasGroup(r.nomoGroups, '阴影')
        && hasGroup(r.nomoGroups, '位置微调')
        && has(r.nomoLabels, '边距大小') && has(r.nomoLabels, '照片缩放'),
        'NOMO 图层模板：图层组与通用档位都在',
        JSON.stringify({ labels: r.nomoLabels, groups: r.nomoGroups, err: r.err }));
    check(!r.err && !hasGroup(r.cardGroups, '填充') && hasGroup(r.backGroups, '填充'),
        '图层模板开启背景模糊：图层组临时收起，关闭后恢复',
        JSON.stringify({ card: r.cardGroups, back: r.backGroups, err: r.err }));
    check(!r.err && !has(r.nomoTextLabels, '署名内容') && has(r.nomoTextLabels, 'EXIF 参数条')
        && !has(r.nomoTextLabels, '参数字号') && !has(r.nomoTextLabels, '等效焦距'),
        'NOMO 文字页：署名/参数字号/等效焦距这些无效行收起',
        JSON.stringify({ labels: r.nomoTextLabels, err: r.err }));
    check(!r.err && has(r.signLabels, '署名内容') && has(r.signLabels, '头像大小')
        && has(r.signLabels, '参数位置') && !has(r.signLabels, '参数字号')
        && r.signValue === '能力测试署名',
        '签名纪念：署名/头像保留，参数字号收起且署名可写回',
        JSON.stringify({ labels: r.signLabels, sign: r.signValue, err: r.err }));
    check(!r.err && !has(r.cyberTextLabels, '署名内容') && !has(r.cyberTextLabels, 'EXIF 参数条')
        && has(r.cyberTextLabels, '参数字号'),
        '赛博故障文字页：无签名与通用 EXIF 行',
        JSON.stringify({ labels: r.cyberTextLabels, groups: r.cyberTextGroups, err: r.err }));
    check(!r.err && (r.edgeChips || []).length === 5
        && (r.edgeLabels || []).indexOf('全部') >= 0 && (r.edgeLabels || []).some((x) => /^下/.test(x)),
        '分边边距：五条边各一枚胶囊，全部在首位',
        JSON.stringify({ chips: r.edgeChips, labels: r.edgeLabels, err: r.err }));
    check(!r.err && r.edgeOneChanged && r.edgeAfterOne && r.edgeAfterOne[1] === 160
        && r.edgeAfterOne[0] === r.edgeBase[0] && String(r.edgeChipText) === '160',
        '分边边距：只改「下」，其余边不动且画布重绘',
        JSON.stringify({ after: r.edgeAfterOne, base: r.edgeBase, chip: r.edgeChipText,
            changed: r.edgeOneChanged, err: r.err }));
    check(!r.err && Array.isArray(r.edgeAll) && r.edgeAll.join(',') === '90,90,90,90' && r.edgeGlobal === 1,
        '分边边距：「全部」四边同值，比例复位为 1 不翻倍',
        JSON.stringify({ all: r.edgeAll, global: r.edgeGlobal, err: r.err }));
    check(!r.err && r.exifShown && r.exifHitSelf && r.exifModalOpened && Number(r.exifNum1) === Number(r.exifNumOff) + 1 && r.exifSub
        && r.exifGroupOpen,
        '顶栏 EXIF：开面板 → 编辑水印 → 文字页展开分组，角标随开关更新',
        JSON.stringify({ shown: r.exifShown, hit: r.exifHitSelf, off: r.exifNumOff,
            sub: r.exifSub, open: r.exifGroupOpen, on: r.exifNum1, err: r.err }));
    check(!r.err && r.panDragMoved && r.panDrag
        && /translate\(-?\d+px, -?\d+px\)/.test(r.panDrag.t1 || '')
        && r.panDrag.t1 !== r.panDrag.t0
        && r.panReset === 'translate(0px, 0px) scale(1)',
        '画布直拖整张成片：预览平移且照片位移不变',
        JSON.stringify({ before: r.panDrag && r.panDrag.t0, after: r.panDrag && r.panDrag.t1,
            off: r.panDrag && r.panDrag.off, reset: r.panReset, moved: r.panDragMoved, err: r.err }));
    check(!r.err && r.exifBefore && r.exifAfter
        && r.exifBefore.brand === 'LEICA' && r.exifAfter.brand === 'LEICA'
        && r.exifAfter.ap === 'f/1.4' && r.exifBefore.on === 1 && r.exifAfter.on === 1,
        '相机参数跨风格保留：换预设不清空品牌/光圈与开关',
        JSON.stringify({ before: r.exifBefore, after: r.exifAfter, err: r.err }));
    check(!r.err && r.dblSub && r.dblDebug && r.dblDebug.found && r.dblDebug.input,
        '双击画布：直达文字页并定位到署名输入框',
        JSON.stringify({ sub: r.dblSub, debug: r.dblDebug, focus: r.dblFocus, err: r.err }));
    check(!r.err && r.ratioAfter && /active/.test(r.ratioAfter.chip || '')
        && r.ratioAfter.tpl === '1:1' && Math.abs(r.ratioAfter.ratio - 1) <= 0.03,
        '画布比例：点 1:1 后画布变方且写回模板',
        JSON.stringify({ ratio: r.ratioAfter, err: r.err }));
    check(!r.err && r.exifModal && r.exifModal.title === 'EXIF 信息' && r.exifModal.rows >= 9
        && r.exifModal.importChip && /不包含|没有自动/.test(r.exifModal.state),
        '顶栏 EXIF：打开信息面板并给出无 EXIF 提示',
        JSON.stringify({ modal: r.exifModal, err: r.err }));
    check(!r.err && r.exifImported === 'SONY' && r.exifImportedInput === 'SONY'
        && /你填的/.test(r.exifImportedState || ''),
        'EXIF 面板：导入参数后输入框同步刷新',
        JSON.stringify({ brand: r.exifImported, input: r.exifImportedInput,
            state: r.exifImportedState, err: r.err }));
    check(!r.err && r.textFx && r.textFx.row && r.textFx.on === 1
        && r.textFx.width === 14 && /ff0000/i.test(r.textFx.color) && r.textFx.changed,
        '文字描边：写进 textLines 且画布确实重绘',
        JSON.stringify({ fx: r.textFx, err: r.err }));
    // 用户级的署名偏好会保留（那是「我的」里设的），但上一份模板的临时改动不能带过来
    check(!r.err && r.reset && r.reset.hasBtn && r.reset.sig && r.reset.sig !== '改乱了'
        && r.reset.ratio !== '1:1',
        '恢复预设默认：模板里的临时改动被清掉，比例回到预设原样',
        JSON.stringify({ reset: r.reset, err: r.err }));
    check(!r.err && (r.fillOpts || []).indexOf('photo') >= 0 && (r.fillOpts || []).indexOf('blur') >= 0
        && r.fillPhoto && r.fillPhoto.type === 'photo' && r.fillPhoto.changed && !r.fillPhoto.hasBlurRow,
        '背景填充：照片配色写回 fillType 并改画面，模糊半径不露出',
        JSON.stringify({ opts: r.fillOpts, photo: r.fillPhoto, err: r.err }));
    check(!r.err && r.fillBlur && r.fillBlur.type === 'blur' && r.fillBlur.hasBlurRow,
        '背景填充：切到图片模糊后出现模糊半径',
        JSON.stringify({ blur: r.fillBlur, err: r.err }));
    check(!r.err && r.camLib && r.camLib.hasSave && (r.camLib.chips || []).some((x) => /Nikon FM2/.test(x))
        && r.camLibFilled && r.camLibFilled[0] === 'Nikon' && r.camLibFilled[2] === '50mm',
        '相机参数组：存一组后能一键填回（手动镜头场景）',
        JSON.stringify({ lib: r.camLib, filled: r.camLibFilled, err: r.err }));
    check(!r.err && r.moreShown && Array.isArray(r.moreRows)
        && r.moreRows.indexOf('split') >= 0 && r.moreRows.indexOf('grid') >= 0
        && r.moreRows.indexOf('reset') >= 0 && r.moreSplitOpen && r.moreSplitClosed,
        '顶栏「更多」收纳分屏/参考线/复位，分屏可开关',
        JSON.stringify({ shown: r.moreShown, rows: r.moreRows,
            open: r.moreSplitOpen, closed: r.moreSplitClosed, err: r.err }));
    check(!r.err && r.gridBtnShown && r.grid && r.grid.on && r.grid.fits && r.grid.left === 0
        && r.grid.snapNear === 500 && r.grid.snapFar === 540 && Math.abs(r.grid.snapThird - 333.33) < 0.6,
        '构图参考线：贴合照片、只在规定区间吸附',
        JSON.stringify({ btn: r.gridBtnShown, grid: r.grid, err: r.err }));
    check(errors.length === 0, '能力对齐流程无脚本异常', errors.slice(0, 3).join(' / '));

    console.log(fails.length ? `\n${fails.length} FAILURE(S)` : '\nALL PASS');
    win.destroy();
    app.exit(fails.length ? 1 : 0);
}).catch((e) => { console.error(e && e.stack || e); app.exit(1); });
