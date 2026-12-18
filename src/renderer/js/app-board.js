'use strict';
/* 自由设计室（board）：多张照片框 + 文字/贴纸/Logo 自由排版。
 *
 * 设计要点：
 *   · 设计室是模板上的 template.board = { enabled, ratio, bgColor, frames[] }，独立渲染管线
 *     （engine.js 的 renderBoard），与拼图互斥；照片框几何全用 0..1 归一化坐标。
 *   · 照片框接入既有元素系统（selectedEls / 拖动 / 缩放 / 旋转 / 撤销 / 图层树），
 *     kind 固定为 'frame'；与文字/贴纸/Logo 的区别只是绘制在底层。
 */
(function () {
    const $ = (id) => document.getElementById(id);
    const clampN = (v, a, b) => Math.max(a, Math.min(b, v));
    const uid = (p) => (p || 'f') + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

    window.App = Object.assign(window.App || {}, {

        /* ══ 设计室状态 ══ */
        defaultBoard() {
            return { enabled: 0, ratio: '4:5', bgColor: '#ffffff', frames: [] };
        },
        boardOf(create) {
            const t = this.template;
            if (!t) return null;
            if (!t.board || typeof t.board !== 'object') {
                if (!create) return null;
                t.board = this.defaultBoard();
            }
            const b = t.board;
            if (!b.frames || !Array.isArray(b.frames)) b.frames = [];
            if (!b.ratio) b.ratio = '4:5';
            if (typeof b.bgColor !== 'string') b.bgColor = '#ffffff';
            return b;
        },
        boardEnabled() {
            const t = this.template;
            return !!(t && t.board && t.board.enabled);
        },
        boardFrames() {
            const b = this.boardOf(false);
            return (b && Array.isArray(b.frames)) ? b.frames : [];
        },
        // 设计室基准宽高（与 engine.js 的 boardRatioWH 同一口径）
        boardWH() {
            const b = this.boardOf(false);
            const ratio = (b && b.ratio) || '4:5';
            return (typeof boardRatioWH === 'function') ? boardRatioWH(ratio) : [1600, 2000];
        },
        boardFramePx(f) {
            const cv = this.dom && this.dom.canvas;
            const cw = (cv && cv.width) || 1, ch = (cv && cv.height) || 1;
            return {
                cx: (Number(f.x) + Number(f.w) / 2) * cw,
                cy: (Number(f.y) + Number(f.h) / 2) * ch,
                w: Number(f.w) * cw, h: Number(f.h) * ch, cw, ch
            };
        },
        // 新照片框的默认尺寸（归一化）：按画布比例与照片原始比例反推，让新建框不变形
        boardFrameInitSize(imageIndex) {
            const ims = (this.images && this.images.length) ? this.images : (this.image ? [this.image] : []);
            let idx = (imageIndex != null) ? imageIndex : ims.indexOf(this.image);
            if (idx == null || idx < 0 || !ims[idx]) idx = 0;
            const im = ims[idx] || null;
            const [RW, RH] = this.boardWH();
            const boardAspect = RW / RH;
            let aspect = 4 / 3;
            if (im && im.el && im.el.naturalWidth && im.el.naturalHeight) {
                aspect = im.el.naturalWidth / im.el.naturalHeight;
            }
            let w = 0.66;
            let h = w * boardAspect / aspect;
            if (h > 0.8) { h = 0.8; w = h * aspect / boardAspect; }
            return { idx, w, h };
        },
        // 切换画布比例：照片框的 x/y/w/h 是按画布宽高各自归一化的，若只改 ratio 会直接拉伸变形。
        // 这里按像素重算：保持每个框的像素宽高比与像素尺寸（统一按「刚好放得下」缩放），
        // 框中心的相对位置映射到新画布——换比例不丢框、不变形。
        boardSetRatio(ratio) {
            const b = this.boardOf(true);
            if (!b) return false;
            const next = ratio || '4:5';
            const old = b.ratio || '4:5';
            if (next === old) return false;
            const [OW, OH] = (typeof boardRatioWH === 'function') ? boardRatioWH(old) : [1600, 2000];
            const [NW, NH] = (typeof boardRatioWH === 'function') ? boardRatioWH(next) : [1600, 2000];
            if (!(OW > 0 && OH > 0 && NW > 0 && NH > 0)) return false;
            this.onSettingCommit();
            const b2 = this.boardOf(true);
            b2.ratio = next;
            const s = Math.min(NW / OW, NH / OH);
            b2.frames.forEach(f => {
                if (!f) return;
                const w0 = Number(f.w) || 0, h0 = Number(f.h) || 0;
                if (!(w0 > 0 && h0 > 0)) return;
                const cxFrac = (Number(f.x) || 0) + w0 / 2;
                const cyFrac = (Number(f.y) || 0) + h0 / 2;
                const pw = w0 * OW * s, ph = h0 * OH * s;
                f.w = pw / NW;
                f.h = ph / NH;
                f.x = cxFrac - f.w / 2;
                f.y = cyFrac - f.h / 2;
            });
            this.saveCurrentTemplate();
            this.scheduleRender(true);
            if (this.syncFramePropsUI) this.syncFramePropsUI();
            this.refreshElList();
            this.setStatus(`画布比例已切到 ${next}，照片框等比适配`);
            return true;
        },
        // 当前选中的照片框对象（来自画布点选或图层列表多选）
        boardSelectedFrames() {
            const frames = this.boardFrames();
            const out = [];
            (this.selectedEls || []).forEach(s => {
                if (s && s.kind === 'frame' && s.obj && frames.indexOf(s.obj) >= 0 && out.indexOf(s.obj) < 0) out.push(s.obj);
            });
            return out;
        },

        /* ══ 进入 / 退出设计室 ══ */
        setBoardMode(on) {
            if (!this.template || !this.image) { this.setStatus('先导入一张照片再进设计室'); return; }
            const b = this.boardOf(true);
            const want = !!on;
            if (!!b.enabled === want) { this.refreshBoardUI(); return; }
            this.onSettingCommit();
            const b2 = this.boardOf(true);
            b2.enabled = want ? 1 : 0;
            if (want) {
                // 与拼图互斥：进设计室先退拼图
                if (this.template.puzzle && this.template.puzzle.enabled) {
                    this.template.puzzle.enabled = 0;
                }
                // 清掉拼图遗留的「离开时还原侧栏」记录，否则切页签时会把照片库收走
                this._sideModeBeforePuzzle = null;
                if (!b2.frames.length) {
                    const ims = (this.images && this.images.length) ? this.images : [this.image];
                    const idx = Math.max(0, ims.indexOf(this.image));
                    this._boardFrameCreate(idx, { select: false });
                }
                this.selectedEls = [];
                if (this.setSideMode) {
                    this._sideModeBeforeBoard = this._sideMode && this._sideMode !== 'photo' ? this._sideMode : (this._sideModeBeforeBoard || 'border');
                    this.setSideMode('photo', { activateTab: false });
                }
                this.setStatus('已进入设计室：点左侧照片可添加照片框，拖动/拖角可排版');
            } else {
                this.selectedEls = [];
                if (this._sideMode === 'photo' && this.setSideMode) {
                    this.setSideMode(this._sideModeBeforeBoard || 'border', { activateTab: false });
                }
                this._sideModeBeforeBoard = null;
                this.setStatus('已退出设计室');
            }
            // 进/出设计室同步左轨「照片」入口显隐（只在任务态露出）
            if (typeof this.syncPhotoDrawerEntry === 'function') this.syncPhotoDrawerEntry();
            // 进/出设计室要立即刷一遍参数面板归属：body.board-mode 决定右栏只留设计室选项、
            // 收起单张画布/图层边框组；只等下一次 refreshUI 的话从左轨进来会看到两套参数叠在一起。
            if (this.applyModeControls) this.applyModeControls();
            this.refreshBoardUI();
            this.refreshElList();
            this.saveCurrentTemplate();
            this.scheduleRender(true);
        },

        /* ══ 照片框：创建 / 删除 / 选中 ══ */
        // 在设计室中心放一个新照片框（不压撤销、不落盘，供 setBoardMode 内部调用）
        _boardFrameCreate(imageIndex, opts) {
            opts = opts || {};
            const b = this.boardOf(true);
            if (!b) return null;
            const ims = (this.images && this.images.length) ? this.images : (this.image ? [this.image] : []);
            const size = this.boardFrameInitSize(imageIndex);
            let idx = size.idx;
            const im = ims[idx] || null;
            let w = (opts.w != null) ? opts.w : size.w;
            let h = (opts.h != null) ? opts.h : (opts.w != null ? size.h * (opts.w / size.w) : size.h);
            if (!(w > 0 && h > 0)) { w = size.w; h = size.h; }
            const zs = b.frames.map(q => Number(q.z) || 0);
            const f = {
                id: uid('f'),
                imageIndex: idx,
                imagePath: im ? (im.name || '') : '',
                x: (opts.x != null) ? opts.x : (1 - w) / 2,
                y: (opts.y != null) ? opts.y : (1 - h) / 2,
                w: w, h: h, rot: 0,
                z: zs.length ? Math.max.apply(null, zs) + 1 : 0,
                radius: 0.02,
                border: { color: '#ffffff', width: 0 },
                shadow: { enabled: 1, blur: 0.018, offsetY: 0.01, opacity: 0.32 },
                fit: 'cover', zoom: 1, offsetX: 0, offsetY: 0,
                opacity: 100, hidden: false, locked: false,
                name: ''
            };
            b.frames.push(f);
            return f;
        },
        boardAddFrame(imageIndex) {
            if (!this.template || !this.image) { this.setStatus('先导入照片'); return null; }
            const b = this.boardOf(true);
            if (!b.enabled) { this.setBoardMode(true); }
            this.onSettingCommit();
            const ims = (this.images && this.images.length) ? this.images : [this.image];
            let idx = (imageIndex != null) ? imageIndex : ims.indexOf(this.image);
            if (idx < 0 || !ims[idx]) idx = 0;
            // 同一张照片反复添加时错开一点位置，避免完全重叠
            const n = this.boardFrames().length;
            const f = this._boardFrameCreate(idx, { x: 0.14 + 0.035 * (n % 5), y: 0.12 + 0.035 * (n % 5) });
            if (f) {
                this.selectedEls = [{ kind: 'frame', obj: f }];
                this.refreshElList();
                this.saveCurrentTemplate();
                this.scheduleRender(true);
                this.setStatus(`已添加照片框（共 ${b.frames.length} 个）`);
            }
            return f;
        },
        // 照片抽屉拖到画布：客户端坐标 → 归一化落点（中心对准指针，并整框收在画布内）
        // 指针不在画布范围内返回 null，调用方据此区分「抽屉内换序」与「拖到画布建框」。
        boardDropNorm(imageIndex, clientX, clientY) {
            const cv = this.dom && this.dom.canvas;
            if (!cv) return null;
            const rect = cv.getBoundingClientRect();
            if (!(rect.width > 0 && rect.height > 0)) return null;
            if (clientX < rect.left || clientX > rect.right || clientY < rect.top || clientY > rect.bottom) return null;
            const nx = (clientX - rect.left) / rect.width;
            const ny = (clientY - rect.top) / rect.height;
            const size = this.boardFrameInitSize(imageIndex);
            const w = size.w, h = size.h;
            return {
                idx: size.idx, w, h,
                x: clampN(nx - w / 2, 0, Math.max(0, 1 - w)),
                y: clampN(ny - h / 2, 0, Math.max(0, 1 - h))
            };
        },
        // 拖放预览：贴在画布上方，显示松手后照片框的位置与大小（不进导出、不拦截指针）
        boardShowDropPreview(norm) {
            const stage = this.dom && this.dom.stage;
            const cv = this.dom && this.dom.canvas;
            if (!stage || !cv || !norm) { this.boardHideDropPreview(); return; }
            let el = document.getElementById('boardDropPreview');
            if (!el) {
                el = document.createElement('div');
                el.id = 'boardDropPreview';
                el.className = 'board-drop-preview';
                stage.appendChild(el);
            }
            const cr = cv.getBoundingClientRect();
            const sr = stage.getBoundingClientRect();
            el.style.left = Math.round(cr.left - sr.left + norm.x * cr.width) + 'px';
            el.style.top = Math.round(cr.top - sr.top + norm.y * cr.height) + 'px';
            el.style.width = Math.round(norm.w * cr.width) + 'px';
            el.style.height = Math.round(norm.h * cr.height) + 'px';
            el.hidden = false;
        },
        boardHideDropPreview() {
            const el = document.getElementById('boardDropPreview');
            if (el) el.hidden = true;
        },
        // 在指定归一化落点建框（供拖放松手使用；不重新取指针位置，避免松手瞬间偏移）
        boardAddFrameNorm(norm) {
            if (!norm || !this.template || !this.image) { this.setStatus('先导入照片'); return null; }
            const b = this.boardOf(true);
            if (!b.enabled) this.setBoardMode(true);
            this.onSettingCommit();
            const f = this._boardFrameCreate(norm.idx, { x: norm.x, y: norm.y });
            if (f) {
                this.selectedEls = [{ kind: 'frame', obj: f }];
                this.refreshElList();
                this.saveCurrentTemplate();
                this.scheduleRender(true);
                this.setStatus(`已从落点放入照片框（共 ${b.frames.length} 个）`);
            }
            return f;
        },
        boardAddFrameAt(imageIndex, clientX, clientY) {
            const norm = this.boardDropNorm(imageIndex, clientX, clientY);
            if (!norm) return null;
            return this.boardAddFrameNorm(norm);
        },
        // 替换选中照片框里的照片：保留位置 / 尺寸 / 旋转 / 圆角 / 白边 / 投影 / 层级，
        // 仅把框内取景（缩放、偏移）复位，避免旧图调过的取景框住新图。
        boardReplaceFrameImage(imageIndex) {
            const frames = this.boardSelectedFrames();
            if (!frames.length) { this.setStatus('先选中一个照片框再换图'); return false; }
            const ims = (this.images && this.images.length) ? this.images : [];
            const idx = (imageIndex != null) ? imageIndex : ims.indexOf(this.image);
            const im = ims[idx];
            if (!im) { this.setStatus('没有可替换的照片'); return false; }
            this.onSettingCommit();
            const b = this.boardOf(true);
            const live = frames.filter(f => b.frames.indexOf(f) >= 0);
            live.forEach(f => {
                f.imageIndex = idx;
                f.imagePath = im.name || '';
                f.zoom = 1;
                f.offsetX = 0;
                f.offsetY = 0;
            });
            this.saveCurrentTemplate();
            this.scheduleRender(true);
            if (this.syncFramePropsUI) this.syncFramePropsUI();
            this.refreshElList();
            this.setStatus(live.length > 1
                ? `已把 ${live.length} 个照片框换成这张照片`
                : '已替换照片框里的照片（位置与样式保留）');
            return true;
        },
        boardRemoveFrames(frames) {
            const b = this.boardOf(false);
            if (!b) return;
            const list = frames || [];
            if (!list.length) return;
            this.onSettingCommit();
            const b2 = this.boardOf(true);
            b2.frames = b2.frames.filter(f => list.indexOf(f) < 0);
            this.selectedEls = (this.selectedEls || []).filter(s => !(s.kind === 'frame' && list.indexOf(s.obj) >= 0));
            this.refreshElList();
            this.refreshBoardUI();
            this.saveCurrentTemplate();
            this.scheduleRender(true);
            this.setStatus(`已删除 ${list.length} 个照片框`);
        },
        boardMoveFrameZ(dir) {
            const sel = (this.selectedEls || []).filter(s => s.kind === 'frame');
            const b = this.boardOf(false);
            if (!sel.length || !b) { this.setStatus('请先选中照片框'); return; }
            this.onSettingCommit();
            const frames = this.boardFrames();
            // 归一化为 0..n-1 的连续序，按序交换
            frames.forEach((f, i) => { f.z = i; });
            frames.sort((a, c) => (a.z || 0) - (c.z || 0));
            sel.forEach(s => {
                const i = frames.indexOf(s.obj);
                if (i < 0) return;
                let j = i;
                if (dir === 'top') j = frames.length - 1;
                else if (dir === 'bottom') j = 0;
                else j = clampN(i + (dir === 'up' ? 1 : -1), 0, frames.length - 1);
                if (j === i) return;
                frames.splice(i, 1);
                frames.splice(j, 0, s.obj);
            });
            frames.forEach((f, i) => { f.z = i; });
            this.refreshElList();
            this.saveCurrentTemplate();
            this.scheduleRender(true);
        },
        // 照片框对齐 / 分布 / 尺寸：单选按整张画布对齐；多选按选区包围盒对齐。
        // action: left|hcenter|right|top|vcenter|bottom|dist-h|dist-v|same-w|same-h|fill|fit-photo
        boardArrangeFrames(action) {
            const sel = this.boardSelectedFrames();
            if (!sel.length) { this.setStatus('请先选中照片框'); return false; }
            if ((action === 'dist-h' || action === 'dist-v') && sel.length < 3) {
                this.setStatus('等距排列至少要选中 3 个照片框');
                return false;
            }
            if ((action === 'same-w' || action === 'same-h') && sel.length < 2) {
                this.setStatus('统一尺寸至少要选中 2 个照片框');
                return false;
            }
            const clampH = (v) => Math.max(0.02, Math.min(4, v));
            const single = sel.length === 1;
            const nx = f => Number(f.x) || 0, ny = f => Number(f.y) || 0;
            const nw = f => Number(f.w) || 0, nh = f => Number(f.h) || 0;
            const minX = Math.min.apply(null, sel.map(nx));
            const maxX = Math.max.apply(null, sel.map(f => nx(f) + nw(f)));
            const minY = Math.min.apply(null, sel.map(ny));
            const maxY = Math.max.apply(null, sel.map(f => ny(f) + nh(f)));
            const L = single ? 0 : minX, R = single ? 1 : maxX, CX = (L + R) / 2;
            const T = single ? 0 : minY, B = single ? 1 : maxY, CY = (T + B) / 2;
            if (action === 'fit-photo') {
                const ims = (this.images && this.images.length) ? this.images : [];
                const [RW, RH] = this.boardWH();
                let hit = 0;
                // 先算好目标几何再统一提交：中途失败不留半截修改
                const plan = sel.map(f => {
                    const im = (Number.isInteger(f.imageIndex) && ims[f.imageIndex]) ? ims[f.imageIndex] : null;
                    const aw = im && im.el && (im.el.naturalWidth || im.el.width);
                    const ah = im && im.el && (im.el.naturalHeight || im.el.height);
                    if (!(aw > 0 && ah > 0)) return null;
                    const w = nw(f) || 0.3;
                    const h = clampH(w * (RW / RH) / (aw / ah));
                    hit++;
                    return { f, h, y: (ny(f) + nh(f) / 2) - h / 2 };
                });
                if (!hit) { this.setStatus('选中照片框没有可用的照片尺寸'); return false; }
                this.onSettingCommit();
                plan.forEach(p => { if (p) { p.f.h = p.h; p.f.y = p.y; } });
            } else if (action === 'dist-h' || action === 'dist-v') {
                const horiz = action === 'dist-h';
                const posOf = f => (horiz ? nx(f) : ny(f));
                const lenOf = f => (horiz ? nw(f) : nh(f));
                const arr = sel.slice().sort((a, c) => (posOf(a) + lenOf(a) / 2) - (posOf(c) + lenOf(c) / 2));
                const lens = arr.map(lenOf);
                const firstPos = posOf(arr[0]);
                const lastPos = posOf(arr[arr.length - 1]);
                const span = (lastPos + lens[lens.length - 1]) - firstPos;
                const totalLen = lens.reduce((s, v) => s + v, 0);
                const gap = (span - totalLen) / (arr.length - 1);
                this.onSettingCommit();
                let cursor = firstPos;
                arr.forEach((f, i) => {
                    f[horiz ? 'x' : 'y'] = cursor;
                    cursor += lens[i] + gap;
                });
            } else {
                const sameW = nw(sel[0]) || 0.3;
                const sameH = nh(sel[0]) || 0.3;
                const maps = {
                    left: f => { f.x = L; },
                    right: f => { f.x = R - nw(f); },
                    hcenter: f => { f.x = CX - nw(f) / 2; },
                    top: f => { f.y = T; },
                    bottom: f => { f.y = B - nh(f); },
                    vcenter: f => { f.y = CY - nh(f) / 2; },
                    'same-w': f => { const cx = nx(f) + nw(f) / 2; f.w = sameW; f.x = cx - f.w / 2; },
                    'same-h': f => { const cy = ny(f) + nh(f) / 2; f.h = sameH; f.y = cy - f.h / 2; },
                    fill: f => { f.x = 0; f.y = 0; f.w = 1; f.h = 1; }
                };
                if (!maps[action]) return false;
                this.onSettingCommit();
                sel.forEach(maps[action]);
            }
            const labels = {
                left: single ? '已左对齐到画布' : '已左对齐',
                right: single ? '已右对齐到画布' : '已右对齐',
                hcenter: single ? '已在画布水平居中' : '已水平居中',
                top: single ? '已顶对齐到画布' : '已顶对齐',
                bottom: single ? '已底对齐到画布' : '已底对齐',
                vcenter: single ? '已在画布垂直居中' : '已垂直居中',
                'dist-h': '已水平等距排列',
                'dist-v': '已垂直等距排列',
                'same-w': '已统一框宽',
                'same-h': '已统一框高',
                fill: '已铺满画布',
                'fit-photo': '已按照片比例适配框高'
            };
            this.saveCurrentTemplate();
            this.scheduleRender(true);
            if (this.syncFramePropsUI) this.syncFramePropsUI();
            this.setStatus((labels[action] || '已调整照片框') + `（${sel.length} 个）`);
            return true;
        },

        /* ══ 命中检测（设计室模式下照片框位于元素之下，由 pickElement 统一排序） ══ */
        hitTestFrames(pt) {
            if (!this.boardEnabled()) return null;
            const frames = this.boardFrames();
            const cv = this.dom && this.dom.canvas;
            if (!frames.length || !cv) return null;
            const cw = cv.width || 1, ch = cv.height || 1;
            // 按 z 从高到低找
            const ordered = frames.map((f, i) => ({ f, i })).sort((a, c) => (Number(c.f.z) || 0) - (Number(a.f.z) || 0) || c.i - a.i);
            for (const { f } of ordered) {
                if (!f || f.hidden) continue;
                const cx = (Number(f.x) + Number(f.w) / 2) * cw;
                const cy = (Number(f.y) + Number(f.h) / 2) * ch;
                const hw = Number(f.w) * cw / 2, hh = Number(f.h) * ch / 2;
                const rot = -(Number(f.rot) || 0) * Math.PI / 180;
                const dx = pt.x - cx, dy = pt.y - cy;
                const lx = dx * Math.cos(rot) - dy * Math.sin(rot);
                const ly = dx * Math.sin(rot) + dy * Math.cos(rot);
                if (Math.abs(lx) <= hw && Math.abs(ly) <= hh) {
                    return { kind: 'frame', obj: f, x0: cx, y0: cy, z: -1000 + (Number(f.z) || 0) };
                }
            }
            return null;
        },

        /* ══ 设计室面板 ══ */
        refreshBoardUI() {
            const on = this.boardEnabled();
            if (typeof this.syncPhotoDrawerEntry === 'function') this.syncPhotoDrawerEntry();
            // 设计室开关移到左轨（像拼图 / 切图一样是模式按钮）；右栏只保留设计室内的比例 / 底色等选项
            const railBtn = $('btnTaskBoard');
            if (railBtn) {
                railBtn.classList.toggle('on', on);
                railBtn.setAttribute('aria-pressed', on ? 'true' : 'false');
            }
            const grp = $('grpBoardMode');
            if (grp) grp.hidden = !on;
            const box = $('boardOpts');
            if (box) box.hidden = !on;
            if (typeof this._syncCanvasContextTitle === 'function') this._syncCanvasContextTitle();
            const b = this.boardOf(false);
            if (b) {
                const sel = $('cbBoardRatio');
                if (sel && sel.value !== b.ratio) sel.value = b.ratio;
                const col = $('cpBoardBg');
                if (col && col.value !== b.bgColor) col.value = b.bgColor;
            }
            const cnt = $('boardFrameCount');
            if (cnt) cnt.textContent = on ? `照片框 ${this.boardFrames().length} 个` : '';
        },
        // 照片框属性区：仅在选中单个/多个照片框时显示
        syncFramePropsUI() {
            const sel = (this.selectedEls || []).filter(s => s.kind === 'frame');
            const box = $('grpFrameProps');
            const generic = $('grpElGeneric');
            const has = sel.length > 0;
            if (box) box.hidden = !has;
            if (generic) generic.hidden = has;
            if (!has) return;
            const f = sel[0].obj;
            const setV = (id, v) => { const el = $(id); if (el && String(el.value) !== String(v)) el.value = v; };
            setV('cbFrameFit', f.fit === 'contain' ? 'contain' : 'cover');
            setV('slFrameZoom', Math.round((Number(f.zoom) || 1) * 100));
            if ($('lblFrameZoom')) $('lblFrameZoom').textContent = Math.round((Number(f.zoom) || 1) * 100) + '%';
            setV('slFrameOffX', Math.round((Number(f.offsetX) || 0) * 100));
            setV('slFrameOffY', Math.round((Number(f.offsetY) || 0) * 100));
            setV('slFrameRadius', Math.round((Number(f.radius) || 0) * 100));
            if ($('lblFrameRadius')) $('lblFrameRadius').textContent = Math.round((Number(f.radius) || 0) * 100) + '%';
            setV('slFrameBorder', Math.round((Number(f.border && f.border.width) || 0) * 1000));
            if ($('lblFrameBorder')) $('lblFrameBorder').textContent = Math.round((Number(f.border && f.border.width) || 0) * 1000) / 10 + '%';
            setV('cpFrameBorder', (f.border && f.border.color) || '#ffffff');
            const sh = $('cbFrameShadow');
            if (sh) sh.checked = !(f.shadow && (f.shadow.enabled === 0 || f.shadow.enabled === false));
            setV('slFrameRot', Math.round((((Number(f.rot) || 0) % 360) + 360) % 360));
            setV('slFrameOpacity', Math.round(f.opacity == null ? 100 : Number(f.opacity)));
            if ($('lblFrameOpacity')) $('lblFrameOpacity').textContent = Math.round(f.opacity == null ? 100 : Number(f.opacity)) + '%';
            if ($('lblFrameRot')) $('lblFrameRot').textContent = Math.round((((Number(f.rot) || 0) % 360) + 360) % 360) + '°';
            // 对齐基准说明 + 按钮可用态：单选按画布，多选按选区；等距需 ≥3 个、统一尺寸需 ≥2 个
            const hint = $('frameAlignHint');
            if (hint) hint.textContent = sel.length > 1 ? `（按选区 ${sel.length} 个）` : '（按画布）';
            [['btnFrameDistH', sel.length < 3], ['btnFrameDistV', sel.length < 3],
                ['btnFrameSameW', sel.length < 2], ['btnFrameSameH', sel.length < 2]].forEach(([id, off]) => {
                const el = $(id);
                if (el) el.disabled = !!off;
            });
        },

        /* ══ 初始化 ══ */
        initBoard() {
            // 左轨「设计室」：进入 / 再点退出；进入时先回到画布属性上下文，照片库自动接管左栏（加照片框）
            const railBoard = $('btnTaskBoard');
            if (railBoard) {
                railBoard.addEventListener('click', () => {
                    if (this._exporting) { this.setStatus('正在导出，完成后再切换'); return; }
                    if (this.boardEnabled()) {
                        this.setBoardMode(false);
                        // 照片框属性随设计室一起离场：右栏回到「属性 · 画布与照片」
                        if (this._activeTab === 'logo' || this._activeTab === 'text') this.switchTab('canvas');
                        return;
                    }
                    if (!this.image) { this.setStatus('先导入一张照片再进设计室'); return; }
                    if (this._activeTab !== 'canvas' && typeof this.switchTab === 'function') this.switchTab('canvas');
                    this.setBoardMode(true);
                });
            }
            if ($('cbBoardRatio')) $('cbBoardRatio').addEventListener('change', (e) => {
                if (!this.boardEnabled()) return;
                // 不能只改 ratio：坐标是归一化的，直接切会把照片框拉伸变形
                this.boardSetRatio(e.target.value || '4:5');
            });
            if ($('cpBoardBg')) $('cpBoardBg').addEventListener('input', (e) => {
                if (!this.boardEnabled()) return;
                const b = this.boardOf(true);
                b.bgColor = e.target.value || '#ffffff';
                this.saveCurrentTemplate();
                this.scheduleRender();
            });
            if ($('btnBoardAddPhoto')) $('btnBoardAddPhoto').addEventListener('click', () => {
                if (!this.boardEnabled()) return;
                if (this.setSideMode) this.setSideMode('photo', { activateTab: false });
                this.setStatus('点左侧照片即可放入设计室');
            });

            // 照片框属性
            const upd = (fn, discrete) => {
                const sel = (this.selectedEls || []).filter(s => s.kind === 'frame');
                if (!sel.length) return;
                if (discrete) this.onSettingCommit();
                sel.forEach(s => fn(s.obj));
                this.saveCurrentTemplate();
                this.scheduleRender(true);
                this.syncFramePropsUI();
            };
            if ($('cbFrameFit')) $('cbFrameFit').addEventListener('change', (e) => upd(f => { f.fit = e.target.value === 'contain' ? 'contain' : 'cover'; }, true));
            const bindRng = (id, fn, live) => {
                const el = $(id);
                if (!el) return;
                const h = () => { upd((f) => fn(f, parseFloat(el.value)), false); if (live) live(parseFloat(el.value)); };
                el.addEventListener('input', h);
            };
            bindRng('slFrameZoom', (f, v) => { f.zoom = clampN(v / 100, 0.1, 5); }, v => { if ($('lblFrameZoom')) $('lblFrameZoom').textContent = Math.round(v) + '%'; });
            bindRng('slFrameOffX', (f, v) => { f.offsetX = clampN(v / 100, -1, 1); });
            bindRng('slFrameOffY', (f, v) => { f.offsetY = clampN(v / 100, -1, 1); });
            bindRng('slFrameRadius', (f, v) => { f.radius = clampN(v / 100, 0, 0.5); }, v => { if ($('lblFrameRadius')) $('lblFrameRadius').textContent = Math.round(v) + '%'; });
            bindRng('slFrameBorder', (f, v) => {
                f.border = f.border || { color: '#ffffff', width: 0 };
                f.border.width = clampN(v / 1000, 0, 0.2);
            }, v => { if ($('lblFrameBorder')) $('lblFrameBorder').textContent = (Math.round(v) / 10) + '%'; });
            bindRng('slFrameRot', (f, v) => { f.rot = ((v % 360) + 360) % 360; }, v => { if ($('lblFrameRot')) $('lblFrameRot').textContent = Math.round(v) + '°'; });
            bindRng('slFrameOpacity', (f, v) => { f.opacity = clampN(v, 0, 100); }, v => { if ($('lblFrameOpacity')) $('lblFrameOpacity').textContent = Math.round(v) + '%'; });
            if ($('cpFrameBorder')) $('cpFrameBorder').addEventListener('input', (e) => upd(f => {
                f.border = f.border || { color: '#ffffff', width: 0 };
                f.border.color = e.target.value;
            }, false));
            if ($('cbFrameShadow')) $('cbFrameShadow').addEventListener('change', (e) => upd(f => {
                f.shadow = f.shadow || { blur: 0.018, offsetY: 0.01, opacity: 0.32 };
                f.shadow.enabled = e.target.checked ? 1 : 0;
            }, true));
            const bindBtn = (id, fn) => { const el = $(id); if (el) el.addEventListener('click', fn); };
            bindBtn('btnFrameTop', () => this.boardMoveFrameZ('top'));
            bindBtn('btnFrameUp', () => this.boardMoveFrameZ('up'));
            bindBtn('btnFrameDown', () => this.boardMoveFrameZ('down'));
            bindBtn('btnFrameBottom', () => this.boardMoveFrameZ('bottom'));
            bindBtn('btnFrameRemove', () => {
                const sel = (this.selectedEls || []).filter(s => s.kind === 'frame').map(s => s.obj);
                if (sel.length) this.boardRemoveFrames(sel);
                else this.setStatus('请先选中照片框');
            });
            // 对齐 / 分布 / 尺寸
            const bindArrange = (id, action) => bindBtn(id, () => this.boardArrangeFrames(action));
            bindArrange('btnFrameAlignL', 'left');
            bindArrange('btnFrameAlignHC', 'hcenter');
            bindArrange('btnFrameAlignR', 'right');
            bindArrange('btnFrameAlignT', 'top');
            bindArrange('btnFrameAlignVC', 'vcenter');
            bindArrange('btnFrameAlignB', 'bottom');
            bindArrange('btnFrameDistH', 'dist-h');
            bindArrange('btnFrameDistV', 'dist-v');
            bindArrange('btnFrameSameW', 'same-w');
            bindArrange('btnFrameSameH', 'same-h');
            bindArrange('btnFrameFill', 'fill');
            bindArrange('btnFrameFitPhoto', 'fit-photo');

            this.refreshBoardUI();
        }
    });
})();
