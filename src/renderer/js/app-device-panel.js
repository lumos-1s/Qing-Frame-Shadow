// 机型卡片：左栏「机型」页签 —— 一点即套用；「添加机型」= 选图 → 点三个角 → 入库。
//
// 为什么不用自动识别：机身↔屏幕外框、外框↔显示区这两条边只差几个像素，
// 梯度最大的一定是外面那条，机器必然把框画大一圈。人眼一眼能分清，所以让用户点。
// 配色中文名：以后同一型号拍黑白银三张图，卡片上直接显示人话
const COLOR_LABEL = { black: '黑', silver: '银', white: '白', grey: '灰', gray: '灰',
    titanium: '钛', green: '绿', red: '红', blue: '蓝' };

// 机型库的品牌与型号全是英文（CANON / NIKON / PANASONIC），面板却是中文：
// 输入「佳能」「尼康」「松下」一款都搜不到。这里给品牌挂中文写法，
// 搜索文本与品牌 chip 都用它；英文原名照旧能搜，两个方向都通。
// 除了品牌字段，型号里出现 LUMIX / ILCE / Cyber-shot 这类词也按对应品牌命中——
// 否则「松下」搜不到 LUMIX S5M2，而它的 brand 字段写的是 PANASONIC。
const BRAND_ALIAS = {
    CANON: '佳能', NIKON: '尼康', SONY: '索尼', ILCE: '索尼',
    PANASONIC: '松下', LUMIX: '松下', DJI: '大疆',
    FUJIFILM: '富士', FUJI: '富士', OLYMPUS: '奥林巴斯', 'OM SYSTEM': '奥之心',
    LEICA: '徕卡', HASSELBLAD: '哈苏', PENTAX: '宾得', RICOH: '理光',
    SIGMA: '适马', TAMRON: '腾龙', GOPRO: 'GoPro', INSTA360: '影石',
    APPLE: '苹果', SAMSUNG: '三星', XIAOMI: '小米', HUAWEI: '华为',
    BLACKMAGIC: 'Blackmagic'
};

// D：新机型选图后的「候选屏幕框」。这是统计起点、不是图像识别——让用户从已画好的框微调，
// 比从零连点三个角快得多。数值取现有 9 个非 stack 机型的 photo 槽中位，y 取上下两簇折中。
// 用 photo 槽归一化坐标表示，载入时再按 _deviceBuild 的逆公式换算成图片像素三点。
const PRESET_SCREEN_SLOT = { x: 0.21, y: 0.40, w: 0.39, h: 0.175 };

