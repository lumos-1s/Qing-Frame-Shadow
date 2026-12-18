// 状态模块：删除等多种条件的变更提交 / 撤销栈（上限 50 步）—— 从 app.js 拆分
window.App = Object.assign(window.App || {}, {
    /* ══ 四方法核心 ══ */
    // 高频修改(拖滑块/输入文字):仅同步 + 防抖渲染,不压撤销栈
    onSettingChanged() {
        this.syncModelFromUI();
        this.saveCurrentTemplate();
        this.scheduleRender();
        // 导出尺寸提示依赖当前相框样式,样式一变就得重算。
        // 这是高频路径(拖滑块每帧都调),但 updateExportSizeNote 只做几次整数运算 + 一次
        // textContent 赋值,且尺寸下拉框多数时候为「原图尺寸」会直接早退,成本可忽略。
        this.updateExportSizeNote();
        this._autoSaveTimer && clearTimeout(this._autoSaveTimer);
        this._autoSaveTimer = setTimeout(() => this.autoSaveState(), 800);
    },

    // 拖动 Logo / 贴纸 / 文字期间的高频路径：只刷新画面。
    // 不走 onSettingChanged —— 那会每个 mousemove 都全量 syncModelFromUI、深拷贝整个模板、
    // 排缩略图/草稿；模板大一点（72 格拼图、Logo dataURL）就是明显的拖动卡顿。
    // 位置/尺寸已经由 moveElement 直接写进模型，松手时 mouseup 的 commitNoPush 会统一落盘。
    onElementDragMove() {
        if (!this.template) return;
        if (this.syncElInputs) this.syncElInputs();
        this.scheduleRender();
    },

    autoSaveState() {
        try {
            if (!this.template) return;
            const s = {
                // currentPresetName 从来没有被赋值过，旧版这里永远存空串，
                // 重启后 restoreLastState 自然找不到预设。模板自己的 templateName
                // 才是当前预设名（applyPreset 克隆预设时带过来）。
                presetName: (this.template && this.template.templateName) || this.currentPresetName || '',
                photoFrameStyle: this.template.photoFrameStyle || '',
                userSignature: this.template.userSignature || '',
                signFont: this.template.signFont || '',
                signColor: this.template.signColor || '',
                signIncludeModel: this.template.signIncludeModel || 0,
                creditMode: this.template.creditMode || 0,
                avatarScale: this.template.avatarScale || 0.85,
                avatarShow: this.template.avatarShow === undefined ? 1 : this.template.avatarShow,
                signSize: this.template.signSize || 1,
                signBgBlur: this.template.signBgBlur || 0,
                paramColor: this.template.paramColor || 'auto',
                cornerRadiusAll: (this.template.cornerConfig || {}).cornerRadiusAll || 0,
                borderRadius: this.template.borderRadius || 0,
                paramFontSize: this.template.paramFontSize || 33,
                brandSize: this.template.brandSize || 1,
                brandLogo: this.template.brandLogo || 0,
                paramScale: this.template.paramScale || 1,
                liquidGlassSize: this.template.liquidGlassSize || 1,
                // 这三项此前只读取、从未写入：改完「玻璃条显示日期 / 拍立得底部文字 /
                // 哈苏底部文字」重启后永远回到默认。0/空串也是用户选择，必须原样存。
                liquidGlassDate: this.template.liquidGlassDate === 0 ? 0 : 1,
                polaroidCaption: this.template.polaroidCaption || '',
                hassyCaption: this.template.hassyCaption || '',
                appleCard: this.template.appleCard || null,
                xmLeica: this.template.xmLeica || null,
                // 对齐迁移标记:≥2 表示用户已在「居中为默认」的版本里保存过,恢复时不再改 align
                xmAlignV: 2,
            };
            localStorage.setItem('qfs_last_state', JSON.stringify(s));
        } catch (_) {}
    },

    // 一次性提交(切换/勾选/按钮/change):压撤销栈 -> 清重做 -> 同步 -> 立即渲染
    // 若处于手势中(滑块/文本框已压过快照),则不重复压栈
    onSettingCommit() {
        if (!this._gesture) this.pushUndo();
        this._commit();
        // 画面提交了就作废切图预览缓存：它的键只含行列/留白，发现不了画面变了
        if (this.bumpGridArtVersion) this.bumpGridArtVersion();
    },

    // 手势开始:滑块 pointerdown / 文本框 focus / 数值框首次输入时压入手势前快照
    beginGesture() {
        if (this._gesture || !this.template || !this.image) return;
        this._gesture = true;
        this._gesturePushed = true;
        // pushUndo 会清空重做栈；先留一份，Esc 取消时原样还回去。
        this._gestureRedo = this.redoStack.slice();
        this.pushUndo();
        // 拖拽/拖动滑块期间用 900px 低分辨率即时渲染,松手后恢复全分辨率,桌面交互更流畅
        if (this._gesturePrevMax == null) {
            this._gesturePrevMax = this.displayMax !== undefined ? this.displayMax : 1800;
            this.displayMax = 900;
        }
        this._capForPuzzleGesture();
    },

    // 拼图版式一帧要铺几十格，填充率是单图的几十倍：displayMax=900 在 DPR 2 下
    // 仍是 1800 后备像素，实测手势态 35ms/帧（单图约 6ms），拖滑块明显拖影。
    // 这里再按「像素长边」封顶 —— 只压后备缓冲，_logW/_logH 仍按 displayScale 算，
    // 所以画面尺寸不变，只是拖动中糊一点，松手 endGesture 立刻恢复全清。
    _capForPuzzleGesture() {
        if (this._puzzleCapPrev != null) return;
        const pk = this.template && this.template.puzzle;
        if (!pk || !pk.enabled) return;
        this._puzzleCapPrev = typeof this._backingCap === 'number' ? this._backingCap : 0;
        this._backingCap = 1000;
    },

    _restorePuzzleGestureCap() {
        if (this._puzzleCapPrev == null) return;
        this._backingCap = this._puzzleCapPrev || 0;
        this._puzzleCapPrev = null;
    },

    // 手势结束:pointerup / blur
    endGesture() {
        if (this._gesture) this._gesture = false;
        // 手势期间什么都没改（点一下滑块没拖 / 文本框点进又点出）：把 beginGesture 刚压的
        // 快照退回去。否则撤销栈里多一条「按了 Ctrl+Z 画面不动」的空步，重做栈也被清空。
        // 比较口径必须与 sameUndoState 一致（模板 + 调色 + RAW + 几何）：只比模板 JSON
        // 会把「只改了调色」的手势误判成空手势，连快照一起弹掉。
        if (this._gesturePushed && this.undoStack.length && this.sameUndoState) {
            if (this.sameUndoState(this.undoStack[this.undoStack.length - 1])) {
                this.undoStack.pop();
                if (this._gestureRedo) this.redoStack = this._gestureRedo;
                this.updateHistoryButtons();
            }
        }
        this._gesturePushed = false;
        this._gestureRedo = null;
        this._restorePuzzleGestureCap();
        if (this._gesturePrevMax != null) {
            this.displayMax = this._gesturePrevMax;
            this._gesturePrevMax = null;
            this.scheduleRender(true);
        }
    },
    // 放弃手势(Esc 取消输入):丢弃 beginGesture 刚压入的快照,并恢复正常分辨率。
    // 只应在调用方确认这项手势是自己刚开启的时候使用。
    cancelGesture() {
        if (!this._gesture) return false;
        if (this._gesturePushed && this.undoStack.length) {
            this.undoStack.pop();
            this.updateHistoryButtons();
        }
        this._gesture = false;
        this._gesturePushed = false;
        this._restorePuzzleGestureCap();
        if (this._gestureRedo) {
            this.redoStack = this._gestureRedo;
            this._gestureRedo = null;
            this.updateHistoryButtons();
        }
        if (this._gesturePrevMax != null) {
            this.displayMax = this._gesturePrevMax;
            this._gesturePrevMax = null;
            this.scheduleRender(true);
        }
        return true;
    },
    // 提交但不压栈(手势快照已在上一步压入)
    commitNoPush() { this._commit(); },
    _commit() {
        this.syncModelFromUI();
        this.saveCurrentTemplate();
        this.scheduleRender(true);
    },
    /* ══ 撤销 / 重做 ══ */
    // 无条件压栈(离散操作/手势开始调用);连续手势的快照由 beginGesture 去重
    MAX_UNDO: 50,
    pushUndo() {
        // 启动首帧还没有模板时（预设墙/空工作台），没有可回退的状态，
        // 不能把 null 压进栈：cloneTemplate 之后 Object.defineProperty 会抛异常。
        if (!this.template) return;
        this.undoStack.push(this.cloneTemplate());
        if (this.undoStack.length > this.MAX_UNDO) this.undoStack.shift();
        this.redoStack = [];
        // 新开了历史步：连续调节的合并窗口作废，下一次拖动要重新压栈。
        this._coalKey = null;
        this._coalAt = 0;
        this.updateHistoryButtons();
    },

    // 离散操作前压栈：栈顶已是当前状态就不重复压（避免同一状态连压空步）。
    // 模板手势（bindRanges / 边框微调）期间由 beginGesture 统一压过，不再重复。
    pushUndoBeforeChange() {
        if (!this.template) return false;
        if (this._gesture || this._gesturePushed) return false;
        const top = this.undoStack[this.undoStack.length - 1];
        if (top && this.sameUndoState(top)) return false;
        this.pushUndo();
        return true;
    },

    // 连续交互（拖调色滑块 / 拖曲线 / 拖蒙版 / 方向键微移）的撤销去重：
    // 同一个 key 在 ms 毫秒内连续触发的变更只压第一次的「变更前」快照，
    // 期间每次调用都续期窗口，所以拖得再久也只有一个撤销点；
    // 中间一旦夹了别的离散操作（pushUndo 会清 _coalKey），下次连续调节重新压栈。
    pushUndoCoalesced(key, ms) {
        if (!this.template) return false;
        if (this._gesture || this._gesturePushed) return false;
        const now = Date.now();
        const win = ms || 700;
        if (this._coalKey === key && now - this._coalAt < win) {
            this._coalAt = now;
            return false;
        }
        const top = this.undoStack[this.undoStack.length - 1];
        if (top && this.sameUndoState(top)) {
            // 栈顶快照已经等于当前状态：它本身就是这一步的回退点，不重复压。
            this._coalKey = key;
            this._coalAt = now;
            return false;
        }
        this.pushUndo();
        this._coalKey = key;
        this._coalAt = now;
        return true;
    },

    // 把事先备好的快照压入当前图撤销栈：异步 / 可能失败的操作先 cloneTemplate 取快照，
    // 确认真的改了状态再压栈，失败路径不会留下一条「Ctrl+Z 画面不动」的空步。
    commitPreparedUndo(snap) {
        if (!snap) return false;
        this.undoStack.push(snap);
        if (this.undoStack.length > this.MAX_UNDO) this.undoStack.shift();
        this.redoStack = [];
        this._coalKey = null;
        this._coalAt = 0;
        this.updateHistoryButtons();
        return true;
    },

    // 切图时交换撤销/重做栈。当前图片的栈存进 historyByImage，目标图片取自己的；
    // 第一次见到的图片从空历史开始。栈本身仍是普通数组，其他模块的读写不用改。
    _swapHistory(nextImage) {
        if (nextImage === this.image) return;
        // 切图后连续调节的合并窗口必须清掉：否则在 A 图刚拖完曝光、800ms 内切到
        // B 图再拖曝光，同 key 会命中窗口被跳过压栈，B 图这次拖动撤不掉。
        this._coalKey = null;
        this._coalAt = 0;
        if (!this.historyByImage) this.historyByImage = new WeakMap();
        if (this.image) {
            this.historyByImage.set(this.image, { undo: this.undoStack, redo: this.redoStack });
        }
        const saved = nextImage ? this.historyByImage.get(nextImage) : null;
        this.undoStack = saved ? saved.undo : [];
        this.redoStack = saved ? saved.redo : [];
        this.updateHistoryButtons();
    },

    // 替换整个工作区（打开工程/恢复草稿）时清空历史，避免旧图快照落到新图上。
    _resetHistory() {
        this.undoStack = [];
        this.redoStack = [];
        this._coalKey = null;
        this._coalAt = 0;
        this.updateHistoryButtons();
    },

    // 撤销/重做前确认栈顶快照确实属于当前图片。正常路径下栈已经按图分好，
    // 这里再兜一层：临时改 this.image 的渲染路径（缩略图/导出）不会污染历史。
    _topHistoryBelongs(stack) {
        if (!stack.length) return false;
        const snap = stack[stack.length - 1];
        return !snap.__image || snap.__image === this.image;
    },

    undo() {
        // 悬停预览期间 this.template 是借来的：直接撤销会把预览态压进重做栈，
        // 而 120ms 后 _endPresetHover 又把画面弹回预览前 —— 用户看到「撤销了但没变」，
        // 被 pop 掉的撤销步还救不回来。先把预览落回提交态，再走正常撤销。
        if (this._presetHover && typeof this._endPresetHover === 'function') this._endPresetHover();
        this._coalKey = null;
        this._coalAt = 0;
        if (!this.undoStack.length) { this.setStatus('没有可撤销的操作'); return; }
        if (!this._topHistoryBelongs(this.undoStack)) {
            this.setStatus('撤销记录属于另一张照片，已跳过');
            return;
        }
        const hadPuzzle = !!(this.template && this.template.puzzle && this.template.puzzle.enabled);
        this.redoStack.push(this.cloneTemplate());
        this.applyUndoSnapshot(this.undoStack.pop());
        this.selectedEls = [];
        this.saveCurrentTemplate();
        this.refreshUI();
        this.scheduleRender(true);
        // 撤销把拼图整个撤掉时特别提示可重做救回:saveCurrentTemplate 会立刻把这份快照写回当前图,
        // 只有马上 Ctrl+Y 能恢复,过会儿再想起来就没了
        const nowPuzzle = !!(this.template && this.template.puzzle && this.template.puzzle.enabled);
        if (hadPuzzle && !nowPuzzle) this.setStatus('已撤销：拼图已撤掉，按 Ctrl+Y 可恢复');
        else this.setStatus('已撤销');
        if (this.bumpGridArtVersion) this.bumpGridArtVersion();
    },

    redo() {
        if (this._presetHover && typeof this._endPresetHover === 'function') this._endPresetHover();
        this._coalKey = null;
        this._coalAt = 0;
        if (!this.redoStack.length) { this.setStatus('没有可重做的操作'); return; }
        if (!this._topHistoryBelongs(this.redoStack)) {
            this.setStatus('重做记录属于另一张照片，已跳过');
            return;
        }
        this.undoStack.push(this.cloneTemplate());
        if (this.undoStack.length > this.MAX_UNDO) this.undoStack.shift();
        this.applyUndoSnapshot(this.redoStack.pop());
        this.selectedEls = [];
        this.saveCurrentTemplate();
        this.refreshUI();
        this.scheduleRender(true);
        this.setStatus('已重做');
        if (this.bumpGridArtVersion) this.bumpGridArtVersion();
    },

    updateHistoryButtons() {
        if (!this.dom.btnUndo) return;
        this.dom.btnUndo.disabled = !this.undoStack.length;
        this.dom.btnRedo.disabled = !this.redoStack.length;
    },

    // 快照 = 模板 + 该照片的调色参数。
    // 以前快照里只有模板，调色参数挂在 im.grade 上不在栈里，于是
    // 「调完曝光按 Ctrl+Z」撤不掉调色，反而撤掉了上一条边框/文字操作。
    // grade 用非枚举字段挂在快照上：快照本体仍是模板对象，cloneTemplate 的既有语义不变。
    cloneTemplate(im, tpl) {
        // 不传参数 = 当前图当前模板（绝大多数调用点）；批量套用要给「别的照片」压栈，
        // 就得显式传那张图的 image 与模板，否则快照会带上当前图的调色/几何。
        const image = (im === undefined) ? this.image : im;
        const src = (tpl === undefined) ? this.template : tpl;
        const t = JSON.parse(JSON.stringify(src || null));
        if (t && t._draftText) delete t._draftText;
        // 总是带上 grade（即使是 null）：快照必须能表达「这张照片本来没有调色」，
        // 否则「调完再撤销」时找不到 grade 就什么都不还原，Ctrl+Z 像是失灵了。
        const grade = (image && image.grade) ? JSON.parse(JSON.stringify(image.grade)) : null;
        Object.defineProperty(t, '__grade', { value: grade, enumerable: false, configurable: true, writable: true });
        // RAW 显影参数 + 裁切/旋转也是这张图的状态，撤销必须一起回退。
        const raw = this.rawSnapshotOf ? this.rawSnapshotOf(image) : null;
        Object.defineProperty(t, '__raw', { value: raw, enumerable: false, configurable: true, writable: true });
        // 非 RAW 的几何编辑（旋转 / 裁切）以前只改位图，撤销栈完全看不见：
        // Ctrl+Z 撤不掉、重开软件还悄悄丢。把操作日志深拷贝进快照，
        // 撤销时从 im.orig.el 按序重放就能回到任意一步（qfs-img.js 的 qfsApplyGeo）。
        const geo = (image && !image.raw && image.geoOps) ? JSON.parse(JSON.stringify(image.geoOps)) : null;
        Object.defineProperty(t, '__geo', { value: geo, enumerable: false, configurable: true, writable: true });
        // 记录快照属于哪张图。非枚举，不会被 setTpl/JSON 序列化带进模板文件。
        Object.defineProperty(t, '__image', { value: image || null, enumerable: false, configurable: true, writable: true });
        return t;
    },

    // 两份模板是否等价（用于判断一次手势到底改了东西没有）。
    // __grade/__raw/__geo/__image 都是非枚举字段，JSON 序列化天然忽略；
    // _draftText 是输入框草稿，不属于模板内容，比较前要剔除。
    _templateEquals(a, b) {
        const norm = (t) => {
            if (!t) return '';
            try {
                const c = JSON.parse(JSON.stringify(t));
                delete c._draftText;
                return JSON.stringify(c);
            } catch (_) { return String(Math.random()); }   // 序列化失败就当作不相等，宁可留快照
        };
        return norm(a) === norm(b);
    },

    // 给指定照片压一条撤销步。批量套用会一次改多张图，每张都得有自己的历史，
    // 否则用户切过去按 Ctrl+Z 会提示「没有可撤销的操作」。
    pushUndoForImage(im, tpl) {
        if (!im) return;
        let undo, redo;
        if (im === this.image) {
            undo = this.undoStack;
            redo = this.redoStack;
        } else {
            if (!this.historyByImage) this.historyByImage = new WeakMap();
            let h = this.historyByImage.get(im);
            if (!h) { h = { undo: [], redo: [] }; this.historyByImage.set(im, h); }
            undo = h.undo;
            redo = h.redo;
        }
        undo.push(this.cloneTemplate(im, tpl));
        if (undo.length > this.MAX_UNDO) undo.shift();
        redo.length = 0;
        if (im === this.image) {
            this._coalKey = null;
            this._coalAt = 0;
            this.updateHistoryButtons();
        }
    },

    // 栈顶快照与当前状态是否完全一致（模板 + 调色都相同）。
    // 用来给「一次拖动只压一次快照」做去重：比标记法可靠，
    // 不依赖 change 事件一定触发（键盘方向键调滑块就不会触发 change）。
    sameUndoState(snap) {
        if (!snap) return false;
        const t = this.template || null;
        const snapT = JSON.parse(JSON.stringify(t || null));
        if (snapT && snapT._draftText) delete snapT._draftText;
        const a = JSON.stringify(snapT);
        const b = JSON.stringify(snap);
        if (a !== b) return false;
        const im = this.image;
        const cur = (im && im.grade) ? JSON.parse(JSON.stringify(im.grade)) : null;
        const sg = snap.__grade;
        if (JSON.stringify(cur || null) !== JSON.stringify(sg || null)) return false;
        const rawCur = this.rawSnapshotOf ? this.rawSnapshotOf(im) : null;
        if (JSON.stringify(rawCur) !== JSON.stringify(snap.__raw || null)) return false;
        const geoCur = (im && !im.raw && im.geoOps) ? im.geoOps : null;
        return JSON.stringify(geoCur || null) === JSON.stringify(snap.__geo || null);
    },

    // 模板整体被替换后的统一出口。撤销/换预设/导入/套用都要走这里：
    // 选中对象引用会失效，手势也必须结束，AI 面板的微调基准要重建。
    _onTemplateChanged() {
        if (this._endGestureForTemplateChange) this._endGestureForTemplateChange();
        if (this.rebindSelectedEls) this.rebindSelectedEls();
        if (this._syncAiLayerEdit) this._syncAiLayerEdit();
        // 换普通预设/导入模板后，右栏不能继续停在「机型」子页，高亮与取景也要跟着清掉。
        // 套用机型期间也会走到这里；applyDevice 在通道返回后会再同步一次，短暂复位无副作用。
        if (this.syncDeviceState) this.syncDeviceState();
    },

    // 应用一个撤销/重做快照。旧栈里可能存着「只有模板」的老格式，按缺失处理。
    applyUndoSnapshot(snap) {
        if (!snap) return;
        // 老快照没有 __image；新快照必须和当前图片一致，否则宁可不动，
        // 也不能把一张图的模板/调色写到另一张图上。
        if (snap.__image && snap.__image !== this.image) return;
        this.template = snap;
        this.normalizeTemplate();
        const im = this.image;
        // 位图先还原，再重放调色：否则 rebuildGrade 会在旧底图上烘一遍，白等一秒。
        // RAW 走自己的显影通道（__raw），不参与几何重放。
        if (im && !im.raw && snap && '__geo' in snap) {
            this.rebuildGeoFromOps(im, snap.__geo);
        }
        // 同一份快照如果会触发 RAW 重解，像素换好后 _rawReload 会重建调色；
        // 这里先烘一次全尺寸只是白等 1~3 秒。
        const reloadRaw = !!(im && im.raw && snap && '__raw' in snap && snap.__raw);
        // 用 '__grade' in snap 判存在性：快照里的 grade 可能是 null（本来就没调色），
        // 用真值判断会漏掉「从有调色回到无调色」这一种还原。
        if (im && snap && '__grade' in snap) {
            const g = snap.__grade;
            im.grade = g ? JSON.parse(JSON.stringify(g)) : null;
            // 底图和参数都变了，调色缓存必须作废，否则画面还挂着旧的烘焙结果
            if (this.invalidateGrade) this.invalidateGrade(im);
            if (this.rebuildGrade && !reloadRaw) this.rebuildGrade('full');
            if (this.syncGradeUI) this.syncGradeUI();
        }
        if (reloadRaw) {
            // 恢复显影参数和视图；像素由主进程按快照重解（异步，不阻塞撤销栈）
            if (this.rawApplyUndo) this.rawApplyUndo(im, snap.__raw);
        }
        // 撤销换掉的是整个 template 对象：选中引用、面板基准、进行中的手势都要失效。
        if (this._onTemplateChanged) this._onTemplateChanged();
    },

    // 从原图按日志重放几何操作，把 im.el 换回快照对应的那张位图。
    // 只存数字日志、不存整张位图：一张 24MP 画布约 96MB，撤销 20 步不能真存 20 份。
    rebuildGeoFromOps(im, ops) {
        const base = im.orig && im.orig.el;
        if (!base || !window.qfsApplyGeo) return false;
        const list = ops ? JSON.parse(JSON.stringify(ops)) : [];
        const out = window.qfsApplyGeo(base, list);
        im.el = out.el;
        im.w = out.w;
        im.h = out.h;
        im.rotate = out.turns;
        im.geoOps = list;
        im.thumb = null;
        im._thumbEl = null;
        im._tqAt = 0;
        if (this.invalidateStyleCaches) this.invalidateStyleCaches();
        if (this.invalidateGrade) this.invalidateGrade(im);
        if (this.buildThumbnails) this.buildThumbnails();
        if (this.queueThumb) this.queueThumb(im);
        if (this.scheduleDraft) this.scheduleDraft();
        return true;
    },

    /* ══ 每图模板唯一存取口 ══ */
    // 每图模板有两处存储:imageTemplates Map(缩略图/切换恢复/草稿)与 im.customSettings
    // (.qfs 序列化/导出/对比原图)。历史上两处分散读写,出现过「同步只写 Map、导出仍取旧
    // customSettings」的 bug(0.1.12 修复)。新代码一律只走这三个方法:两处恒为同一对象。
    // getTpl 兼容旧会话里只写过单一侧的图片(按 Map → customSettings 回退)。
    getTpl(im) {
        if (!im) return null;
        return (this.imageTemplates && this.imageTemplates.get(im)) || im.customSettings || null;
    },
    // 深拷贝后写入两处(同一份);调用方持有原对象后续再改写不会牵连存储
    setTpl(im, snap) {
        if (!im) return null;
        if (snap == null) { this.clearTpl(im); return null; }
        const t = JSON.parse(JSON.stringify(snap));
        im.customSettings = t;
        this.imageTemplates.set(im, t);
        return t;
    },
    clearTpl(im) {
        if (!im) return;
        if (this.imageTemplates) this.imageTemplates.delete(im);
        delete im.customSettings;
    }
});
