'use strict';
/* 机型驱动预设的专属参数面板（机身剪影角标 / 机身档案卡 / 器材进化轴 / 参数刻度尺）。
 *
 * 预设 JSON 自带 presetParams：一组 group → items（range 滑块 / text 文字框），
 * 每个 item 用 bind 声明改动落到哪些图层、怎么落（op + 系数 k）。
 * 面板在右栏「边框」子页里按当前模板动态生成，与经典 layerList 的 5 个图层组互斥。
 *
 * 为什么按「增量」写回而不是每次从 base 重算：
 *  - aiLayers 同时是画布元素面板的数据源，用户可以拖动机身/文字；重算会把拖动吃掉。
 *  - 增量：scale 乘 new/old、move 加 (new-old)*k、text/opacity/radius 是绝对值；
 *    拖动过的位置与滑块缩放可以叠加，改任意次结果都一致。
 *  - _ppBase 只在「恢复默认」时作为原始副本使用（首次接触该模板时懒抓一份）。
 */
(function () {
    const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
    const num5 = (v) => Math.round(Number(v) * 1e5) / 1e5;
    const esc = (s) => String(s == null ? '' : s)
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    const fmtVal = (it, v) => String(v) + (it.unit || '');

    function rolesOf(bind) {
        if (!bind) return [];
        return Array.isArray(bind.role) ? bind.role : [bind.role];
    }

    // 旋转类按钮读写图层的哪个角度字段：机身/槽位用 rotate，槽内照片用 photoRot
    //（photoRot 只转槽里的照片内容，槽位本身和机身不动——机内图独立调角度靠它）。
    function rotFieldOf(bind) {
        const b = Array.isArray(bind) ? bind[0] : bind;
        return b && b.op === 'photoRot' ? 'photoRot' : 'rotate';
    }

    function scaleLayer(l, ratio) {
        if (!l || !isFinite(ratio) || ratio === 1) return;
        if (l.type === 'rect' || l.type === 'image' || l.type === 'photo') {
            const x = Number(l.x) || 0, y = Number(l.y) || 0, w = Number(l.w) || 0, h = Number(l.h) || 0;
            const cx = x + w / 2, cy = y + h / 2;
            const nw = w * ratio, nh = h * ratio;
            l.w = num5(nw); l.h = num5(nh);
            l.x = num5(cx - nw / 2); l.y = num5(cy - nh / 2);
        } else if (l.type === 'circle') {
            l.r = num5((Number(l.r) || 0) * ratio);
        } else if (l.type === 'line') {
            const x1 = Number(l.x1) || 0, y1 = Number(l.y1) || 0, x2 = Number(l.x2) || 0, y2 = Number(l.y2) || 0;
            const mx = (x1 + x2) / 2, my = (y1 + y2) / 2;
            l.x1 = num5(mx + (x1 - mx) * ratio); l.x2 = num5(mx + (x2 - mx) * ratio);
            l.y1 = num5(my + (y1 - my) * ratio); l.y2 = num5(my + (y2 - my) * ratio);
        } else if (l.type === 'text') {
            l.size = num5((Number(l.size) || 0) * ratio);
        }
    }

    function shiftLayer(l, dx, dy) {
        if (!l) return;
        if (l.type === 'circle') {
            if (dx) l.cx = num5((Number(l.cx) || 0) + dx);
            if (dy) l.cy = num5((Number(l.cy) || 0) + dy);
        } else if (l.type === 'line') {
            if (dx) { l.x1 = num5((Number(l.x1) || 0) + dx); l.x2 = num5((Number(l.x2) || 0) + dx); }
            if (dy) { l.y1 = num5((Number(l.y1) || 0) + dy); l.y2 = num5((Number(l.y2) || 0) + dy); }
        } else {
            if (dx) l.x = num5((Number(l.x) || 0) + dx);
            if (dy) l.y = num5((Number(l.y) || 0) + dy);
        }
    }

    window.App = Object.assign(window.App || {}, {
        // 当前模板是否带合法 presetParams（并且确实有 aiLayers 可调）
        _ppSchema(t) {
            const pp = t && t.presetParams;
            if (!pp || !Array.isArray(pp.groups) || !pp.groups.length) return null;
            const layers = Array.isArray(t.aiLayers) ? t.aiLayers : (Array.isArray(t.layers) ? t.layers : []);
            if (!layers.length) return null;
            return pp;
        },

        _ppItemOf(pp, key) {
            for (const g of pp.groups) {
                for (const it of (g.items || [])) if (it && it.k === key) return it;
            }
            return null;
        },

        // 懒抓原始图层副本（恢复默认）与参数当前值表
        _ppEnsureState(t) {
            if (!t) return;
            if (!t._ppState || typeof t._ppState !== 'object' || Array.isArray(t._ppState)) t._ppState = {};
            if (!Array.isArray(t._ppBase)) {
                const layers = Array.isArray(t.aiLayers) ? t.aiLayers : [];
                t._ppBase = JSON.parse(JSON.stringify(layers));
            }
        },

        // 应用单个参数的增量：旧值 → 新值。bind 可为单个对象或多个（同一滑块联动多处，如剪影 + 屏幕照片透明度）
        _ppApplyBind(layers, bind, prev, val) {
            if (Array.isArray(bind)) { for (const b of bind) this._ppApplyBind(layers, b, prev, val); return; }
            const op = bind && bind.op;
            const k = Number(bind && bind.k);
            const roles = rolesOf(bind);
            const list = (layers || []).filter((l) => l && roles.indexOf(l.role) !== -1);
            if (!list.length || !op) return;
            if (op === 'text') {
                const s = String(val == null ? '' : val);
                list.forEach((l) => { l.text = s; });
                return;
            }
            if (op === 'opacity') {
                const a = clamp((Number(val) || 0) * (isFinite(k) ? k : 0.01), 0, 1);
                list.forEach((l) => { l.opacity = num5(a); });
                return;
            }
            if (op === 'radius') {
                const r = Math.max(0, (Number(val) || 0) * (isFinite(k) ? k : 0.0005));
                list.forEach((l) => { l.radius = num5(r); });
                return;
            }
            if (op === 'h') {
                const h = Math.max(0.0002, (Number(val) || 0) * (isFinite(k) ? k : 0.0004));
                list.forEach((l) => { l.h = num5(h); });
                return;
            }
            if (op === 'moveX' || op === 'moveY') {
                const d = ((Number(val) || 0) - (Number(prev) || 0)) * (isFinite(k) ? k : 0.002);
                if (!d) return;
                list.forEach((l) => shiftLayer(l, op === 'moveX' ? d : 0, op === 'moveY' ? d : 0));
                return;
            }
            if (op === 'fontScale') {
                const a = Number(prev), b = Number(val);
                const ratio = (a > 0 && b > 0) ? b / a : 1;
                if (!isFinite(ratio) || ratio === 1) return;
                list.forEach((l) => { if (l.type === 'text' && Number(l.size) > 0) l.size = num5(l.size * ratio); });
                return;
            }
            if (op === 'scale') {
                const a = Number(prev), b = Number(val);
                const ratio = (a > 0 && b > 0) ? b / a : 1;
                if (!isFinite(ratio) || ratio === 1) return;
                list.forEach((l) => scaleLayer(l, ratio));
                return;
            }
            // 直接写绝对值的三类：src（机身素材）/ fill（背景色）/ fit（照片适配）。
            // 与 text/opacity 同族——每次把新值整体写进去，不做增量。
            if (op === 'src' || op === 'fill' || op === 'fit') {
                const s = String(val == null ? '' : val);
                list.forEach((l) => { l[op] = s; });
                return;
            }
            // 旋转：把角度（度）写到图层的 rotate；0 = 正立。
            if (op === 'rotate') {
                list.forEach((l) => { l.rotate = Number(val) || 0; });
                return;
            }
            // 槽内照片角度：只转槽里的照片内容（drawPhoto 的 photoRot），槽位/机身不动。
            if (op === 'photoRot') {
                const deg = ((Math.round((Number(val) || 0) / 90) * 90) % 360 + 360) % 360;
                list.forEach((l) => { l.photoRot = deg; });
                return;
            }
            // 照片取景：缩放倍数（100 = 原始大小）与槽内偏移（-100..100 → -1..1，0 = 居中）。
            // 与 drawPhoto 里的 slot.zoom / offsetX / offsetY 同口径。
            if (op === 'zoom') {
                const z = clamp((Number(val) || 100) / 100, 0.2, 6);
                list.forEach((l) => { l.zoom = num5(z); });
                return;
            }
            if (op === 'offsetX' || op === 'offsetY') {
                const off = clamp((Number(val) || 0) / 100, -1, 1);
                list.forEach((l) => { l[op] = num5(off); });
                return;
            }
            // 机身屏幕槽（link 层）的独立微调：大小绕槽心缩放、左右/上下按机身宽高比例平移。
            // 结果存在 link.sc / link.du / link.dv 上，syncPresetLinkedLayers 统一算位置，
            // 拖动主机身、缩放机身、旋转时都不会把这层微调冲掉。
            if (op === 'slotScale') {
                const sc = clamp((Number(val) || 100) / 100, 0.3, 3);
                list.forEach((l) => { if (l.link) l.link.sc = num5(sc); });
                return;
            }
            if (op === 'slotX' || op === 'slotY') {
                const kk = isFinite(k) ? k : 0.001;
                const d = clamp(Number(val) || 0, -100, 100) * kk;
                list.forEach((l) => { if (l.link) l.link[op === 'slotX' ? 'du' : 'dv'] = num5(d); });
                return;
            }
        },

        // ── 机型下拉的数据源：直接复用机型面板已经加载好的库 ──
        // _deviceAll() 是懒加载的（refreshDevices 之后才有），冷启动可能为空；
        // 这里返回空数组，refreshPresetParams 会在库到位后由 syncDeviceState 再刷一次。
        // hole：从这台机型自己的模板里反推「屏幕洞」占机身图的比例（photo 相对 image），
        // 换机型时用它重算机身屏幕槽的 link——不同机型的屏幕位置/大小本来就不一样。
        _ppDeviceHole(tpl) {
            const layers = tpl && Array.isArray(tpl.layers) ? tpl.layers
                : (tpl && Array.isArray(tpl.aiLayers) ? tpl.aiLayers : null);
            if (!layers) return null;
            const img = layers.find((l) => l && l.type === 'image' && Number(l.w) > 0 && Number(l.h) > 0);
            const hole = layers.find((l) => l && l.type === 'photo');
            if (!img || !hole) return null;
            const u = (Number(hole.x) - Number(img.x)) / Number(img.w);
            const v = (Number(hole.y) - Number(img.y)) / Number(img.h);
            const uw = Number(hole.w) / Number(img.w);
            const vh = Number(hole.h) / Number(img.h);
            if (![u, v, uw, vh].every((n) => isFinite(n)) || !(uw > 0) || !(vh > 0)) return null;
            return { u: num5(clamp(u, -0.5, 1.5)), v: num5(clamp(v, -0.5, 1.5)), uw: num5(uw), vh: num5(vh) };
        },

        _ppDeviceOptions() {
            const all = (typeof this._deviceAll === 'function') ? this._deviceAll() : [];
            return all.filter((d) => d && d.id && !d.broken).map((d) => {
                const model = String(d.model || d.name || d.id);
                const brand = String(d.brand || '');
                // 机型名：优先清理掉「机型卡片 · 」这类模板前缀，拿不到就用 品牌 + 型号。
                const clean = String(d.name || '').replace(/^机型卡片\s*[·:：-]?\s*/, '').trim();
                const name = clean || (brand ? brand + ' ' + model : model);
                return {
                    id: String(d.id),
                    model,
                    name,
                    brand,
                    category: String(d.category || ''),
                    asset: String(d.asset || ''),
                    size: d.size || null,
                    hole: this._ppDeviceHole(d.template),
                    // 天生竖着的机型（遥控器/手机/Osmo Pocket）：不随照片横竖转向。
                    preferNativeOrientation: !!d.preferNativeOrientation
                };
            });
        },

        // 竖素材要躺进横槽（或反之）：转 90°，并把图层的 w/h 互换、中心不动。
        // 关键：rotatedBox 会把转过 90° 的框视觉宽高互换，所以只有「内部绘图框」
        // 换成竖的，视觉占位才仍是原来的横槽；直接 rotate 而不换 w/h 会把竖图压扁。
        // 用 _ppRotated 记是否处于交换态，换回横素材时能恢复用户缩放后的尺寸。
        _ppOrientToSlot(layer, size) {
            if (!layer) return 0;
            const iw = size && Number(size.w), ih = size && Number(size.h);
            if (!(iw > 0 && ih > 0)) { layer.rotate = 0; return 0; }
            const slotLandscape = (Number(layer.w) || 0) >= (Number(layer.h) || 0);
            // 若已处于交换态，当前 w/h 是交换后的，判定要用交换前的方向
            const wasRotated = !!layer._ppRotated;
            const baseLandscape = wasRotated ? !slotLandscape : slotLandscape;
            const imgLandscape = iw >= ih;
            const need = baseLandscape !== imgLandscape;
            if (need !== wasRotated) {
                const cx = (Number(layer.x) || 0) + (Number(layer.w) || 0) / 2;
                const cy = (Number(layer.y) || 0) + (Number(layer.h) || 0) / 2;
                const w = Number(layer.w) || 0, h = Number(layer.h) || 0;
                layer.w = num5(h); layer.h = num5(w);
                layer.x = num5(cx - h / 2); layer.y = num5(cy - w / 2);
                layer._ppRotated = need;
            }
            layer.rotate = need ? 90 : 0;
            return need ? 90 : 0;
        },

        // 选中一台机型：把机身素材 src、机型文字、自动旋转角一次性写进对应图层。
        // bind 形状：{ gear:'gear', name:'model', nameField:'model'|'name', screen:'gearScreen' }
        // 一个预设可有多台（进化轴 cam1/2/3），各自对应一个 device item。
        _ppApplyDevice(key, deviceId, opts) {
            const t = this.template;
            const pp = this._ppSchema(t);
            if (!pp || !key) return false;
            const it = this._ppItemOf(pp, key);
            const b = it && it.bind;
            if (!b || !b.gear) return false;
            const o = opts || {};
            const id = String(deviceId || '');
            const d = id ? this._ppDeviceOptions().find((x) => x.id === id) : null;
            const layers = Array.isArray(t.aiLayers) ? t.aiLayers : [];
            const gear = layers.find((l) => l && l.role === b.gear);
            if (!gear) return false;
            this._ppEnsureState(t);
            const begin = !o.silent && this.beginGesture;
            if (begin) begin();
            const screenL = b.screen ? layers.find((l) => l && l.role === b.screen) : null;
            if (d) {
                // asset 才是抠好底的机身图；缺省按 id 拼（与 readDeviceLib 的兜底一致）。
                const src = d.asset || ('assets/devices/' + d.id + '.webp');
                // 自建机型的 asset 是 qfasset: 协议地址，直接可用；不要二次拼路径。
                gear.src = src;
                // 自动竖放中换机型：先退出竖放布局，把横放基准几何还回去，再按新素材定向。
                if (t._ppGearOrient && t._ppGearOrient[gear.role]) this._ppExitGearOrient(t, gear.role);
                if (o.autoRotate !== false) this._ppOrientToSlot(gear, d.size);
                // 机身屏幕槽：按这台机型自己的洞位重算 link。每台相机的屏幕在机身上的
                // 位置/大小都不同，不自适应的话换机型后屏幕图一定错位。
                if (screenL) {
                    if (!screenL.link || typeof screenL.link !== 'object') screenL.link = {};
                    screenL.link.role = b.gear;
                    if (d.hole) {
                        screenL.link.u = d.hole.u;
                        screenL.link.v = d.hole.v;
                        screenL.link.uw = d.hole.uw;
                        screenL.link.vh = d.hole.vh;
                    }
                    // 换机型 = 换屏幕几何：手工微调的屏幕槽/取景清回默认，与洞位重算同源。
                    delete screenL.link.sc;
                    delete screenL.link.du;
                    delete screenL.link.dv;
                    delete screenL.zoom;
                    delete screenL.offsetX;
                    delete screenL.offsetY;
                    delete screenL.photoRot;
                    this._ppResetScreenState(t, pp, b.screen);
                }
                const nameRole = b.name;
                const nameLayer = nameRole ? layers.find((l) => l && l.role === nameRole) : null;
                if (nameLayer) {
                    let nm = (b.nameField === 'name' ? (d.name || d.model) : (d.model || d.name));
                    // 品牌字标：引擎只对文字开头的品牌词换厂商字体/色。若机型库的 name
                    // 只有型号（例如 "Z6III"），补上品牌前缀，换机型后品牌色才不会消失。
                    const brandTxt = String(d.brand || '').trim();
                    const startsBrand = brandTxt &&
                        String(nm || '').trim().slice(0, brandTxt.length).toUpperCase() === brandTxt.toUpperCase();
                    if (nm && nameLayer.brandStyle && brandTxt && !startsBrand) {
                        nm = brandTxt + ' ' + nm;
                    }
                    if (nm) {
                        nameLayer.text = nm;
                        // 面板「机型文字」输入框与 _ppState 同源，不同步的话下拉换了机型、
                        // 右侧还停在预设写死的 SONY A7 II。
                        this._ppSetTextState(t, pp, nameRole, nm);
                    }
                }
                // 副标题带画幅（FULL FRAME · 24.3MP）时跟着机型 category 换前缀。
                if (d.category) this._ppSyncSubFormat(t, pp, layers, d.category);
                t._ppState[key] = id;
                if (d.size) t._ppState[key + '_size'] = d.size;
            } else {
                // 空选（"不指定机型"）：只清 src，不猜路径；文字保留用户当前输入。
                gear.src = '';
                t._ppState[key] = id;
            }
            // 旧代码这里写成 `if (d && gear.link)`——gear 层根本没有 link，同步永远不跑。
            // 先按当前照片横竖决定机身竖放/横放（竖图转 90° + 竖放版式），再联动屏幕槽。
            this._ppSyncBodyOrient({ silent: true, noSave: true });
            this.syncPresetLinkedLayers(t);
            if (this.saveCurrentTemplate) this.saveCurrentTemplate();
            if (this.scheduleRender) this.scheduleRender(true);
            if (begin && this.endGesture) this.endGesture();
            if (!o.silent && this.refreshPresetParams) this.refreshPresetParams();
            return true;
        },

        // 把绑到某个文字图层的 text 控件状态改成当前值（让面板输入框跟着显示）。
        _ppSetTextState(t, pp, role, text) {
            if (!t || !pp || !role) return;
            const roles = Array.isArray(role) ? role : [role];
            for (const g of (pp.groups || [])) {
                for (const it of (g.items || [])) {
                    if (!it || it.type !== 'text' || !it.bind || it.bind.op !== 'text') continue;
                    if (!rolesOf(it.bind).some((r) => roles.indexOf(r) !== -1)) continue;
                    t._ppState[it.k] = text;
                }
            }
        },

        // 副标题（role:'sub'）里的画幅前缀跟随机型 category 走，保留「· 24.3MP」这类后缀。
        _ppSyncSubFormat(t, pp, layers, category) {
            const fmtMap = {
                '全画幅': 'FULL FRAME', 'APS-C': 'APS-C', '中画幅': 'MEDIUM FORMAT',
                'M43': 'MICRO 4/3', 'Vlog': 'VLOG', '卡片': 'COMPACT'
            };
            const fmt = fmtMap[String(category || '')];
            if (!fmt) return false;
            let changed = false;
            for (const g of (pp.groups || [])) {
                for (const it of (g.items || [])) {
                    if (!it || it.type !== 'text' || !it.bind || it.bind.op !== 'text') continue;
                    const roles = rolesOf(it.bind);
                    if (roles.indexOf('sub') === -1) continue;
                    const layer = layers.find((l) => l && l.role === 'sub')
                        || layers.find((l) => l && roles.indexOf(l.role) !== -1);
                    if (!layer) continue;
                    const cur = String(layer.text == null ? '' : layer.text);
                    const tail = cur.split('·').slice(1).join('·').trim();
                    const next = tail ? (fmt + ' · ' + tail) : fmt;
                    if (layer.text !== next) { layer.text = next; changed = true; }
                    t._ppState[it.k] = next;
                }
            }
            return changed;
        },

        // 换机型时清掉屏幕独立调节的状态（取景缩放/偏移、屏幕槽大小/微调），
        // 让新机型的洞位从干净状态起算；面板控件随之回默认。
        _ppResetScreenState(t, pp, screenRole) {
            if (!t || !t._ppState || !pp || !screenRole) return;
            const ops = ['zoom', 'offsetX', 'offsetY', 'slotScale', 'slotX', 'slotY', 'photoRot'];
            const hit = (bind) => !!bind && ops.indexOf(bind.op) !== -1
                && rolesOf(bind).indexOf(screenRole) !== -1;
            for (const g of (pp.groups || [])) {
                for (const it of (g.items || [])) {
                    if (!it || !it.k || !it.bind) continue;
                    const list = Array.isArray(it.bind) ? it.bind : [it.bind];
                    if (list.some(hit)) delete t._ppState[it.k];
                }
            }
        },

        // 逐台机身旋转（机型下拉旁的旋转按钮）：每次 +90°，读图层当前角度累加，
        // 所以和「机身旋转 0/90/180/270」那组按钮永远同源、不会互相打架。
        // 只转这一台（进化轴 cam1/2/3 可各自转），机身屏幕槽跟着一起转。
        _ppRotateDevice(key, delta) {
            const t = this.template;
            const pp = this._ppSchema(t);
            if (!pp || !key) return false;
            const it = this._ppItemOf(pp, key);
            const b = it && it.bind;
            if (!b || !b.gear) return false;
            const layers = Array.isArray(t.aiLayers) ? t.aiLayers : [];
            const gear = layers.find((l) => l && l.role === b.gear);
            if (!gear) return false;
            this._ppEnsureState(t);
            const begin = this.beginGesture;
            if (begin) begin();
            const cur = Number(gear.rotate) || 0;
            // 自动竖放状态下手动转机身：先退出竖放布局（还原横放几何），再接着往下转。
            if (t._ppGearOrient && t._ppGearOrient[gear.role]) this._ppExitGearOrient(t, gear.role);
            gear.rotate = ((Math.round(cur / 90) * 90 + (Number(delta) || 90)) % 360 + 360) % 360;
            this.syncPresetLinkedLayers(t);
            if (this.saveCurrentTemplate) this.saveCurrentTemplate();
            if (this.scheduleRender) this.scheduleRender(true);
            if (this.endGesture) this.endGesture();
            if (this.refreshPresetParams) this.refreshPresetParams();
            return true;
        },

        // 套用预设 / 导入照片时按当前照片 EXIF 找机型，自动填进 device item。
        // 命中歧义（并列）就不填——套错机身比不套更糟，与机型卡片同一原则。
        // 多机身预设（器材进化轴 cam1/2/3）是「按年份展示不同机型」的版式：一张照片
        // 的 EXIF 只代表其中一台，灌进所有下拉框会把三台刷成同一型号、毁掉时间轴。
        // 因此这类预设默认不做 EXIF 自动匹配，保留各槽位自带机型；确有需要让某一台
        // 跟随 EXIF 的，在该 device item 上显式写 autoMatch:true。
        _ppAutoMatchDevice(opts) {
            const t = this.template;
            const pp = this._ppSchema(t);
            if (!pp || !t) return false;
            const o = opts || {};
            const ex = (this.image && this.image.exif) || {};
            if (!ex.make && !ex.model) return false;
            const devItems = [];
            for (const g of pp.groups) {
                for (const it of (g.items || [])) {
                    if (it && it.type === 'device' && it.bind && it.bind.gear) devItems.push(it);
                }
            }
            if (!devItems.length) return false;
            if (devItems.length > 1) {
                const targets = devItems.filter((it) => it.autoMatch === true);
                if (!targets.length) return false;
                devItems.length = 0;
                for (const it of targets) devItems.push(it);
            }
            const hit = (typeof this._deviceExifHit === 'function') ? this._deviceExifHit() : null;
            if (!hit || hit.ambiguous) return false;
            let changed = false;
            for (const it of devItems) {
                // 已经有明确机型（手动选过 / 上次存的）就不覆盖。
                const cur = t._ppState && t._ppState[it.k];
                if (cur && !o.force) continue;
                if (this._ppApplyDevice(it.k, hit.id, { silent: true })) changed = true;
            }
            if (changed && this.refreshPresetParams) this.refreshPresetParams();
            return changed;
        },

        // ── 机身随照片横竖自动转向（竖图 → 机身竖放，横图 → 机身横放）──
        // 当前照片是否竖向（按已按 EXIF 方向转正后的 w/h）；拿不到尺寸返回 null。
        _ppPhotoPortrait() {
            const im = this.image || null;
            if (!im) return null;
            let w = Number(im.w) || 0, h = Number(im.h) || 0;
            if (!(w > 0 && h > 0) && im.el) {
                w = Number(im.el.naturalWidth) || 0; h = Number(im.el.naturalHeight) || 0;
            }
            if (!(w > 0 && h > 0)) return null;
            return h > w;
        },

        // 退出竖放：把进入竖放前保存的横放几何/角度原样还回去（不做增量，避免反复切换漂移）。
        _ppExitGearOrient(t, role) {
            const map = t && t._ppGearOrient;
            const st = map && map[role];
            if (!st || !st.base) return false;
            const layers = Array.isArray(t.aiLayers) ? t.aiLayers : [];
            const gear = layers.find((l) => l && l.role === role);
            if (gear) {
                gear.x = st.base.x; gear.y = st.base.y;
                gear.w = st.base.w; gear.h = st.base.h;
                gear.rotate = st.base.rotate;
            }
            delete map[role];
            return true;
        },

        // 进入竖放：记下当前横放几何，再按图层上的 portraitBox（竖放时的视觉框，归一化
        // x/y/w/h）反推未旋转前的图层框——90°/270° 旋转会互换视觉宽高，0°/180° 则不换。
        // 屏幕槽 link 不变，随后 syncPresetLinkedLayers 会随机身中心一起转过去。
        _ppEnterGearOrient(t, gear) {
            const r = (window.AiLayers && typeof window.AiLayers.parseCanvasRatio === 'function'
                && window.AiLayers.parseCanvasRatio(t.canvasRatio)) || (2 / 3);
            const map = (t._ppGearOrient = t._ppGearOrient || {});
            const baseRot = (((Number(gear.rotate) || 0) % 360) + 360) % 360;
            const base = { x: gear.x, y: gear.y, w: gear.w, h: gear.h, rotate: baseRot };
            const tr = (baseRot + 90) % 360;
            const pb = gear.portraitBox;
            if (pb && [pb.x, pb.y, pb.w, pb.h].every((v) => isFinite(Number(v))) && Number(pb.w) > 0 && Number(pb.h) > 0) {
                const vx = Number(pb.x), vy = Number(pb.y), vw = Number(pb.w), vh = Number(pb.h);
                const cx = vx + vw / 2, cy = vy + vh / 2;
                let lw, lh;
                if (tr === 90 || tr === 270) { lw = vh / r; lh = vw * r; } else { lw = vw; lh = vh; }
                gear.w = num5(lw); gear.h = num5(lh);
                gear.x = num5(cx - lw / 2); gear.y = num5(cy - lh / 2);
                gear.rotate = tr;
            } else {
                // 没有竖放版式数据的机身：只原地转 90°，中心与尺寸不动。
                gear.rotate = tr;
            }
            map[gear.role] = { base };
            return true;
        },

        // 按当前照片横竖同步所有机身：竖图 → 竖放（转 90° + portraitBox 版式）；横图 → 横放还原。
        // 状态挂在模板 t._ppGearOrient 上随模板保存/撤销快照一起走，重复调用不会二次缩放。
        _ppSyncBodyOrient(opts) {
            const t = this.template;
            const pp = this._ppSchema(t);
            if (!pp) return false;
            const o = opts || {};
            const portrait = this._ppPhotoPortrait();
            if (portrait === null) return false;
            this._ppEnsureState(t);
            const layers = Array.isArray(t.aiLayers) ? t.aiLayers : [];
            const devOptions = this._ppDeviceOptions();
            let changed = false;
            for (const g of (pp.groups || [])) {
                for (const it of (g.items || [])) {
                    if (!it || it.type !== 'device' || !it.bind || !it.bind.gear) continue;
                    const role = it.bind.gear;
                    const gear = layers.find((l) => l && l.role === role);
                    if (!gear) continue;
                    // 天生竖屏机型（遥控器/手机/Osmo Pocket）：不随照片横竖转向，强制横放基准。
                    const curId = t._ppState && t._ppState[it.k];
                    const dev = curId ? devOptions.find((x) => x.id === curId) : null;
                    const nativeOnly = !!(dev && dev.preferNativeOrientation);
                    const wantPortrait = portrait && !nativeOnly;
                    const st = t._ppGearOrient && t._ppGearOrient[role];
                    if (wantPortrait) {
                        if (!st) { this._ppEnterGearOrient(t, gear); changed = true; }
                    } else if (st) {
                        if (this._ppExitGearOrient(t, role)) changed = true;
                    }
                }
            }
            if (changed) {
                this.syncPresetLinkedLayers(t);
                if (!o.noSave && this.saveCurrentTemplate) this.saveCurrentTemplate();
                if (this.scheduleRender) this.scheduleRender(true);
                if (!o.silent && this.refreshPresetParams) this.refreshPresetParams();
            }
            return changed;
        },

        // 机身屏幕里的照片槽跟随机身图层：link = { role, u, v, uw, vh }（机身框内归一化矩形）。
        // 画布拖动 / 四角缩放 / 右侧滑块改完尺寸后都要调一次，否则小屏幕会和机身洞错位。
        // link.sc / du / dv 是屏幕槽的独立微调（绕槽心缩放、按机身宽高比例平移），
        // 在洞位基础上叠一层，换机型时由 _ppApplyDevice 清回默认。
        syncPresetLinkedLayers(tpl) {
            const t = tpl || this.template;
            const layers = t && Array.isArray(t.aiLayers) ? t.aiLayers : [];
            if (!layers.length) return;
            // 旋转在像素空间做：2:3 画布里归一化 x 的单位是画布宽的 1/3 大，必须先乘宽高比。
            const ratio = (window.AiLayers && typeof window.AiLayers.parseCanvasRatio === 'function'
                && window.AiLayers.parseCanvasRatio(t.canvasRatio)) || 1;
            for (const l of layers) {
                const lk = l && l.link;
                if (!lk || !lk.role) continue;
                const host = layers.find((x) => x && x.role === lk.role);
                if (!host) continue;
                const hw = Number(host.w) || 0, hh = Number(host.h) || 0;
                const sc = Number(lk.sc) > 0 ? Number(lk.sc) : 1;
                const du = Number(lk.du) || 0, dv = Number(lk.dv) || 0;
                const uw0 = Number(lk.uw) || 0, vh0 = Number(lk.vh) || 0;
                const uw = uw0 * sc, vh = vh0 * sc;
                const u = (Number(lk.u) || 0) + uw0 * (1 - sc) / 2 + du;
                const v = (Number(lk.v) || 0) + vh0 * (1 - sc) / 2 + dv;
                const lw = uw * hw, lh = vh * hh;
                const rot = ((Number(host.rotate) || 0) % 360 + 360) % 360;
                if (!rot) {
                    l.x = num5((Number(host.x) || 0) + u * hw);
                    l.y = num5((Number(host.y) || 0) + v * hh);
                    l.w = num5(lw); l.h = num5(lh);
                    l.rotate = 0;
                    continue;
                }
                // 机身转过角度：屏幕槽绕机身中心做像素空间同角度旋转（槽本身也带 rotate）。
                const cx = (Number(host.x) || 0) + hw / 2, cy = (Number(host.y) || 0) + hh / 2;
                const lcx = (Number(host.x) || 0) + u * hw + lw / 2;
                const lcy = (Number(host.y) || 0) + v * hh + lh / 2;
                const dx = (lcx - cx) * ratio, dy = (lcy - cy);
                const rad = rot * Math.PI / 180;
                const cos = Math.cos(rad), sin = Math.sin(rad);
                const ncx = cx + (dx * cos - dy * sin) / ratio;
                const ncy = cy + (dx * sin + dy * cos);
                l.x = num5(ncx - lw / 2); l.y = num5(ncy - lh / 2);
                l.w = num5(lw); l.h = num5(lh);
                l.rotate = rot;
            }
        },

        _ppApply(key, value) {
            const t = this.template;
            const pp = this._ppSchema(t);
            if (!pp) return false;
            const it = this._ppItemOf(pp, key);
            if (!it || !it.bind) return false;
            this._ppEnsureState(t);
            let prev = t._ppState[key] !== undefined ? t._ppState[key] : it.def;
            // 旋转类以图层当前角度为准（机型下拉旁的旋转按钮也能改它，避免状态脱节）
            if (it.type === 'rotate') {
                const roles = rolesOf(it.bind);
                const hit = (Array.isArray(t.aiLayers) ? t.aiLayers : []).find((l) => l && roles.indexOf(l.role) !== -1);
                const fld = rotFieldOf(it.bind);
                if (hit && hit[fld] != null) prev = Number(hit[fld]) || 0;
            }
            if (prev === value) return false;
            const layers = Array.isArray(t.aiLayers) ? t.aiLayers : (Array.isArray(t.layers) ? t.layers : []);
            // 自动竖放状态下手动拧机身（rotate 类控件）：先退出竖放布局（还原横放几何），
            // 再按用户选的角度转；下次切图/套预设会重新按照片横竖自动判定。
            if (it.type === 'rotate' && t._ppGearOrient) {
                const roles = rolesOf(it.bind);
                for (const g of (pp.groups || [])) {
                    for (const di of (g.items || [])) {
                        if (!di || di.type !== 'device' || !di.bind || !di.bind.gear) continue;
                        if (roles.indexOf(di.bind.gear) !== -1 && t._ppGearOrient[di.bind.gear]) {
                            this._ppExitGearOrient(t, di.bind.gear);
                        }
                    }
                }
            }
            this._ppApplyBind(layers, it.bind, prev, value);
            this.syncPresetLinkedLayers(t);
            t._ppState[key] = value;
            if (this.saveCurrentTemplate) this.saveCurrentTemplate();
            if (this.scheduleRender) this.scheduleRender(true);
            return true;
        },

        _ppReset() {
            const t = this.template;
            const pp = this._ppSchema(t);
            if (!pp) return;
            this._ppEnsureState(t);
            if (this.beginGesture) this.beginGesture();
            t.aiLayers = JSON.parse(JSON.stringify(t._ppBase));
            t._ppState = {};
            delete t._ppGearOrient;
            // 恢复默认后仍按当前照片横竖重新决定机身朝向（竖图仍竖放）。
            this._ppSyncBodyOrient({ silent: true, noSave: true });
            this.syncPresetLinkedLayers(t);
            if (this.saveCurrentTemplate) this.saveCurrentTemplate();
            if (this.scheduleRender) this.scheduleRender(true);
            if (this.endGesture) this.endGesture();
            this.refreshPresetParams();
            if (this.updateHistoryButtons) this.updateHistoryButtons();
        },

        _ppBuildHTML(t, pp) {
            const head = '<div class="pp-head">'
                + '<div><div class="pp-kicker">专属参数</div><div class="pp-head-title">' + esc(pp.title || t.templateName || '当前预设') + '</div></div>'
                + '<button type="button" class="mini-btn pp-reset" data-pp-reset title="把所有滑块与文字恢复为预设默认">恢复默认</button>'
                + '</div>';
            const groups = pp.groups.map((g) => {
                const rows = (g.items || []).map((it) => {
                    const id = 'pp_' + it.k;
                    if (it.type === 'range') {
                        return '<div class="param-row">'
                            + '<label for="' + id + '">' + esc(it.label) + '</label>'
                            + '<input type="range" id="' + id + '" class="ctl-rng" data-pp-key="' + esc(it.k) + '" data-pp-type="range"'
                            + ' min="' + esc(it.min) + '" max="' + esc(it.max) + '" step="' + esc(it.step) + '" value="' + esc(it.def) + '">'
                            + '<span class="pval" data-pp-out="' + esc(it.k) + '">' + esc(fmtVal(it, it.def)) + '</span>'
                            + '</div>';
                    }
                    if (it.type === 'device') {
                        // 机型下拉：优先按品牌分组，选项文字用「品牌 + 型号」，value 是 id。
                        const opts = this._ppDeviceOptions();
                        const cur = t._ppState && t._ppState[it.k] !== undefined ? t._ppState[it.k] : it.def;
                        const none = '<option value=""' + (cur ? '' : ' selected') + '>不指定机型</option>';
                        const body = opts.map((d) => {
                            const label = (d.brand ? d.brand + ' · ' : '') + d.model;
                            return '<option value="' + esc(d.id) + '"' + (d.id === cur ? ' selected' : '') + '>' + esc(label) + '</option>';
                        }).join('');
                        // 机型下拉旁配一颗旋转按钮：逐台机身 +90°，方便竖素材/摆位。
                        const gearRole = it.bind && it.bind.gear;
                        const gearL = gearRole ? (t.aiLayers || []).find((l) => l && l.role === gearRole) : null;
                        const curRot = gearL ? ((Number(gearL.rotate) || 0) % 360 + 360) % 360 : 0;
                        return '<div class="param-row pp-device">'
                            + '<label for="' + id + '">' + esc(it.label) + '</label>'
                            + '<select id="' + id + '" class="ctl-sel" data-pp-key="' + esc(it.k) + '" data-pp-type="device">'
                            + none + body + '</select>'
                            + (gearRole ? '<button type="button" class="mini-btn pp-dev-rot" data-pp-key="' + esc(it.k) + '" data-pp-type="devrot" title="机身旋转 90°（点一下转 90°）">↻ <span data-pp-rot-out="' + esc(it.k) + '">' + curRot + '°</span></button>' : '')
                            + '</div>';
                    }
                    if (it.type === 'color') {
                        const def = (t._ppState && t._ppState[it.k] !== undefined) ? t._ppState[it.k] : it.def;
                        return '<div class="param-row pp-color">'
                            + '<label for="' + id + '">' + esc(it.label) + '</label>'
                            + '<span class="pp-color-wrap"><input type="color" id="' + id + '" class="ctl-cl" data-pp-key="' + esc(it.k) + '" data-pp-type="color" value="' + esc(def) + '">'
                            + '<span class="pp-color-hex" data-pp-out="' + esc(it.k) + '">' + esc(String(def).toUpperCase()) + '</span></span>'
                            + '</div>';
                    }
                    if (it.type === 'select') {
                        const def = (t._ppState && t._ppState[it.k] !== undefined) ? t._ppState[it.k] : it.def;
                        const opts = (it.options || []).map((o) => {
                            const v = (o && o.v !== undefined) ? o.v : o;
                            const lb = (o && o.label) ? o.label : String(v);
                            return '<option value="' + esc(v) + '"' + (String(v) === String(def) ? ' selected' : '') + '>' + esc(lb) + '</option>';
                        }).join('');
                        return '<div class="param-row pp-select">'
                            + '<label for="' + id + '">' + esc(it.label) + '</label>'
                            + '<select id="' + id + '" class="ctl-sel" data-pp-key="' + esc(it.k) + '" data-pp-type="select">'
                            + opts + '</select>'
                            + '</div>';
                    }
                    if (it.type === 'rotate') {
                        const steps = it.steps || [0, 90, 180, 270];
                        const def = (t._ppState && t._ppState[it.k] !== undefined) ? t._ppState[it.k] : it.def;
                        const chips = steps.map((s) => '<button type="button" class="mini-btn pp-rot-btn' + (Number(s) === Number(def) ? ' on' : '') + '"'
                            + ' data-pp-key="' + esc(it.k) + '" data-pp-type="rotate" data-pp-val="' + esc(s) + '" title="旋转 ' + esc(s) + '°">' + esc(s) + '°</button>').join('');
                        return '<div class="param-row pp-rotate">'
                            + '<label>' + esc(it.label) + '</label>'
                            + '<span class="pp-rot-chips">' + chips + '</span>'
                            + '</div>';
                    }
                    return '<div class="param-row">'
                        + '<label for="' + id + '">' + esc(it.label) + '</label>'
                        + '<input type="text" id="' + id + '" class="ctl-tx" data-pp-key="' + esc(it.k) + '" data-pp-type="text"'
                        + ' maxlength="60" value="' + esc(it.def) + '">'
                        + '</div>';
                }).join('');
                return '<div class="param-group pp-group"><div class="pg-title">' + esc(g.title) + '</div>' + rows + '</div>';
            }).join('');
            return head + groups;
        },

        _ppSyncValues(t, pp) {
            const host = document.getElementById('presetParamPanel');
            if (!host) return;
            pp.groups.forEach((g) => (g.items || []).forEach((it) => {
                const v = t._ppState[it.k] !== undefined ? t._ppState[it.k] : it.def;
                if (it.type === 'rotate') {
                    // 旋转是一组按钮，逐个同步选中态（不受 activeElement 限制）
                    // 角度以绑定的图层为准：机型下拉旁的旋转按钮改了图层也能同步高亮
                    let v = t._ppState[it.k] !== undefined ? t._ppState[it.k] : it.def;
                    const roles = rolesOf(it.bind);
                    const hitL = (t.aiLayers || []).find((l) => l && roles.indexOf(l.role) !== -1);
                    const fld = rotFieldOf(it.bind);
                    if (hitL && hitL[fld] != null) v = Number(hitL[fld]) || 0;
                    host.querySelectorAll('[data-pp-type="rotate"][data-pp-key="' + it.k + '"]').forEach((b) => {
                        b.classList.toggle('on', Number(b.dataset.ppVal) === Number(v));
                    });
                    return;
                }
                if (it.type === 'device') {
                    const gearRole = it.bind && it.bind.gear;
                    const gearL = gearRole ? (t.aiLayers || []).find((l) => l && l.role === gearRole) : null;
                    const deg = gearL ? ((Number(gearL.rotate) || 0) % 360 + 360) % 360 : 0;
                    const out = host.querySelector('[data-pp-rot-out="' + it.k + '"]');
                    if (out) out.textContent = deg + '°';
                }
                const el = host.querySelector('[data-pp-key="' + it.k + '"]');
                if (!el) return;
                if (document.activeElement === el) return; // 正在输入/拖动的不回写，避免跳动
                if (it.type === 'range') {
                    el.value = v;
                    const out = host.querySelector('[data-pp-out="' + it.k + '"]');
                    if (out) out.textContent = fmtVal(it, v);
                } else if (it.type === 'color') {
                    el.value = v;
                    const out = host.querySelector('[data-pp-out="' + it.k + '"]');
                    if (out) out.textContent = String(v).toUpperCase();
                } else {
                    el.value = v;
                }
            }));
        },

        _ppBindEvents(host) {
            const commitLight = () => {
                if (this.saveCurrentTemplate) this.saveCurrentTemplate();
                if (this.scheduleRender) this.scheduleRender(true);
            };
            host.querySelectorAll('input[data-pp-key], select[data-pp-key]').forEach((el) => {
                const key = el.dataset.ppKey;
                const type = el.dataset.ppType;
                if (type === 'device') {
                    // 机型下拉：走专用方法，一次改 src + 文字 + 自动旋转
                    el.addEventListener('change', () => {
                        if (this.beginGesture) this.beginGesture();
                        this._ppApplyDevice(key, el.value);
                        if (this.endGesture) this.endGesture();
                    });
                    return;
                }
                if (type === 'color') {
                    el.addEventListener('input', () => {
                        if (this._ppApply(key, el.value)) {
                            const out = host.querySelector('[data-pp-out="' + key + '"]');
                            if (out) out.textContent = String(el.value).toUpperCase();
                        }
                    });
                    el.addEventListener('change', commitLight);
                    return;
                }
                if (type === 'select') {
                    el.addEventListener('change', () => {
                        if (this.beginGesture) this.beginGesture();
                        this._ppApply(key, el.value);
                        const out = host.querySelector('[data-pp-out="' + key + '"]');
                        if (out) out.textContent = el.options[el.selectedIndex] ? el.options[el.selectedIndex].textContent : el.value;
                        if (this.endGesture) this.endGesture();
                    });
                    return;
                }
                if (type === 'range') {
                    el.addEventListener('pointerdown', () => { if (this.beginGesture) this.beginGesture(); });
                    el.addEventListener('focus', () => { if (this.beginGesture) this.beginGesture(); });
                    let last = null;
                    el.addEventListener('input', () => {
                        const v = Number(el.value);
                        if (v === last) return;
                        last = v;
                        if (this._ppApply(key, v)) {
                            const out = host.querySelector('[data-pp-out="' + key + '"]');
                            if (out) out.textContent = fmtVal(this._ppItemOf(this._ppSchema(this.template) || { groups: [] }, key) || {}, v);
                        }
                    });
                    const finish = () => {
                        if (this.endGesture) this.endGesture();
                        commitLight();
                    };
                    el.addEventListener('pointerup', finish);
                    el.addEventListener('change', finish);
                    el.addEventListener('blur', finish);
                } else {
                    el.addEventListener('focus', () => { if (this.beginGesture) this.beginGesture(); });
                    el.addEventListener('input', () => { this._ppApply(key, el.value); });
                    const finish = () => {
                        if (this.endGesture) this.endGesture();
                        commitLight();
                    };
                    el.addEventListener('change', finish);
                    el.addEventListener('blur', finish);
                }
            });
            host.querySelectorAll('[data-pp-type="rotate"]').forEach((btn) => {
                btn.addEventListener('click', () => {
                    if (this.beginGesture) this.beginGesture();
                    this._ppApply(btn.dataset.ppKey, Number(btn.dataset.ppVal));
                    host.querySelectorAll('[data-pp-type="rotate"][data-pp-key="' + btn.dataset.ppKey + '"]').forEach((b) => {
                        b.classList.toggle('on', b === btn);
                    });
                    if (this.endGesture) this.endGesture();
                    commitLight();
                });
            });
            host.querySelectorAll('[data-pp-type="devrot"]').forEach((btn) => {
                btn.addEventListener('click', () => {
                    this._ppRotateDevice(btn.dataset.ppKey, 90);
                });
            });
            const reset = host.querySelector('[data-pp-reset]');
            if (reset) reset.addEventListener('click', () => this._ppReset());
        },

        // 由 applyModeControls 每次刷新时调用：负责显隐 + 建 DOM + 回填当前值
        refreshPresetParams() {
            const host = document.getElementById('presetParamPanel');
            if (!host) return;
            const t = this.template;
            const pp = this._ppSchema(t);
            host.hidden = !pp;
            if (!pp) {
                if (this._ppRenderSig) { this._ppRenderSig = ''; host.innerHTML = ''; }
                return;
            }
            this._ppEnsureState(t);
            // 机型下拉的选项来自运行时机型库（冷启动异步加载）。把条目数纳入签名，
            // 库到位后面板会自动重建，否则下拉永远停在首次渲染时的空列表。
            const devCount = this._ppDeviceOptions().length;
            const sig = String(pp.id || '') + '|' + devCount + '|' + JSON.stringify(pp.groups);
            if (this._ppRenderSig !== sig || !host.querySelector('[data-pp-key]')) {
                host.innerHTML = this._ppBuildHTML(t, pp);
                this._ppBindEvents(host);
                this._ppRenderSig = sig;
            }
            this._ppSyncValues(t, pp);
        }
    });
})();