// 手填「相机参数」前，模板自带的品牌 / 型号 / 标题文案先记在这里：
// 清空手填时原样恢复，没手填过就一个字都不动（左右拼自定义的型号行也不会被覆盖）。
const _exifMetaBase = new WeakMap();
window.App = Object.assign(window.App || {}, {
    initDevicePanel() {
        this._deviceList = null;
        this._deviceApplied = '';
        this._deviceFilter = '';
        this._deviceBrand = '';
        this._deviceCategory = '';
        this._deviceLayout = 'stack';   // 有上下拼变体时默认就用它
        // 上下拼的排版：'split' = 机身上、照片下（默认）；'aside' = 机身在左、文案在右。
        // 记住用户上一次的选择：换一台机型时尽量沿用，缺这种排版就自动回落。
        this._deviceStackStyle = 'split';
        // 文案行：品牌 / 型号 / 镜头 / 曝光 / 日期，一行一行挑要不要。
        // null = 还没选过，按版式默认（居中版没有文案行，左机右文与左右拼全开）。
        // _deviceRowsChosen 区分「用户真挑过」和「只是套用了默认」：没挑过时换版式要跟着新版式的默认走，
        // 否则从上下拼（默认零行）切到左机右文会莫名其妙一行字都没有。
        this._deviceRows = null;
        this._deviceRowsChosen = false;
        this._deviceRowsSig = '';
        this._deviceApplying = false;   // 套用机型期间告诉 mergePreset：不要保留上一张的拼图
        // 按照片 EXIF 自动套用机型：默认开。每张图只自动套一次（_deviceAutoSeen 记对象），
        // 撤销掉自动套用后不会再被「切图/刷新列表」偷偷套回来。
        try { this._deviceAutoExif = localStorage.getItem('qfs_device_auto_exif') !== '0'; } catch (_) { this._deviceAutoExif = true; }
        this._deviceAutoSeen = new Set();
        this._da = { img: null, pts: [], view: { s: 1 }, drag: -1, result: null };

        const add = this.$('btnAddDevice');
        if (add) add.addEventListener('click', () => this.openDeviceAdd());
        const restore = this.$('btnRestoreDevices');
        if (restore) {
            restore.addEventListener('click', async () => {
                const api = window.qingframe;
                if (!api || !api.restoreDevices) return;
                await api.restoreDevices();
                await this.refreshDevices(true);
                this.setStatus('已恢复内置机型');
            });
        }
        const reframe = this.$('btnReframeDevice');
        if (reframe) reframe.addEventListener('click', () => {
            if (this._deviceApplied) this.openDeviceAdd(this._deviceApplied);
        });
        const delBtn = this.$('btnDeviceDelete');
        if (delBtn) delBtn.addEventListener('click', () => {
            if (this._deviceApplied) this.removeDevice(this._deviceApplied);
        });
        // 头卡「更换 ›」：展开左栏（若被收起）并切到「机型」抽屉
        const swap = this.$('btnDeviceSwap');
        if (swap) swap.addEventListener('click', () => {
            const body = document.body;
            if (body && body.classList && body.classList.contains('sidebar-collapsed')) {
                try { localStorage.setItem('qfs_sidebar_collapsed', '0'); } catch (_) { /* 隐私模式 */ }
                body.classList.remove('sidebar-collapsed');
                this._sidebarAutoByGrid = false;
                if (this.dom && this.dom.sidebarRail) this.dom.sidebarRail.hidden = true;
                if (this._followFit && this.image) setTimeout(() => this.fitZoom(), 40);
            }
            if (this.setSideMode) this.setSideMode('device');
        });
        // 文案「全开」：五行一次打开（重编译当前版式）
        const rowsAll = this.$('btnDeviceRowsAll');
        if (rowsAll) rowsAll.addEventListener('click', () => this.setDeviceRowsAll());
        // 卡片背景二选一：照片虚化 / 底纸
        const bgSeg = this.$('deviceBgModeSeg');
        if (bgSeg) {
            bgSeg.addEventListener('click', (e) => {
                const btn = e.target && e.target.closest ? e.target.closest('[data-device-bg]') : null;
                if (!btn) return;
                this.setDeviceBgMode(btn.dataset.deviceBg);
            });
        }
        const bgReset = this.$('btnCanvasBgReset');
        if (bgReset) bgReset.addEventListener('click', () => this.resetDevicePaper());
        const menu = this.$('deviceMenu');
        if (menu) {
            menu.addEventListener('click', (e) => {
                const btn = e.target && e.target.closest ? e.target.closest('[data-device-act]') : null;
                if (!btn) return;
                this._hideDeviceMenu();
                this._deviceMenuAction(btn.dataset.deviceAct, btn.dataset.deviceId);
            });
        }
        document.addEventListener('pointerdown', (e) => {
            const m = this.$('deviceMenu');
            if (m && !m.hidden && !m.contains(e.target)) m.hidden = true;
        }, true);
        document.addEventListener('keydown', (e) => {
            if (e.key !== 'Escape') return;
            this._hideDeviceMenu();
            const fix = this.$('deviceFix');
            if (fix && fix.style.display === 'flex') this.closeDeviceFix();
            const panel = this.$('deviceFilterPanel');
            if (panel && !panel.hidden) {
                panel.hidden = true;
                const btn = this.$('btnDeviceFilter');
                if (btn) btn.setAttribute('aria-expanded', 'false');
            }
        });
        window.addEventListener('blur', () => this._hideDeviceMenu());
        const layout = this.$('deviceLayout');
        if (layout) {
            layout.addEventListener('click', (e) => {
                const btn = e.target && e.target.closest ? e.target.closest('[data-layout]') : null;
                if (!btn) return;
                this.setDeviceLayout(btn.dataset.layout);
            });
        }
        const stackStyle = this.$('deviceStackStyle');
        if (stackStyle) {
            stackStyle.addEventListener('click', (e) => {
                const btn = e.target && e.target.closest ? e.target.closest('[data-stack-style]') : null;
                if (!btn) return;
                this.setDeviceStackStyle(btn.dataset.stackStyle);
            });
        }
        // 文案行开关：点一下就重编译当前版式，机身与文案整块跟着重新居中
        const rowsBox = this.$('deviceRows');
        if (rowsBox) {
            rowsBox.addEventListener('click', (e) => {
                const btn = e.target && e.target.closest ? e.target.closest('[data-row]') : null;
                if (!btn) return;
                this.setDeviceRow(btn.dataset.row);
            });
        }
        const brands = this.$('deviceBrands');
        if (brands) {
            brands.addEventListener('click', (e) => {
                const chip = e.target && e.target.closest ? e.target.closest('[data-brand]') : null;
                if (!chip) return;
                this._deviceBrand = chip.dataset.brand || '';
                this.renderDeviceList();
            });
        }
        const categories = this.$('deviceCategories');
        if (categories) {
            categories.addEventListener('click', (e) => {
                const chip = e.target && e.target.closest ? e.target.closest('[data-category]') : null;
                if (!chip) return;
                this._deviceCategory = chip.dataset.category || '';
                this.renderDeviceList();
            });
        }
        // 品牌 / 画幅两道筛选收在搜索框右侧的「筛选」按钮里：默认收起，只占一行；
        // 展开后仍选原来的 chip（面板本身不重建，收起不丢已选条件）。
        const filterBtn = this.$('btnDeviceFilter');
        const filterPanel = this.$('deviceFilterPanel');
        if (filterBtn && filterPanel) {
            filterBtn.addEventListener('click', () => {
                const open = filterPanel.hidden;
                filterPanel.hidden = !open;
                filterBtn.setAttribute('aria-expanded', String(open));
            });
        }
        const search = this.$('deviceSearch');
        if (search) {
            search.addEventListener('input', () => {
                this._deviceFilter = search.value.trim().toLowerCase();
                this.renderDeviceList();
            });
        }
        const auto = this.$('cbDeviceAutoExif');
        if (auto) {
            auto.checked = this._deviceAutoExif;
            auto.addEventListener('change', () => this.setDeviceAutoExif(auto.checked));
        }
        const close = this.$('daClose');
        if (close) close.addEventListener('click', () => this.closeDeviceAdd());
        const fixClose = this.$('dfClose');
        if (fixClose) fixClose.addEventListener('click', () => this.closeDeviceFix());
        const fixOverlay = this.$('deviceFix');
        if (fixOverlay) fixOverlay.addEventListener('click', (e) => {
            if (e.target === fixOverlay) this.closeDeviceFix();
        });
        const pick = this.$('daPick');
        if (pick) pick.addEventListener('click', () => this.$('daFile').click());
        const file = this.$('daFile');
        if (file) {
            file.addEventListener('change', () => {
                const f = file.files && file.files[0];
                if (!f) return;
                const fr = new FileReader();
                fr.onload = () => this._deviceLoadImage(String(fr.result), f.name);
                fr.readAsDataURL(f);
                file.value = '';
            });
        }
        const undo = this.$('daUndo');
        if (undo) undo.addEventListener('click', () => { this._da.pts.pop(); this._paintDeviceCanvas(); });
        const save = this.$('daSave');
        if (save) save.addEventListener('click', () => this.saveDeviceAdd());
        this._bindDeviceCanvas();

        // 机型卡片的点击统一走委托：#deviceList 会被 renderDeviceList 整个重建，
        // 逐卡绑定既浪费、又会在重建后留下旧闭包。卡片本体和同外观型号 chip 一起接。
        const list = this.$('deviceList');
        if (list && !list._wired) {
            list._wired = true;
            list.addEventListener('click', (e) => {
                const t = e.target;
                if (!t || !t.closest) return;
                const chip = t.closest('.device-variant');
                if (chip && chip.dataset.deviceId) {
                    e.stopPropagation();
                    this.applyDevice(chip.dataset.deviceId);
                    return;
                }
                const card = t.closest('.device-card');
                if (card && card.dataset.deviceId) this.applyDevice(card.dataset.deviceId);
            });
        }

        // EXIF 推荐区同样整体重建，点击也走委托。
        const rec = this.$('deviceExifRec');
        if (rec && !rec._wired) {
            rec._wired = true;
            rec.addEventListener('click', (e) => {
                const b = e.target && e.target.closest && e.target.closest('.der-item');
                if (b && b.dataset.deviceId) this.applyDevice(b.dataset.deviceId);
            });
        }

        // 照片取景：三个滑块改的是 photo 层的 zoom/offset，机身与屏幕不动
        const bind = (id, key) => {
            const el = this.$(id);
            if (!el) return;
            el.addEventListener('input', () => this.setDeviceFocus(key, Number(el.value)));
        };
        bind('dfX', 'x');
        bind('dfY', 'y');
        bind('dfZoom', 'zoom');
        // 相机背景模糊：只改模板上的 deviceBgBlur（0-100），渲染时换算成背景层的模糊倍率
        const bgBlur = this.$('dfBgBlur');
        if (bgBlur) bgBlur.addEventListener('input', () => this.setDeviceBgBlur(Number(bgBlur.value)));
        const bgBright = this.$('dfBgBright');
        if (bgBright) bgBright.addEventListener('input', () => this.setDeviceBgBright(Number(bgBright.value)));
        const bgTgl = this.$('btnDeviceBgBlurToggle');
        if (bgTgl) bgTgl.addEventListener('click', () => {
            const cur = this._deviceBgOn() && !this._deviceCanvasPaperActive();
            this.setDeviceBgOn(!cur);
        });
        const reset = this.$('dfReset');
        if (reset) {
            reset.addEventListener('click', () => {
                this.setDeviceFocus('x', 0);
                this.setDeviceFocus('y', 0);
                this.setDeviceFocus('zoom', 100);
                this.syncDeviceFocus();
            });
        }
        // 机身旋转：机身连同屏幕里的照片一起转（照片始终卡在屏幕洞里）
        const bodySpin = this.$('deviceBodySpin');
        if (bodySpin) {
            bodySpin.addEventListener('click', (e) => {
                const b = e.target && e.target.closest ? e.target.closest('[data-body-spin-dir]') : null;
                if (!b) return;
                this.rotateDeviceBody(Number(b.dataset.bodySpinDir) || 1);
            });
        }
        // 两侧照片各自旋转：0 = 上区屏幕 / 左栏屏幕，1 = 下区照片 / 右栏照片
        const spin = this.$('deviceSpin');
        if (spin) {
            spin.addEventListener('click', (e) => {
                const b = e.target && e.target.closest ? e.target.closest('[data-spin-dir]') : null;
                if (!b) return;
                const row = b.closest('[data-spin]');
                const idx = row ? Number(row.dataset.spin) : 0;
                this.rotateDevicePhoto(idx, Number(b.dataset.spinDir) || 1);
            });
        }
        // 日期 / 地点：改的是模板里 date 层的 ym / place。输入时先重排画面，
        // 停手 400ms 再落盘——每敲一个字存一次盘没必要，也会把撤销栈刷满。
        const caption = (id, key) => {
            const el = this.$(id);
            if (!el) return;
            el.addEventListener('input', () => this._queueDeviceCaption(key, el.value));
            el.addEventListener('change', () => this.setDeviceCaption(key, el.value));
        };
        caption('dcDate', 'date');
        caption('dcPlace', 'place');
        const dcAuto = this.$('dcDateAuto');
        if (dcAuto) dcAuto.addEventListener('click', () => this.setDeviceCaption('date', ''));
        // 冷启动恢复机型工程时，右栏的「机型」子页要靠机型库才能判断显示；
        // 先拉一次列表，不必等用户去点左栏。放到首屏之后空闲再做：主进程那边解析 + 读头
        // 虽已不慢，但冷启动时别和首帧渲染抢主线程；期间任何入口真要列表都会自己 await 它。
        const kick = () => { this.refreshDevices(); };
        if (typeof requestIdleCallback === 'function') requestIdleCallback(kick, { timeout: 800 });
        else setTimeout(kick, 0);
    },

    /* ══ 列表 ══ */

    async refreshDevices(force) {
        const api = window.qingframe;
        if (!api || !api.listDevices) return;
        const firstLoad = !this._deviceList;
        if (!this._deviceList || force) {
            try { this._deviceList = await api.listDevices(); } catch (_) { this._deviceList = { builtin: [], user: [] }; }
        }
        this.syncDeviceState();
        // 机型库首次到位（或手动刷新）：机型驱动预设的专属参数面板要重建机型下拉，
        // 并对当前照片补一次 EXIF 自动匹配。_ppAutoMatchDevice 内部保证不覆盖已选机型。
        if ((firstLoad || force) && typeof this._ppAutoMatchDevice === 'function') {
            if (this.refreshPresetParams) this.refreshPresetParams();
            this._ppAutoMatchDevice();
            if (this._ppSyncBodyOrient) this._ppSyncBodyOrient();
        }
    },

    // 模板是唯一事实来源：切图/撤销/套普通预设后，高亮、版式按钮、取景滑块都要跟着模板走。
    // 不能只记 this._deviceApplied —— 页面刷新、切到另一张照片时它不持久，会显示错的高亮。
    syncDeviceState() {
        this._syncDeviceFromTemplate();
        const d = this._deviceAll().find((x) => x.id === this._deviceApplied);
        if (this._deviceList) this.renderDeviceList();
        this.syncDeviceFocus();
        this.syncDeviceBgBlur();
        this._syncReframeBtn();
        this._syncDevicePanel(d);
        this._syncLayoutBtns(!!(d && d.stackTemplate), !!(d && d.sideTemplate), !!(d && d.stackTemplateAside));
        // 新分组（文案 / 卡片背景 / 底部维护）的显隐统一在这里收口，_deviceLayout 此时已是最新
        this.syncDeviceSections();
    },

    // 当前画布是不是机型卡：决定右栏「机型」子页和整组控件显不显示。
    _isDeviceTemplate() {
        const t = this.template || {};
        return !!(t.device && t.device.id) || t.templateTag === '机型';
    },

    _syncDevicePanel(d) {
        const on = this._isDeviceTemplate();
        const tab = this.$('canvasSubTabDevice');
        if (tab) tab.hidden = !on;
        // 机型卡不适用画布「边框」子页：套用 / 切换 / 退出机型时同步按钮显隐，
        // 停在边框页的话由它自动退回「机型」或「画布」。
        if (typeof this.syncCanvasSubTabAvailability === 'function') this.syncCanvasSubTabAvailability();
        const name = this.$('devicePanelName');
        if (name) {
            if (!on) {
                name.textContent = '未套用机型';
            } else {
                const label = (d && d.name) || (this.template && this.template.templateName) || '机型卡片';
                const plain = String(label).replace(/^机型卡片\s*·\s*/, '').replace(/\s*·\s*(上下拼|左右拼)\s*$/, '');
                // 头卡只留机型名（主位）；版式由下方分段控件表达，不再重复挂「左右拼」胶囊
                name.textContent = '';
                const nm = document.createElement('span');
                nm.className = 'dpm-name';
                nm.textContent = plain;
                name.appendChild(nm);
            }
        }
        // 头卡：缩略图 + 品牌 · 分类副标题 + 「更换 ›」入口
        const thumb = this.$('devicePanelThumb');
        if (thumb) {
            thumb.textContent = '';
            thumb.hidden = !on;
            if (on) {
                const src = d && d.thumb;
                if (src) {
                    const img = document.createElement('img');
                    img.src = src; img.alt = '';
                    thumb.appendChild(img);
                } else {
                    thumb.textContent = String((d && (d.model || d.brand)) || '').slice(0, 3).toUpperCase();
                }
            }
        }
        const sub = this.$('devicePanelSub');
        if (sub) {
            let line = '';
            if (on && d) {
                const brand = this._deviceBrandLabel
                    ? (this._deviceBrandLabel(d.brand) || String(d.brand || '')) : String(d.brand || '');
                const cat = this._deviceCategoryOf ? this._deviceCategoryOf(d) : '';
                const parts = [];
                if (brand) parts.push(brand);
                if (cat && cat !== '其他') parts.push(cat);
                const tone = String(d.color || '').toLowerCase();
                if (tone && tone !== 'black' && COLOR_LABEL[tone]) parts.push(COLOR_LABEL[tone] + '色');
                line = parts.join(' · ');
            }
            sub.textContent = line;
            sub.hidden = !line;
        }
        const swap = this.$('btnDeviceSwap');
        if (swap) swap.hidden = !on;
        // 「卡片背景」分组（照片虚化 / 底纸 二选一）与底纸面板显隐都交给 syncDeviceBgSeg
        // （底纸是否生效决定哪一栏展开）；这里只在离开机型时顺带复位。
        if (!on && this._canvasBgCarried && this._canvasBgCarried()) {
            this.template.canvasBg = { mode: 'solid', opacity: 100, scale: 100 };
            this.template.canvasColor = '';
            this.template.deviceBgMode = 'blur';
            this._canvasColor = '';
            if (this._syncCanvasBgControls) this._syncCanvasBgControls();
            if (this.scheduleRender) this.scheduleRender(true);
        }
        this.syncDeviceBgSeg();
        // 换到普通预设/普通照片后，右栏不能继续停在机型子页。
        if (!on && this._canvasSubTab === 'device' && this.setCanvasSubTab) {
            this.setCanvasSubTab('basic');
        }
        // 日期 / 地点：只在当前模板真的有一行日期时露面（文案里关掉「日期」就跟着收）
        this._syncDeviceCaption();
    },

    // 机型卡片自带固定画幅（经典 2:3 / 上下拼 4:5 / 左右拼 4:3），而旧版画布比例下拉里
    // 没有这些选项，改任意设置提交时会把空选中值写回 canvasRatio，画布就被打回按照片槽反推。
    // 打开旧工程时把丢失/无效的画幅补回机型约定值；用户明确选过别的有效比例则不动。
    _repairDeviceCanvasRatio(dev) {
        const t = this.template || {};
        if (!t.device || !t.device.id) return false;
        const cur = String(t.canvasRatio || '').trim();
        const valid = /^\s*\d+(?:\.\d+)?\s*:\s*\d+(?:\.\d+)?\s*$/.test(cur);
        if (valid) return false;
        let want = '2:3';
        const variant = String((dev && dev.variant) || t.device.variant || '');
        if (variant === 'stack') want = '4:5';
        else if (variant === 'side') want = '4:3';
        else {
            const d = this._deviceAll().find((x) => x && x.id === String(t.device.id));
            if (d && d.template && d.template.canvasRatio) want = String(d.template.canvasRatio);
        }
        if (cur === want) return false;
        t.canvasRatio = want;
        return true;
    },

    _syncDeviceFromTemplate() {
        const t = this.template || {};
        const dev = t.device && typeof t.device === 'object' ? t.device : null;
        if (dev && dev.id) {
            const id = String(dev.id);
            // 库还没加载时先认模板；加载后如果机型已被隐藏/删除，就不要继续显示「已套用」，
            // 否则「重框屏幕」会去找一个列表里已经不存在的 id。
            const all = this._deviceAll();
            if (!this._deviceList || all.some((d) => d.id === id)) {
                // 左右拼的老几何：机身倒着、屏幕里的照片也跟着倒，右栏还用 cover 把横图裁掉大半。
                // 打开旧工程时按新规则重编译一版——用户看到的直接是修好的卡片，不必重套机型。
                if (dev.variant === 'side' && this._migrateSideGeometry(dev)) {
                    if (this.scheduleRender) this.scheduleRender(true);
                }
                // 上下拼·居中 的老卡：品牌/型号当年压在机身下方，新版改成抬头。
                // 文案按行搬过去，取景和手改过的字都不动。每台机器只试一次——
                // syncDeviceState 在撤销/切图时也会跑，不能让用户撤销回去又被自动重排一遍。
                if (dev.variant === 'stack' && dev.stackStyle !== 'aside' && this._migrateStackHead(dev)) {
                    if (this.scheduleRender) this.scheduleRender(true);
                }
                // 字型：老工程里的品牌/型号还是无衬线，打开时补上等宽（只改 font，不动几何）
                if (dev.variant === 'stack' || dev.variant === 'side') {
                    if (this._syncRowFonts() && this.scheduleRender) this.scheduleRender(true);
                }
                // 旧版下拉空值把固定画幅写丢的工程：按机型约定画幅补回
                if (this._repairDeviceCanvasRatio(dev)) {
                    const rs = this.$ && this.$('cbCanvasRatio');
                    if (rs) rs.value = this.template.canvasRatio;
                    if (this.scheduleRender) this.scheduleRender(true);
                }
                // 拼图版的虚化底：旧工程写死 auto/contain/放大，打开时统一改成 cover 铺满一层
                if (dev.variant === 'stack' || dev.variant === 'side') {
                    if (this._normalizeDeviceBgFit() && this.scheduleRender) this.scheduleRender(true);
                }
                this._deviceApplied = id;
                if (dev.variant === 'stack' || dev.variant === 'classic' || dev.variant === 'side') this._deviceLayout = dev.variant;
                // 上下拼的排版以模板为准；旧工程没写 stackStyle，那就是当时的「居中」版。
                if (dev.variant === 'stack') this._deviceStackStyle = dev.stackStyle === 'aside' ? 'aside' : 'split';
                // 文案行同理：工程里存了哪几行就照着显示（旧工程没有 rows，就按版式默认）。
                if (dev.rows != null) {
                    const L = window.QfsDeviceLayouts;
                    const keys = L ? L.rowKeysFor(dev.rows, []) : [];
                    this._deviceRows = keys;
                    this._deviceRowsChosen = true;
                    this._deviceRowsSig = keys.join(',');
                }
                return;
            }
            this._deviceApplied = '';
            // 库已经加载完还是找不到 = 这台真的不在了（旧版本删的、硬盘上手删的）。
            // 留着 device 标记会变成幽灵卡：机型页签在、重框/删除按钮没有、名字重复挂后缀。
            // 这里补一刀复位，让右栏回到「未套用」，用户能直接套别的机型或预设。
            if (this._forgetDeviceRefs) this._forgetDeviceRefs(id, '', '');
            return;
        }
        // 模板里没有机型标记 = 已经被普通预设/普通模板替换，清掉旧高亮。
        this._deviceApplied = '';
    },

    // 旧的左右拼模板 → 新几何（屏幕里的照片回正 + 右半改完整显示 + 1:1 → 4:3 比例）；
    // 大疆/影石这类后来改成「不放倒」的机型，旧模板里机身还是 -90° 的，也一并重编译回正立。
    // 幂等：新几何下屏幕洞不带 rotate、大疆机身也不再带 rotate，找不到要迁移的旧批就说明已是新版。
    // 只换图层，不动撤销栈、纸色、底纹这些用户状态；手调的取景与手改的文案要带过去。
    _migrateSideGeometry(dev) {
        const L = window.QfsDeviceLayouts;
        const t = this.template;
        const src = t && Array.isArray(t.layers) ? t.layers : null;
        if (!L || !src || typeof L.compileLayout !== 'function') return false;
        const oldHole = src.find((l) => l && l.type === 'photo'
            && Math.abs(Math.round(Number(l.rotate) || 0)) % 180 === 90);
        // 旧版左右拼是 1:1 画布；现在改成 4:3（左右各半）。画幅不同，几何要按新比例重编译。
        const oldRatio = !!(L.SIDE_RATIO && String(t.canvasRatio || '') !== String(L.SIDE_RATIO));
        const d = this._deviceAll().find((x) => x.id === dev.id);
        if (!d || !d.template) return false;
        const oldBody = src.find((l) => l && l.type === 'image');
        const uprightBody = !oldHole && oldBody
            && Math.abs(Math.round(Number(oldBody.rotate) || 0)) % 180 === 90
            && typeof L.sideKeepsUpright === 'function' && L.sideKeepsUpright(d.template, d);
        if (!oldHole && !uprightBody && !oldRatio) return false;
        const rows = (dev.rows != null && typeof L.rowKeysFor === 'function')
            ? L.rowKeysFor(dev.rows, []) : null;
        const built = L.compileLayout(d, 'side', '', rows);
        if (!built || !Array.isArray(built.layers)) return false;

        // 手调过的东西别丢：两张照片的取景、手改过的文案
        const pick = (layers, side) => layers.find((l) => l && l.type === 'photo' && !l.role
            && (side === 'hole' ? Number(l.x) < 0.49 : Number(l.x) >= 0.49));
        const oldRight = pick(src, 'right');
        const oldHoleGeom = oldHole || pick(src, 'hole');
        const newHole = pick(built.layers, 'hole');
        const newRight = pick(built.layers, 'right');
        if (newHole && oldHoleGeom) {
            if (oldHoleGeom.zoom != null) newHole.zoom = oldHoleGeom.zoom;
            // 旧洞是转过 90° 的槽：画面 x 原来写在 offsetY 上（取反），画面 y 写在 offsetX 上。
            // 洞回正后轴向归位，这两个值要换回来，否则用户调好的取景会歪 90°。
            // 只重编译正立机身的旧卡片时，洞本来就没转过，取景值原样搬过去即可。
            if (oldHole) {
                if (oldHole.offsetX != null || oldHole.offsetY != null) {
                    newHole.offsetX = -(Number(oldHole.offsetY) || 0);
                    newHole.offsetY = Number(oldHole.offsetX) || 0;
                }
            } else {
                if (oldHoleGeom.offsetX != null) newHole.offsetX = oldHoleGeom.offsetX;
                if (oldHoleGeom.offsetY != null) newHole.offsetY = oldHoleGeom.offsetY;
            }
        }
        if (newRight && oldRight && oldRight.zoom != null) newRight.zoom = oldRight.zoom;
        // 文案按 row 搬：空串不搬，免得冲掉新模板的默认标题 / 占位
        const oldText = new Map();
        for (const l of src) {
            if (l && l.type === 'text' && l.row) oldText.set(String(l.row), l);
        }
        for (const l of built.layers) {
            if (!l || l.type !== 'text' || !l.row) continue;
            const o = oldText.get(String(l.row));
            if (o && typeof o.text === 'string' && o.text.trim()) l.text = o.text;
        }
        // 更老的左右拼没有 row 标记：文案层顺序（自上而下）与新版一致，按位置一一对应搬
        if (!oldText.size) {
            const byY = (x) => x.slice().sort((a, b) => Number(a.y) - Number(b.y));
            const olds = byY(src.filter((l) => l && l.type === 'text'));
            const news = byY(built.layers.filter((l) => l && l.type === 'text'));
            for (let i = 0; i < Math.min(olds.length, news.length); i++) {
                if (typeof olds[i].text === 'string' && olds[i].text.trim()) news[i].text = olds[i].text;
            }
        }
        // 日期行的手填字段（ym / place / placeCustom）也要带过去：重编译后 _applyExifToCard
        // 会按它们重排文案，只搬 text 的话下一次切图就被 EXIF 覆盖回去了。
        const pickDate = (ls) => ls.find((l) => l && l.type === 'text' && l.bind === 'exif.date');
        const oldDate = pickDate(src);
        const newDate = pickDate(built.layers);
        if (oldDate && newDate) {
            for (const k of ['ym', 'place', 'placeCustom']) {
                if (oldDate[k] != null) newDate[k] = oldDate[k];
            }
        }
        t.layers = built.layers;
        if (built.canvasRatio) t.canvasRatio = built.canvasRatio;
        if (Array.isArray(built.rows)) t.rows = built.rows;
        return true;
    },

    // 旧版上下拼·居中 → 品牌/型号抬头。旧几何里整块文案都在机身下方；只要有人手工挪过一行
    // （y 跑到机身上半截），就当成用户自己排的版，一律不动。
    // 幂等：重排后品牌/型号已经在机身上方，`every(low)` 立刻为假，再打开不会反复重排。
    _migrateStackHead(dev) {
        const L = window.QfsDeviceLayouts;
        const t = this.template;
        const src = t && Array.isArray(t.layers) ? t.layers : null;
        if (!L || !src || typeof L.compileLayout !== 'function') return false;
        // 同一台机型只搬一次：撤销回到旧排版时不该被自动改回去（撤销栈里那一步得留着）
        if (!this._stackHeadTried) this._stackHeadTried = {};
        const key = String(dev && dev.id);
        if (this._stackHeadTried[key]) return false;
        const img = src.find((l) => l && l.type === 'image');
        const texts = src.filter((l) => l && l.type === 'text');
        if (!img || !texts.length) return false;
        const bottom = Number(img.y) + Number(img.h);
        const low = (l) => Number(l.y) - (Number(l.size) || 0) * 0.9 >= bottom - 0.001;
        if (!texts.every(low)) { this._stackHeadTried[key] = 1; return false; }

        const d = this._deviceAll().find((x) => x.id === dev.id);
        if (!d || !d.template) return false;
        const rows = (Array.isArray(dev.rows) && dev.rows.length)
            ? dev.rows
            : texts.map((l) => l.row).filter(Boolean);
        const built = L.compileLayout(d, 'stack', 'split', rows);
        if (!built || !Array.isArray(built.layers)) return false;

        // 取景：两张照片（上区屏幕、下区整张）逐张搬，顺序在两个版本里是同一个。
        const oldPhotos = src.filter((l) => l && l.type === 'photo');
        const newPhotos = built.layers.filter((l) => l && l.type === 'photo');
        for (let i = 0; i < Math.min(oldPhotos.length, newPhotos.length); i++) {
            for (const k of ['zoom', 'offsetX', 'offsetY']) {
                if (oldPhotos[i][k] != null) newPhotos[i][k] = oldPhotos[i][k];
            }
        }
        // 手改过的字 + 日期行的手填字段（清空后要能继续跟随 EXIF，不能只搬 text）
        const byRow = (ls, row) => ls.find((l) => l && l.type === 'text' && l.row === row);
        for (const l of built.layers) {
            if (!l || l.type !== 'text' || !l.row) continue;
            const o = byRow(src, l.row);
            if (!o) continue;
            if (typeof o.text === 'string' && o.text.trim()) l.text = o.text;
            for (const k of ['ym', 'place', 'placeCustom']) {
                if (o[k] != null) l[k] = o[k];
            }
        }
        t.layers = built.layers;
        if (built.canvasRatio) t.canvasRatio = built.canvasRatio;
        if (Array.isArray(built.rows)) t.rows = built.rows;
        return true;
    },

    // 行级字体跟着编译器走：品牌 / 型号换成等宽等线之后，老工程里那两层还写着无衬线。
    // 只补 font 字段，坐标 / 字号 / 颜色一律不碰——打开就已经是新字形，不必重套机型。
    // 幂等：字体已经对了就返回 false，不会每帧都重渲染。
    _syncRowFonts() {
        const L = window.QfsDeviceLayouts;
        const t = this.template;
        if (!L || typeof L.rowFont !== 'function' || !t || !Array.isArray(t.layers)) return false;
        let changed = false;
        const brandL = t.layers.find((l) => l && l.type === 'text' && l.row === 'brand');
        const modelL = t.layers.find((l) => l && l.type === 'text' && l.row === 'model');
        // 上一个版本的名字是「品牌小、型号大」。老工程打开时升级成新台阶：
        // 品牌比型号大一号，颜色按厂商上色。基准字号从旧字号反推，
        // 只改字号 / 字重 / 字距 / 颜色 / 字体，坐标与取景一个都不动。
        // 只看「字号比」判断是不是旧台阶——后来换品牌字体时字号已经对了，不能再被当成旧工程压一遍。
        if (brandL && modelL && L.LEGACY_NAME_SCALE && L.NAME_SCALE) {
            const bSize = Number(brandL.size);
            const mSize = Number(modelL.size);
            const wantRatio = L.NAME_SCALE.brand / L.NAME_SCALE.model;
            const ratioOk = mSize > 0 && Math.abs(bSize / mSize - wantRatio) < 0.08;
            if (!ratioOk) {
                const oldModel = mSize;
                const oldBrand = bSize;
                let baseSize = 0;
                if (oldModel > 0) baseSize = oldModel / L.LEGACY_NAME_SCALE.model;
                else if (oldBrand > 0) baseSize = oldBrand / L.LEGACY_NAME_SCALE.brand;
                if (baseSize > 0) {
                    brandL.size = Math.round(baseSize * L.NAME_SCALE.brand * 10000) / 10000;
                    brandL.weight = 700;
                    brandL.letterSpacing = 0.04;
                    modelL.size = Math.round(baseSize * L.NAME_SCALE.model * 10000) / 10000;
                    modelL.weight = 600;
                    modelL.letterSpacing = 0.02;
                    changed = true;
                }
            }
        }
        for (const l of t.layers) {
            if (!l || l.type !== 'text' || !l.row) continue;
            const want = L.rowFont(String(l.row));
            if (want && String(l.font || '') !== want) {
                l.font = want;
                changed = true;
            }
            if (l.row === 'brand' && typeof L.brandInk === 'function') {
                const ink = L.brandInk(l.text);
                if (ink && String(l.color || '').toUpperCase() !== ink.toUpperCase()) {
                    l.color = ink;
                    changed = true;
                }
            }
        }
        return changed;
    },

    // 配色：以后同一型号拍黑白银三张图时，靠这个把标签显示成人话
    /* eslint-disable no-undef */
    _deviceAll() {
        const lib = this._deviceList || {};
        return (lib.builtin || []).concat(lib.user || []);
    },

    // 品牌字段 → 中文名。多词品牌（OM SYSTEM / FUJI FILM）按前缀认。
    _deviceBrandLabel(brand) {
        const k = String(brand || '').toUpperCase().trim();
        if (!k) return '';
        if (BRAND_ALIAS[k]) return BRAND_ALIAS[k];
        for (const key of Object.keys(BRAND_ALIAS)) {
            if (k.startsWith(key + ' ') || k.startsWith(key + '-')) return BRAND_ALIAS[key];
        }
        return '';
    },

    // 一台机型能用的中文搜索词：品牌中文 + 型号里出现的品牌词。
    // 短词（OM / RED / OM）不参与包含匹配——「COMPACT」里也有 OM，
    // 会让一堆无关机型在搜「奥之心」时冒出来。
    _deviceCnOf(d) {
        if (!d) return '';
        const out = [];
        const push = (v) => { if (v && out.indexOf(v) < 0) out.push(v); };
        push(this._deviceBrandLabel(d.brand));
        const hay = [d.name, d.model].join(' ').toUpperCase();
        for (const key of Object.keys(BRAND_ALIAS)) {
            if (key.length < 3) continue;
            if (hay.indexOf(key) >= 0) push(BRAND_ALIAS[key]);
        }
        return out.join(' ');
    },

    // A1：机型分类（画幅/级别）。主进程已给每个机型透传 category；老缓存里可能没有，
    // 按名字做最小兜底，避免「选了分类却漏掉本该属于它的机型」。这里不依赖 shared 模块——
    // 那会牵动 mobile 的 script 同步链，收益不值风险。
    // 列表筛选与两排 chip 的计数必须用同一份判定，否则会出现「chip 说有 3 款、点进去 0 款」。
    _deviceCategoryOf(d) {
        if (!d) return '其他';
        if (d.category) return String(d.category);
        const nm = String(d.name || '');
        if (/ZV-/i.test(nm)) return 'Vlog';
        if (/GFX|X1D/i.test(nm)) return '中画幅';
        if (/A7|A9|Z[678]|Z6|Z7|D8\d{2}|S\s?[159](?:M2X|M2ES|M2E|M2|IIX|RII|II|RM2|R2|R|H)?(?![0-9A-Za-z])/i.test(nm)) return '全画幅';
        if (/A6\d{3}|R50|X-E|X-T|(?<![A-Za-z])X100|Z\s?30|Z\s?50|D3\d{3}|D7\d{3}/i.test(nm)) return 'APS-C';
        return '其他';
    },

    // 同机身组的搜索词表：搜 D7000 时不能只查「代表型号」那一台，
    // 否则组里现在挂着 D7200 的话，D7000 就永远搜不出来。
    _deviceBodyText(all) {
        const map = new Map();
        for (const d of all || []) {
            const k = d.body || d.id;
            const txt = [d.name, d.model, d.color, this._deviceCnOf(d)].concat(d.aliases || []).join(' ').toLowerCase();
            map.set(k, (map.get(k) || '') + ' ' + txt);
        }
        return map;
    },

    _deviceTextHit(d, f, bodyText) {
        if (!f) return true;
        const hay = [d.name, d.brand, d.model, d.color, this._deviceCnOf(d)].join(' ').toLowerCase();
        if (hay.includes(f)) return true;
        return String((bodyText && bodyText.get(d.body || d.id)) || '').includes(f);
    },

    // 品牌 → 型号 → 配色：先按品牌筛，再按品牌分组出标题，
    // 同 group 的多个配色并排（以后一款机拍黑白银三张图，会自然排在一起）。
    _deviceGroups(bodyText) {
        const all = this._deviceAll();
        const f = this._deviceFilter;
        const brand = this._deviceBrand;
        const category = this._deviceCategory;
        const idx = bodyText || this._deviceBodyText(all);
        const hit = (d) => {
            if (brand && d.brand !== brand) return false;
            if (category && this._deviceCategoryOf(d) !== category) return false;
            return this._deviceTextHit(d, f, idx);
        };
        const list = all.filter(hit);
        const byBrand = new Map();
        for (const d of list) {
            const b = d.brand || '其他';
            if (!byBrand.has(b)) byBrand.set(b, []);
            byBrand.get(b).push(d);
        }
        return { list, byBrand };
    },

    // 品牌 chip 的计数按「当前分类 + 搜索词」算：切到 APS-C 后不该还能点进一个空品牌。
    // 当前选中的品牌始终保留，否则筛完自己消失就再也取消不掉。
    _renderBrandChips(all, bodyText) {
        const box = this.$('deviceBrands');
        if (!box) return;
        const f = this._deviceFilter;
        const cat = this._deviceCategory;
        const idx = bodyText || this._deviceBodyText(all);
        const counts = new Map();
        for (const d of all || []) {
            if (cat && this._deviceCategoryOf(d) !== cat) continue;
            if (!this._deviceTextHit(d, f, idx)) continue;
            const b = d.brand || '其他';
            counts.set(b, (counts.get(b) || 0) + 1);
        }
        const cur = this._deviceBrand || '';
        if (cur && !counts.has(cur)) counts.set(cur, 0);
        // 按中文名排序：英文序是 CANON / DJI / NIKON / PANASONIC / SONY，
        // 显示成「佳能 大疆 尼康 松下 索尼」看着像没排过。
        const brands = Array.from(counts.keys()).sort((a, b) => {
            const la = this._deviceBrandLabel(a) || a;
            const lb = this._deviceBrandLabel(b) || b;
            return la.localeCompare(lb, 'zh-Hans-CN') || String(a).localeCompare(String(b));
        });
        box.textContent = '';
        // 只留品牌名：计数在下面「N 款」里已经有一份，每颗 chip 再挂一次数字纯属噪声。
        const make = (label, value, title) => {
            const chip = document.createElement('button');
            chip.type = 'button';
            chip.className = 'device-brand' + ((this._deviceBrand || '') === value ? ' on' : '');
            chip.dataset.brand = value;
            chip.textContent = label;
            if (title) chip.title = title;
            box.appendChild(chip);
        };
        make('全部', '');
        // 中文优先、英文放 tooltip：习惯认 CANON 的人不会因为标签变中文而找不到。
        for (const b of brands) make(this._deviceBrandLabel(b) || b, b, b);
    },

    // A1：分类 chip。只显示「当前品牌 + 搜索词」下真的还有机型的分类，按固定顺序排
    // （中画幅→全画幅→APS-C→…），与 shared/device-schema.js 的 CATEGORIES 顺序一致。
    _renderCategoryChips(all, bodyText) {
        const box = this.$('deviceCategories');
        if (!box) return;
        const order = ['中画幅', '全画幅', 'APS-C', 'Vlog', 'M43', '卡片', '其他'];
        const f = this._deviceFilter;
        const brand = this._deviceBrand;
        const idx = bodyText || this._deviceBodyText(all);
        const counts = new Map();
        for (const d of all || []) {
            if (brand && d.brand !== brand) continue;
            if (!this._deviceTextHit(d, f, idx)) continue;
            const c = this._deviceCategoryOf(d);
            counts.set(c, (counts.get(c) || 0) + 1);
        }
        const curCat = this._deviceCategory || '';
        if (curCat && !counts.has(curCat)) counts.set(curCat, 0);
        const cats = Array.from(counts.keys()).sort((a, b) => {
            const ia = order.indexOf(a), ib = order.indexOf(b);
            return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
        });
        box.textContent = '';
        const make = (label, value) => {
            const chip = document.createElement('button');
            chip.type = 'button';
            chip.className = 'device-brand' + ((this._deviceCategory || '') === value ? ' on' : '');
            chip.dataset.category = value;
            chip.textContent = label;
            box.appendChild(chip);
        };
        // 两颗「全部」在各自带标签的行里读得通，分类这排不必再写「全部分类」那么长。
        make('全部', '');
        for (const c of cats) make(c, c);
    },

    // 「筛选」按钮上的角标：品牌与画幅各算一项，没选时收起。
    _syncDeviceFilterBadge() {
        const badge = this.$('deviceFilterBadge');
        const btn = this.$('btnDeviceFilter');
        const picked = [];
        if (this._deviceBrand) picked.push(this._deviceBrandLabel(this._deviceBrand) || this._deviceBrand);
        if (this._deviceCategory) picked.push(this._deviceCategory);
        const n = picked.length;
        if (badge) {
            badge.textContent = String(n);
            badge.hidden = n === 0;
        }
        if (btn) {
            btn.classList.toggle('has-filter', n > 0);
            btn.title = n > 0 ? '已选筛选：' + picked.join(' · ') : '按品牌或画幅筛选机型';
        }
    },

    // 同机身组折叠：后背长得一模一样的几个型号（尼康 D7000/D7100/D7200）只占一张卡。
    // 它们共用同一份底图与屏幕几何，摆三张缩略图只会让人在三张一样的图里猜。
    // 卡里挂一排型号 chip 切换，套用哪台仍由 EXIF 或用户手指决定。
    _collapseBodies(list, filter) {
        const out = [];
        const at = new Map();
        for (const d of list) {
            const key = d.body || d.id;
            const hit = at.get(key);
            if (hit) { hit.siblings.push(d); continue; }
            const item = { rep: d, siblings: [d], body: key };
            at.set(key, item);
            out.push(item);
        }
        // 组代表决定卡片的缩略图和高亮落在哪台上。三种情况按优先级：
        // ① 搜索词只命中组内某一台（搜 D7000 就该显示 D7000，不能还是 D7200）
        // ② 当前正好套用着组里某台
        // ③ 都不是，用列表第一台
        for (const it of out) {
            if (it.siblings.length < 2) continue;
            let cands = it.siblings;
            const ft = String(filter || '');
            if (ft) {
                const only = it.siblings.filter((x) =>
                    [x.name, x.model, x.color].concat(x.aliases || []).join(' ').toLowerCase().includes(ft));
                if (only.length) cands = only;
            }
            const cur = cands.find((x) => x.id === this._deviceApplied) || cands[0];
            if (cur) it.rep = cur;
        }
        return out;
    },

    renderDeviceList() {
        const box = this.$('deviceList');
        if (!box) return;
        const all = this._deviceAll();
        const idx = this._deviceBodyText(all);
        this._renderBrandChips(all, idx);
        this._renderCategoryChips(all, idx);
        this._syncDeviceFilterBadge();
        this._renderExifRecommend();
        const { byBrand } = this._deviceGroups(idx);
        // 计数按「卡片数」而不是「条目数」：同机身组（D7000/D7100/D7200）折成一张卡之后，
        // 早先写的是 rawList.length，于是出现「15 款」却只有 13 张卡。
        const empty = this.$('deviceEmpty');
        if (empty) empty.hidden = all.length > 0;
        const restore = this.$('btnRestoreDevices');
        if (restore) restore.hidden = !((this._deviceList || {}).hiddenCount > 0);

        const recId = this._deviceRecommend();
        box.textContent = '';
        // 不再插「CANON / NIKON」这种品牌小标题：上面那排 chip 已经在说品牌，
        // 12 款机型插 5 个标题要吃掉一百多像素，反而把卡片挤到看不见。
        // 顺序仍按品牌排，同品牌的挨在一起就够了。
        const ordered = [];
        for (const b of Array.from(byBrand.keys()).sort()) {
            for (const grp of this._collapseBodies(byBrand.get(b), this._deviceFilter)) ordered.push(grp);
        }
        const count = this.$('deviceCount');
        if (count) {
            count.textContent = ordered.length ? ordered.length + ' 款' : '';
            count.hidden = !ordered.length;
        }
        for (const grp of ordered) {
            const d = grp.rep;
            const multi = grp.siblings.length > 1;
            const active = grp.siblings.some((x) => x.id === this._deviceApplied);
            const card = document.createElement('button');
            card.type = 'button';
            card.className = 'device-card' + (active ? ' on' : '') + (d.broken ? ' broken' : '');
            card.title = d.name + (d.custom ? '（自建）' : '') +
                (d.broken === 'asset' ? '\n素材文件不见了——右键删除，或点列表底部的「体检」重新指定' : '') +
                (multi ? '\n同外观还有：' + grp.siblings.filter((x) => x.id !== d.id).map((x) => x.model || x.name).join('、') : '');
            if (d.thumb) {
                const img = document.createElement('img');
                img.src = d.thumb;
                img.alt = '';
                img.loading = 'lazy';
                card.appendChild(img);
            } else {
                const ph = document.createElement('div');
                ph.className = 'device-ph' + (d.broken ? ' is-broken' : '');
                if (d.broken) ph.textContent = '缺素材';
                card.appendChild(ph);
            }
            const name = document.createElement('span');
            const label = (d.model || (d.name || '').replace(/^机型卡片\s*·\s*/, ''));
            name.textContent = label;
            // 副标题只在「真能区分」时才出现：黑色不标（列表里九台都是黑，标了等于没标），
            // 「默认机身」「N 款同外观」这种占位说明一律不写——型号 chip 已经把同外观那几台列出来了。
            if (d.color && String(d.color).toLowerCase() !== 'black') {
                const tone = document.createElement('em');
                tone.className = 'device-tone tone-' + String(d.color).toLowerCase();
                tone.textContent = COLOR_LABEL[d.color] || d.color;
                name.appendChild(tone);
            }
            card.appendChild(name);
            // 同机身组：卡里挂一排型号 chip。点 chip 直接套那一台，点卡片主体套当前代表。
            // 用 <i> 而不是 <button>——卡片本身就是 button，塞 button 进去是非法嵌套。
            if (multi) {
                const row = document.createElement('div');
                row.className = 'device-variants';
                for (const s of grp.siblings) {
                    const chip = document.createElement('i');
                    chip.className = 'device-variant' + (s.id === this._deviceApplied ? ' on' : '');
                    chip.dataset.deviceId = s.id;
                    chip.textContent = s.model || (s.name || '').replace(/^机型卡片\s*·\s*/, '');
                    chip.title = s.name + '（同外观，共 ' + grp.siblings.length + ' 款）';
                    row.appendChild(chip);
                }
                card.appendChild(row);
            }
            // 照片 EXIF 的机型跟库里某款对得上：给个角标，但不自动套用（打断太粗暴）
            const recHit = recId && grp.siblings.some((x) => x.id === recId);
            if (recHit) {
                const rec = document.createElement('i');
                rec.className = 'device-rec';
                rec.textContent = '推荐';
                card.appendChild(rec);
            }
            // 重框 / 转内置 / 删除都收进右键菜单，卡片上只保留「套用」这一件事。
            card.classList.add('has-menu');
            card.dataset.deviceId = d.id;
            card.title += ' · 右键管理';
            card.addEventListener('contextmenu', (e) => {
                e.preventDefault();
                e.stopPropagation();
                this._showDeviceMenu(d, e.clientX, e.clientY);
            });
            box.appendChild(card);
        }
        this._renderDeviceIssues();
    },

    // 机型库体检入口：只在真有东西可修/可看时出现。
    // 「损坏」和「提醒」分开数——少了原件不影响出图，不值得让它一直挂一行红字。
    _renderDeviceIssues() {
        const box = this.$('deviceIssues');
        if (!box) return;
        const lib = this._deviceList || {};
        const issues = Array.isArray(lib.issues) ? lib.issues : [];
        const orphans = Array.isArray(lib.orphans) ? lib.orphans : [];
        const errors = issues.filter((x) => x.kind !== 'src').length + orphans.length;
        const warns = issues.filter((x) => x.kind === 'src').length;
        if (!errors && !warns) { box.hidden = true; box.textContent = ''; return; }
        box.hidden = false;
        box.textContent = '';
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'device-issues-btn' + (errors ? '' : ' warn');
        btn.textContent = errors
            ? '机型库有 ' + errors + ' 个问题'
            : '机型库体检';
        if (warns) btn.textContent += '（' + warns + ' 项提醒）';
        btn.title = '模板损坏 / 素材丢失 / 孤儿文件都在这里处理';
        btn.addEventListener('click', () => this.openDeviceFix());
        box.appendChild(btn);
    },

    _deviceIssueText(it) {
        if (!it) return '';
        switch (it.kind) {
            case 'json': return '模板文件损坏，读不出来';
            case 'layout': return '模板里没有照片槽，套上也不会有照片';
            case 'asset': return '素材图片丢了（机型图与原件都不在）';
            case 'src': return '没有原件，重框时看不到屏幕、只能盲拖';
            case 'orphan': return '孤儿素材，没有机型在用';
            default: return '未知问题';
        }
    },

    // 体检对话框：逐条列出问题，能修的直接给动作。
    // 修的顺序刻意分成「换素材 → 重新框屏幕」两步：换上去的图是一张新的机身图，
    // 屏幕位置还没标，不马上框一次的话套用出来是歪的。
    openDeviceFix() {
        const ov = this.$('deviceFix');
        if (!ov) return;
        const lib = this._deviceList || {};
        const issues = (Array.isArray(lib.issues) ? lib.issues : []).slice();
        const orphans = (Array.isArray(lib.orphans) ? lib.orphans : []).slice();
        const body = this.$('dfBody');
        if (!body) return;
        body.textContent = '';
        const all = issues.concat(orphans.map((o) => Object.assign({ kind: 'orphan' }, o)));
        if (!all.length) {
            const ok = document.createElement('div');
            ok.className = 'df-ok';
            ok.textContent = '机型库一切正常，没有需要处理的条目。';
            body.appendChild(ok);
        }
        // 同一台机器可能同时缺素材又缺原件：按 id 归成一行，免得列两遍还各给一个按钮。
        const byId = new Map();
        for (const it of all) {
            const key = it.kind === 'orphan' ? 'orphan:' + it.file : (it.id || it.file);
            const hit = byId.get(key);
            if (hit) { hit.kinds.push(it); continue; }
            byId.set(key, Object.assign({}, it, { kinds: [it] }));
        }
        for (const it of byId.values()) {
            const row = document.createElement('div');
            row.className = 'df-row';
            const info = document.createElement('div');
            info.className = 'df-info';
            const nm = document.createElement('div');
            nm.className = 'df-name';
            nm.textContent = it.name || it.base || it.id || it.file;
            const why = document.createElement('div');
            why.className = 'df-why';
            why.textContent = it.kinds.map((k) => this._deviceIssueText(k)).join(' · ');
            if (it.kind === 'orphan' && it.bytes) {
                why.textContent += ' · ' + (it.bytes / 1048576).toFixed(1) + ' MB';
            }
            info.appendChild(nm);
            info.appendChild(why);
            row.appendChild(info);

            const acts = document.createElement('div');
            acts.className = 'df-acts';
            const kinds = it.kinds.map((k) => k.kind);
            const mkb = (label, fn, cls) => {
                const b = document.createElement('button');
                b.type = 'button';
                b.className = 'df-btn' + (cls ? ' ' + cls : '');
                b.textContent = label;
                b.addEventListener('click', fn);
                acts.appendChild(b);
            };
            if (kinds.indexOf('asset') >= 0 || kinds.indexOf('src') >= 0) {
                mkb(kinds.indexOf('asset') >= 0 ? '重新指定素材' : '重新框屏幕', async () => {
                    if (kinds.indexOf('asset') >= 0) {
                        const api = window.qingframe;
                        if (!api || !api.relinkDevice) { this.setStatus('当前版本不支持重新指定素材'); return; }
                        const res = await api.relinkDevice({ id: it.id, base: it.base }).catch((e) => ({ ok: false, error: e && e.message }));
                        if (!res || res.canceled) return;
                        if (!res.ok) { this.setStatus('重新指定失败：' + ((res && res.error) || '未知原因')); return; }
                        await this.refreshDevices(true);
                        this.closeDeviceFix();
                        // 新素材的屏幕还没标，直接进重框，别让用户对着歪掉的卡猜下一步
                        this.openDeviceAdd(it.id);
                        this.setStatus('素材已恢复，接着点三个角把屏幕框出来');
                        return;
                    }
                    this.closeDeviceFix();
                    this.openDeviceAdd(it.id);
                });
            }
            if (kinds.indexOf('orphan') >= 0) {
                mkb('删除', async () => {
                    const yes = await this.askConfirm('删除孤儿素材「' + it.file + '」？\n\n它没有被任何机型引用，删掉不会影响列表。', '删除');
                    if (!yes) return;
                    const api = window.qingframe;
                    if (!api || !api.deleteDeviceOrphan) { this.setStatus('当前版本不支持清理孤儿素材'); return; }
                    const res = await api.deleteDeviceOrphan({ dir: it.dir, file: it.file }).catch((e) => ({ ok: false, error: e && e.message }));
                    if (!res || !res.ok) { this.setStatus('删除失败：' + ((res && res.error) || '未知原因')); return; }
                    await this.refreshDevices(true);
                    this.openDeviceFix();
                }, 'danger');
            } else {
                mkb('删除条目', async () => {
                    this.closeDeviceFix();
                    this.removeDevice(it.id);
                }, 'danger');
            }
            row.appendChild(acts);
            body.appendChild(row);
        }
        ov.style.display = 'flex';
    },

    closeDeviceFix() {
        const ov = this.$('deviceFix');
        if (ov) ov.style.display = 'none';
    },

    _hideDeviceMenu() {
        const menu = this.$('deviceMenu');
        if (menu) menu.hidden = true;
    },

    _showDeviceMenu(d, x, y) {
        const menu = this.$('deviceMenu');
        if (!menu || !d) return;
        menu.textContent = '';
        const add = (label, act, danger) => {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.dataset.deviceAct = act;
            btn.dataset.deviceId = d.id;
            btn.textContent = label;
            if (danger) btn.className = 'danger';
            menu.appendChild(btn);
        };
        add('套用机型', 'apply');
        add('重命名', 'rename');
        add('重框屏幕（替换原机型）', 'reframe');
        if (d.custom) add('转为内置机型', 'promote');
        const sep = document.createElement('div');
        sep.className = 'dm-sep';
        menu.appendChild(sep);
        add('永久删除机型', 'delete', true);
        menu.hidden = false;
        const r = menu.getBoundingClientRect();
        const pad = 8;
        menu.style.left = Math.max(pad, Math.min(x, window.innerWidth - r.width - pad)) + 'px';
        menu.style.top = Math.max(pad, Math.min(y, window.innerHeight - r.height - pad)) + 'px';
    },

    _deviceMenuAction(act, id) {
        if (!id) return;
        // 右键是显式动作：允许对「已经在用」的那台强制重套（把取景/纸色恢复成库里的样子）。
        // 卡片单击才是「已经套着就别再动」。
        if (act === 'apply') this.applyDevice(id, undefined, { force: true });
        else if (act === 'rename') this.renameDevice(id);
        else if (act === 'reframe') this.openDeviceAdd(id);
        else if (act === 'promote') this.promoteDevice(id);
        else if (act === 'delete') this.removeDevice(id);
    },

    // opts.auto = 按 EXIF 自动套用：不抢页签、不把右栏拽到「机型」子页，
    // 只在状态栏留一句，用户正在做的事（调色、拼图）不被打断。
    // opts.force = 模板被原地替换（重框屏幕）后必须重读，跳过「同版式 = 空操作」判断。
    applyDevice(id, layout, opts) {
        const o = opts || {};
        const d = this._deviceAll().find((x) => x.id === id);
        if (!d) return;
        // 素材丢了还让它套用，卡片上就只剩标题和两行参数、机身整块空白。
        // 明确说去哪修，比默默画一张没有机身的卡好。
        if (d.broken === 'asset') {
            this.setStatus('这台机型的素材文件不见了：右键删除，或点机型列表底部的「体检」重新指定');
            return;
        }
        if (!this.images || !this.images.length) {
            this.setStatus('先导入一张照片，再套用机型');
            return;
        }
        // 版式：同一台机器的三种输出（经典 / 上下拼 / 左右拼）。想要的那种没编译出来就回落经典。
        const want = layout || this._deviceLayout || 'stack';
        const has = { classic: true, stack: !!d.stackTemplate, side: !!d.sideTemplate };
        const nextLayout = (want !== 'classic' && has[want]) ? want : 'classic';
        const useStack = nextLayout === 'stack';
        // 上下拼内部还有两种排版。opts.style 是用户刚点的；否则沿用上次的选择。
        // 这台机子没有左机右文那版就回落居中——不能出现「按钮亮着、画布没变」。
        const wantStyle = (o.style === 'aside' || o.style === 'split') ? o.style : this._deviceStackStyle;
        const nextStyle = (useStack && wantStyle === 'aside' && d.stackTemplateAside) ? 'aside' : 'split';
        const prevT = this.template || {};
        // 当前画布就是这台、且版式没变 = 点的是已经套着的卡片。以前这里会重新走一遍
        // selectPreset：多压一步撤销、把取景缩放清零、把纸色抹掉，用户只看到「点了反而变了」。
        const sameDevice = !!(prevT.device && prevT.device.id === id);
        // 换到别的机型：上一台手填的日期 / 地点、两侧照片的旋转角度都不能跟过来
        if (!sameDevice) { this._deviceCaptionStash = null; this._deviceSpinStash = null; }
        const layoutName = useStack ? ('（上下拼' + (nextStyle === 'aside' ? ' · 左机右文' : '') + '）')
            : (nextLayout === 'side' ? '（左右拼）' : '');
        // 文案行：用户勾的那几行（没勾过就按版式默认）。行的增减会改机身与文案的整块高度，
        // 所以要连它一起判断「是不是空操作」，否则点掉一行按钮亮了、画面不动。
        const rows = this._deviceRowKeys(nextLayout, nextStyle);
        const rowsSig = rows.join(',');
        if (sameDevice && this._deviceLayout === nextLayout
            && (!useStack || this._deviceStackStyle === nextStyle)
            && this._deviceRowsSig === rowsSig && !o.force && !o.auto) {
            this.setStatus('已在使用这台机型' + layoutName + '；要重置取景可点「复位取景」');
            return;
        }
        const tpl = this._deviceTemplate(d, nextLayout, nextStyle, rows);
        if (!tpl) return;
        // 同一台换版式：先记下 date 层上手填的日期 / 地点，等新模板落到 this.template
        // 之后再搬（不能直接改 tpl：经典版的 tpl 就是机型库里那一份，改了会串到别的照片）。
        // 新版式没有日期行（居中版默认一行文案都没有）时，用这台机器最近一次手填的值兜住，
        // 免得「改完日期 → 切上下拼 → 切回来」白改。
        const caption = sameDevice
            ? (this._deviceCaptionOf(prevT)
                || (this._deviceCaptionStash && this._deviceCaptionStash.id === id ? this._deviceCaptionStash : null))
            : null;
        // 同一台换版式（经典 ↔ 上下拼）：纸色 / 纸纹 / 取景都是用户对着这张卡手调的，
        // 换版式只是换排版，不该把它们清成默认。换到别的机型才重新从模板起算。
        // 两侧照片各自转过的角度：换版式 / 重编译时按槽位顺序带走。
        // 经典版只有一张照片，第二侧的角度先记在 stash 里，从经典切回拼图版时还能找回来。
        const framing = sameDevice ? this._deviceFramingOf(prevT) : null;
        if (framing && sameDevice) {
            const prevStash = (this._deviceSpinStash && this._deviceSpinStash.id === id)
                ? this._deviceSpinStash.spins : [];
            const cur = Array.isArray(framing.spins) ? framing.spins.slice() : [];
            for (let i = cur.length; i < 2; i++) if (prevStash[i] != null) cur[i] = prevStash[i];
            framing.spins = cur;
            this._deviceSpinStash = { id, spins: cur.slice(0, 2) };
        }
        // 旧工程的 deviceBgBlur 是「50 封顶」刻度，继承前先换算成新的 0-100 刻度
        const bgBlurSchema = window.QfsDeviceSchema;
        if (bgBlurSchema && typeof bgBlurSchema.migrateDeviceBgBlur === 'function') {
            bgBlurSchema.migrateDeviceBgBlur(prevT);
        }
        const carried = sameDevice ? {
            canvasColor: typeof prevT.canvasColor === 'string' ? prevT.canvasColor : '',
            canvasBg: prevT.canvasBg ? JSON.parse(JSON.stringify(prevT.canvasBg)) : null,
            // 背景模糊是这台卡片的观感：换版式要带着走，换机型才回到默认 100
            deviceBgBlur: typeof prevT.deviceBgBlur === 'number' ? prevT.deviceBgBlur : null,
            deviceBgBright: typeof prevT.deviceBgBright === 'number' ? prevT.deviceBgBright : null,
            // 经典版开关也随版式带着走；老工程拼图版没写这个字段时按「开着」继承（它本来就有虚化底）
            deviceBgOn: typeof prevT.deviceBgOn === 'boolean'
                ? prevT.deviceBgOn
                : (String((prevT.device && prevT.device.variant) || '') === 'stack'
                    || String((prevT.device && prevT.device.variant) || '') === 'side'),
            // 卡片背景二选一也是这台卡片的观感：换版式不该把人从「底纸」弹回「照片虚化」
            deviceBgMode: typeof prevT.deviceBgMode === 'string' ? prevT.deviceBgMode : '',
            framing
        } : null;
        // 套用机型是「换整张卡片」，不是换边框：临时告诉 mergePreset 不要沿用
        // 上一张照片的拼图状态。否则模板换了、画面还在走拼图渲染，看起来像点了没反应。
        const prevApplying = this._deviceApplying;
        this._deviceApplying = true;
        let ok = false;
        try {
            // 走现成的预设通道：撤销栈、保留用户 logo/贴纸、无照片时记成待套用，都已经在里面
            ok = this.applyPresetToCurrent ? this.applyPresetToCurrent(tpl) : false;
        } finally {
            this._deviceApplying = prevApplying;
        }
        if (ok === false) return;
        this._deviceApplied = id;
        this._deviceLayout = nextLayout;
        // 只在用上下拼时改写排版偏好：从上下拼切到经典再切回来，用户的「左机右文」还在。
        if (useStack) this._deviceStackStyle = nextStyle;
        this._deviceRowsSig = rowsSig;
        // 机型卡的底纸：同一台换版式时画笔底纸和背景模糊一起带走；新套用则清空画布底纸，
        // 经典版背景模糊默认关闭（米色纸照旧），拼图版自带虚化底所以默认开着。
        if (carried) this._carryDeviceLook(carried);
        else {
            this._resetDeviceCanvasBase();
            this.template.deviceBgOn = (nextLayout === 'stack' || nextLayout === 'side');
        }
        // 经典版式：整体内容块垂直居中。只位移，不缩放、不改画布比例；重复调用无累计漂移。
        // 两种拼图版式的居中在编译器里按几何算好了，不能再叠一次位移。
        if (nextLayout === 'classic' && this._centerDeviceCard) this._centerDeviceCard();
        // 模板里记下机型来源：刷新列表、切图回来时靠它恢复高亮，而不是只看内存里的 _deviceApplied。
        // stackStyle 只有上下拼才有意义，别的版式留空，旧工程读到时默认按「居中」。
        // rows 只记「用户真挑过的」：没挑过就留空，换版式时继续跟新版式的默认（否则从零行的
        // 居中版切到左机右文，会带过去一个「一行都不要」）。经典版没有文案行，也不写。
        this.template.device = {
            id: id, variant: this._deviceLayout, stackStyle: useStack ? nextStyle : '',
            rows: (this._deviceRowsChosen && nextLayout !== 'classic') ? rows : undefined
        };
        if (caption) this._applyDeviceCaption(caption);
        this._applyExifToCard();
        // 机型卡是单图画布：从拼图页签切回画布，switchTab 会顺手关掉拼图开关。
        // 自动套用时不动页签——用户可能正停在调色/导出面板上。
        if (!o.auto && this.switchTab) this.switchTab('canvas');
        // EXIF 没命中时 _applyExifToCard 可能提前返回；这里再存一次，保证 device 标记落盘。
        if (this.saveCurrentTemplate) this.saveCurrentTemplate();
        this.syncDeviceState();
        // 机型参数（版式 / 取景 / 重框）在右栏，套用后直接把人送过去。
        if (!o.auto && this.setCanvasSubTab) this.setCanvasSubTab('device');
        if (this.scheduleRender) this.scheduleRender(true);
        const label = (d.name || '').replace(/^机型卡片\s*·\s*/, '');
        const suffix = useStack ? (' · 上下拼' + (nextStyle === 'aside' ? ' · 左机右文' : ''))
            : (nextLayout === 'side' ? ' · 左右拼' : '');
        this.setStatus(o.auto ? '已按照片信息自动套用：' + label + suffix : '已套用机型：' + label + suffix);
    },

    // 当前模板里「照片槽」的取景（第一张非背景照片层）。
    _deviceFramingOf(tpl) {
        const layers = tpl && (tpl.layers || tpl.aiLayers);
        if (!Array.isArray(layers) || !window.AiLayers) return null;
        const pi = window.AiLayers.findPhotoIndex(layers);
        if (pi < 0) return null;
        const l = layers[pi];
        // 两侧照片各自转过的角度也一起记下：换版式 / 增删文案行重编译时按槽位顺序带走
        const idxs = window.AiLayers.findPhotoIndexes ? window.AiLayers.findPhotoIndexes(layers) : [pi];
        const spins = [];
        for (const i of idxs) {
            const pl = layers[i];
            if (!pl) continue;
            if (String(pl.role || '').toLowerCase() === 'bg') continue;
            spins.push(Math.round((((Number(pl.photoRot) || 0) % 360) + 360) % 360));
        }
        return { zoom: Number(l.zoom) || 1, offsetX: Number(l.offsetX) || 0, offsetY: Number(l.offsetY) || 0, spins };
    },

    // 同设备换版式：把用户调过的纸色 / 纸纹 / 取景搬到新模板上。
    _carryDeviceLook(carried) {
        const t = this.template;
        if (!t || !carried) return false;
        if (carried.canvasColor) t.canvasColor = carried.canvasColor;
        if (carried.canvasBg) t.canvasBg = carried.canvasBg;
        if (carried.deviceBgBlur != null) {
            t.deviceBgBlur = carried.deviceBgBlur;
            t.deviceBgBlurV = (window.QfsDeviceSchema && window.QfsDeviceSchema.DEVICE_BG_BLUR_VERSION) || 2;
        } else {
            delete t.deviceBgBlur;
            delete t.deviceBgBlurV;
        }
        if (carried.deviceBgBright != null) t.deviceBgBright = carried.deviceBgBright;
        else delete t.deviceBgBright;
        if (typeof carried.deviceBgOn === 'boolean') t.deviceBgOn = carried.deviceBgOn;
        if (carried.deviceBgMode === 'paper' || carried.deviceBgMode === 'blur') t.deviceBgMode = carried.deviceBgMode;
        const f = carried.framing;
        if (f) {
            const l = this._devicePhotoLayer();
            if (l) {
                l.zoom = f.zoom;
                l.offsetX = f.offsetX;
                l.offsetY = f.offsetY;
            }
            if (Array.isArray(f.spins)) {
                const list = this._devicePhotoLayers();
                for (let i = 0; i < list.length && i < f.spins.length; i++) {
                    const v = f.spins[i];
                    if (v) list[i].photoRot = v; else delete list[i].photoRot;
                }
            }
        }
        if (this._syncCanvasBgControls) this._syncCanvasBgControls();
        return true;
    },

    // 素材文件被原地覆盖后，把按路径缓存的位图清掉。
    // 缓存只认第一次解码的那张图：重框/换机身图之后不清，画布上还是旧洞，
    // 新槽位配旧洞必然对不上，缝里就露出底色。
    //
    // 键必须取模板里解析后的真实 src：内置机型是 assets/devices/x.png，
    // 自建机型是 qflocal://local/?p=<绝对路径>。早先这里按 id 硬拼 assets/devices/<id>.png，
    // 自建机型一个都命中不了，重框完画布上还是旧洞——就是用户报的「屏幕边一条脏带」。
    _forgetDeviceBitmap(idOrDev) {
        const A = window.AiLayers;
        if (!A || !A.forgetImage) return false;
        const dev = typeof idOrDev === 'string' ? this._deviceAll().find((x) => x.id === idOrDev) : idOrDev;
        const id = dev && dev.id ? String(dev.id) : String(idOrDev || '');
        if (!id) return false;
        const srcs = new Set();
        const collect = (tpl) => {
            const layers = tpl && (tpl.layers || tpl.aiLayers);
            if (!Array.isArray(layers)) return;
            for (const l of layers) {
                if (l && l.type === 'image' && l.src) srcs.add(String(l.src));
            }
        };
        if (dev) { collect(dev.template); collect(dev.stackTemplate); collect(dev.stackTemplateAside); collect(dev.sideTemplate); }
        // 模板拿不到（刚删掉、列表里已经没了）才退回按命名猜。
        if (!srcs.size) {
            // 内置素材已改存 .webp（重框过的机型可能仍是 .png）；兜底时两种都清
            for (const ext of ['.webp', '.png']) {
                srcs.add('assets/devices/' + id + ext);
                srcs.add('assets/devices/' + id + '-stack' + ext);
                srcs.add('assets/devices/' + id + '-body' + ext);
            }
        }
        for (const s of srcs) A.forgetImage(s);
        return true;
    },

    // 机型被删除 / 转内置换了 id 之后，把每张照片里存的机型引用一起迁掉。
    // 模板存的是当时的 device.id 与素材地址，文件一走，卡片就变成「点不动、删不掉」的幽灵：
    // 机型页签还在、重框/删除按钮没了、名字还会重复挂一个「· 上下拼」。
    _forgetDeviceRefs(id, newId, newSrc) {
        if (!id) return false;
        let changed = false;
        const fix = (t) => {
            if (!t || !t.device || t.device.id !== id) return false;
            if (newId) t.device.id = newId;
            else delete t.device;
            if (newSrc) {
                const layers = t.layers || t.aiLayers;
                if (Array.isArray(layers)) {
                    for (const l of layers) {
                        if (!l || l.type !== 'image' || !l.src) continue;
                        const s = String(l.src);
                        if (s.indexOf(id + '.png') >= 0 || s.indexOf(id + '.webp') >= 0) l.src = newSrc;
                    }
                }
            }
            if (!newId && t.templateTag === '机型') t.templateTag = '';
            return true;
        };
        if (fix(this.template)) changed = true;
        const ims = Array.isArray(this.images) ? this.images : [];
        for (const im of ims) {
            const t = this.getTpl ? this.getTpl(im) : null;
            if (!t || !t.device || t.device.id !== id) continue;
            const copy = JSON.parse(JSON.stringify(t));
            if (fix(copy) && this.setTpl) this.setTpl(im, copy);
            changed = true;
        }
        if (changed && this.saveCurrentTemplate) this.saveCurrentTemplate();
        return changed;
    },

    // 机型卡自带米色纸底，画布底纸（底色 / 背景模糊 / 画布材质）不该接管：
    // 旧工程里遗留的 canvasBg.mode='blur' 会把整张卡变成虚化照片，
    // 屏幕洞与照片只要差几像素，缝里露出的就是虚化照片。套用后归零并回显控件。
    _resetDeviceCanvasBase() {
        const t = this.template;
        if (!t) return false;
        t.canvasBg = { mode: 'solid', opacity: 100, scale: 100 };
        t.canvasColor = '';
        t.deviceBgMode = 'blur';   // 新套用机型默认走「照片虚化」；resetDevicePaper 随后会改成 paper
        // AI 图层管线的底色兜底：首层纸若被别的逻辑摘掉，也还是米色，不是白底/虚化
        const layers = t.layers || t.aiLayers || [];
        const base = Array.isArray(layers) ? layers.find((l) => l && l.type === 'rect'
            && l.x === 0 && l.y === 0 && l.w === 1 && l.h === 1) : null;
        t.aiBackground = (base && typeof base.fill === 'string' && base.fill) || '#F7F4EC';
        if (this._canvasColor !== undefined) this._canvasColor = '';
        // 纯函数回归环境里没有 DOM（this.$ 不存在），控件回显要能跳过
        const $ = (id) => (typeof this.$ === 'function' ? this.$(id) : null);
        const sel = $('cbCanvasBgMode');
        if (sel) sel.value = 'solid';
        const cp = $('cpCanvasColor');
        if (cp) cp.value = '#ffffff';
        const lbl = $('lblCanvasColor');
        if (lbl) lbl.textContent = '机型默认';
        return true;
    },

    // 三个版式按钮：经典 / 上下拼 / 左右拼。哪一种是这台机子没有的，就置灰；
    // 选中态必须落在一种真的存在的版式上，否则右栏写着「左右拼」、画布却是经典。
    // 上下拼下面那条「排版」只在这两种排版都编译出来、且当前选的是上下拼时才露面。
    _syncLayoutBtns(hasStack, hasSide, hasAside) {
        const box = this.$('deviceLayout');
        const on = this._isDeviceTemplate();
        if (box) box.hidden = !on;
        const can = { classic: true, stack: !!hasStack, side: !!hasSide };
        const layout = can[this._deviceLayout] ? this._deviceLayout : 'classic';
        for (const pair of [['dlClassic', 'classic'], ['dlStack', 'stack'], ['dlSide', 'side']]) {
            const btn = this.$(pair[0]);
            if (!btn) continue;
            btn.classList.toggle('on', layout === pair[1]);
            btn.disabled = !can[pair[1]];
        }
        const stackBtn = this.$('dlStack');
        if (stackBtn) stackBtn.title = hasStack ? '上区机型卡片 + 下区完整照片' : '这款机型还没有上下拼模板';
        const sideBtn = this.$('dlSide');
        if (sideBtn) sideBtn.title = hasSide ? '左栏机型卡片 + 右栏整张照片' : '这款机型还没有左右拼模板';
        // 排版开关：选中态以画布为准（模板里 stackStyle 是真话），可用性才看有没有那一版。
        // 万一某台机器的左机右文模板读不到、而画布上正用着它，按钮显示「选中 + 置灰」，
        // 不能改成「居中高亮、画布却是左机右文」——那才是按钮在骗人。
        const asideOk = !!hasAside;
        const style = this._deviceStackStyle === 'aside' ? 'aside' : 'split';
        const styleRow = this.$('deviceStackStyle');
        if (styleRow) styleRow.hidden = !(on && layout === 'stack' && !!hasStack);
        for (const pair of [['dsSplit', 'split'], ['dsAside', 'aside']]) {
            const btn = this.$(pair[0]);
            if (!btn) continue;
            btn.classList.toggle('on', style === pair[1]);
            btn.disabled = pair[1] === 'aside' && !asideOk;
        }
        const asideBtn = this.$('dsAside');
        if (asideBtn) asideBtn.title = asideOk
            ? '上区：机身在左、文案在右（下区照片不变）'
            : '这款机型还没有左机右文排版';
        const hint = this.$('deviceNoStackHint');
        if (hint) hint.hidden = !on || (!!hasStack && !!hasSide);

        // 文案行：只在两种拼图版式上露面（经典版没有文案行这回事）。
        // 选中态以画布为准——模板里真摆着哪几行，按钮就亮哪几个（撤销回来也对得上）。
        const rowsRow = this.$('deviceRows');
        const rowsOn = on && (layout === 'stack' || layout === 'side');
        if (rowsRow) rowsRow.hidden = !rowsOn;
        const t = this.template || {};
        const live = Array.isArray(t.layers) ? t.layers.filter((l) => l && l.row).map((l) => l.row) : [];
        const sameKind = !!(t.device && t.device.variant === layout
            && (layout !== 'stack' || (t.device.stackStyle === 'aside') === (style === 'aside')));
        const keys = rowsOn ? (sameKind ? live : this._deviceRowKeys(layout, style)) : [];
        // 上下拼·居中 里品牌/型号是「抬头」、镜头/曝光/日期是落款，提示里说清楚落在哪边
        const splitStack = layout === 'stack' && style !== 'aside';
        for (const k of ['brand', 'model', 'lens', 'spec', 'date']) {
            const btn = this.$('deviceRow_' + k) || (rowsRow && rowsRow.querySelector
                ? rowsRow.querySelector('[data-row="' + k + '"]') : null);
            if (!btn) continue;
            btn.classList.toggle('on', keys.indexOf(k) >= 0);
            const where = splitStack ? (k === 'brand' || k === 'model' ? '（机身上方）' : '（机身下方）') : '';
            btn.title = (keys.indexOf(k) >= 0 ? '点一下去掉这一行' : '点一下加上这一行') + where;
        }
    },

    // 版式模板：按「用户勾的文案行」现场重编译一版。
    // 行的增减会改机身和文案的整块高度、进而改居中位置，光删层会留下一块挖空的行；
    // 编译器在 shared/device-layouts 里，跟主进程读库时用的是同一份几何。
    _deviceTemplate(d, layout, style, rows) {
        const L = window.QfsDeviceLayouts;
        if (L && typeof L.compileLayout === 'function' && d && d.template) {
            const built = L.compileLayout(d, layout, style, rows);
            if (built) return built;
        }
        if (layout === 'stack') return style === 'aside' ? d.stackTemplateAside : d.stackTemplate;
        if (layout === 'side') return d.sideTemplate;
        return d.template;
    },

    // 某版式的默认文案行（居中版没有，左机右文与左右拼全开）
    _deviceRowFallback(layout, style) {
        const L = window.QfsDeviceLayouts;
        const key = layout === 'side' ? 'side' : ('stack:' + (style === 'aside' ? 'aside' : 'split'));
        const dflt = L && L.DEFAULT_ROWS && L.DEFAULT_ROWS[key];
        return Array.isArray(dflt) ? dflt.slice() : [];
    },

    // 当前该用哪几行：用户挑过就照用户，没挑过就按版式默认。
    _deviceRowKeys(layout, style) {
        const L = window.QfsDeviceLayouts;
        const dflt = this._deviceRowFallback(layout, style);
        if (!L || typeof L.rowKeysFor !== 'function') return dflt;
        const want = (this._deviceRowsChosen && this._deviceRows != null) ? this._deviceRows : dflt;
        return L.rowKeysFor(want, dflt);
    },

    setDeviceLayout(layout) {
        if (!this._deviceApplied) return;
        this.applyDevice(this._deviceApplied, layout);
    },

    // 上下拼内部换排版：画布形状、下区照片都不变，只换上半页的排布。
    setDeviceStackStyle(style) {
        if (!this._deviceApplied) return;
        const want = style === 'aside' ? 'aside' : 'split';
        this.applyDevice(this._deviceApplied, 'stack', { style: want });
    },

    // 勾 / 取消某一行文案：重编译当前版式并重新套用（纸色、取景都留着）。
    setDeviceRow(key) {
        const L = window.QfsDeviceLayouts;
        if (!this._deviceApplied || !L || !L.ROW_KEYS) return;
        if (this._deviceLayout !== 'stack' && this._deviceLayout !== 'side') return;
        if (L.ROW_KEYS.indexOf(key) < 0) return;
        const now = this._deviceRowKeys(this._deviceLayout, this._deviceStackStyle);
        const next = now.indexOf(key) >= 0 ? now.filter((k) => k !== key) : now.concat([key]);
        // 顺序永远按 ROW_KEYS：勾的顺序不该改变排版里谁在上面
        this._deviceRows = L.ROW_KEYS.filter((k) => next.indexOf(k) >= 0);
        this._deviceRowsChosen = true;
        this.applyDevice(this._deviceApplied, this._deviceLayout, { force: true });
    },

    /* ══ 机型匹配：照片 EXIF ↔ 机型名 ══ */

    // 命中判定收在 shared/device-schema.js：Make/Model 都归一成「只留字母数字」，
    // 名称 / 型号 / 别名三方比对，品牌能对上才加分，明确对不上直接压下去。
    // 返回 { id, name, score, ambiguous }；ambiguous 表示最高分并列、没法确定是哪台。
    _deviceExifHit() {
        const ex = (this.image && this.image.exif) || {};
        const S = window.QfsDeviceSchema;
        if (S && typeof S.matchDeviceByExif === 'function') {
            return S.matchDeviceByExif(this._deviceAll(), ex);
        }
        // 兜底（共享模块没加载，例如老包）：只按名字互含，够用但分不清同代同名
        const norm = (v) => String(v || '').toUpperCase().replace(/^机型卡片/, '').replace(/[^A-Z0-9]/g, '');
        const model = norm(ex.model);
        if (model.length < 3) return null;
        const hit = this._deviceAll().find((d) => {
            const keys = [norm(d.name), norm(d.model)].concat((d.aliases || []).map(norm)).filter(Boolean);
            return keys.some((n) => n.length >= 3 && (n.includes(model) || model.includes(n)));
        });
        return hit ? { id: hit.id, name: hit.name || hit.id, score: 4, ambiguous: false } : null;
    },

    // 卡片上的「推荐」角标
    _deviceRecommend() {
        const hit = this._deviceExifHit();
        return hit ? hit.id : '';
    },

    // 照片 EXIF 能对上的机型单独列在列表最上面。
    // 二十多张机身卡里只靠一个「推荐」小角标，基本看不见；而按照片认机型
    // 恰恰是大多数人进来的第一件事，所以给它自己的位置：
    // 抬头写「根据 EXIF 推荐」+ EXIF 里的厂商型号原文，下面是可点的机型行。
    // 缩成一行紧凑条钉在列表上方（网格自己滚动，所以它不跟着滚）：只占约一行卡片的高度。
    _renderExifRecommend() {
        const box = this.$('deviceExifRec');
        if (!box) return;
        const hit = this._deviceExifHit();
        const ex = (this.image && this.image.exif) || {};
        const dev = hit ? this._deviceAll().find((d) => d.id === hit.id) : null;
        if (!hit || !dev) {
            box.hidden = true;
            box.textContent = '';
            box.title = '';
            return;
        }
        // 同 group 的多配色一起列出（Luna Ultra 黑白两版是同一台机器）
        const key = dev.group || dev.id;
        const sibs = this._deviceAll().filter((d) => (d.group || d.id) === key);
        const list = sibs.length ? sibs : [dev];

        box.textContent = '';
        const head = document.createElement('div');
        head.className = 'der-head';
        const title = document.createElement('span');
        title.className = 'der-title';
        title.textContent = hit.ambiguous ? 'EXIF 匹配到多款' : '根据 EXIF 推荐';
        head.appendChild(title);
        const exifText = [String(ex.make || '').trim(), String(ex.model || '').trim()]
            .filter(Boolean).join(' ');
        if (exifText) {
            const tag = document.createElement('span');
            tag.className = 'der-exif';
            tag.textContent = exifText;
            tag.title = '照片 EXIF 里的相机厂商与型号：' + exifText;
            head.appendChild(tag);
        }
        box.appendChild(head);

        const row = document.createElement('div');
        row.className = 'der-list';
        for (const d of list) {
            const b = document.createElement('button');
            b.type = 'button';
            b.className = 'der-item' + (d.id === this._deviceApplied ? ' on' : '');
            b.dataset.deviceId = d.id;
            b.title = d.name + (d.broken === 'asset' ? '\n素材文件不见了，可能套不上' : '');
            if (d.thumb) {
                const im = document.createElement('img');
                im.src = d.thumb;
                im.alt = '';
                im.loading = 'lazy';
                b.appendChild(im);
            } else {
                const ph = document.createElement('span');
                ph.className = 'der-ph';
                b.appendChild(ph);
            }
            const nm = document.createElement('span');
            nm.className = 'der-name';
            nm.textContent = d.model || d.name || d.id;
            if (d.color && String(d.color).toLowerCase() !== 'black') {
                const tone = document.createElement('em');
                tone.className = 'device-tone';
                tone.textContent = COLOR_LABEL[d.color] || d.color;
                nm.appendChild(tone);
            }
            b.appendChild(nm);
            row.appendChild(b);
        }
        box.appendChild(row);

        // 歧义提示不再单独占一行，挂到整条的 tooltip 上
        box.title = hit.ambiguous ? 'EXIF 型号能对上不止一台，点一台确认' : '';
        box.hidden = false;
    },

    // 导入 / 切图时按照片 EXIF 自动套用机型。
    // 规则（三个都成立才动手）：这张图还没有自己的模板、EXIF 唯一命中、开关开着。
    // 每张照片只自动判定一次：用户撤销掉之后，切图、刷新机型列表都不会把它偷偷套回来。
    autoApplyDeviceFromExif(opts) {
        const o = opts || {};
        if (!this._deviceAutoExif) return false;
        const im = this.image;
        if (!im || !this.images || !this.images.length) return false;
        // 机型库还没读到（冷启动时切图可能早于 listDevices）：不记账，等库到了再试
        if (!this._deviceList) return false;
        if (!o.force && this._deviceAutoSeen.has(im)) return false;
        // 这张图已经存过模板（普通预设 / 上次编辑结果）就别改：自动套用只服务「刚进来的照片」
        if (o.fresh === false) return false;
        // 拼图形状是用户一块一块摆出来的，换成机型卡会把它整个冲掉
        if (this.tplPuzzle && this.tplPuzzle()) return false;
        const hit = this._deviceExifHit();
        // 分不清是哪台（并列）就不自动套：套错机身的观感比不套更差
        this._deviceAutoSeen.add(im);
        if (!hit || hit.ambiguous) return false;
        const cur = this.template && this.template.device;
        if (cur && cur.id) return false;   // 这张图已经有明确机型（手动套的或上次存的）
        this.applyDevice(hit.id, undefined, { auto: true });
        return true;
    },

    // 开关：关掉后只在你点卡片时套用
    setDeviceAutoExif(on) {
        this._deviceAutoExif = !!on;
        try { localStorage.setItem('qfs_device_auto_exif', on ? '1' : '0'); } catch (_) { /* 隐私模式 */ }
        const cb = this.$('cbDeviceAutoExif');
        if (cb) cb.checked = !!on;
        if (!on) {
            this.setStatus('已关闭自动套用：机型只在你点选时生效');
            return;
        }
        this.setStatus('已开启：导入或切图时按照片信息自动套用机型');
        // 刚打开开关时对当前照片补一次，不然用户会以为没生效
        if (this.image) {
            this._deviceAutoSeen.delete(this.image);
            this.autoApplyDeviceFromExif({ force: true, fresh: !this.getTpl(this.image) });
        }
    },

    // 应用内确认：window.confirm 在 Electron 窗口里可能不弹、直接返回 false，
    // 那样删除就变成「点了没反应」。这里用页面内弹层，返回值可控。
    askConfirm(text, okLabel) {
        const ov = this.$('deviceConfirm');
        if (!ov) return Promise.resolve(true);
        const txt = this.$('dcText'), ok = this.$('dcOk'), cancel = this.$('dcCancel');
        if (txt) txt.textContent = text;
        if (ok) ok.textContent = okLabel || '确定';
        ov.style.display = 'flex';
        return new Promise((resolve) => {
            const done = (v) => {
                ov.style.display = 'none';
                if (ok) ok.removeEventListener('click', onOk);
                if (cancel) cancel.removeEventListener('click', onCancel);
                resolve(v);
            };
            const onOk = () => done(true);
            const onCancel = () => done(false);
            if (ok) ok.addEventListener('click', onOk);
            if (cancel) cancel.addEventListener('click', onCancel);
        });
    },

    removeDevice(id) {
        const d = this._deviceAll().find((x) => x.id === id);
        if (!d) return;
        const api = window.qingframe;
        if (!api || !api.deleteDevice) { this.setStatus('当前版本不支持删除机型'); return; }
        const label = (d.name || '').replace(/^机型卡片\s*·\s*/, '');
        // 现在是开发者模式：内置和自建都直接删文件，不再只是从列表里藏起来。
        // 打包后的只读安装目录删不动时，主进程会退回隐藏清单。
        const ask = '永久删除「' + label + '」？\n\n'
            + (d.custom ? '素材与模板会一起删掉，不能恢复。' : '会直接删除安装目录里的素材与模板，不能恢复。');
        this.askConfirm(ask, '永久删除').then((yes) => {
            if (!yes) return;
            api.deleteDevice(id).then((res) => {
                if (!res || !res.ok) { this.setStatus('删除失败：' + ((res && res.error) || '未知原因')); return; }
                // 只读环境下主进程只是「藏起来」：文件还在，卡片还得能继续用，模型标记不能动。
                if (res.mode !== 'hidden') {
                    if (this._deviceApplied === id) this._deviceApplied = '';
                    // 每张照片里存的 device.id / 素材地址都指向刚删掉的文件。不迁掉的话：
                    // 机型页签还在、重框与删除按钮消失、名字后面多挂一个「· 上下拼」——
                    // 用户既改不了也删不掉，只能靠套别的预设自救。
                    this._forgetDeviceRefs(id, '', '');
                }
                this.setStatus((res.mode === 'hidden' ? '已从列表移除（只读环境）：' : '已永久删除机型：') + label);
                return this.refreshDevices(true);
            }).catch((e) => this.setStatus('删除失败：' + (e && e.message || e)));
        });
    },

    promoteDevice(id) {
        const d = this._deviceAll().find((x) => x.id === id);
        const api = window.qingframe;
        if (!d || !api || !api.promoteDevice) return;
        const label = (d.name || '').replace(/^机型卡片\s*·\s*/, '');
        this.askConfirm('把「' + label + '」转为内置机型？\n\n会复制进安装目录，之后随软件发布；原来的自建条目会被移除。', '转为内置')
            .then((yes) => { if (yes) return api.promoteDevice(id); })
            .then(async (res) => {
                if (!res) return;
                if (!res.ok) { this.setStatus('转为内置失败：' + (res.error || '未知原因')); return; }
                if (this._deviceApplied === id) this._deviceApplied = res.id;
                await this.refreshDevices(true);
                // 转内置会把素材从 userData 复制到安装目录并换成新 id：其它照片里存的
                // 还是 uXXX.png，文件一删那些卡片就整个丢机身。这里把 id 与素材地址一起迁过去。
                const nd = this._deviceAll().find((x) => x.id === res.id);
                const imgLayer = nd && nd.template && Array.isArray(nd.template.layers)
                    ? nd.template.layers.find((l) => l && l.type === 'image') : null;
                this._forgetDeviceRefs(id, res.id, (imgLayer && imgLayer.src) || '');
                this.applyDevice(res.id, undefined, { force: true });
                this.setStatus('已转为内置：' + label);
            }).catch((e) => this.setStatus('转为内置失败：' + (e && e.message || e)));
    },

    // 只改名字：素材、屏幕洞、槽位、拼图版式一律不动。
    // 改名不该让用户对着屏幕再点三个角——那是重框要做的事。
    // 主进程会同时重算 model / brand / category（列表标题取 model，卡片标题取 templateName，
    // 两边不同步就会出现「卡片写着 R6 II、列表还叫我的机型」）。
    renameDevice(id) {
        const d = this._deviceAll().find((x) => x.id === id);
        if (!d) return;
        const api = window.qingframe;
        if (!api || !api.renameDevice) { this.setStatus('当前版本不支持重命名'); return; }
        if (typeof this.promptText !== 'function') return;
        const cur = String(d.name || '').replace(/^机型卡片\s*·\s*/, '');
        this.promptText('机型名称（列表与卡片标题一起改）', cur).then((v) => {
            const typed = String(v == null ? '' : v).trim();
            if (!typed) return;
            if (typed === cur) return;
            return api.renameDevice({ id, name: typed });
        }).then(async (res) => {
            if (!res) return;
            if (!res.ok) { this.setStatus('重命名失败：' + (res.error || '未知原因')); return; }
            await this.refreshDevices(true);
            // 正在用的这张卡：模板已原地换名。不 force 会被「同版式 = 空操作」挡掉，
            // 结果库里改了名、画布上还挂着旧标题。
            if (this._deviceApplied === id) this.applyDevice(id, undefined, { force: true });
            this.setStatus('已重命名：' + res.name);
        }).catch((e) => this.setStatus('重命名失败：' + (e && e.message || e)));
    },

    // 参数行/日期行按模板里的 bind 找；旧模板没有 bind 时回落到最后两个 text。
    // 兼容已经存进用户工程的旧机型卡：升级不能把它们的参数行改坏。
    //
    // 兜底必须「至少 3 行文本、且跳过第一行」：机型卡的文本顺序是 标题 → 参数 → 日期。
    // 只有两行时最后两行就是「标题 + 参数」，早先的写法会把标题当参数行，套用后标题直接
    // 变成一串 f/ 数字。现存的 15 个模板都是 3 行且有 bind，这条兜底只服务更老的工程。
    _exifCardLayers() {
        const layers = this.template && this.template.layers;
        if (!Array.isArray(layers)) return null;
        const texts = layers.filter((l) => l && l.type === 'text');
        let spec = texts.find((l) => l.bind === 'exif.spec') || null;
        let date = texts.find((l) => l.bind === 'exif.date') || null;
        // 左右拼把镜头单独排一行（参考版式就是这样），带上 bind 的才算，缺了就不画。
        const lens = texts.find((l) => l.bind === 'exif.lens') || null;
        // 带 row 标记的是新编译器出的模板：行是用户挑的，少一行是「不要这一行」，
        // 不能按位置回填——只挑「型号 + 镜头」时，回填会把型号当曝光行改成一串 f/ 数字。
        const tagged = texts.some((l) => l.row);
        if (!tagged && (!spec || !date) && texts.length >= 3) {
            const tail = texts.slice(1).slice(-2);
            if (!spec) spec = tail[0];
            if (!date) date = tail[1];
        }
        // 新编译模板里的品牌 / 型号抬头和老的经典标题层，给「相机参数」里的手填品牌/型号用。
        // 经典模板没有 row/bind，标题 = 去掉参数/日期/镜头后的第一层文字。
        const brand = texts.find((l) => l && l.row === 'brand') || null;
        const model = texts.find((l) => l && l.row === 'model') || null;
        const title = texts.find((l) => l && l.type === 'text' && !l.row && !l.bind
            && l !== spec && l !== date && l !== lens) || null;
        return { spec, date, lens, brand, model, title };
    },

    _exifYearMonth(v) {
        const m = String(v || '').trim().match(/^(\d{4})[:\-./](\d{1,2})/);
        return m ? m[1] + '.' + String(m[2]).padStart(2, '0') : '';
    },

    // 参数行接照片真实 EXIF：以前那行是模板里写死的 f/4.5 · 1/160 s · ISO 100，
    // 套到任何照片上都显示同一串假数据。只对机型模板生效，普通预设不碰。
    // 照片没有 EXIF（截图 / 导出图）时回落到模板自己的 placeholder（新模板建卡时写入），
    // 而不是把两行清成空白——那样卡片会缺一条腿。
    _applyExifToCard(opt) {
        const o = opt || {};
        const t = this.template;
        if (!t || (t.templateTag !== '机型' && !t.device)) return;
        const hit = this._exifCardLayers();
        if (!hit) return;
        // 与普通水印（engine-styles buildState）同一口径：手填的「相机参数」优先，
        // 未填的才回落到照片自动识别的 EXIF。以前这里只看 image.exif，
        // 手改 ISO/光圈/焦距后机型卡上的参数行纹丝不动。
        const auto = (this.image && this.image.exif) || {};
        const man = (t.manualExif && typeof t.manualExif === 'object') ? t.manualExif : {};
        const pick = (mk, ak) => {
            const mv = man[mk] == null ? '' : String(man[mk]).trim();
            if (mv) return mv;
            return auto[ak] == null ? '' : String(auto[ak]).trim();
        };
        const ex = {
            focal: pick('focal', 'focal'),
            aperture: pick('aperture', 'aperture'),
            iso: pick('iso', 'iso'),
            shutter: pick('shutter', 'shutter'),
            lens: auto.lens == null ? '' : String(auto.lens).trim(),
            dateTime: auto.dateTime
        };
        // 等效焦距换算（cbFocalEq → t.focalEq）：与普通水印同一口径，只认 0xA405；
        // 手填焦距按原图比例换算。显示焦距的版式（上下拼 / 左右拼）才会用到 ex.focal。
        if ((t.focalEq || 0) === 1 && ex.focal && window.FocalEq) {
            const f35 = Number(auto.focal35) || 0;
            if (f35 > 0) {
                const eq = window.FocalEq.equivalentFor(ex.focal, auto.focal, f35);
                const conv = window.FocalEq.format(ex.focal, eq);
                if (conv && conv !== ex.focal) ex.focal = conv;
            }
        }
        const { spec, date, lens } = hit;
        // 品牌 / 型号 / 标题：只有手填了「相机参数」里的品牌/型号才改（并记下原值）；
        // 清空后恢复原值。没手填过时完全不动，避免把左右拼自定义的型号行改回机型默认。
        const mBrand = man.brand == null ? '' : String(man.brand).trim();
        const mModel = man.model == null ? '' : String(man.model).trim();
        if (hit.brand || hit.model || hit.title) {
            const base = _exifMetaBase.get(t);
            if (mBrand || mModel) {
                if (!base) {
                    _exifMetaBase.set(t, {
                        brand: hit.brand ? { text: hit.brand.text, visible: hit.brand.visible } : null,
                        model: hit.model ? { text: hit.model.text, visible: hit.model.visible } : null,
                        title: hit.title ? { text: hit.title.text, visible: hit.title.visible } : null
                    });
                }
                const b0 = base && base.brand ? base.brand.text : '';
                const m0 = base && base.model ? base.model.text : '';
                let defBrand = String(b0 || '').trim();
                let defModel = String(m0 || '').trim();
                if (!defBrand || !defModel) {
                    const dev = this._deviceAll
                        ? this._deviceAll().find((x) => x && x.id === String((t.device && t.device.id) || '')) : null;
                    const strip = (v) => String(v || '').replace(/^机型卡片\s*·\s*/, '').replace(/\s*·\s*(上下拼|左右拼)\s*$/, '').trim();
                    const full = strip((dev && dev.name) || t.templateName || '');
                    const dm = full.match(/^(\S+)\s+(.+)$/);
                    if (!defBrand) defBrand = String((dev && dev.brand) || '').trim() || (dm ? dm[1] : '');
                    if (!defModel) {
                        defModel = String((dev && dev.model) || '').trim()
                            || (dm ? dm[2] : (defBrand && full.indexOf(defBrand) === 0 ? full.slice(defBrand.length).trim() : full));
                    }
                }
                if (hit.brand) {
                    const bt = mBrand || defBrand || String(hit.brand.text || '').trim();
                    hit.brand.text = bt;
                    hit.brand.visible = bt ? 1 : 0;
                }
                if (hit.model) {
                    const mt = mModel || defModel || String(hit.model.text || '').trim();
                    hit.model.text = mt;
                    hit.model.visible = mt ? 1 : 0;
                }
                if (hit.title) {
                    const tt = [mBrand || defBrand, mModel || defModel].filter(Boolean).join(' ');
                    hit.title.text = tt;
                    hit.title.visible = tt ? 1 : 0;
                }
            } else if (base || o.restoreMeta) {
                if (base) {
                    for (const k of ['brand', 'model', 'title']) {
                        const lay = hit[k], rec = base[k];
                        if (lay && rec) { lay.text = rec.text; lay.visible = rec.visible; }
                    }
                    _exifMetaBase.delete(t);
                } else if (o.restoreMeta) {
                    const dev = this._deviceAll
                        ? this._deviceAll().find((x) => x && x.id === String((t.device && t.device.id) || '')) : null;
                    const strip = (v) => String(v || '').replace(/^机型卡片\s*·\s*/, '').replace(/\s*·\s*(上下拼|左右拼)\s*$/, '').trim();
                    const full = strip((dev && dev.name) || t.templateName || '');
                    const dm = full.match(/^(\S+)\s+(.+)$/);
                    const defBrand = String((dev && dev.brand) || '').trim() || (dm ? dm[1] : '');
                    const defModel = String((dev && dev.model) || '').trim()
                        || (dm ? dm[2] : (defBrand && full.indexOf(defBrand) === 0 ? full.slice(defBrand.length).trim() : full));
                    if (hit.brand && defBrand) { hit.brand.text = defBrand; hit.brand.visible = 1; }
                    if (hit.model && defModel) { hit.model.text = defModel; hit.model.visible = 1; }
                    if (hit.title) {
                        const tt = [mBrand || defBrand, mModel || defModel].filter(Boolean).join(' ');
                        if (tt) { hit.title.text = tt; hit.title.visible = 1; }
                    }
                }
            }
        }
        if (spec) {
            // 镜头行是单独一层（左右拼）；这边的曝光行在带 focal 的版式里把焦距排到最前，
            // 跟参考版式「19mm f/11 2.5s ISO 100」的读法一致。
            const parts = (spec.focal ? [ex.focal] : []).concat([ex.aperture, ex.shutter, ex.iso])
                .filter(Boolean);
            const line = parts.join(' · ');
            // AiLayers 不读 visible，空字符串才是真正的「不画」；visible 留给面板/旧引擎表达状态。
            spec.text = line || String(spec.placeholder || '').trim();
            spec.visible = spec.text ? 1 : 0;
        }
        if (lens) {
            const line = ex.lens;
            lens.text = line;
            lens.visible = line ? 1 : 0;
        }
        if (date) {
            let place = String(date.place || '').trim();
            // 老模板根本没有 place 字段：从现有「2026.12 · 杭州」里把城市留下。
            // 但字段存在（哪怕值是空的）= 用户明确清过地点，不能又拿旧文案补回来。
            if (!place && !('place' in date)) {
                const old = String(date.text || '').match(/·\s*(.+)$/);
                if (old) {
                    place = old[1].trim();
                    if (place) date.place = place;
                }
            }
            // 手填的日期优先；空着才跟照片 EXIF 的年月。
            const ym = String(date.ym || '').trim() || this._exifYearMonth(ex.dateTime);
            // 手写地点时允许只印地点；模板自带的地点仍然要等日期出来（老卡片的观感不变）。
            const line = ym ? (place ? ym + ' · ' + place : ym)
                : (date.placeCustom && place ? place : '');
            date.text = line || String(date.placeholder || '').trim();
            date.visible = date.text ? 1 : 0;
        }
        if (o.save !== false && this.saveCurrentTemplate) this.saveCurrentTemplate();
        if (this.scheduleRender) this.scheduleRender(true);
        if (this._syncDeviceCaption) this._syncDeviceCaption();
    },

    /* ══ 经典版式：内容块垂直居中 ══ */

    _isDeviceFullBleed(l) {
        if (!l) return false;
        if (l.role === 'bg') return true;
        return l.x <= 0.0001 && l.y <= 0.0001 && l.w >= 0.9999 && l.h >= 0.9999;
    },

    // 与 AiLayers.textLayout 的单行预留一致：上方 ascender 0.95×字号，下方 descender 0.25×字号。
    // 机型模板的文字都是单行；折行文字会略有偏差，但这里只用于整体居中，不参与排版。
    _deviceLayerBox(l) {
        if (!l) return null;
        if (l.type === 'line') {
            const a = Number(l.y1), b = Number(l.y2);
            if (!isFinite(a) || !isFinite(b)) return null;
            return { top: Math.min(a, b), bottom: Math.max(a, b) };
        }
        if (l.type === 'text') {
            const y = Number(l.y), s = Number(l.size) || 0.014;
            if (!isFinite(y)) return null;
            return { top: y - s * 0.95, bottom: y + s * 0.25 };
        }
        const y = Number(l.y), h = Number(l.h);
        if (!isFinite(y) || !isFinite(h)) return null;
        return { top: y, bottom: y + h };
    },

    // 经典版式：把除画布底色外的所有图层作为一整块内容垂直居中。
    // 只做整体位移，不缩放、不改画布比例；位移 < 0.0005 视为已居中，
    // 内置 JSON 已预居中，这里主要接住旧模板与自建模板，重复调用不会累计漂移。
    _centerDeviceCard() {
        const layers = this.template && this.template.layers;
        if (!Array.isArray(layers)) return false;
        let top = Infinity, bottom = -Infinity;
        for (const l of layers) {
            if (this._isDeviceFullBleed(l)) continue;
            const b = this._deviceLayerBox(l);
            if (!b) continue;
            if (b.top < top) top = b.top;
            if (b.bottom > bottom) bottom = b.bottom;
        }
        if (!isFinite(top) || !isFinite(bottom)) return false;
        const d = (1 - bottom - top) / 2;
        if (!isFinite(d) || Math.abs(d) < 0.0005) return false;
        const r4 = (v) => Math.round((Number(v) + d) * 10000) / 10000;
        for (const l of layers) {
            if (this._isDeviceFullBleed(l)) continue;
            if (l.type === 'line') {
                if (typeof l.y1 === 'number') l.y1 = r4(l.y1);
                if (typeof l.y2 === 'number') l.y2 = r4(l.y2);
            } else if (typeof l.y === 'number') {
                l.y = r4(l.y);
            }
        }
        return true;
    },

    /* ══ 照片取景 ══ */

    _devicePhotoLayer() {
        const layers = this.template && (this.template.layers || this.template.aiLayers);
        if (!Array.isArray(layers) || !window.AiLayers) return null;
        const pi = window.AiLayers.findPhotoIndex(layers);
        return pi < 0 ? null : layers[pi];
    },

    // 卡片里所有「真照片」槽（跳过糊开当背景的 bg 层），按图层顺序：
    // 上下拼 = [上区屏幕, 下区照片]；左右拼 = [左栏屏幕, 右栏照片]。
    _devicePhotoLayers() {
        const layers = this.template && (this.template.layers || this.template.aiLayers);
        if (!Array.isArray(layers) || !window.AiLayers) return [];
        const idxs = window.AiLayers.findPhotoIndexes
            ? window.AiLayers.findPhotoIndexes(layers)
            : [window.AiLayers.findPhotoIndex(layers)];
        const out = [];
        for (const i of idxs) {
            if (!(i >= 0)) continue;
            const l = layers[i];
            if (!l) continue;
            if (String(l.role || '').toLowerCase() === 'bg') continue;
            out.push(l);
        }
        return out;
    },

    // 旋转某一侧的照片 90°（dir>0 顺时针，<0 逆时针）。只改那一层 photoRot，
    // 另一侧与机身、槽位都不动。角度归一化到 0/90/180/270，回到 0 时删字段。
    rotateDevicePhoto(idx, dir) {
        const list = this._devicePhotoLayers();
        const l = list[idx | 0];
        if (!l) return false;
        const step = dir < 0 ? -90 : 90;
        const cur = Math.round((Number(l.photoRot) || 0) / 90) * 90;
        const next = (((cur + step) % 360) + 360) % 360;
        if (next) l.photoRot = next; else delete l.photoRot;
        if (this.scheduleRender) this.scheduleRender(true);
        this.syncDeviceSpin();
        // 立即落盘：旧实现 400ms 防抖，转完马上切图时定时器会落到新图上，
        // 刚转的角度随旧图模板一起丢掉。
        if (this.saveCurrentTemplate) this.saveCurrentTemplate();
        return true;
    },

    // 机身旋转：机身连同屏幕里的照片一起转（照片始终卡在屏幕洞里）。
    // 机身层是唯一的 image 层；屏幕照片层是它的屏幕槽（第一张非 bg 照片）。
    // 机身绕自身中心 rotate ±90；屏幕槽绕「机身中心」做刚体旋转——位置偏移按画布
    // 宽高比换算到像素空间转，槽 w/h 交换，照片内容 rotate 同步 +step，这样照片
    // 既跟着机身换到新朝向、又始终贴在洞里，不会像「照片各自旋转」那样留在原地。
    rotateDeviceBody(dir) {
        const t = this.template;
        const layers = t && (t.layers || t.aiLayers);
        if (!Array.isArray(layers) || !window.AiLayers) return false;
        const body = layers.find((l) => l && l.type === 'image' && l.src);
        if (!body) return false;
        const screen = this._devicePhotoLayers()[0] || null;
        const step = dir < 0 ? -90 : 90;
        const norm = (d) => ((Math.round(Number(d) || 0) % 360) + 360) % 360;

        // 机身绕自身中心转
        const bodyRot = norm(norm(body.rotate) + step);
        if (bodyRot) body.rotate = bodyRot; else delete body.rotate;

        if (screen) {
            const ratio = (window.AiLayers.parseCanvasRatio && window.AiLayers.parseCanvasRatio(t.canvasRatio)) || 1;
            const bcx = (Number(body.x) || 0) + (Number(body.w) || 0) / 2;
            const bcy = (Number(body.y) || 0) + (Number(body.h) || 0) / 2;
            // 机身转 90 后视觉框 w/h 互换，中心不变；用旋转后的机身中心做旋转支点。
            const scx = (Number(screen.x) || 0) + (Number(screen.w) || 0) / 2;
            const scy = (Number(screen.y) || 0) + (Number(screen.h) || 0) / 2;
            const dx = (scx - bcx) * ratio, dy = scy - bcy;
            const rad = step * Math.PI / 180;
            const cos = Math.cos(rad), sin = Math.sin(rad);
            const ncx = bcx + (dx * cos - dy * sin) / ratio;
            const ncy = bcy + (dx * sin + dy * cos);
            // 槽 w/h 交换（转 90 的刚体结果），新中心反推左上角。
            // 注意槽位是归一化坐标：x 按画布宽、y 按画布高换算，两者单位像素长度不同
            // （2:3 画布上 1 单位 x=1200px、1 单位 y=1800px）。必须在像素空间交换再换回，
            // 直接交换 w/h 会把屏幕洞压成极窄竖条，smart 判定成 contain → 照片缩成横条+上下黑。
            const nw = (Number(screen.h) || 0) / ratio;
            const nh = (Number(screen.w) || 0) * ratio;
            screen.x = +(ncx - nw / 2).toFixed(5);
            screen.y = +(ncy - nh / 2).toFixed(5);
            screen.w = +nw.toFixed(5); screen.h = +nh.toFixed(5);
            // 照片内容跟着机身转：rawProt 是用户单独转过的角，这里在其上叠加 step。
            const photoRot = norm(norm(screen.photoRot) + step);
            if (photoRot) screen.photoRot = photoRot; else delete screen.photoRot;
        }

        if (this.scheduleRender) this.scheduleRender(true);
        this.syncDeviceSpin();
        // 立即落盘，理由同 rotateDevicePhoto：防抖保存会错过快速切图。
        if (this.saveCurrentTemplate) this.saveCurrentTemplate();
        return true;
    },

    // 旋转控件只在这张卡真有两张照片（上下拼 / 左右拼）时露面，标签跟着版式走
    syncDeviceSpin() {
        // 机身旋转：机型卡片里有机身层就露面（经典 / 上下拼 / 左右拼都能转）
        const bodyBox = this.$('deviceBodySpin');
        const layers = this.template && (this.template.layers || this.template.aiLayers);
        const body = Array.isArray(layers) ? layers.find((l) => l && l.type === 'image' && l.src) : null;
        if (bodyBox) {
            bodyBox.hidden = !this._isDeviceTemplate() || !body;
            const bodyRot = body ? Math.round((((Number(body.rotate) || 0) % 360) + 360) % 360) : 0;
            const val = this.$('dsBodyVal');
            if (val) val.textContent = bodyRot + '°';
            const row = bodyBox.querySelector('[data-body-spin]');
            if (row) row.classList.toggle('on', bodyRot !== 0);
        }
        const box = this.$('deviceSpin');
        if (!box) return;
        const list = this._devicePhotoLayers();
        const layout = this._deviceLayout
            || (this.template && this.template.device && this.template.device.variant) || 'classic';
        const two = this._isDeviceTemplate() && (layout === 'stack' || layout === 'side') && list.length >= 2;
        box.hidden = !two;
        if (!two) return;
        const names = layout === 'side' ? ['左栏屏幕', '右栏照片'] : ['上区屏幕', '下区照片'];
        for (let i = 0; i < 2; i++) {
            const lbl = this.$('dsLbl' + i);
            if (lbl) lbl.textContent = names[i];
            const val = this.$('dsVal' + i);
            const rot = list[i] ? Math.round((((Number(list[i].photoRot) || 0) % 360) + 360) % 360) : 0;
            if (val) val.textContent = rot + '°';
            const row = box.querySelector('[data-spin="' + i + '"]');
            if (row) row.classList.toggle('on', rot !== 0);
        }
    },

    // 取景滑块的轴向：左右拼把机身（连同屏幕槽）逆时针放倒 90° 之后，
    // 「水平/垂直」要按用户**在画面上看到的方向**算——槽位坐标里的 x/y 已经转了 90°，
    // 直接套会让「水平」滑出上下移动。返回 [字段名, 正负号]。
    _deviceFocusAxis(key) {
        const l = this._devicePhotoLayer();
        const rot = ((Math.round(Number(l && l.rotate) || 0) % 360) + 360) % 360;
        // 右转 90°：画面 x 来自槽位的 -y、画面 y 来自槽位的 +x
        if (rot === 90) return key === 'x' ? ['offsetY', -1] : (key === 'y' ? ['offsetX', 1] : null);
        // 左转 90°（左右拼用的这档）：画面 x 来自槽位的 +y、画面 y 来自槽位的 -x
        if (rot === 270) return key === 'x' ? ['offsetY', 1] : (key === 'y' ? ['offsetX', -1] : null);
        return key === 'x' ? ['offsetX', 1] : (key === 'y' ? ['offsetY', 1] : null);
    },

    syncDeviceFocus() {
        const box = this.$('deviceFocus');
        if (!box) return;
        const l = this._devicePhotoLayer();
        box.hidden = !l || !this._isDeviceTemplate();
        this.syncDeviceSpin();
        if (!l) return;
        const slot = window.AiLayers.photoSlot(l);
        const set = (id, v) => { const el = this.$(id); if (el) el.value = String(Math.round(v)); };
        const ax = this._deviceFocusAxis('x') || ['offsetX', 1];
        const ay = this._deviceFocusAxis('y') || ['offsetY', 1];
        set('dfX', (slot[ax[0]] || 0) * ax[1] * 100);
        set('dfY', (slot[ay[0]] || 0) * ay[1] * 100);
        set('dfZoom', (slot.zoom || 1) * 100);
    },

    // 老工程的背景底纸写死 contain/整张或放大，统一改为 cover 铺满槽位：
    // 上下拼的上半背景与下半前景要几何一致、同一基准，否则同一张照片一个裁一个完整；
    // 左右拼的柔焦纸只画一层（用 auto 会先垫一层 cover 底再叠一张居中整图，左栏会看出两层照片）。
    // 幂等：这些值没有用户调整入口，撤销/切图后再跑一次也不会反复变化。
    _normalizeDeviceBgFit() {
        const t = this.template || {};
        const layers = t.layers || t.aiLayers || [];
        let changed = false;
        for (const l of layers) {
            if (!l || l.type !== 'photo') continue;
            const isBg = String(l.role || '').toLowerCase() === 'bg';
            const fullW = Math.abs((Number(l.w) || 0) - 1) < 1e-6;
            // 上下拼背景是整宽、下半前景是整宽半高贴分割线；左右拼背景只占半栏
            const isStackBg = isBg && l.x === 0 && fullW;
            const isStackLow = !isBg && l.x === 0 && fullW
                && l.y >= 0.45 && l.y <= 0.55 && l.h >= 0.4 && l.h <= 0.6;
            if (isStackBg || isStackLow) {
                // 上下拼两处都铺满，不留纸边；几何保持同槽位（只差 y）
                if (l.fit !== 'cover') { l.fit = 'cover'; changed = true; }
                if (l.fitBasis) { delete l.fitBasis; changed = true; }
            } else if (isBg) {
                if (l.fit !== 'cover') { l.fit = 'cover'; changed = true; }
            }
            if (isBg && Number(l.zoom) !== 1) { l.zoom = 1; changed = true; }
            if (isStackBg && Math.abs((Number(l.h) || 0) - 1) < 1e-6) {
                // 旧背景铺满整张画布 → 收成上半横条，与下半前景几何相同
                l.h = 0.5; changed = true;
            }
        }
        return changed;
    },

    // 背景虚化层：上下拼 / 左右拼的第一张 photo（role:'bg'）；经典版没有这一层，由开关 + 引擎现画
    _deviceBgPhotoLayer() {
        const t = this.template || {};
        const layers = t.layers || t.aiLayers || [];
        for (const l of layers) {
            if (l && l.type === 'photo' && String(l.role || '').toLowerCase() === 'bg') return l;
        }
        return null;
    },

    // 当前是不是经典版式机型卡（device.id 存在且 variant 不是拼图两种）
    _isClassicDeviceCard() {
        const t = this.template || {};
        if (!(t.device && t.device.id)) return false;
        const v = String(t.device.variant || '');
        return v !== 'stack' && v !== 'side';
    },

    // 画布底纸是否正在接管（底色已选，或纸面是纸纹/底图；旧版 blur 模式不算）
    _deviceCanvasPaperActive() {
        const t = this.template || {};
        const c = typeof t.canvasColor === 'string' ? t.canvasColor.trim() : '';
        const m = t.canvasBg && t.canvasBg.mode;
        return !!c || m === 'texture' || m === 'image';
    },

    // 经典版开背景模糊时把画布底纸归零（底纸会盖住虚化底，两者只能二选一显示）
    _resetDeviceCanvasPaper() {
        const t = this.template;
        if (!t) return;
        t.canvasBg = { mode: 'solid', opacity: 100, scale: 100 };
        t.canvasColor = '';
        if (this._canvasColor !== undefined) this._canvasColor = '';
        if (this._syncCanvasBgControls) this._syncCanvasBgControls();
    },

    // 背景模糊开关状态：经典版默认关闭；拼图版自带虚化底，老工程没写字段时按开启处理
    _deviceBgOn() {
        const t = this.template || {};
        if (!this._isClassicDeviceCard()) return t.deviceBgOn !== false;
        return t.deviceBgOn === true;
    },

    /* ══ 右栏「机型」面板：新分组的显隐与卡片背景二选一 ══ */

    // 卡片背景当前模式：'blur' 照片虚化 / 'paper' 底纸。
    // 显式记在模板根上（换版式/切图回来不会跳），但底纸真的生效时以底纸为准，
    // 免得旧工程写着 blur、画面却是米色纸，分段控件在骗人。
    _deviceBgMode() {
        const t = this.template || {};
        const explicit = String(t.deviceBgMode || '');
        if (explicit === 'blur' && this._deviceCanvasPaperActive()) return 'paper';
        if (explicit === 'paper' || explicit === 'blur') return explicit;
        return this._deviceCanvasPaperActive() ? 'paper' : 'blur';
    },

    // 五个新分组的显隐收口：头卡常驻，文案只在拼图版式，取景由 syncDeviceFocus 管，
    // 卡片背景与底部维护随机型卡出现。不放在各自组件里，避免撤销/切图时各刷一半。
    syncDeviceSections() {
        const on = !!(this._isDeviceTemplate && this._isDeviceTemplate());
        const layout = this._deviceLayout || '';
        const rowsOn = on && (layout === 'stack' || layout === 'side');
        const rows = this.$('grpDeviceRows');
        if (rows) rows.hidden = !rowsOn;
        const all = this.$('btnDeviceRowsAll');
        if (all) all.hidden = !rowsOn;
        const bg = this.$('grpDeviceBg');
        if (bg) bg.hidden = !on;
        const foot = this.$('devFoot');
        if (foot) foot.hidden = !on;
        this.syncDeviceBgSeg();
        // 通用「空组收起」(app.js syncEmptyGroups) 是 inline display:none 记账的，
        // 只改 hidden 属性不会让它自动恢复。这里按新状态重新验收一次：
        // 套上机型后头卡/文案/卡片背景有了内容，该露就露；离开机型仍是空组就继续收着。
        if (this.syncEmptyGroups) this.syncEmptyGroups();
    },

    // 二选一分段 + 两栏内容。选「底纸」才展开底色 / 色板 / 纸面，
    // 低频控件不再一进面板就占满屏。
    syncDeviceBgSeg() {
        const on = !!(this._isDeviceTemplate && this._isDeviceTemplate());
        const mode = on ? this._deviceBgMode() : 'blur';
        const seg = this.$('deviceBgModeSeg');
        if (seg) {
            seg.hidden = !on;
            for (const pair of [['dbgBlur', 'blur'], ['dbgPaper', 'paper']]) {
                const b = this.$(pair[0]);
                if (!b) continue;
                const hit = mode === pair[1];
                b.classList.toggle('on', hit);
                b.setAttribute('aria-pressed', hit ? 'true' : 'false');
            }
        }
        const blurPane = this.$('deviceBgBlurPane');
        if (blurPane) blurPane.hidden = !(on && mode === 'blur');
        const paperPane = this.$('grpCanvasBg');
        if (paperPane) paperPane.hidden = !(on && mode === 'paper');
        const reset = this.$('btnCanvasBgReset');
        if (reset) reset.hidden = !(on && mode === 'paper' && this._deviceCanvasPaperActive());
    },

    setDeviceBgMode(mode) {
        const t = this.template;
        if (!t || !this._isDeviceTemplate()) return;
        const want = mode === 'paper' ? 'paper' : 'blur';
        t.deviceBgMode = want;
        if (want === 'paper') {
            // 底纸接管时虚化底必须让位，否则两层叠着谁也看不清
            t.deviceBgOn = false;
        } else {
            const S = window.QfsDeviceSchema;
            if (S && typeof S.migrateDeviceBgBlur === 'function') S.migrateDeviceBgBlur(t);
            if (this._deviceCanvasPaperActive()) this._resetDeviceCanvasPaper();
            t.deviceBgOn = true;
        }
        this.syncDeviceBgBlur();
        this.syncDeviceBgSeg();
        if (this.scheduleRender) this.scheduleRender(true);
        if (this.saveCurrentTemplate) this.saveCurrentTemplate();
        if (this.setStatus) this.setStatus(want === 'paper' ? '卡片背景：底纸' : '卡片背景：照片虚化');
    },

    // 回到机型自带米色纸：清掉纸纹 / 底图 / 自定义底色，留在底纸模式
    resetDevicePaper() {
        const t = this.template;
        if (!t || !this._isDeviceTemplate()) return;
        this._resetDeviceCanvasBase();
        t.deviceBgMode = 'paper';
        t.deviceBgOn = false;
        this.syncDeviceBgBlur();
        this.syncDeviceBgSeg();
        if (this.scheduleRender) this.scheduleRender(true);
        if (this.saveCurrentTemplate) this.saveCurrentTemplate();
        if (this.setStatus) this.setStatus('卡片背景已恢复机型默认米色纸');
    },

    // 文案「全开」：五行一次打开，重编译当前版式（顺序由编译器定）
    setDeviceRowsAll() {
        const L = window.QfsDeviceLayouts;
        if (!this._deviceApplied || !L || !Array.isArray(L.ROW_KEYS)) return;
        if (this._deviceLayout !== 'stack' && this._deviceLayout !== 'side') return;
        this._deviceRows = L.ROW_KEYS.slice();
        this._deviceRowsChosen = true;
        this.applyDevice(this._deviceApplied, this._deviceLayout, { force: true });
    },

    syncDeviceBgBlur() {
        const row = this.$('rowDeviceBgBlur');
        if (!row) return;
        const onDev = !!(this._isDeviceTemplate && this._isDeviceTemplate());
        const paperOn = onDev && this._deviceCanvasPaperActive();
        const active = onDev && this._deviceBgOn() && !paperOn;
        // 三种版式都常驻：开关始终露出；有画布底纸时背景模糊失效（显示已关闭，点击开启会清掉底纸）
        row.hidden = !onDev;
        const tgl = this.$('btnDeviceBgBlurToggle');
        if (tgl) {
            tgl.hidden = !onDev;
            // 开关只有 32px 宽：文字只能写进给读屏用的隐藏 span，不能直接覆盖按钮 textContent
            const text = active ? '已开启' : '已关闭';
            const lbl = tgl.querySelector ? tgl.querySelector('.dev-switch-label') : null;
            if (lbl) lbl.textContent = text;
            else tgl.textContent = text;   // 纯函数回归环境的 stub 没有 span，退回纯文本
            if (tgl.setAttribute) tgl.setAttribute('aria-label', text);
            if (tgl.setAttribute) tgl.setAttribute('aria-pressed', active ? 'true' : 'false');
            if (tgl.classList) tgl.classList.toggle('is-on', active);
            if (tgl.title !== undefined) {
                tgl.title = paperOn
                    ? '当前有画布底纸，背景模糊已停用；点击开启会自动清除底纸'
                    : '开启 / 关闭背景模糊';
            }
        }
        if (!onDev) {
            if (this.syncDeviceBgBright) this.syncDeviceBgBright();
            return;
        }
        const S = window.QfsDeviceSchema;
        const v = S && typeof S.deviceBgBlurOf === 'function'
            ? S.deviceBgBlurOf(this.template) : 100;
        const el = this.$('dfBgBlur');
        if (el) el.value = String(v);
        const text = Math.round(v) + '%';
        if (this.updateLabel) this.updateLabel('lblDeviceBgBlur', text);
        else {
            const label = this.$('lblDeviceBgBlur');
            if (label) label.textContent = text;
        }
        if (this.syncDeviceBgBright) this.syncDeviceBgBright();
    },

    syncDeviceBgBright() {
        const row = this.$('rowDeviceBgBright');
        if (!row) return;
        const onDev = !!(this._isDeviceTemplate && this._isDeviceTemplate());
        row.hidden = !onDev;
        if (!onDev) return;
        const S = window.QfsDeviceSchema;
        const v = S && typeof S.deviceBgBrightOf === 'function'
            ? S.deviceBgBrightOf(this.template) : 100;
        const el = this.$('dfBgBright');
        if (el) el.value = String(v);
        const text = Math.round(v) + '%';
        if (this.updateLabel) this.updateLabel('lblDeviceBgBright', text);
        else {
            const label = this.$('lblDeviceBgBright');
            if (label) label.textContent = text;
        }
    },

    // 背景模糊开关：三个版式通用。开启时清掉画布底纸（有背景模糊时纸面失效）；
    // 关闭时露出纸面。设了画布底纸时开关显示已关闭，点击开启会先清底纸。
    setDeviceBgOn(on) {
        const t = this.template;
        if (!t || !(this._isDeviceTemplate && this._isDeviceTemplate())) return;
        const want = !!on;
        if (want) {
            const S = window.QfsDeviceSchema;
            if (S && typeof S.migrateDeviceBgBlur === 'function') S.migrateDeviceBgBlur(t);
            if (this._deviceCanvasPaperActive()) this._resetDeviceCanvasPaper();
        }
        t.deviceBgOn = want;
        // 开关与「卡片背景」分段是同一件事的两个入口，别让一个亮着另一个还停在旧模式
        t.deviceBgMode = want ? 'blur' : 'paper';
        this.syncDeviceBgBlur();
        this.syncDeviceBgSeg();
        if (this.scheduleRender) this.scheduleRender(true);
        if (this.saveCurrentTemplate) this.saveCurrentTemplate();
        if (this.setStatus) this.setStatus(want ? '已开启背景模糊' : '已关闭背景模糊');
    },

    // 写入模板根字段（不动图层里的 blur：那样撤销栈和编译器会各存一份真值）。
    // 100 是缺省值（预设原样），用户没拖过时字段不存在，旧工程渲染完全不变。
    setDeviceBgBlur(v) {
        const t = this.template;
        if (!t || !(this._isDeviceTemplate && this._isDeviceTemplate())) return;
        const classic = this._isClassicDeviceCard();
        if (!classic && !this._deviceBgPhotoLayer()) return;
        let n = Number(v);
        if (!isFinite(n)) return;
        n = Math.max(0, Math.min(100, Math.round(n / 5) * 5));
        const S = window.QfsDeviceSchema;
        // 拖滑块 = 想开背景模糊：顺手把挡在前面的画布底纸让开（三个版式一致）
        if (S && typeof S.migrateDeviceBgBlur === 'function') S.migrateDeviceBgBlur(t);
        if (this._deviceCanvasPaperActive()) this._resetDeviceCanvasPaper();
        t.deviceBgOn = true;
        t.deviceBgMode = 'blur';
        if (this.syncDeviceBgSeg) this.syncDeviceBgSeg();
        // 经 schema 写入：会先给旧刻度模板补上迁移标记，避免新值被当成旧值再换算一次
        if (S && typeof S.setDeviceBgBlur === 'function') S.setDeviceBgBlur(this.template, n);
        else {
            this.template.deviceBgBlur = n;
            this.template.deviceBgBlurV = 2;
        }
        if (this.syncDeviceBgBlur) this.syncDeviceBgBlur();
        const text = n + '%';
        if (this.updateLabel) this.updateLabel('lblDeviceBgBlur', text);
        else {
            const label = this.$('lblDeviceBgBlur');
            if (label) label.textContent = text;
        }
        if (this.scheduleRender) this.scheduleRender(true);
        clearTimeout(this._dfBgBlurSaveTimer);
        this._dfBgBlurSaveTimer = setTimeout(() => {
            if (this.saveCurrentTemplate) this.saveCurrentTemplate();
        }, 400);
    },

    // 虚化背景亮度：0-200%，默认 100% 原样；拖滑块同样视为想开背景模糊，先清掉挡路的画布底纸。
    setDeviceBgBright(v) {
        const t = this.template;
        if (!t || !(this._isDeviceTemplate && this._isDeviceTemplate())) return;
        const classic = this._isClassicDeviceCard();
        if (!classic && !this._deviceBgPhotoLayer()) return;
        let n = Number(v);
        if (!isFinite(n)) return;
        n = Math.max(0, Math.min(200, Math.round(n / 5) * 5));
        if (this._deviceCanvasPaperActive()) this._resetDeviceCanvasPaper();
        t.deviceBgOn = true;
        t.deviceBgMode = 'blur';
        if (this.syncDeviceBgSeg) this.syncDeviceBgSeg();
        const S = window.QfsDeviceSchema;
        if (S && typeof S.setDeviceBgBright === 'function') S.setDeviceBgBright(this.template, n);
        else this.template.deviceBgBright = n;
        if (this.syncDeviceBgBright) this.syncDeviceBgBright();
        else {
            const label = this.$('lblDeviceBgBright');
            if (label) label.textContent = n + '%';
        }
        if (this.scheduleRender) this.scheduleRender(true);
        clearTimeout(this._dfBgBrightSaveTimer);
        this._dfBgBrightSaveTimer = setTimeout(() => {
            if (this.saveCurrentTemplate) this.saveCurrentTemplate();
        }, 400);
    },

    setDeviceFocus(key, v) {
        const l = this._devicePhotoLayer();
        if (!l) return;
        if (key === 'zoom') l.zoom = Math.max(0.6, Math.min(2, v / 100));
        else {
            const ax = this._deviceFocusAxis(key);
            if (ax) l[ax[0]] = Math.max(-1, Math.min(1, (v / 100) * ax[1]));
        }
        if (this.scheduleRender) this.scheduleRender(true);
        // 拖动时不写盘，停手 400ms 后再存，免得每帧都存一次模板
        clearTimeout(this._dfSaveTimer);
        this._dfSaveTimer = setTimeout(() => {
            if (this.saveCurrentTemplate) this.saveCurrentTemplate();
        }, 400);
    },

    /* ══ 日期 / 地点：date 层上的两个字段，都能手改 ══ */

    // 输入框每敲一个字都走这里。先把文字重排上画布，落盘等停手（同取景滑块）。
    _queueDeviceCaption(key, v) {
        clearTimeout(this._dcSaveTimer);
        this._dcSaveTimer = setTimeout(() => this.setDeviceCaption(key, v), 120);
    },

    // date.ym  = 手填的日期（空 = 跟随照片 EXIF）
    // date.place = 「·」后面的地点（老模板没这个字段时从旧文案里认一次）
    setDeviceCaption(key, v) {
        if (!this._isDeviceTemplate()) return false;
        const hit = this._exifCardLayers ? this._exifCardLayers() : null;
        const date = hit && hit.date;
        if (!date) return false;
        const val = String(v == null ? '' : v).replace(/[\r\n\t]+/g, ' ').trim();
        if (key === 'date') {
            if (val) date.ym = val; else delete date.ym;
        } else if (key === 'place') {
            date.place = val;
            // 记住「这个地点是人写的」：日期缺 EXIF 时也能单独印地点；
            // 老模板自带的地点没有这个标记，仍按老规则（没日期就整行隐藏）。
            date.placeCustom = 1;
        } else {
            return false;
        }
        this._applyExifToCard({ save: false });
        this._syncDeviceCaption();
        // 这台机器最近一次手填的值：换到暂时没有日期行的版式时靠它兜住
        this._deviceCaptionStash = {
            id: this._deviceApplied || '', ym: date.ym, place: date.place, placeCustom: date.placeCustom
        };
        clearTimeout(this._dcSaveTimer);
        this._dcSaveTimer = setTimeout(() => {
            if (this.saveCurrentTemplate) this.saveCurrentTemplate();
        }, 400);
        return true;
    },

    // 右栏两行输入的回显。日期框只显示「手填值」：空着就是跟随照片，
    // 占位里直接写出此刻会印的年份，用户不用先清空再猜。
    _syncDeviceCaption() {
        const box = this.$('deviceCaption');
        if (!box) return;
        const hit = this._isDeviceTemplate() && this._exifCardLayers ? this._exifCardLayers() : null;
        const date = hit && hit.date;
        box.hidden = !date;
        if (!date) return;
        const active = (typeof document !== 'undefined' && document.activeElement) || null;
        const ym = String(date.ym || '');
        const exifYm = this._exifYearMonth((this.image && this.image.exif || {}).dateTime);
        const dEl = this.$('dcDate');
        if (dEl) {
            if (active !== dEl) dEl.value = ym;
            dEl.placeholder = exifYm ? '跟随照片 · ' + exifYm : '跟随照片（无 EXIF，可手填）';
        }
        const pEl = this.$('dcPlace');
        if (pEl && active !== pEl) pEl.value = String(date.place || '');
        const auto = this.$('dcDateAuto');
        if (auto) auto.hidden = !ym.trim();
    },

    // 记下 date 层上手填的字段（换版式前调用）。没有日期行就返回 null。
    _deviceCaptionOf(tpl) {
        const layers = tpl && (Array.isArray(tpl.layers) ? tpl.layers
            : (Array.isArray(tpl.aiLayers) ? tpl.aiLayers : null));
        if (!layers) return null;
        const d = layers.find((l) => l && l.type === 'text' && l.bind === 'exif.date');
        if (!d) return null;
        return { ym: d.ym, place: d.place, placeCustom: d.placeCustom };
    },

    // 把记下的手填字段搬到**当前模板**（不是机型库里的模板）的 date 层上。
    _applyDeviceCaption(c) {
        const t = this.template;
        const layers = t && (Array.isArray(t.layers) ? t.layers : t.aiLayers);
        if (!c || !Array.isArray(layers)) return false;
        const d = layers.find((l) => l && l.type === 'text' && l.bind === 'exif.date');
        if (!d) return false;
        for (const k of ['ym', 'place', 'placeCustom']) {
            if (c[k] != null) d[k] = c[k];
        }
        return true;
    },

    /* ══ 添加：选图 → 点三个角 ══ */

    _syncReframeBtn() {
        const on = !!this._deviceApplied;
        const btn = this.$('btnReframeDevice');
        if (btn) btn.hidden = !on;
        const del = this.$('btnDeviceDelete');
        if (del) del.hidden = !on;
    },

    openDeviceAdd(id) {
        const ov = this.$('deviceAdd');
        if (!ov) return;
        const d = id ? this._deviceAll().find((x) => x.id === id) : null;
        this._da = { img: null, pts: [], view: { s: 1 }, drag: -1, result: null, edit: d || null,
                     matted: false, origin: '' };
        const name = this.$('daName');
        if (name) name.value = d ? String(d.name || '').replace(/^机型卡片\s*·\s*/, '') : '';
        const st = this.$('daStat');
        if (st) st.textContent = d ? '正在载入原件…' : '还没有选图';
        const title = this.$('daTitle');
        if (title) title.textContent = d ? '重框屏幕' : '添加机型';
        const tip = this.$('daTip');
        if (tip) {
            // 有没有原件要等图载入才知道，这里先给通用说明，载入后 _deviceLoadExisting 再改
            tip.textContent = d
                ? '正在载入这台机器的原件…'
                : '白底图最好。屏幕区域会被挖空，照片从后面透出来。';
        }
        const save = this.$('daSave');
        if (save) save.disabled = true;
        ov.style.display = 'flex';
        this._paintDeviceCanvas();
        if (d) this._deviceLoadExisting(d);
    },

    closeDeviceAdd() {
        const ov = this.$('deviceAdd');
        if (ov) ov.style.display = 'none';
    },

    // 重框屏幕：载入这台机器的「原件」（抠好底、屏幕还没挖洞的那张），
    // 并把模板里的 photo 槽反推成三个角预填上。
    // 反推公式与 build 里的正向换算是一对，改一处必须同步另一处。
    //
    // 为什么不用素材：素材里的屏幕是透明洞，重框时用户看不见要框的东西，
    // 而且洞里的像素已经丢了，旁边只能靠补——补出来就是用户说的「不像原图」。
    // 原件与素材同尺寸同裁切，只差一个洞，所以坐标可以 1:1 复用。
    _deviceLoadExisting(d) {
        const src = d && d.source ? String(d.source) : '';
        const img = new Image();
        img.onload = () => {
            this._da.img = img;
            // 原件和素材都已经抠好底。再跑一次抠底会从四边洪水填充，
            // 而素材是裁到机身外接框的，边缘像素就是机身本身——补一刀就啃掉一圈。
            this._da.matted = true;
            this._da.origin = src ? 'src' : 'asset';
            const layers = (d.template.layers || []);
            const pi = window.AiLayers ? window.AiLayers.findPhotoIndex(layers) : -1;
            const slot = pi >= 0 ? window.AiLayers.photoSlot(layers[pi]) : null;
            const bw = img.naturalWidth, bh = img.naturalHeight;
            const f = this._deviceFrame(layers, bw, bh);
            const pts = [];
            if (slot) {
                const sx = ((slot.x - f.x) / f.w) * bw;
                const sy = ((slot.y - f.y) / f.h) * bh;
                const sw = (slot.w / f.w) * bw;
                const sh = (slot.h / f.h) * bh;
                if (isFinite(sx) && isFinite(sy) && sw > 0 && sh > 0) {
                    pts.push({ x: sx, y: sy }, { x: sx + sw, y: sy }, { x: sx, y: sy + sh });
                }
            }
            this._da.pts = pts;
            // 记下「已保存的那个框」：拖点之后会同时画出它，
            // 用户能一眼看出自己把框拖小了多少（拖小了屏幕边上就会露出机身/屏幕边）。
            this._da.oldPts = pts.map((p) => ({ x: p.x, y: p.y }));
            // 旧槽位那块是不是空的：决定「要不要补洞」，也决定提示要不要承认看不到原图
            this._da.hollow = pts.length === 3 ? this._deviceMarkHollow(img, {
                x: Math.min(pts[0].x, pts[1].x), y: Math.min(pts[0].y, pts[2].y),
                w: Math.abs(pts[1].x - pts[0].x), h: Math.abs(pts[2].y - pts[0].y)
            }) : false;
            const tip = this.$('daTip');
            if (tip) {
                tip.textContent = (src && !this._da.hollow)
                    ? '显示的是这台机器的原件：屏幕完好，旁边是原图的真实像素。绿框就是现在的屏幕位置，拖三个角微调即可。'
                    : this._da.hollow
                        ? '这台机器没有存过原件，画布上是挖空后的素材，屏幕看不见。想按原图重来，点「选择机身图」重新选一张原图。'
                        : '画布上是这台机器的原图，绿色框内会放照片。按需要拖三个角微调即可。';
            }
            this._fitDeviceCanvas();
            this._paintDeviceCanvas();
        };
        img.onerror = () => {
            // 原件丢了（换机器、清理过目录）就退回素材：洞还在，至少还能重挖，只是看不见屏幕
            if (src) { this._deviceLoadExisting(Object.assign({}, d, { source: '' })); return; }
            const st = this.$('daStat');
            if (st) st.textContent = '素材加载失败，请重新选图';
        };
        // 只能用原素材：列表缩略图只有 200px，画到画布上就是一团糊，用户没法按它对屏幕角。
        img.src = src || (d && (d.asset || d.thumb)) || '';
    },

    // 机身层的版式框（归一化，2:3 画布）。
    //
    // 必须从模板自己的 image 层读：卡片版式不是只有一种——早期统一按「w .8 / 竖直居中 .4」
    // 建卡，后来的机型（D5200 / D7000 / Z50II）机身更高，image 层落在 y .335~.35。
    // 早先这里写死 .40 - h/2，重框时预填框会比真实屏幕高出一大截（Z50II 差 259px，
    // 37% 的机身高度），用户只能盲拖——拖歪了就是一条灰边。
    _deviceFrame(layers, bw, bh) {
        const arr = Array.isArray(layers) ? layers : [];
        const own = arr.find((l) => l && l.type === 'image');
        if (own && Number(own.w) > 0 && Number(own.h) > 0) {
            return { x: Number(own.x) || 0, y: Number(own.y) || 0, w: Number(own.w), h: Number(own.h) };
        }
        const w = .80;
        const h = w * (bh / bw) / 1.5;
        return { x: .10, y: .40 - h / 2, w, h };
    },

    // 文件名去掉扩展名和配色后缀，作为「同型号」复用的键。
    // 例：SONY-A7M4-black.png / SONY-A7M4-白色.png → 都是 sony-a7m4。
    _deviceFileModelKey(name) {
        return String(name || '').replace(/\.[^.]+$/, '').toLowerCase()
            .replace(/[-_\s]*(black|white|silver|grey|gray|titanium|绿|红|蓝|黑|白|银|灰|钛)\d*$/i, '')
            .replace(/[-_\s]+$/, '');
    },

    // D：选图后预填候选框。优先复用同型号上一次微调好的框，否则用统计默认框。
    // 换算公式是 _deviceBuild 正向换算的逆运算，保证预填点与手工点在同一坐标系。
    _deviceLoadImage(url, fileName) {
        const img = new Image();
        img.onload = () => {
            this._da.img = img;
            const bw = img.naturalWidth, bh = img.naturalHeight;
            const f = this._deviceFrame(null, bw, bh);
            const key = this._deviceFileModelKey(fileName || '');
            const cached = key && this._screenFrameCache && this._screenFrameCache[key];
            const slot = cached || PRESET_SCREEN_SLOT;
            const sx = ((slot.x - f.x) / f.w) * bw;
            const sy = ((slot.y - f.y) / f.h) * bh;
            const sw = (slot.w / f.w) * bw;
            const sh = (slot.h / f.h) * bh;
            this._da.pts = (isFinite(sx) && isFinite(sy) && sw > 0 && sh > 0)
                ? [{ x: sx, y: sy }, { x: sx + sw, y: sy }, { x: sx, y: sy + sh }]
                : [];
            this._da.fileModelKey = key;
            this._da.result = null;
            // 用户新选的是一张白底原片，得从头抠底
            this._da.matted = false;
            this._da.origin = 'new';
            this._da.hollow = false;
            this._fitDeviceCanvas();
            this._paintDeviceCanvas();
        };
        img.src = url;
    },

    _fitDeviceCanvas() {
        const cv = this.$('daCanvas');
        if (!cv || !this._da.img) return;
        const box = cv.parentElement.getBoundingClientRect();
        const maxW = Math.max(320, box.width - 24);
        const maxH = Math.max(240, box.height - 24);
        const iw = this._da.img.naturalWidth, ih = this._da.img.naturalHeight;
        const s = Math.min(maxW / iw, maxH / ih, 1.6);
        cv.width = Math.round(iw * s);
        cv.height = Math.round(ih * s);
        cv.style.width = cv.width + 'px';
        cv.style.height = cv.height + 'px';
        this._da.view = { s };
    },

    _deviceBox() {
        const pts = this._da.pts;
        if (!pts.length) return null;
        const xs = pts.map((p) => p.x), ys = pts.map((p) => p.y);
        const x = Math.min.apply(null, xs), y = Math.min.apply(null, ys);
        return { x, y, w: Math.max.apply(null, xs) - x, h: Math.max.apply(null, ys) - y };
    },

    _paintDeviceCanvas() {
        const cv = this.$('daCanvas');
        if (!cv) return;
        const ctx = cv.getContext('2d');
        const s = this._da.view.s;
        ctx.fillStyle = '#111614';
        ctx.fillRect(0, 0, cv.width, cv.height);
        if (this._da.img) {
            ctx.drawImage(this._da.img, 0, 0, this._da.img.naturalWidth * s, this._da.img.naturalHeight * s);
        }
        const b = this._deviceBox();
        // 拖过之后把「已保存的框」用虚线画出来，方便看出这次改动是放大还是缩小
        const op = this._da.oldPts;
        if (b && Array.isArray(op) && op.length === 3) {
            const ox = Math.min(op[0].x, op[1].x), oy = Math.min(op[0].y, op[2].y);
            const ow = Math.abs(op[1].x - op[0].x), oh = Math.abs(op[2].y - op[0].y);
            const moved = Math.abs(ox - b.x) > 1 || Math.abs(oy - b.y) > 1
                || Math.abs(ow - b.w) > 1 || Math.abs(oh - b.h) > 1;
            if (moved && ow > 0 && oh > 0) {
                ctx.save();
                ctx.setLineDash([6, 5]);
                ctx.strokeStyle = 'rgba(255,255,255,.72)';
                ctx.lineWidth = 1;
                ctx.strokeRect(ox * s + .5, oy * s + .5, ow * s, oh * s);
                ctx.restore();
            }
        }
        if (b) {
            ctx.save();
            ctx.strokeStyle = '#3dd9b0';
            ctx.lineWidth = 2;
            ctx.strokeRect(b.x * s + .5, b.y * s + .5, b.w * s, b.h * s);
            ctx.globalAlpha = .14;
            ctx.fillStyle = '#3dd9b0';
            ctx.fillRect(b.x * s, b.y * s, b.w * s, b.h * s);
            ctx.globalAlpha = 1;
            this._da.pts.forEach((p, i) => {
                ctx.beginPath();
                ctx.arc(p.x * s, p.y * s, 6, 0, Math.PI * 2);
                ctx.fillStyle = '#3dd9b0';
                ctx.fill();
                ctx.fillStyle = '#111614';
                ctx.font = '11px monospace';
                ctx.textAlign = 'center';
                ctx.textBaseline = 'middle';
                ctx.fillText(String(i + 1), p.x * s, p.y * s + .5);
            });
            ctx.restore();
        }
        const st = this.$('daStat');
        if (st) {
            const n = this._da.pts.length;
            let t = !this._da.img ? '还没有选图'
                : n < 3 ? `再点 ${3 - n} 个角`
                : `屏幕 ${Math.round(b.w)}×${Math.round(b.h)} · ${(b.w / b.h).toFixed(2)} · 拖点可微调`;
            // 框比已保存的小一圈：照片会盖不满屏幕，屏幕边（或纸底）会露出来，先说一句
            const op = this._da.oldPts;
            if (n === 3 && Array.isArray(op) && op.length === 3 && b.h > 0) {
                const ow = Math.abs(op[1].x - op[0].x), oh = Math.abs(op[2].y - op[0].y);
                if (ow > 0 && oh > 0 && (b.w * b.h) < ow * oh * 0.94) t += ' · 比原框小，屏幕边会露出来';
            }
            // 没有原件又已经挖空，用户其实看不见屏幕，得说清楚
            st.textContent = (this._da.hollow && this._da.img)
                ? t + '（没有原件，屏幕区是空的）' : t;
        }
        const save = this.$('daSave');
        if (save) save.disabled = this._da.pts.length < 3 || !this._da.img;
    },

    _bindDeviceCanvas() {
        const cv = this.$('daCanvas');
        if (!cv) return;
        const toImg = (e) => {
            const r = cv.getBoundingClientRect();
            const x = (e.clientX - r.left) * (cv.width / r.width);
            const y = (e.clientY - r.top) * (cv.height / r.height);
            return { x: x / this._da.view.s, y: y / this._da.view.s };
        };
        cv.addEventListener('pointerdown', (e) => {
            if (!this._da.img) return;
            const p = toImg(e);
            const hit = 14 / this._da.view.s;
            const gi = this._da.pts.findIndex((q) => Math.hypot(q.x - p.x, q.y - p.y) <= hit);
            if (gi >= 0) { this._da.drag = gi; cv.setPointerCapture(e.pointerId); return; }
            if (this._da.pts.length >= 3) return;
            const W = this._da.img.naturalWidth, H = this._da.img.naturalHeight;
            if (p.x < 0 || p.y < 0 || p.x > W || p.y > H) return;
            this._da.pts.push(p);
            this._paintDeviceCanvas();
        });
        cv.addEventListener('pointermove', (e) => {
            if (this._da.drag < 0) return;
            this._da.pts[this._da.drag] = toImg(e);
            this._paintDeviceCanvas();
        });
        cv.addEventListener('pointerup', () => { this._da.drag = -1; });
    },

    // 白底 → 透明。三条规则，缺一条都会在成品上露馅：
    //
    // 1) 容差要跟着底子的噪点走，不能写死 14。白底商品图底子就是 254，机身白面 244-253，
    //    写死 14 等于把机身上半截也算成背景——连通的洪水填充从顶盖"啃"进去一大片，
    //    合成到深色底上就是「扣的图缺一块 / 边缘像被咬过」（用户报的就是这个）。
    //    参考色取四边亮度中位数（单取角点遇到暗角/噪点就整张判歪），容差按边框的
    //    中位绝对偏差自适应：干净白底 ≈3，噪点大的 JPEG 自动放宽。
    // 2) 兜底：万一机身中心被判成背景，说明这一档容差扛不住（纯白机身在纯白底上），
    //    收紧容差再试；实在分不开就整张不动——宁可留白底，也不能把机器啃掉一半。
    // 3) 边缘过渡带给半透明 + 1px 羽化。抗锯齿那圈像素颜色接近底子，旧版整片留成
    //    alpha=255，合成到深色纸面上就是一圈白边加 1px 台阶锯齿。
    _deviceCutBackground(g, W, H) {
        const id = g.getImageData(0, 0, W, H), d = id.data;
        const lum = (p) => d[p * 4] * .299 + d[p * 4 + 1] * .587 + d[p * 4 + 2] * .114;
        const border = [];
        for (let x = 0; x < W; x++) { border.push(lum(x)); border.push(lum((H - 1) * W + x)); }
        for (let y = 0; y < H; y++) { border.push(lum(y * W)); border.push(lum(y * W + W - 1)); }
        border.sort((a, b) => a - b);
        const ref = border[border.length >> 1];
        const mad = border.map((v) => Math.abs(v - ref)).sort((a, b) => a - b)[border.length >> 1] || 0;
        const first = Math.max(3, Math.min(10, 2 + mad * 4));

        const fill = (tol) => {
            const bg = new Uint8Array(W * H), stack = [];
            const near = (p) => Math.abs(lum(p) - ref) <= tol;
            const seed = (x, y) => { const p = y * W + x; if (!bg[p] && near(p)) { bg[p] = 1; stack.push(p); } };
            for (let x = 0; x < W; x++) { seed(x, 0); seed(x, H - 1); }
            for (let y = 0; y < H; y++) { seed(0, y); seed(W - 1, y); }
            while (stack.length) {
                const p = stack.pop(), x = p % W, y = (p - x) / W;
                const nb = [x > 0 ? p - 1 : -1, x < W - 1 ? p + 1 : -1, y > 0 ? p - W : -1, y < H - 1 ? p + W : -1];
                for (const q of nb) {
                    if (q < 0 || bg[q] || !near(q)) continue;
                    bg[q] = 1; stack.push(q);
                }
            }
            return bg;
        };
        const mid = ((H >> 1) * W) + (W >> 1);
        let bg = null;
        for (const tol of [first, 2, 1, 0]) {
            const mask = fill(tol);
            if (!mask[mid]) { bg = mask; break; }
        }
        if (!bg) return;   // 白底白机分不开：保持原样，交给用户换一张有阴影/灰底的图

        // 过渡带：距背景 2px 内的像素按「离底子多亮」给 alpha（越接近底子越透），
        // 再对这条带做 1px 均化，台阶锯齿就没了。背景本身仍然硬写 0，
        // 免得羽化把阈值外的暗角又抹回来（洞/外接框都会跟着变）。
        const RIM = 2, RAMP = 18;
        const dist = new Uint8Array(W * H).fill(255);
        const q = [];
        // 只把「贴着机身的背景像素」当起点：整片背景都入队的话，4000×3000 的图要压
        // 上千万个整数进数组（上百 MB），而真正要用距离的只有边上一两圈。
        for (let p = 0; p < W * H; p++) {
            if (!bg[p]) continue;
            const x = p % W, y = (p - x) / W;
            if ((x > 0 && !bg[p - 1]) || (x < W - 1 && !bg[p + 1])
                || (y > 0 && !bg[p - W]) || (y < H - 1 && !bg[p + W])) {
                dist[p] = 0; q.push(p);
            }
        }
        for (let head = 0; head < q.length; head++) {
            const p = q[head], dd = dist[p];
            if (dd >= RIM) continue;
            const x = p % W, y = (p - x) / W;
            const nb = [x > 0 ? p - 1 : -1, x < W - 1 ? p + 1 : -1, y > 0 ? p - W : -1, y < H - 1 ? p + W : -1];
            for (const n of nb) {
                if (n < 0 || dist[n] <= dd + 1) continue;
                dist[n] = dd + 1; q.push(n);
            }
        }
        const alpha = new Uint8Array(W * H);
        for (let p = 0; p < W * H; p++) {
            if (bg[p]) continue;
            const a = d[p * 4 + 3];
            if (dist[p] <= RIM) {
                const ramp = Math.max(0, Math.min(1, (ref - lum(p)) / RAMP));
                alpha[p] = Math.round(a * (0.12 + 0.88 * ramp));
            } else alpha[p] = a;
        }
        const soft = new Uint8Array(alpha);
        for (let y = 0; y < H; y++) {
            for (let x = 0; x < W; x++) {
                const p = y * W + x;
                if (bg[p] || dist[p] > RIM + 1) continue;
                let s = 0, n = 0;
                for (let dy = -1; dy <= 1; dy++) {
                    for (let dx = -1; dx <= 1; dx++) {
                        const nx = x + dx, ny = y + dy;
                        if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
                        s += alpha[ny * W + nx]; n++;
                    }
                }
                soft[p] = Math.round(s / n);
            }
        }
        for (let p = 0; p < W * H; p++) d[p * 4 + 3] = bg[p] ? 0 : soft[p];
        g.putImageData(id, 0, 0);
    },

    // 图片上某块区域是不是已经透明了（= 这张素材的屏幕被挖过）
    _deviceMarkHollow(img, r) {
        let cv = null;
        try { cv = document.createElement('canvas'); } catch (_) { return false; } // 纯 Node 回归环境没有 canvas
        cv.width = img.naturalWidth; cv.height = img.naturalHeight;
        const g = cv.getContext('2d', { willReadFrequently: true });
        g.drawImage(img, 0, 0);
        return this._deviceSlotHollow(g, r);
    },

    // 老槽位那块是不是已经挖空了（抽样看 alpha）。
    // 判断「要不要补洞」只能看像素，不能看有没有原件：早期模板（fuji-xe4 / a6400 / a7s2）
    // 根本没挖洞，照片直接叠在机身上一层，补一刀等于把真实屏幕糊成一块灰。
    _deviceSlotHollow(g, r) {
        const W = g.canvas.width, H = g.canvas.height;
        const x0 = Math.max(0, Math.round(r.x)), y0 = Math.max(0, Math.round(r.y));
        const x1 = Math.min(W, Math.round(r.x + r.w)), y1 = Math.min(H, Math.round(r.y + r.h));
        if (x1 - x0 < 4 || y1 - y0 < 4) return false;
        const d = g.getImageData(x0, y0, x1 - x0, y1 - y0).data;
        let empty = 0, n = 0;
        for (let i = 3; i < d.length; i += 12) { n++; if (d[i] < 8) empty++; }
        return n > 0 && empty / n > .6;
    },

    // 把上一次挖掉的屏幕洞补回边框色。
    // 素材里的屏幕已经是透明像素，重框时不补就直接再挖一刀，旧洞会留在素材里——
    // 合成时那圈露出画布底色，看起来就是屏幕外沿一道灰缝（用户报的正是这个）。
    // 填法：取洞外 2px 那圈按四边拉伸填进去（边框有渐变/高光，平涂会露馅），
    // 取不到边（洞贴到素材边缘）就退回洞外一圈的中位色。
    _deviceHealHole(g, hole, W, H) {
        const x0 = Math.max(0, Math.round(hole.x));
        const y0 = Math.max(0, Math.round(hole.y));
        const x1 = Math.min(W - 1, Math.round(hole.x + hole.w) - 1);
        const y1 = Math.min(H - 1, Math.round(hole.y + hole.h) - 1);
        if (x1 - x0 < 8 || y1 - y0 < 8) return false;
        const pad = 14;
        const sx = Math.max(0, x0 - pad), sy = Math.max(0, y0 - pad);
        const ex = Math.min(W - 1, x1 + pad), ey = Math.min(H - 1, y1 + pad);
        const id = g.getImageData(sx, sy, ex - sx + 1, ey - sy + 1);
        const d = id.data, iw = id.width;
        const px = (ax, ay) => {
            if (ax < sx || ay < sy || ax > ex || ay > ey) return null;
            const i = ((ay - sy) * iw + (ax - sx)) * 4;
            return d[i + 3] < 200 ? null : [d[i], d[i + 1], d[i + 2]];
        };
        // 兜底色：洞外 3~14px 的中位色
        const rs = [], gs = [], bs = [];
        for (let y = sy; y <= ey; y++) {
            for (let x = sx; x <= ex; x++) {
                if (x >= x0 - 3 && x <= x1 + 3 && y >= y0 - 3 && y <= y1 + 3) continue;
                const p2 = px(x, y);
                if (!p2) continue;
                rs.push(p2[0]); gs.push(p2[1]); bs.push(p2[2]);
            }
        }
        if (!rs.length) return false;
        const med = (a) => a.sort((p, q) => p - q)[a.length >> 1];
        const fallback = [med(rs), med(gs), med(bs)];

        const ux = Math.max(1, x1 - x0), uy = Math.max(1, y1 - y0);
        for (let y = y0; y <= y1; y++) {
            const v = (y - y0) / uy;
            for (let x = x0; x <= x1; x++) {
                const u = (x - x0) / ux;
                const top = px(x, y0 - 2), bot = px(x, y1 + 2);
                const lef = px(x0 - 2, y), rig = px(x1 + 2, y);
                const i = ((y - sy) * iw + (x - sx)) * 4;
                if (top && bot && lef && rig) {
                    for (let k = 0; k < 3; k++) {
                        const h1 = top[k] + (bot[k] - top[k]) * v;
                        const h2 = lef[k] + (rig[k] - lef[k]) * u;
                        d[i + k] = Math.round((h1 + h2) / 2);
                    }
                } else {
                    d[i] = fallback[0]; d[i + 1] = fallback[1]; d[i + 2] = fallback[2];
                }
                d[i + 3] = 255;
            }
        }
        g.putImageData(id, sx, sy);
        return true;
    },

    // 生成素材 + 模板 + 原件：抠底 → 补旧洞（仅无原件时）→ 量外接框 → 留一版没挖洞的原件 → 挖空屏幕 → 按 2:3 画布换算槽位
    _deviceBuild() {
        const b = this._deviceBox();
        if (!b || !this._da.img) return null;
        const W = this._da.img.naturalWidth, H = this._da.img.naturalHeight;
        const c = document.createElement('canvas');
        c.width = W; c.height = H;
        const g = c.getContext('2d', { willReadFrequently: true });
        g.drawImage(this._da.img, 0, 0);
        // 原件 / 素材都已经抠过底了，别再抠：素材裁到机身外接框，四边就是机身，
        // 洪水填充会把机身边缘当成背景啃掉（重框几次就瘦一圈）。
        if (!this._da.matted) this._deviceCutBackground(g, W, H);

        // 重框 = 在同一份素材上重挖一次。没有原件的年代，上次挖掉的屏幕已经是透明像素，
        // 直接再挖一刀，旧洞会留在素材里（合成时那圈露出画布底色，看起来像灰缝）。
        // 有原件的机型不需要补——屏幕像素本来就还在。
        const prev = this._da.edit && this._da.edit.template;
        const prevLayers = prev && Array.isArray(prev.layers) ? prev.layers : null;
        const prevImg = prevLayers ? prevLayers.find((l) => l && l.type === 'image') : null;
        const prevSlot = prevLayers ? prevLayers.find((l) => l && l.type === 'photo') : null;
        const hasPrevFrame = !!(prevImg && prevSlot && Number(prevImg.w) > 0 && Number(prevImg.h) > 0);
        if (hasPrevFrame) {
            const rect = {
                x: ((prevSlot.x - prevImg.x) / prevImg.w) * W,
                y: ((prevSlot.y - prevImg.y) / prevImg.h) * H,
                w: (prevSlot.w / prevImg.w) * W,
                h: (prevSlot.h / prevImg.h) * H
            };
            // 只有老槽位那块真的被挖空了才补。新模板（照片直接贴在机身上一层）
            // 和刚载入的原件，屏幕像素都还在——补一刀反而把真实屏幕糊掉。
            if (this._deviceSlotHollow(g, rect)) this._deviceHealHole(g, rect, W, H);
        }

        // 先量外接框（洞在内部，挖不挖都不影响外接框），裁一版「没挖洞」的原件出来。
        // 它和素材同尺寸同裁切，下次重框就靠它把屏幕与周围还原给用户看。
        const id0 = g.getImageData(0, 0, W, H), d0 = id0.data;
        let x0 = W, y0 = H, x1 = 0, y1 = 0;
        for (let y = 0; y < H; y++) {
            for (let x = 0; x < W; x++) {
                if (d0[(y * W + x) * 4 + 3] > 8) {
                    if (x < x0) x0 = x;
                    if (x > x1) x1 = x;
                    if (y < y0) y0 = y;
                    if (y > y1) y1 = y;
                }
            }
        }
        const bw = x1 - x0 + 1, bh = y1 - y0 + 1;
        if (bw <= 0 || bh <= 0) return null;
        // 照片层就是按这个框画的，框伸到机身轮廓外面的话，照片会露在机身外（卡片上一条彩色）。
        // 这里把框夹进外接框：点歪了也只是少放一点照片，不会把卡片弄花。
        const bb = {
            x: Math.max(b.x, x0),
            y: Math.max(b.y, y0)
        };
        bb.w = Math.min(b.x + b.w, x0 + bw) - bb.x;
        bb.h = Math.min(b.y + b.h, y0 + bh) - bb.y;
        if (bb.w < 8 || bb.h < 8) return null;
        const srcCv = document.createElement('canvas');
        srcCv.width = bw; srcCv.height = bh;
        srcCv.getContext('2d').drawImage(c, -x0, -y0);

        g.globalCompositeOperation = 'destination-out';
        g.fillRect(bb.x, bb.y, bb.w, bb.h);
        g.globalCompositeOperation = 'source-over';

        const out = document.createElement('canvas');
        out.width = bw; out.height = bh;
        out.getContext('2d').drawImage(c, -x0, -y0);

        // 版式：重框时沿用这台机器原来的 image 层（x/y/w 不动，h 按新素材比例重算，
        // 免得把 D5200 / D7000 / Z50II 这套「机身偏低、标题在上」的版式改成通用模板）。
        const prevOwn = prevLayers ? prevLayers.find((l) => l && l.type === 'image') : null;
        let IW = prevOwn && Number(prevOwn.w) > 0 ? Math.min(1, Number(prevOwn.w)) : .80;
        let IH = IW * (bh / bw) / 1.5;
        let IX = prevOwn ? (Number(prevOwn.x) || 0) : .10;
        let IY = prevOwn ? (Number(prevOwn.y) || 0) : .40 - IH / 2;
        // 素材接近正方形时按新素材比例重算的 IH 会顶穿标题线/压住参数行（1DX 踩过）。
        // 用共享框函数等比收宽高（保住 PNG 洞与槽的对应），并据新框重居中、重算槽位。
        // 异形机（Luna / GO3S / Pocket）参数行下移、机身撑满中段，沿用满宽公式不收。
        const L = window.QfsDeviceLayouts;
        const edit = this._da.edit;
        const isCompact = /luna|go3s|osmo-pocket|action/i.test(String(edit && edit.id || ''))
            || IH > 0.62; // 老异形机身本来就更"竖"，留给配套排版，不当越界处理
        if (L && L.classicBodyFrame && !isCompact) {
            const f = L.classicBodyFrame(bw / bh, {
                width: prevOwn && Number(prevOwn.w) > 0 ? Math.min(1, Number(prevOwn.w)) : .80,
                centerY: prevOwn ? (Number(prevOwn.y) || 0) + (Number(prevOwn.h) || 0) / 2 : .494
            });
            IW = f.w; IH = f.h; IX = f.x; IY = f.y;
        }
        const px = IX + IW * ((bb.x - x0) / bw), pw = IW * (bb.w / bw);
        const py = IY + IH * ((bb.y - y0) / bh), ph = IH * (bb.h / bh);
        const ty = IY + IH + .062;
        const r4 = (v) => Math.round(v * 10000) / 10000;
        const typed = ((this.$('daName') || {}).value || '').trim();
        const name = typed || (edit && edit.name ? String(edit.name).replace(/^机型卡片\s*·\s*/, '') : '') || '我的机型';
        const photoLayer = { type: 'photo', x: r4(px), y: r4(py), w: r4(pw), h: r4(ph), radius: .002, fit: 'cover' };
        const tintLayer = { type: 'rect', x: r4(px), y: r4(py), w: r4(pw), h: r4(ph), radius: .002, fill: '#000000', fillOpacity: .05 };
        const imageLayer = { type: 'image', src: 'device.png', x: IX, y: r4(IY), w: IW, h: r4(IH) };
        // 重框屏幕 = 替换原机型（内置也直接改安装目录），不再生成「（我的）」副本。
        // 标题 / 分隔线 / 参数这些排版是机型的「设计」，重框只该换屏幕，不该顺手把它们重排。
        // 但标题文字本身是用户能改的：对话框里改了名字，卡片上必须跟着改，
        // 否则库列表显示新名字、卡片还挂着旧名（早先这里把文本层原样留下就是这个结果）。
        let layers = null;
        if (prevLayers && prevLayers.length) {
            const old = prevSlot || {};
            const sameSlot = (l) => Math.abs((Number(l.x) || 0) - (Number(old.x) || 0)) < 1e-4
                && Math.abs((Number(l.y) || 0) - (Number(old.y) || 0)) < 1e-4;
            let titleDone = false;
            // 只有用户真的改了名字才动标题层：没改名时一个字都不碰，
            // 连手调过的字距都保持原样（公式只是新建卡时的默认值）。
            const oldName = edit && edit.name ? String(edit.name).replace(/^机型卡片\s*·\s*/, '') : '';
            const nameChanged = !!typed && typed !== oldName;
            layers = prevLayers.map((l) => {
                if (!l || typeof l !== 'object') return l;
                if (l.type === 'photo') return Object.assign({}, l, photoLayer);
                if (l.type === 'image') return Object.assign({}, l, imageLayer);
                // 照片上的压暗层：跟洞同框的那个 rect，只改几何、保留自己的 fill/透明度
                if (l.type === 'rect' && sameSlot(l)) {
                    return Object.assign({}, l, { x: r4(px), y: r4(py), w: r4(pw), h: r4(ph), radius: .002 });
                }
                // 标题层：优先认 bind:'device.name'（左右拼的型号行在机身下方，靠位置猜不到）；
                // 老经典模板没有 bind，仍按「上四分之一、不带 bind 的第一层文本」兜底。
                if (nameChanged && l.type === 'text' && !titleDone
                    && (l.bind === 'device.name' || (!l.bind && Number(l.y) <= .22))) {
                    titleDone = true;
                    return Object.assign({}, l, {
                        text: name,
                        letterSpacing: Math.max(.08, Math.min(.2, 3.2 / Math.max(6, name.length)))
                    });
                }
                return Object.assign({}, l);
            });
            // 老模板万一没有照片槽/机身层（自建模板可能缺），补上，别让保存失败
            if (!layers.some((l) => l && l.type === 'photo')) layers.splice(1, 0, photoLayer);
            if (!layers.some((l) => l && l.type === 'image')) layers.push(imageLayer);
        } else {
            layers = [
                { type: 'rect', x: 0, y: 0, w: 1, h: 1, fill: '#F7F4EC' },
                { type: 'text', x: .5, y: .070, text: name, size: .019, color: '#202523',
                  align: 'center', weight: 600, letterSpacing: Math.max(.08, Math.min(.2, 3.2 / Math.max(6, name.length))),
                  maxW: .88, maxLines: 1, bind: 'device.name' },
                { type: 'line', x1: .24, y1: .098, x2: .76, y2: .098, color: '#D6D0C2', width: 1 },
                photoLayer,
                tintLayer,
                imageLayer,
                // placeholder：照片没有 EXIF（截图 / 导出图）时回落到它。
                // 空着会让卡片少掉两行，看起来像没做完。
                { type: 'text', x: .5, y: r4(ty), text: 'f/4.5 · 1/160 s · ISO 100', size: .014, color: '#4A524C',
                  align: 'center', weight: 500, letterSpacing: .02, maxW: .8, maxLines: 1, bind: 'exif.spec',
                  placeholder: 'f/4.5 · 1/160 s · ISO 100' },
                { type: 'text', x: .5, y: r4(ty + .028), text: '2026.12', size: .012, color: '#8C9289',
                  align: 'center', weight: 400, letterSpacing: .08, maxW: .6, maxLines: 1, bind: 'exif.date',
                  place: '', placeholder: '2026.12' }
            ];
        }
        return { png: out.toDataURL('image/png'), src: srcCv.toDataURL('image/png'), layers, name, bw, bh,
                 screen: { x: Math.round(bb.x - x0), y: Math.round(bb.y - y0), w: Math.round(bb.w), h: Math.round(bb.h) },
                 screenSlot: { x: r4(px), y: r4(py), w: r4(pw), h: r4(ph) } };
    },

    async saveDeviceAdd() {
        const api = window.qingframe;
        if (!api || !api.saveDevice) { this.setStatus('当前版本不支持保存机型'); return; }
        // 名字就是这台机器的身份（列表标题、卡片标题、EXIF 推荐都靠它）。
        // 以前空着会静默存成「我的机型」，之后在重框里改名还被旧 model 钉死，等于白起名。
        const nameEl = this.$('daName');
        if (nameEl && !String(nameEl.value || '').trim()) {
            this.setStatus('先给机型起个名字（如 CANON EOS R6 II），再保存');
            nameEl.focus();
            return;
        }
        const r = this._deviceBuild();
        if (!r) { this.setStatus('先选图片并点三个角'); return; }
        const save = this.$('daSave');
        if (save) save.disabled = true;
        try {
            const res = await api.saveDevice({
                id: this._da.edit ? this._da.edit.id : '',
                name: r.name, png: r.png, src: r.src, layers: r.layers
            });
            if (!res || !res.ok) {
                this.setStatus('保存失败：' + ((res && res.error) || '未知原因'));
                if (save) save.disabled = false;
                return;
            }
            // D：把这次微调好的屏幕框按型号名缓存，同型号的第二张配色图就能直接复用。
            if (r.screenSlot && this._da.fileModelKey) {
                if (!this._screenFrameCache) this._screenFrameCache = {};
                this._screenFrameCache[this._da.fileModelKey] = r.screenSlot;
            }
            await this.refreshDevices(true);
            this.closeDeviceAdd();
            // 素材 PNG 被原地覆盖了：先丢掉按路径缓存的那张旧位图，再套用。
            // 不丢的话，新模板的槽位（这次框出来的）配的是旧素材的洞，
            // 照片铺不满屏幕，缝里露出一条底色——用户看到的就是那道「脏边」。
            this._forgetDeviceBitmap(res.id);
            // force：重框后画布上就是这台，不 force 会被「同版式 = 空操作」挡掉，
            // 于是槽位改了、画面还用旧模板。
            this.applyDevice(res.id, undefined, { force: true });
            this.setStatus((res.replaced ? '已替换机型：' : '机型已保存：') + r.name);
        } catch (e) {
            this.setStatus('保存失败：' + (e && e.message || e));
            if (save) save.disabled = false;
        }
    }
});
