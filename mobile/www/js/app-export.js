// 导出模块：图片导出 —— 从 app.js 拆分
// 色域转换表在 ../shared/color-space.js（渲染层与 Node 单测共用）。

window.App = Object.assign(window.App || {}, {
    // 等下一帧渲染一次(导出通道专用)。渲染异常必须把 Promise 拒掉:
    // 旧写法 `render(); res();` 在渲染抛错时 res 永不执行 → 导出流程悬死,
    // uiDprOverride/displayMax 等临时档位也永远不还原(画面缩放平移被钉死)。
    _awaitFrameRender(puzzle) {
        return new Promise((res, rej) => requestAnimationFrame(() => {
            try {
                if (puzzle && window.__renderPuzzle) window.__renderPuzzle(this, false, true);
                else window.__render(this, false);
                res();
            } catch (e) { rej(e); }
        }));
    },

    // 导出保留拍摄信息(EXIF)的开关 → 主进程移植参数;返回 {} 或 { originalPath, keepGps }。
    // 不满足条件(没勾 / 没有磁盘路径 / 非 JPG)一律 {}(.qfs 载入的照片没有路径,天然不参与)
    _exportExifFor(im) {
        const d = this.dom || {};
        if (!(d.chkKeepExif && d.chkKeepExif.checked)) return {};
        if (!im || !im.path) return {};
        if (!(d.selFormat && d.selFormat.value === 'jpeg')) return {};   // PNG/WebP 暂无 eXIf 容器写入
        return { originalPath: im.path, keepGps: !!(d.chkKeepGps && d.chkKeepGps.checked) };
    },

    /* ── 导出总入口:工具栏主按钮 / Ctrl+E / 右键菜单共用 ──
       只有切图页签要换通道(切图是一张图切成 rows×cols 块,不是单图导出)。
       拼图页签仍走主导出管线:exportImage 自己会渲染拼图成品,格式/质量/尺寸都跟随导出设置
       (默认 JPG),不再被锁死在拼图面板按钮的固定档位上。 */
    async doExport() {
        const active = this.dom.tabs && this.dom.tabs.querySelector('.tab.active');
        const tab = active ? active.dataset.tab : '';
        if (tab === 'grid') {
            // 切图也要按像素裁：补尺寸放在 exportGridCrop 里做，
            // 面板上的「导出切图」按钮走的也是同一条路，不会漏。
            return this.exportGridCrop();
        }
        return this.exportImage();
    },

    /* ── 复制:把当前画布(所见即所得)写进系统剪贴板 ── */
    // 直接用预览画布,不重渲染:不碰 displayMax / 模板深拷贝 / 元素缩放,零状态副作用。
    // 画布分辨率 = 逻辑尺寸 × devicePixelRatio,常规窗口下长边约 1000~2000px,
    // 足够微信、小红书(两家都会压到 1080 宽);要更大尺寸请走「导出」。
    async copyImage() {
        if (!this.image) { this.setStatus('请先导入照片'); return; }
        const api = window.qingframe;
        if (!api || !api.copyImage) { this.setStatus('当前环境不支持复制到剪贴板'); return; }
        const btn = this.dom && this.dom.btnCopy;
        if (btn && btn.disabled) return;
        try {
            if (btn) btn.disabled = true;
            // 排队中的预览帧会改写同一块画布,先让它落定,否则可能复制到中间态
            if (this._renderRaf || this._renderDirty) await this.flushRender();
            const src = this.dom.canvas;
            if (!src || !src.width || !src.height) { this.setStatus('画布还没准备好,请稍后再试'); return; }
            // 垫白底:带圆角/留白的模板直接复制会得到透明 PNG,粘到不支持 alpha 的应用里会变黑
            const out = document.createElement('canvas');
            out.width = src.width; out.height = src.height;
            const ctx = out.getContext('2d');
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(0, 0, out.width, out.height);
            ctx.drawImage(src, 0, 0);
            const r = await api.copyImage(out.toDataURL('image/png'));
            if (r && r.ok) this.setStatus(`已复制 ${r.width}×${r.height},可直接粘贴到微信 / 小红书`);
            else this.setStatus('复制失败:' + ((r && r.message) || '剪贴板不可用'));
        } catch (e) {
            this.setStatus('复制失败:' + ((e && e.message) || '未知错误'));
        } finally {
            if (btn) btn.disabled = false;
        }
    },

    /* ── 导出:先选保存位置,再渲染导出画面,最后写盘 ── */
    async exportImage() {
        if (!this.image) { this.setStatus('请先导入照片'); return; }
        // 每次导出重新求通道比例(画布/显示尺寸可能在两次导出之间变过)
        delete this._exportPathDpr;
        const fmt = this.dom.selFormat.value;
        const mime = { jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' }[fmt] || 'image/jpeg';
        const lossy = fmt === 'jpeg' || fmt === 'webp';
        const ext = fmt === 'jpeg' ? 'jpg' : fmt;
        const quality = lossy ? Math.min(1, Math.max(0.6, (parseInt(this.dom.slExportQuality.value, 10) || 92) / 100)) : 1;
        const sizeOpt = parseInt(this.dom.selExportSize.value, 10) || 0;
        const needsBg = fmt === 'jpeg';
        // 拼图页签的主按钮是「导出拼图」：拼图成品只有当前画布这一张。
        // 胶片条残留的批量勾选不能把这里悄悄变成「逐张导出各照片」，否则用户
        // 以为导的是拼图，实际得到一堆单图（文件名、尺寸、内容全对不上）。
        const activeTab = this.dom.tabs && this.dom.tabs.querySelector('.tab.active');
        const onPuzzleTab = !!(activeTab && activeTab.dataset.tab === 'puzzle');
        const targets = onPuzzleTab ? [this.currentIdx]
            : (this.selectedIdx.length > 1 ? this.selectedIdx : [this.currentIdx]);
        const jobs = [];
        targets.forEach(idx => {
            const im = this.images[idx];
            if (!im) return;
            const tpl = this.exportTemplateFor(im, idx, this.currentIdx, this.template);
            const puzzle = !!(tpl && tpl.puzzle && tpl.puzzle.enabled);
            // blank:未设过边框(默认空模板),多图导出时会被静默当成“原图直出”,与预览预期不符
            jobs.push({ im, puzzle, blank: !this.hasBorderSettings(tpl), useBase: false,
                emptySlots: puzzle ? this.puzzleEmptySlotCount(tpl) : 0 });
        });
        if (!jobs.length) { this.setStatus('请先导入照片'); return; }

        // 空模板陷阱:当前正编辑的边框有意义,而其它照片还没有边框 → 给一次选择:沿用当前设计 / 按原图直出
        let useBaseCount = 0;
        const blanks = jobs.filter(j => j.blank);
        if (jobs.length > 1 && blanks.length && this.hasBorderSettings(this.template)) {
            const names = blanks.slice(0, 3).map(j => (j.im.name || '照片').replace(/\.[^.]+$/, '')).join('、');
            const more = blanks.length > 3 ? `…等 ${blanks.length} 张` : `共 ${blanks.length} 张`;
            const ok = window.confirm(`${names}${more}还没有设置边框,默认会按原图导出。\n\n是否改为沿用当前边框设计导出这些照片?`);
            if (ok) blanks.forEach(j => { j.blank = false; j.useBase = true; useBaseCount++; });
        }

        // 拼图空格:导出已不再画灰块(空格留底色),但版式会缺角。与其等打开文件
        // 才发现少一块,不如先说清楚,并指出补救入口。取消就从这里退出,不选保存位置。
        const emptySlots = jobs.reduce((a, j) => a + (j.puzzle ? (j.emptySlots || 0) : 0), 0);
        if (emptySlots) {
            const ok = window.confirm(`拼图里还有 ${emptySlots} 个格子没放照片，导出后这几格会留成底色。\n\n继续导出？也可以先点拼图面板的「一键铺满」补齐再导。`);
            if (!ok) { this.setStatus('已取消导出：拼图还有空格'); return; }
        }

        // ① 先在画布外准备好文件名(不触发任何渲染),单文件时作为默认名
        const files = jobs.map(j => {
            const baseName = (j.im.name || 'photo').replace(/\.[^.]+$/, '');
            // 拼图是多图合成,没有单一拍摄信息来源 → 不带;其余按开关带原图路径
            return Object.assign(
                { data: null, bytes: null, colorSpace: this.exportColorSpace(), stem: `${baseName}${j.puzzle ? '_拼图' : '_边框'}`, ext },
                j.puzzle ? {} : this._exportExifFor(j.im)
            );
        });
        this.dedupeExportNames(files);

        // ② 先弹出保存位置:多文件选目录,单文件选文件
        let loc;
        try {
            loc = await window.qingframe.pickExportLocation({ count: jobs.length, hintName: files[0].filename });
        } catch (e) { loc = null; }
        if (!loc || loc.canceled) { this.setStatus('已取消导出'); return; }

        // RAW 导入时是 1600px 代理，直接导出会掉到代理分辨率。
        // 放在选完保存位置之后：解一张全尺寸要 2~4 秒，不该挡在保存对话框前面。
        // 多选导出时其余照片可能沿用「当前模板」渲染，它的拼图槽位也要补齐
        let rawShort = 0;
        if (this.rawPrepareOutput) {
            const prep = await this.rawPrepareOutput(jobs.map(j => j.im), [this.template]);
            rawShort = (prep && prep.failed) || 0;
        }

        // ③ 再逐张渲染导出画面(展示画布同步变大),期间无渲染的确认框
        const originalIdx = this.currentIdx;
        const baseTemplate = this.template;
        const prevMax = this.displayMax;
        // uiMaxSave 是「用户当前看到的预览画布宽度」，元素缩放倍率靠它。
        // 刚改过模板/切过照片时可能还有一帧没画完，先落定，别拿上一帧的尺寸当基准。
        if (this._renderRaf || this._renderDirty) {
            try { await this.flushRender(); } catch (_) { /* 沿用当前画布 */ }
        }
        const uiMaxSave = this.dom.canvas.width;
        const scaleElPix = (tpl, k) => this._scaleElPix(tpl, k);
        // 试渲染只服务于「元素随导出尺寸等比缩放」;拼图仍走原口径。整批都没有 logo/贴纸/
        // 自由文字时,一次 UI 尺寸试渲染都不做 —— 3D 卡片这类重样式在 1800px 上就要 ~0.8s。
        // 只要有一张需要,就沿用原口径(每张都试),_exportPathDpr 的取值顺序与之前一致。
        const needProbe = jobs.some(j => {
            if (j.puzzle) return true;
            const tpl = j.useBase ? baseTemplate
                : this.exportTemplateFor(j.im, this.images.indexOf(j.im), originalIdx, baseTemplate);
            return this._hasScalableElements(tpl);
        });
        const btnCancel = document.getElementById('btnExportCancel');
        try {
            // 导出期间 this.template 是专用副本（元素尺寸会按导出倍率放大）。
            // 置上标志，让 saveCurrentTemplate 拒绝把它写回用户模板。
            this._exporting = true;
            // 导出按逻辑像素渲染(不乘 devicePixelRatio),保证导出分辨率与该选项/“原图尺寸”一致
            this.uiDprOverride = 1;
            this._exportAbort = false;
            // 每次开导出先收掉上一轮的「打开位置 / 重试」入口，避免点了旧按钮写进旧目录
            this._lastExportDest = null;
            this._exportRetry = null;
            this._syncExportActions();
            if (btnCancel) btnCancel.style.display = '';
            this.setStatus(`正在导出 ${jobs.length} 张…`);
            let okCount = 0, aborted = false;
            // 失败数以 failures 清单为唯一真相：数字与清单各自累加，很容易对不上
            const failures = [], retryFiles = [], wroteDirect = new Set();
            for (let n = 0; n < jobs.length; n++) {
                if (this._exportAbort) { aborted = true; break; }
                const { im, puzzle } = jobs[n];
                this.image = im;
                this.invalidateStyleCaches();
                this.currentIdx = this.images.indexOf(im);
                // 每张图用各自预设:已自定义/记忆过的用其自身;当前主图用正在编辑的模板;其余未设置的用各自默认边框(不跟随第一张)
                const srcTpl = jobs[n].useBase ? baseTemplate : this.exportTemplateFor(im, this.images.indexOf(im), originalIdx, baseTemplate);
                // 导出专用深拷贝:后续 scaleElPix 的缩放不会污染正在编辑的活模板与已存的 customSettings 快照
                this.template = JSON.parse(JSON.stringify(srcTpl));
                this.normalizeTemplate();
                // 元素缩放基准:需要缩放元素时,先按 UI 默认尺寸试渲染一次,拿到"基准画布宽度"
                this.displayMax = undefined;
                delete this.exportScale;
                // 让调度器里已排队的预览帧先跑完:导出期间 uiDprOverride=1,预览帧与导出帧
                // 渲染到同一块 canvas,谁后跑谁定稿。不等它就导出会拿到"预览还没让位"的中间态。
                // 没有排队帧时不再主动多渲一帧:导出紧跟的全尺寸渲染会定稿,UI 尺寸试渲染只在
                // needProbe(元素缩放)时才有意义。
                try {
                    // 放进逐张的 try 里：预览帧渲染失败时要记为这张失败并继续，
                    // 而不是让异常冒到外层把整批导出中断、状态栏停在「正在导出」。
                    if (this._renderRaf || this._renderDirty) await this.flushRender();
                    let beforeW = 0;
                    if (needProbe) {
                        await this._awaitFrameRender(puzzle);
                        beforeW = Math.max(1, this.dom.canvas.width || 1);
                    }
                    // 导出要的是原图分辨率，但引擎取源走 photoSrcOf —— 拖动滑块后
                    // 缓存里只有 1600px 的 low 版本，不补全分辨率烘焙就会把
                    // 降采样图放大导出（4K 照片出 1600px 的糊图）。
                    if (window.ensureFullGrade) window.ensureFullGrade(im);
                    // 「原图尺寸」这一档的语义是**照片按原图像素 1:1**，成品长边 = 照片 + 外框/留白。
                    // 以前拿原图长边当 displayMax：而所有管线的 scale 都是 min(1, displayMax/基准长边)，
                    // 基准长边含边框（模板 margin / 相框留白 / 卡片纸面），显示比例就先被压到 <1，
                    // 照片跟着缩一圈 —— 4000px 原图加 60px 白边，成品还是 4000，照片只剩 3883；
                    // 机型卡片这种"照片只占画面一小块"的模板更狠（4000px 原图在成品里只有 579px 宽）。
                    // 给一个远大于任何基准的封顶，scale 停在 1，各管线按自己的基准尺寸出图，
                    // 照片既不缩小也不上采样（上采样交给尺寸档的 exportScale）。
                    // 定值兜底 8192：极小原图（几百 px）配大纸面模板时，也能落到模板基准尺寸而不是更小。
                    const targetPx = sizeOpt > 0 ? sizeOpt
                        : Math.max(8192, Math.max(1, im.w || 1, im.h || 1) * 8);
                    this.displayMax = targetPx;
                    // 选了大尺寸选项时交出目标长边,由引擎上采样到该值(小图也能导出到所选尺寸)
                    // 拼图版式坐标固定在 1000 单位,不给 exportScale 就停在 1000~3000px;
                    // “原图尺寸”对多图拼图没有单一来源,沿用拼图页签通道的 4000px。
                    if (sizeOpt > 0) this.exportScale = sizeOpt;
                    else if (puzzle) this.exportScale = 4000;
                    // 必须走带异常转 reject 的通道：裸 rAF 里渲染一抛错，res 永不执行，
                    // 整个导出会永久悬在 await 上，finally 的档位还原也全部跳过。
                    await this._awaitFrameRender(puzzle);
                    const afterW = Math.max(1, this.dom.canvas.width || 1);
                    // 元素尺寸/锚点偏移的换算基准:试渲染宽度 × 本通道的 dpr 比例。
                    // 为什么必须补这个比例 —— 元素几何是以「设备像素」存的(engine.js drawLogoElements
                    // 在 ctx.restore() 之后按 canvas.width 口径绘制),而预览与导出的画布宽度差一个 dpr:
                    //   · 预览:engine setupCanvas 走 scale = uiScale * devicePixelRatio → canvas.width = _logW × dpr
                    //   · 导出:uiDprOverride=1 → canvas.width = _logW × 1
                    // 同一个 size 在两种画布上占图片的比例因此差 dpr 倍,不补就会让导出的 logo
                    // 正好大 dpr 倍(贴边的锚点 Logo 还会离边更远)。
                    // beforeW 是在导出通道里测的(dpr 恒 1),自己看不见这个差异,所以要单独求通道比例:
                    // 用第 1 张(用户正在看的那张)的真实画布宽度 uiMaxSave 与其试渲染宽度 beforeW 之比。
                    // 该比例同一会话内恒定(图层/卡片通道 = devicePixelRatio,相框通道 = 1),
                    // 之后每张沿用 —— 这样 beforeW 仍是**逐张**测的,保留了原作者"每张各自以默认预览
                    // 尺寸为基准"的口径(批量导出时各图长宽比不同,不能用第 1 张的宽度顶替)。
                    // DPR=1 或相框通道时 pathDpr = 1,行为与改动前完全一致。
                    if (needProbe) {
                        if (!(this._exportPathDpr > 0)) {
                            this._exportPathDpr = (uiMaxSave > 0) ? (uiMaxSave / beforeW) : 1;
                        }
                        const k = this.exportSizeScale(afterW, beforeW, this._exportPathDpr);
                        // 元素坐标为基准画布像素:导出画布变大时等比放大,避免缩到角落。
                        // 拼图同样要缩放：Logo/贴纸/自由文字是叠在拼图成片上的，
                        // 预览画布(拼图有 1600px 级预览上限)与拼图导出 4000px 不同，
                        // 不补这一步，导出里的 Logo 会小一圈。
                        // (this.template 是导出专用拷贝,副本随本循环丢弃,无需再按 1/k 还原)
                        if (k !== 1 && scaleElPix(this.template, k)) {
                            // 必须把 puzzle 传进去：拼图模板要用 __renderPuzzle 重画，
                            // 走 __render 会得到单图边框，最后写盘的就不是拼图了。
                            await this._awaitFrameRender(puzzle);
                        }
                    }
                    this.displayMax = uiMaxSave;
                    let src = this.dom.canvas;
                    if (needsBg) {
                        const bg = document.createElement('canvas');
                        bg.width = src.width; bg.height = src.height;
                        const bgx = bg.getContext('2d');
                        bgx.fillStyle = '#ffffff';
                        bgx.fillRect(0, 0, bg.width, bg.height);
                        bgx.drawImage(src, 0, 0);
                        src = bg;
                    }
                    src = this.applyExportColorSpace(src);
                    const enc = await this._encodeExportCanvas(src, mime, quality);
                    if (enc.bytes) { files[n].bytes = enc.bytes; files[n].data = null; }
                    else { files[n].data = enc.data || null; files[n].bytes = null; }
                } catch (e) {
                    files[n].data = null;
                    files[n].bytes = null;
                }
                // 目录模式多张时逐张写盘并及时释放内存,避免全部编码结果同时驻留
                if ((files[n].bytes || files[n].data) && loc.mode === 'dir' && jobs.length > 1) {
                    // 记下「这张已经单独写过了」：失败的会留着编码结果供重试，
                    // 下面的 pending 若把它的 data 再收一遍，就会重复写盘并在
                    // pending.forEach 里把重试数据清空（状态栏还会显示失败 2）。
                    wroteDirect.add(n);
                    const wr = await window.qingframe.writeExportFiles({ location: loc, files: [files[n]] }) || {};
                    if (wr.ok) okCount++;
                    if (wr.failures) failures.push(...wr.failures);
                    else if (!wr.ok) failures.push({ name: files[n].filename || files[n].stem || im.name,
                                                     reason: wr.error || '写入失败' });
                    if (wr.ok) { files[n].data = null; files[n].bytes = null; }
                    else retryFiles.push(files[n]);   // 失败项留着编码结果，供「只重试失败项」
                } else if (!files[n].bytes && !files[n].data) {
                    failures.push({ name: files[n].filename || files[n].stem || im.name,
                                    reason: '渲染失败，没有生成图像数据' });
                }
                this.showExportProgress(n, jobs.length, im.name);
            }
            // 剩余文件(单文件模式 / 目录模式仅一张)统一写出;已取消导出则丢弃未写盘的结果
            const pending = files.filter((f, i) => !!(f.bytes || f.data) && !wroteDirect.has(i));
            if (pending.length && !aborted) {
                const r = await window.qingframe.writeExportFiles({ location: loc, files: pending }) || {};
                okCount += r.ok || 0;
                if (r.failures) failures.push(...r.failures);
                if (r.error && !(r.failures && r.failures.length)) {
                    failures.push({ name: (files[0] && files[0].filename) || '照片', reason: r.error });
                }
                // 单张 / 文件模式也走这里。写盘失败时保留编码结果，纳入「只重试失败项」；
                // 直接清掉会让最常见的单张导出在磁盘满、文件被占用时彻底没有补救入口。
                // pending 在实际流程里最多 1 张（多张目录模式已在上面逐张写盘），
                // 因此失败时整批保留、成功时整批释放即可。
                if (r.ok) pending.forEach(f => { f.data = null; f.bytes = null; });
                else retryFiles.push(...pending);
            }
            const failN = failures.length;
            const failNote = failN
                ? `（${failures.slice(0, 2).map(f => f.name).join('、')}`
                  + `${failN > 2 ? ` 等 ${failN} 张` : ''}：${failures[0].reason}）`
                : '';
            const m = aborted
                ? `已取消导出：完成 ${okCount}${failN ? `，失败 ${failN}` : ''}`
                : `导出完成：成功 ${okCount}${failN ? `，失败 ${failN}${failNote}` : ''}${useBaseCount ? `（${useBaseCount} 张沿用当前设计）` : ''}`;
            // RAW 没补齐就是「成品只有 1600px」：不能只默默写成成功，用户会在看图软件里发现
            const rawNote = rawShort ? ` · ${rawShort} 张 RAW 未按全尺寸显影，成品为 1600px 代理` : '';
            // 设了「默认导出位置」时不再弹保存框,状态栏补一句落到哪个文件夹,否则用户不知道文件去哪了
            const destDir = loc && (loc.mode === 'dir' ? loc.dir
                : (loc.filePath ? String(loc.filePath).replace(/[\\/][^\\/]+$/, '') : ''));
            const destName = destDir ? String(destDir).split(/[\\/]/).filter(Boolean).pop() : '';
            // 一张都没写成功时不能说「已存到」：失败清单后面跟一句"已存到 out"，
            // 会让用户以为文件其实落盘了，转头去文件夹里找。
            const savedNote = (!aborted && destName && okCount > 0) ? ` · 已存到 ${destName}` : '';
            this.setStatus(m + savedNote + rawNote);
            // 成功产物可一键定位；失败项留着编码结果供「只重试失败项」。
            // 失败太多就不缓存位图了(几十张 4K 成品常驻会吃掉几百 MB),只留清单。
            this._lastExportDest = (!aborted && okCount > 0) ? destDir : null;
            const canRetry = !aborted && retryFiles.length > 0 && retryFiles.length <= 20;
            if (!canRetry) retryFiles.forEach(f => { f.data = null; f.bytes = null; });
            this._exportRetry = canRetry ? { loc, files: retryFiles } : null;
            this._syncExportActions();
        } finally {
            this._exporting = false;
            if (btnCancel) btnCancel.style.display = 'none';
            delete this.uiDprOverride;
            delete this.exportScale;
            this.currentIdx = originalIdx;
            this.image = this.images[this.currentIdx];
            this.invalidateStyleCaches();
            this.template = this.getTpl(this.image) || baseTemplate;
            if (prevMax === undefined) delete this.displayMax;
            else this.displayMax = prevMax;
        }

        if (this.image) this.scheduleRender(true);
        this.resetProgress();
        this.updateStatusBar();
    },

    // ── 切图:当前画布(含边框/水印/元素,所见即所得)按 rows×cols 切成对应张数 ──
    // 「切图比例」= 列 × 行。预设 2/3/4 为方阵;custom 读自定义列/行(各 1–12),
    // 横竖可以不同(如 3 列 × 4 行),不再局限于九宫格。
    gridSpec() {
        const el = document.getElementById('selGridSize');
        const v = (el && el.value) || '3';
        const clamp = (n) => Math.max(1, Math.min(12, n || 1));
        if (v === 'custom') {
            const read = (id) => {
                const inp = document.getElementById(id);
                const n = parseInt(inp && inp.value, 10);
                return Number.isFinite(n) ? clamp(n) : 3;
            };
            return { rows: read('inpGridRows'), cols: read('inpGridCols') };
        }
        const n = clamp(parseInt(v, 10) || 3);
        return { rows: n, cols: n };
    },

    // 兼容旧调用:方阵返回 n;非方阵返回较长边(旧代码/测试读值时仍可用)
    gridSize() { const s = this.gridSpec(); return s.rows === s.cols ? s.rows : Math.max(s.rows, s.cols); },

    // 预设方阵沿用「九宫格」命名(2×2/3×3/4×4 的旧文件名不变);自定义横竖不同或超出 2–4 方阵时用「切图」
    gridLabel() { const s = this.gridSpec(); return (s.rows === s.cols && s.rows >= 2 && s.rows <= 4) ? '九宫格' : '切图'; },

    gridCustomSelected() { const el = document.getElementById('selGridSize'); return !!(el && el.value === 'custom'); },

    // 只有选「自定义」时露出列/行输入;切换规格时同步提示
    syncGridCustomUI() {
        const on = this.gridCustomSelected();
        const row = document.getElementById('rowGridRatio');
        if (row) row.hidden = !on;
        if (on) {
            const c = document.getElementById('inpGridCols');
            const r = document.getElementById('inpGridRows');
            if (c && !c.value) c.value = '3';
            if (r && !r.value) r.value = '3';
        }
        // 顺手把脏值（旧记忆里的 0/空）收回 1–12；normalize 内部会刷新提示
        this.normalizeGridInputs();
    },

    updateGridRatioHint() {
        const hint = document.getElementById('gridRatioHint');
        if (!hint) return;
        const s = this.gridSpec();
        hint.textContent = s.cols + ' 列 × ' + s.rows + ' 行 · 共 ' + (s.cols * s.rows) + ' 块';
    },

    // 离开输入框时把越界/空值收回到 1–12,避免 0 列或 999 行这种脏值留在框里
    normalizeGridInputs() {
        const fix = (id) => {
            const el = document.getElementById(id);
            if (!el) return;
            const n = parseInt(el.value, 10);
            el.value = String(Math.max(1, Math.min(12, Number.isFinite(n) ? n : 3)));
        };
        fix('inpGridCols'); fix('inpGridRows');
        this.updateGridRatioHint();
    },

    // 预览缓存失效:改了规格/留白/渲染长边后,导出不能继续用旧切块
    invalidateGridCache() { this._gridBlocks = null; this._gridCacheKey = ''; },

    // 切块缓存键：除了规格/留白/偏移，还必须带上「哪张照片 + 画面版本」。
    // 旧键只有 3x3@0:0,0，换照片或改调色后仍会命中上一张的 _gridBlocks，
    // 于是把旧照片/旧调色的块配上新照片的文件名写出去，用户完全无提示。
    gridCacheKey(im) {
        const { rows, cols } = this.gridSpec();
        const off = this.gridOffset();
        const pic = im || this.image || {};
        // 位图被裁切/旋转/RAW 重显影时会换掉 im.el；用弱引用序号识别，避免缓存跟着旧位图走。
        let elId = 0;
        if (pic.el && typeof pic.el === 'object') {
            if (!this._gridElIds) this._gridElIds = new WeakMap();
            elId = this._gridElIds.get(pic.el) || 0;
            if (!elId) {
                elId = (this._gridElSeq = (this._gridElSeq || 0) + 1);
                this._gridElIds.set(pic.el, elId);
            }
        }
        const digest = (v) => {
            let str = '';
            try { str = JSON.stringify(v == null ? null : v); } catch (_) { str = ''; }
            // FNV-1a 32 位：只用来判断「是否变过」，不需要抗碰撞密码学强度。
            let h = 0x811c9dc5;
            for (let i = 0; i < str.length; i++) {
                h ^= str.charCodeAt(i);
                h = Math.imul(h, 0x01000193);
            }
            return (h >>> 0).toString(36) + ':' + str.length;
        };
        const idx = Array.isArray(this.images) ? this.images.indexOf(pic) : -1;
        return rows + 'x' + cols + '@' + this.gridPad() + ':' + off.x + ',' + off.y
            + '|v' + (this._gridArtVersion || 0)
            + '|i' + idx + '.' + elId
            + '|t' + digest(this.template)
            + '|g' + digest(pic.grade)
            + '|r' + this.gridRenderMax(pic);
    },

    // 画面本身变了（调色/边框/字幕/撤销），预览里的切块同样过期。
    // 缓存键只含行列/留白，不会自己发现这点，所以由提交侧显式递增一个版本。
    bumpGridArtVersion() {
        this._gridArtVersion = (this._gridArtVersion || 0) + 1;
        this.invalidateGridCache();
    },

    // 切图渲染长边:3000/4000/6000/原图(封顶 12000 防爆内存)
    // im:批量切图时传当前那张，「原图分辨率」要按它自己的长边算
    gridRenderMax(im) {
        const el = document.getElementById('selGridRender');
        const v = (el && el.value) || '3000';
        if (v === 'original') {
            const src = im || this.image;
            const len = src && src.el ? Math.max(src.el.naturalWidth || 0, src.el.naturalHeight || 0) : 0;
            // 原图档就是原图长边：小图不再被强行抬到 3000（抬了大图反而被截成 3000）
            return Math.max(1, Math.min(len || 3000, 12000));
        }
        return Math.max(1000, Math.min(parseInt(v, 10) || 3000, 12000));
    },

    // 块间留白 px(每块四周白边,拼贴无缝)
    gridPad() { return parseInt((document.getElementById('slGridPad') && document.getElementById('slGridPad').value) || '0', 10) || 0; },

    // 构图偏移（%）：正=画面内容右移/下移（裁掉左/上），负=左移/上移
    gridOffset() {
        const read = (id) => {
            const el = document.getElementById(id);
            const n = parseInt(el && el.value, 10);
            return Number.isFinite(n) ? Math.max(-40, Math.min(40, n)) : 0;
        };
        return { x: read('slGridOffsetX'), y: read('slGridOffsetY') };
    },

    // 标签是滑块数值的唯一数据源：数字框（.pval-num）由 updateLabel 反推同步。
    // 只写 textContent 的话数字框永远是空的 —— 切图那三行就是这么「数值消失」的。
    setGridLabel(id, text) {
        if (typeof this.updateLabel === 'function') { this.updateLabel(id, text); return; }
        const el = document.getElementById(id);
        if (el && el.textContent !== text) el.textContent = text;
    },

    updateGridOffsetLabels() {
        const o = this.gridOffset();
        // 文案定成「+40%」而不是「右移 40%」：数字框只取第一个数字，剩下的才当单位，
        // 「右移 40%」会被拆成 [40] 右移 %（单位跑到数字后面）。方向由滑块位置和
        // 画布上的切图引导层表达，数字只报「偏了多少」。
        const fmt = (v) => (v > 0 ? '+' : '') + v + '%';
        this.setGridLabel('lblGridOffsetX', fmt(o.x));
        this.setGridLabel('lblGridOffsetY', fmt(o.y));
    },

    updateGridPadLabel() {
        const el = document.getElementById('slGridPad');
        if (!el) return;
        const pad = parseInt(el.value, 10) || 0;
        // 只报像素：曾补过「12px · 0.8%」，但那个百分比随渲染长边变，还把数值位从
        // 46px 撑到 58px，切图面板只有 283px 宽，滑块会被挤短一截。
        this.setGridLabel('lblGridPad', pad + 'px');
    },

    /* ── 切图引导层：把「切分区域」和「被裁掉的一边」画到画布上 ──
       起因：水平偏移拖到 +40% 时 _sliceGrid 从画布 40% 处开始切，左边整块不参与，
       但界面上既看不到数值、画布上也没有任何边界，用户只能看到「切图少了一半」。
       这层只做视觉标注：不吃点击、不进导出（导出读的是 previewCanvas 自己的像素）。 */
    gridGuideVisible() {
        const p = document.getElementById('panel-grid');
        return !!(p && p.classList.contains('active'));
    },

    hideGridGuide() {
        const g = document.getElementById('gridGuide');
        if (g) g.hidden = true;
    },

    // 与 _sliceGrid 用同一套取舍规则算切分区域（0–1 相对画布），保证画出来的框
    // 和真正切下去的区域一致：正值才偏移起点，宽度减去偏移的绝对值。
    gridRegion() {
        const off = this.gridOffset();
        const ox = Math.max(-40, Math.min(40, off.x)) / 100;
        const oy = Math.max(-40, Math.min(40, off.y)) / 100;
        return {
            ox, oy,
            x0: ox > 0 ? ox : 0,
            y0: oy > 0 ? oy : 0,
            w: Math.max(0.0001, 1 - Math.abs(ox)),
            h: Math.max(0.0001, 1 - Math.abs(oy))
        };
    },

    updateGridGuide() {
        const g = document.getElementById('gridGuide');
        if (!g) return;
        if (!this.gridGuideVisible()) { this.hideGridGuide(); return; }
        const cv = this.dom && this.dom.canvas;
        if (!cv) { this.hideGridGuide(); return; }
        const cr = cv.getBoundingClientRect();
        if (!(cr.width > 8 && cr.height > 8)) { this.hideGridGuide(); return; }

        const { rows, cols } = this.gridSpec();
        const R = this.gridRegion();
        const off = !!(R.ox || R.oy);
        // 1×1 且不偏移：画出来就是个贴着画布边缘的框，没有信息，不如不画
        if (!off && rows <= 1 && cols <= 1) { this.hideGridGuide(); return; }

        // 几何：与 app-clip.js 的 syncGeometry 同一套算法（画布视觉矩形 → 覆盖层盒）
        const host = g.parentElement;
        const hr = host ? host.getBoundingClientRect() : { left: 0, top: 0 };
        const bl = (host && host.clientLeft) || 0;
        const bt = (host && host.clientTop) || 0;
        const dpr = Math.min(2, window.devicePixelRatio || 1);
        const bw = Math.max(1, Math.round(cr.width * dpr));
        const bh = Math.max(1, Math.round(cr.height * dpr));
        g.style.left = (cr.left - hr.left - bl) + 'px';
        g.style.top = (cr.top - hr.top - bt) + 'px';
        g.style.right = 'auto';
        g.style.bottom = 'auto';
        g.style.margin = '0';
        g.style.width = cr.width + 'px';
        g.style.height = cr.height + 'px';
        g.style.transform = 'none';
        g.hidden = false;
        // 改 width/height 会清空画布，所以下面必须在设完尺寸之后再画
        if (g.width !== bw || g.height !== bh) { g.width = bw; g.height = bh; }

        const ctx = g.getContext('2d');
        if (!ctx) return;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, cr.width, cr.height);

        const W = cr.width, H = cr.height;
        const rx = R.x0 * W, ry = R.y0 * H;
        const rw = R.w * W, rh = R.h * H;

        // ① 被裁掉的区域：半透明黑 + 斜纹，一眼看出「这块不参与切图」
        const dim = (x, y, w, h) => {
            if (w < 0.5 || h < 0.5) return;
            ctx.save();
            ctx.beginPath(); ctx.rect(x, y, w, h); ctx.clip();
            // 压到近黑而不是「半透明灰」：深色主题下舞台本身就是深灰，
            // 只加一层灰会跟背景糊成一片，分不出画布边界在哪。
            ctx.fillStyle = 'rgba(4,6,5,.66)';
            ctx.fillRect(x, y, w, h);
            ctx.strokeStyle = 'rgba(0,0,0,.16)';
            ctx.lineWidth = 1;
            ctx.beginPath();
            for (let d = -h; d < w; d += 9) { ctx.moveTo(x + d, y + h); ctx.lineTo(x + d + h, y); }
            ctx.stroke();
            ctx.restore();
        };
        if (rx > 0.5) dim(0, 0, rx, H);                                       // 左
        if (rx + rw < W - 0.5) dim(rx + rw, 0, W - rx - rw, H);                // 右
        if (ry > 0.5) dim(rx, 0, rw, ry);                                      // 上（只占切分区横向段）
        if (ry + rh < H - 0.5) dim(rx, ry + rh, rw, H - ry - rh);              // 下

        // ② 切分线 + 区域外框
        const css = getComputedStyle(document.documentElement);
        const primary = (css.getPropertyValue('--primary') || '').trim() || '#2be8a8';
        ctx.save();
        ctx.strokeStyle = primary;
        ctx.lineWidth = 1.5;
        ctx.setLineDash([7, 5]);
        ctx.beginPath();
        for (let c = 1; c < cols; c++) {
            const x = Math.round(rx + rw * c / cols) + .5;
            ctx.moveTo(x, ry + 1); ctx.lineTo(x, ry + rh - 1);
        }
        for (let r = 1; r < rows; r++) {
            const y = Math.round(ry + rh * r / rows) + .5;
            ctx.moveTo(rx + 1, y); ctx.lineTo(rx + rw - 1, y);
        }
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.globalAlpha = .85;
        ctx.lineWidth = 1;
        ctx.strokeRect(Math.round(rx) + .5, Math.round(ry) + .5, Math.round(rw) - 1, Math.round(rh) - 1);
        ctx.globalAlpha = 1;
        ctx.restore();

        // ③ 把「裁掉了多少」写成一句话贴在切分区域内侧：滑块拖到哪，这里就报哪
        if (!off) return;
        const parts = [];
        if (R.ox > 0) parts.push('左侧裁掉 ' + Math.round(R.ox * 100) + '%');
        if (R.ox < 0) parts.push('右侧裁掉 ' + Math.round(-R.ox * 100) + '%');
        if (R.oy > 0) parts.push('顶部裁掉 ' + Math.round(R.oy * 100) + '%');
        if (R.oy < 0) parts.push('底部裁掉 ' + Math.round(-R.oy * 100) + '%');
        const txt = parts.join(' · ') + ' 不参与切图';

        // 字号跟着画布显示尺寸走：画布缩到 300px 时 12px 会盖掉半个画面，
        // 但也不必小于 11px —— 否则这行提示在 2x 屏上也要凑近才读得出。
        const fs = Math.max(11, Math.min(15, Math.round(Math.min(W, H) / 34)));
        ctx.font = fs + 'px system-ui, -apple-system, "Microsoft YaHei", sans-serif';
        ctx.textBaseline = 'middle';
        const tw = ctx.measureText(txt).width;
        const padX = 8, padY = 5;
        const boxW = Math.min(W - 12, tw + padX * 2);
        const boxH = fs + padY * 2;
        let bx2 = rx + 8, by2 = ry + 8;
        // 贴边时把标签推回画布内，别被裁掉一半
        bx2 = Math.max(6, Math.min(bx2, W - boxW - 6));
        by2 = Math.max(6, Math.min(by2, H - boxH - 6));
        ctx.save();
        ctx.beginPath();
        const rr = Math.min(6, boxH / 2);
        const x0 = bx2, y0 = by2, x1 = bx2 + boxW, y1 = by2 + boxH;
        ctx.moveTo(x0 + rr, y0);
        ctx.arcTo(x1, y0, x1, y1, rr); ctx.arcTo(x1, y1, x0, y1, rr);
        ctx.arcTo(x0, y1, x0, y0, rr); ctx.arcTo(x0, y0, x1, y0, rr);
        ctx.closePath();
        ctx.fillStyle = 'rgba(8,10,9,.78)';
        ctx.fill();
        ctx.fillStyle = '#fff';
        ctx.fillText(txt, x0 + padX, y0 + boxH / 2, boxW - padX * 2);
        ctx.restore();
    },

    // 画布尺寸变化（窗口缩放、照片比例切换、换机型）时重画：只 observe 画布，
    // 不 observe 引导层自己（引导层的 width/height 是它自己改的，会自激）。
    _syncGridGuideObserver() {
        if (typeof ResizeObserver !== 'function') return;
        const cv = this.dom && this.dom.canvas;
        if (!cv) return;
        if (this._gridGuideCv === cv && this._gridGuideRO) return;
        if (this._gridGuideRO) this._gridGuideRO.disconnect();
        this._gridGuideCv = cv;
        this._gridGuideRO = new ResizeObserver(() => {
            if (this.gridGuideVisible()) this.updateGridGuide();
        });
        this._gridGuideRO.observe(cv);
    },

    // 分文件夹导出开关
    gridSubdir() { const cb = document.getElementById('cbGridSubdir'); return !!(cb && cb.checked); },

    // 渲染一帧切图用画布(长边由 gridRenderMax 决定;JPG 垫白底防透明区转黑)
    // im:当前要切的照片；批量时每张各自传，免得「原图分辨率」按错图算
    async _renderGridFrame(im) {
        const prevMax = this.displayMax, prevDpr = this.uiDprOverride, prevScale = this.exportScale;
        const maxSide = this.gridRenderMax(im);
        this.displayMax = maxSide;
        this.uiDprOverride = 1;
        // setupCanvas 只认 exportScale 才能把小图**放大**到所选长边；
        // displayMax 只能缩小，旧实现只设它 → 3000/4000/6000/原图四档输出全是原尺寸。
        // 显式覆盖还顺手清掉上一次主导出残留的 exportScale（曾导致界面选 3000、
        // 实际写出 4000 的怪事）。
        this.exportScale = maxSide;
        try {
            // 批量时只补全当前这张：一次把 20 张全解成全尺寸会白涨一大截内存
            const cur = im || this.image;
            // 草稿恢复时方向校正是 2048 代理，切图要原图尺寸才不糊。
            // 与下面 ensureFullGrade 的顺序不能反：补底图会作废按小图烘的调色缓存。
            if (cur && this.ensureFullOrient) await this.ensureFullOrient(cur);
            if (cur && window.ensureFullGrade) window.ensureFullGrade(cur);
            await this._awaitFrameRender();
            let src = this.dom.canvas;
            if (this.dom.selFormat.value === 'jpeg') {
                const bg = document.createElement('canvas');
                bg.width = src.width; bg.height = src.height;
                const bx = bg.getContext('2d');
                bx.fillStyle = '#ffffff'; bx.fillRect(0, 0, bg.width, bg.height);
                bx.drawImage(src, 0, 0);
                src = bg;
            }
            return src;
        } finally {
            if (prevMax === undefined) delete this.displayMax; else this.displayMax = prevMax;
            if (prevDpr === undefined) delete this.uiDprOverride; else this.uiDprOverride = prevDpr;
            if (prevScale === undefined) delete this.exportScale; else this.exportScale = prevScale;
        }
    },

    // 把 src 的「切分区域」切成 rows×cols,返回每块 canvas(行优先 1..rows*cols;最后一行/列取剩余尺寸防漏缝;
    // pad>0 时每块四周加 pad px 白边,拼贴无缝)
    // offX/offY(%):正=内容右移/下移,等效于裁掉左/上那一边；切分区域始终留在画布内。
    _sliceGrid(src, rows, cols, pad, offX, offY) {
        const cw = src.width, ch = src.height;
        const rn = Math.max(1, Math.min(12, rows | 0 || 1));
        const cn = Math.max(1, Math.min(12, cols | 0 || 1));
        const p = pad || 0;
        const ox = Math.max(-40, Math.min(40, Number(offX) || 0)) / 100;
        const oy = Math.max(-40, Math.min(40, Number(offY) || 0)) / 100;
        const sx = Math.round((ox > 0 ? ox : 0) * cw);
        const sy = Math.round((oy > 0 ? oy : 0) * ch);
        const sw = Math.max(1, cw - Math.round(Math.abs(ox) * cw));
        const sh = Math.max(1, ch - Math.round(Math.abs(oy) * ch));
        const out = [];
        for (let r = 0; r < rn; r++) {
            const y = sy + Math.round(r * sh / rn), y2 = sy + Math.round((r + 1) * sh / rn);
            const h = Math.max(1, y2 - y);
            for (let c = 0; c < cn; c++) {
                const x = sx + Math.round(c * sw / cn), x2 = sx + Math.round((c + 1) * sw / cn);
                const w = Math.max(1, x2 - x);
                const cv = document.createElement('canvas');
                const g = cv.getContext('2d');
                if (p > 0) {
                    cv.width = w + p * 2; cv.height = h + p * 2;
                    g.fillStyle = '#ffffff'; g.fillRect(0, 0, cv.width, cv.height);
                    g.drawImage(src, x, y, w, h, p, p, w, h);
                } else {
                    cv.width = w; cv.height = h;
                    g.drawImage(src, x, y, w, h, 0, 0, w, h);
                }
                out.push(cv);
            }
        }
        return out;
    },

    _gridExt() { return (this.dom.selFormat.value === 'jpeg') ? 'jpg' : this.dom.selFormat.value; },

    // 按当前导出格式/质量把缓存切块转成可写盘文件
    // im:这些切块源自哪张照片(切图是同源裁切,EXIF 仍跟随它的主照片)
    // pick:预览里勾选的 0-based 块号；不传=全部。文件名沿用原块号，和预览对得上。
    _gridFiles(baseName, subdir, im, pick) {
        baseName = this.safeExportBase(baseName);
        const fmt = this.dom.selFormat.value;
        const mime = { jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' }[fmt] || 'image/jpeg';
        const quality = (fmt === 'jpeg' || fmt === 'webp') ? Math.min(1, Math.max(0.6, (parseInt(this.dom.slExportQuality.value, 10) || 92) / 100)) : 1;
        const ex = this._exportExifFor(im);
        const label = this.gridLabel();
        const cs = this.exportColorSpace();
        const all = this._gridBlocks || [];
        // pick 为 null = 没开过预览 / 全部勾选；[] = 用户明确一个都没勾。
        // 以前用 `pick && pick.length`，空数组会被当成「没传」而导出全部 —— 取消勾选反而全导了。
        const idxs = Array.isArray(pick) ? pick : all.map((_, i) => i);
        return idxs.map(i => {
            const cv = all[i];
            if (!cv) return null;
            const n = i + 1;
            return Object.assign({
                data: this.applyExportColorSpace(cv).toDataURL(mime, quality).split(',')[1],
                colorSpace: cs,
                filename: baseName + '_' + label + '_' + n + '.' + this._gridExt(),
                stem: baseName + '_' + label + '_' + n,
                ext: this._gridExt(),
                subdir: subdir || ''
            }, ex);
        }).filter(Boolean);
    },

    // 预览:渲染一帧 → 切块 → 弹缩略图 modal(缓存供导出复用)
    async renderGridPreview() {
        if (!this.image) { this.setStatus('请先导入照片'); return; }
        if (this._gridBusy) return;
        this._gridBusy = true;
        const { rows, cols } = this.gridSpec();
        const off = this.gridOffset();
        this.setStatus('正在渲染切图…');
        try {
            const src = await this._renderGridFrame(this.image);
            const blocks = this._sliceGrid(src, rows, cols, this.gridPad(), off.x, off.y);
            const box = document.getElementById('gridPreviewGrid');
            if (!box) { return; }
            // 自定义网格的列数不固定:用行内网格列数,替代原来的 n2/n3/n4 固定类
            box.className = 'grid-preview-grid';
            box.style.gridTemplateColumns = 'repeat(' + cols + ', minmax(0, 1fr))';
            box.innerHTML = '';
            const ext = this._gridExt();
            const baseName = (this.image.name || 'photo').replace(/\.[^.]+$/, '');
            blocks.forEach((cv, i) => {
                const cell = document.createElement('div');
                cell.className = 'grid-preview-cell';
                cell._cv = cv; cell._idx = i + 1;
                // 勾选框压在缩略图上：九宫格常常只想导出其中几块
                const pick = document.createElement('input');
                pick.type = 'checkbox';
                pick.className = 'grid-pick';
                pick.checked = true;
                pick.title = '只导出勾选的块';
                pick.addEventListener('click', (e) => { e.stopPropagation(); });
                pick.addEventListener('change', () => this.updateGridPickUI());
                cell.appendChild(pick);
                const img = document.createElement('img');
                img.src = cv.toDataURL('image/jpeg', 0.8);
                const cap = document.createElement('div');
                cap.className = 'grid-preview-cap';
                cap.textContent = '#' + (i + 1) + ' · ' + cv.width + '×' + cv.height + ' · 点击放大';
                cell.appendChild(img); cell.appendChild(cap);
                box.appendChild(cell);
            });
            const label = this.gridLabel();
            const hint = document.getElementById('gridPreviewHint');
            if (hint) hint.textContent = '共 ' + blocks.length + ' 格（' + cols + ' 列 × ' + rows + ' 行）· 每格约 ' + blocks[0].width + '×' + blocks[0].height
                + 'px · 文件名 ' + baseName + '_' + label + '_1..' + blocks.length + '.' + ext + ' · 可取消勾选只导出其中几块';
            const title = document.getElementById('gridPreviewTitle');
            if (title) title.textContent = '切图预览 · ' + cols + ' 列 × ' + rows + ' 行';
            const expBtn = document.getElementById('btnGridPreviewExport');
            if (expBtn) expBtn.textContent = '导出这 ' + blocks.length + ' 张';
            this.updateGridPickUI();
            this._gridBlocks = blocks;
            this._gridCacheKey = this.gridCacheKey();
            document.getElementById('gridPreviewModal').style.display = 'flex';
            this.setStatus('已生成切图预览,确认后导出');
        } catch (e) {
            console.warn('切图预览失败:', e);
            this.setStatus('切图预览失败');
        } finally { this._gridBusy = false; }
        this.resetProgress(); this.updateStatusBar();
    },

    // 预览里勾选了哪几块：全选返回 null（沿用原路径），否则返回 0-based 索引
    gridPickedIndexes() {
        const cells = Array.from(document.querySelectorAll('#gridPreviewGrid .grid-preview-cell'));
        if (!cells.length) return null;
        const idxs = [];
        cells.forEach((c, i) => {
            const cb = c.querySelector('.grid-pick');
            if (!cb || cb.checked) idxs.push(i);
        });
        return idxs.length === cells.length ? null : idxs;
    },

    updateGridPickUI() {
        const cells = document.querySelectorAll('#gridPreviewGrid .grid-preview-cell');
        const picked = Array.from(cells).filter(c => {
            const cb = c.querySelector('.grid-pick');
            return cb && cb.checked;
        }).length;
        const btn = document.getElementById('btnGridPreviewExport');
        if (btn) btn.textContent = (picked === cells.length)
            ? ('导出这 ' + cells.length + ' 张')
            : ('导出选中的 ' + picked + ' 张');
        return picked;
    },

    hideGridPreview() {
        const m = document.getElementById('gridPreviewModal'); if (m) m.style.display = 'none';
        this.invalidateGridCache();
        if (this.image) this.scheduleRender(true);
        this.resetProgress(); this.updateStatusBar();
    },

    // 导出:单张(预览已生成则直接导出);胶片条 Ctrl/Shift 多选则批量每张切 rows×cols 张
    async exportGridCrop() {
        if (!this.image) { this.setStatus('请先导入照片'); return; }
        if (this._gridBusy) return;
        this._gridBusy = true;
        const targets = (this.selectedIdx && this.selectedIdx.length > 1) ? this.selectedIdx.slice() : [this.currentIdx];
        let rawShort = 0;
        try {
            // 切图是按像素裁的：代理分辨率切出来的块会糊。放在选目录之前，
            // 因为单张分支要先渲染出块才弹保存框。
            if (this.rawPrepareOutput) {
                const list = targets.map(i => this.images[i]).filter(Boolean);
                const prep = await this.rawPrepareOutput(list, [this.template]);
                rawShort = (prep && prep.failed) || 0;
                // 预览缓存的块是代理尺寸切的，底图换全尺寸后必须重切
                if (prep && prep.upgraded) this.invalidateGridCache();
            }
        } catch (e) {
            this._gridBusy = false;
            this.setStatus('RAW 全尺寸显影失败：' + ((e && e.message) || '未知错误'));
            return;
        }
        const rawNote = rawShort ? ' · ' + rawShort + ' 张 RAW 为 1600px 代理' : '';
        const { rows, cols } = this.gridSpec();
        const gridCount = rows * cols;
        const pad = this.gridPad();
        const off = this.gridOffset();
        const gridLabel = this.gridLabel();
        const cacheKey = this.gridCacheKey(this.image);
        let offWrite = null;
        try {
            // 切图也会临时切换 this.image / this.template：同样不许期间的自动保存落盘。
            this._exporting = true;
            if (targets.length > 1) {
                const targetIdxs = targets.filter(i => this.images[i]);
                const totalCount = targetIdxs.length * gridCount;
                if (!totalCount) { this.setStatus('请先导入照片'); return; }
                // 先选目录再逐张渲染/写盘:不再把所有切块的 base64 同时攒在内存里。
                const loc = await window.qingframe.pickExportLocation({ count: totalCount, hintName: '切图批量' });
                if (!loc || loc.canceled) { this.setStatus('已取消切图'); return; }
                {
                    const bar0 = document.getElementById('progressBar');
                    if (bar0) bar0.style.width = '2%';
                    this.progressWrap(true);
                    const label0 = document.getElementById('exportProgressText');
                    if (label0) { label0.style.display = ''; label0.textContent = '写盘 0/' + totalCount + ' · ' + gridLabel; }
                }
                let writeBase = 0, okCount = 0, failCount = 0, lastW = 0, lastH = 0;
                offWrite = window.qingframe.onExportProgress((d) => {
                    const done = Math.min(totalCount, writeBase + d.done);
                    const bar = document.getElementById('progressBar');
                    if (bar) bar.style.width = Math.round((done / totalCount) * 100) + '%';
                    const label = document.getElementById('exportProgressText');
                    if (label) { label.style.display = ''; label.textContent = '写盘 ' + done + '/' + totalCount + ' · ' + gridLabel; }
                    if (done >= totalCount && offWrite) { offWrite(); offWrite = null; }
                });
                const originalIdx = this.currentIdx;
                const baseTemplate = this.template;
                try {
                    for (let k = 0; k < targetIdxs.length; k++) {
                        const idx = targetIdxs[k];
                        const im = this.images[idx];
                        this.currentIdx = idx; this.image = im;
                        this.invalidateStyleCaches && this.invalidateStyleCaches();
                        const srcTpl = this.exportTemplateFor(im, idx, originalIdx, baseTemplate);
                        this.template = srcTpl ? JSON.parse(JSON.stringify(srcTpl)) : baseTemplate;
                        this.normalizeTemplate && this.normalizeTemplate();
                        this.showExportProgress(k, targetIdxs.length, im.name);
                        const src = await this._renderGridFrame(im);
                        const blocks = this._sliceGrid(src, rows, cols, pad, off.x, off.y);
                        if (blocks[0]) { lastW = blocks[0].width; lastH = blocks[0].height; }
                        this._gridBlocks = blocks;
                        const baseName = this.safeExportBase(im.name || ('photo' + (idx + 1)));
                        const files = this._gridFiles(baseName, this.gridSubdir() ? baseName : '', im);
                        this._gridBlocks = null;
                        this.setStatus('正在批量切图 ' + (k + 1) + '/' + targetIdxs.length + '…');
                        writeBase = okCount + failCount;
                        // 只有最后一张照片的写盘才弹系统通知；batchTotal 让通知报整批张数，
                        // 而不是最后一张的 9 块。
                        const wr = await window.qingframe.writeExportFiles({
                            location: loc,
                            files,
                            silent: k < targetIdxs.length - 1,
                            batchTotal: totalCount,
                        }) || {};
                        okCount += wr.ok || 0;
                        failCount += wr.fail || 0;
                    }
                } finally {
                    this.currentIdx = originalIdx; this.image = this.images[originalIdx];
                    this.invalidateStyleCaches && this.invalidateStyleCaches();
                    this.template = baseTemplate;
                    this.invalidateGridCache();
                }
                const sizeText = lastW ? ' · 每块约 ' + lastW + '×' + lastH + 'px' : '';
                this.setStatus('批量' + gridLabel + '完成:' + targetIdxs.length + '张×' + gridCount + '=' + totalCount + '张,成功 ' + okCount + (failCount ? ',失败 ' + failCount : '') + sizeText);
                return;
            }
            // 单张:预览已生成且规格/留白未变则用缓存,否则现渲染
            let blocks = (this._gridBlocks && this._gridCacheKey === cacheKey) ? this._gridBlocks : null;
            if (!blocks) {
                this.setStatus('正在渲染切图…');
                this.showExportProgress(0, 1, this.image.name);
                const src = await this._renderGridFrame(this.image);
                blocks = this._sliceGrid(src, rows, cols, pad, off.x, off.y);
                this._gridBlocks = blocks;
                this._gridCacheKey = cacheKey;
            }

            const baseName = this.safeExportBase(this.image.name || 'photo');
            // 预览里取消勾选的块不写盘；没开过预览就按全部导出
            const picked = this.gridPickedIndexes();
            const files = this._gridFiles(baseName, this.gridSubdir() ? baseName : '', this.image, picked);
            // 预览里把块全部取消勾选时 files 是空数组：不能再往下走，
            // 否则会弹一次保存框、写 0 个文件，最后报「切图导出失败」。
            if (!files.length) { this.setStatus('没有勾选任何切图块，先在上方预览里勾选要导出的块'); return; }
            const loc = await window.qingframe.pickExportLocation({ count: files.length, hintName: baseName + '_' + gridLabel });
            if (!loc || loc.canceled) { this.setStatus('已取消切图'); this.scheduleRender(true); return; }
            {
                const bar0 = document.getElementById('progressBar');
                if (bar0) bar0.style.width = '2%';
                this.progressWrap(true);
                const label0 = document.getElementById('exportProgressText');
                if (label0) { label0.style.display = ''; label0.textContent = '写盘 0/' + files.length + ' · ' + gridLabel; }
            }
            offWrite = window.qingframe.onExportProgress((d) => {
                const bar = document.getElementById('progressBar');
                if (bar) bar.style.width = Math.round((d.done / d.total) * 100) + '%';
                const label = document.getElementById('exportProgressText');
                if (label) { label.style.display = ''; label.textContent = '写盘 ' + d.done + '/' + d.total + ' · ' + gridLabel; }
                if (d.done >= d.total && offWrite) { offWrite(); offWrite = null; }
            });
            const wr = await window.qingframe.writeExportFiles({ location: loc, files }) || {};
            const sizeText = blocks[0] ? ' · 每块约 ' + blocks[0].width + '×' + blocks[0].height + 'px' : '';
            this.setStatus(wr.ok ? (gridLabel === '九宫格' ? '九宫格切图完成' : '切图完成') + ':成功 ' + wr.ok + ' 张' + (wr.fail ? ',失败 ' + wr.fail : '') + sizeText + rawNote : '切图导出失败');
            this.hideGridPreview();
        } catch (e) {
            console.warn('切图导出失败:', e, (e && e.stack || ''));
            this.setStatus('切图导出失败:' + (e && e.message || ''));
        } finally {
            this._gridBusy = false;
            this._exporting = false;
            // 收尾必须放在 finally:批量/单张各有 4 处提前 return(空结果、取消目录…),
            // 放在 try 之后会被全部绕过 —— 导出成功后状态栏仍留着「写盘 n/N」和取消按钮。
            if (offWrite) { offWrite(); offWrite = null; }
            this.resetProgress(); this.updateStatusBar();
            if (this.scheduleRender) this.scheduleRender(true);
        }
    },

    // 切图设置记忆:规格/列/行/渲染长边/留白/分文件夹 存 localStorage
    loadGridPrefs() {
        try {
            const raw = localStorage.getItem('qfs-grid-prefs');
            if (!raw) {
                // 首次使用（没有记忆）：HTML 默认值已经对，但标签还空着 —— 数字框靠
                // 标签反推，不补这一次，切图面板的三个数值位会一直是空白。
                this.updateGridPadLabel(); this.updateGridOffsetLabels();
                return;
            }
            const p = JSON.parse(raw);
            const set = (id, v) => { const el = document.getElementById(id); if (el && v !== undefined && v !== null) el.value = v; };
            const chk = (id, v) => { const el = document.getElementById(id); if (el && v !== undefined && v !== null) el.checked = !!v; };
            set('selGridSize', p.size); set('selGridRender', p.render); set('slGridPad', p.pad); chk('cbGridSubdir', p.subdir);
            set('inpGridCols', p.cols); set('inpGridRows', p.rows);
            set('slGridOffsetX', p.offX); set('slGridOffsetY', p.offY);
            this.updateGridPadLabel(); this.updateGridOffsetLabels();
            this.syncGridCustomUI();
        } catch (e) { console.warn('loadGridPrefs:', e); }
    },

    saveGridPrefs() {
        try {
            const g = (id) => { const el = document.getElementById(id); return el ? el.value : undefined; };
            const chk = (id) => { const el = document.getElementById(id); return el ? el.checked : undefined; };
            localStorage.setItem('qfs-grid-prefs', JSON.stringify({
                size: g('selGridSize'), render: g('selGridRender'), pad: g('slGridPad'), subdir: chk('cbGridSubdir'),
                cols: g('inpGridCols'), rows: g('inpGridRows'),
                offX: g('slGridOffsetX'), offY: g('slGridOffsetY')
            }));
        } catch (e) { console.warn('saveGridPrefs:', e); }
    },

    // ── 自动更新 UI:渲染层横幅处理(主进程 electron-updater 事件经 preload 推送) ──
    initUpdater() {
        const api = window.qingframe;
        if (!api || !api.onUpdaterEvent) return;
        this._updater = { state: 'idle' };
        this._updaterOff = api.onUpdaterEvent((ev) => this._onUpdaterEvent(ev));
        // 上次已经下好并校验过新安装包（重启/重试后）→ 直接显示「立即重启」，不再让用户重下
        if (api.pendingUpdate) {
            api.pendingUpdate().then((r) => {
                if (!r || !r.ok) return;
                if (this._updater && this._updater.state !== 'idle') return;
                this._updateInfo = { version: r.version, releaseNotes: r.releaseNotes };
                this._onUpdaterEvent({ type: 'downloaded', viaMirror: true });
            }).catch(() => { /* 没有待安装更新就算了 */ });
        }
        // 打包版主进程已延迟静默检查;这里再兜底一次,确保横幅就绪(仅 idle 时触发,防重复)
        setTimeout(() => {
            if (this._updater && this._updater.state === 'idle' && api.checkForUpdates) this.checkUpdates(true);
        }, 5000);
        // 更新内容详情按钮
        const nb = this.$ && this.$('btnUpdateNotes');
        if (nb) nb.addEventListener('click', () => this.showUpdateNotes());
        const nc = document.getElementById('updateNotesClose'), nk = document.getElementById('updateNotesOk');
        if (nc) nc.addEventListener('click', () => this.hideUpdateNotes());
        if (nk) nk.addEventListener('click', () => this.hideUpdateNotes());
        const nm = document.getElementById('updateNotesModal');
        if (nm) nm.addEventListener('click', (e) => { if (e.target === nm) this.hideUpdateNotes(); });
    },

    // ── 更新下载源(镜像)：更新清单已由发布者签名，任意来源都会先验签；这里影响清单与安装包的下载路径 ──
    // 下拉预设与输入框共用同一个值：下拉=快捷选择，输入框=可查看/手改的真实地址。
    MIRROR_CUSTOM: '__custom__',
    // 「自定义」才展开输入框；直连/预设镜像只保留下拉，减少常驻表单。
    _syncMirrorCustomVisible() {
        const sel = document.getElementById('selUpdateMirror');
        const wrap = document.getElementById('updateMirrorCustom');
        if (!wrap) return;
        wrap.hidden = !(sel && sel.value === this.MIRROR_CUSTOM);
    },
    // 把「已存的镜像地址」映射回下拉框：命中预设就选中它，空=直连，其余=自定义。
    // 保存后主进程可能做归一化（r.mirror 与输入值不同），所以读值与保存后都要回调这里。
    _syncMirrorSelect(value) {
        const sel = document.getElementById('selUpdateMirror');
        if (!sel) return;
        const v = (value || '').trim();
        let hit = false;
        for (const opt of sel.options) {
            if (opt.value && opt.value !== this.MIRROR_CUSTOM && opt.value === v) { sel.value = opt.value; hit = true; break; }
        }
        if (!hit) sel.value = v ? this.MIRROR_CUSTOM : '';
        this._syncMirrorCustomVisible();
    },
    // 手动改输入框：下拉跟着回到对应项（改到无法识别的值就落到「自定义」）。
    onMirrorInput() {
        const el = document.getElementById('tfUpdateMirror');
        this._syncMirrorSelect(el ? el.value : '');
    },
    // 下拉选中：现成镜像直接填入并保存，省去「选完还要手填再保存」；
    // 选「自定义」不保存，只把光标交给输入框，等用户填完自己点保存。
    onMirrorSelectChange() {
        const sel = document.getElementById('selUpdateMirror');
        const el = document.getElementById('tfUpdateMirror');
        if (!sel || !el) return;
        if (sel.value === this.MIRROR_CUSTOM) {
            this._syncMirrorCustomVisible();
            el.focus();
            if (el.select) el.select();
            return;
        }
        el.value = sel.value;
        this._syncMirrorCustomVisible();
        this.saveUpdateMirror();
    },
    async syncUpdateMirrorField() {
        const el = document.getElementById('tfUpdateMirror');
        const hint = document.getElementById('aboutMirrorHint');
        if (!el) return;
        try {
            const p = (window.qingframe && window.qingframe.getPrefs) ? await window.qingframe.getPrefs() : null;
            el.value = (p && p.updateMirror) || '';
            this._syncMirrorSelect(el.value);
            if (hint) {
                hint.textContent = el.value ? '当前优先走指定镜像；更新清单已验签，校验值取自签名清单' : '自动选源：镜像与 GitHub 并发，清单验签后下载并校验';
                hint.className = 'about-status about-mirror-hint';
            }
        } catch (_) { /* 读不到 prefs 就当直连 */ }
        this._syncMirrorSelect(el.value);
    },
    async saveUpdateMirror() {
        const el = document.getElementById('tfUpdateMirror');
        const hint = document.getElementById('aboutMirrorHint');
        if (!el || !window.qingframe || !window.qingframe.setUpdateMirror) return;
        const r = await window.qingframe.setUpdateMirror(el.value)
            .catch((e) => ({ ok: false, error: (e && e.message) || '保存失败' }));
        if (!hint) return;
        if (r && r.ok) {
            el.value = r.mirror || '';
            // 主进程可能做归一化(去空格/补尾斜杠等)，r.mirror 未必等于刚提交的值，
            // 所以按返回值重设输入框并回同步下拉，避免下拉停在「自定义」而值其实命中预设。
            this._syncMirrorSelect(el.value);
            hint.textContent = r.mirror ? '已保存：下次检查与下载优先走该镜像（清单验签，安装包按签名清单校验）' : '已清空：恢复自动选源（镜像 + GitHub 并发）';
            hint.className = 'about-status about-mirror-hint ok';
        } else {
            hint.textContent = '保存失败：' + ((r && r.error) || '未知错误');
            hint.className = 'about-status about-mirror-hint error';
        }
    },

    // ── 关于页内联状态(避免结果落到被弹窗遮住的主界面状态栏) ──
    _setAboutUpdateStatus(text, tone) {
        const el = document.getElementById('aboutUpdateStatus');
        if (!el) return;
        el.textContent = text || '';
        el.className = 'about-status' + (tone ? ' ' + tone : '');
    },
    _setAboutUpdateAction(label, mode) {
        const el = document.getElementById('aboutUpdateAction');
        if (!el) return;
        if (!label) {
            el.style.display = 'none';
            el.textContent = '';
            el.dataset.mode = '';
            return;
        }
        el.textContent = label;
        el.dataset.mode = mode || '';
        el.style.display = '';
    },
    _setAboutDiagStatus(text, tone) {
        const el = document.getElementById('aboutDiagStatus');
        if (!el) return;
        el.textContent = text || '';
        el.className = 'about-status about-diag-status' + (tone ? ' ' + tone : '');
    },
    _aboutReleasesUrl() {
        return 'https://github.com/lumos-1s/Qing-Frame-Shadow/releases';
    },
    // 打开关于页时,把之前静默检查/下载留下的状态带进来。
    syncAboutUpdateState() {
        const info = this._aboutInfo || {};
        this._setAboutUpdateAction('');
        if (!info.packaged) { this._setAboutUpdateStatus('开发模式：不检查更新'); return; }
        if (info.portable) {
            this._setAboutUpdateStatus('便携版不支持自动更新', 'warn');
            this._setAboutUpdateAction('前往 Releases', 'releases');
            return;
        }
        const st = this._updater && this._updater.state;
        if (st === 'available') {
            const v = this._updateInfo && this._updateInfo.version;
            this._setAboutUpdateStatus('发现新版本' + (v ? ' v' + v : ''), 'ok');
            this._setAboutUpdateAction('立即更新', 'download');
        } else if (st === 'not-available') {
            this._setAboutUpdateStatus('已是最新版本', 'ok');
        } else if (st === 'progress') {
            const p = (typeof this._updateProgress === 'number') ? ' ' + this._updateProgress + '%' : '…';
            this._setAboutUpdateStatus('正在下载更新' + p);
        } else if (st === 'downloaded') {
            this._setAboutUpdateStatus('更新已下载，重启生效', 'ok');
            this._setAboutUpdateAction('立即重启', 'install');
        } else if (st === 'error') {
            this._setAboutUpdateStatus('更新失败：' + (this._updaterError || '网络异常'), 'error');
            this._setAboutUpdateAction(this._updateInfo ? '重试下载' : '重试检查', this._updateInfo ? 'download' : 'check');
        } else {
            this._setAboutUpdateStatus('');
        }
    },
    // updater 事件到达时同步关于页;即使弹窗没开也记录状态,下次打开可恢复。
    _syncAboutUpdaterEvent(ev) {
        const info = this._aboutInfo || {};
        if (!info.packaged || info.portable) return;
        if (ev.type === 'available') {
            this._setAboutUpdateStatus('发现新版本' + (ev.version ? ' v' + ev.version : ''), 'ok');
            this._setAboutUpdateAction('立即更新', 'download');
        } else if (ev.type === 'not-available') {
            this._setAboutUpdateStatus('已是最新版本', 'ok');
            this._setAboutUpdateAction('');
        } else if (ev.type === 'progress') {
            const p = Math.max(0, Math.min(100, Math.round((ev.percent || 0) * 10) / 10));
            this._setAboutUpdateStatus('正在下载更新 ' + p + '%');
            this._setAboutUpdateAction('');
        } else if (ev.type === 'downloaded') {
            this._setAboutUpdateStatus('更新已下载，重启生效', 'ok');
            this._setAboutUpdateAction('立即重启', 'install');
        } else if (ev.type === 'error') {
            this._setAboutUpdateStatus((ev.stage === 'download' ? '下载失败：' : '更新失败：') + (ev.message || '网络异常'), 'error');
            this._setAboutUpdateAction(this._updateInfo ? '重试下载' : '重试检查', this._updateInfo ? 'download' : 'check');
        }
    },
    async checkUpdatesFromAbout() {
        const info = this._aboutInfo || {};
        const api = window.qingframe;
        if (!info.packaged) { this._setAboutUpdateStatus('开发模式：不检查更新'); return; }
        if (info.portable) {
            this._setAboutUpdateStatus('便携版不支持自动更新', 'warn');
            this._setAboutUpdateAction('前往 Releases', 'releases');
            return;
        }
        if (!api || !api.checkForUpdates) {
            this._setAboutUpdateStatus('当前版本不支持自动更新', 'warn');
            this._setAboutUpdateAction('前往 Releases', 'releases');
            return;
        }
        // 下载中/已下载时不要再触发检查,避免把状态拉回"检查中"。
        const st = this._updater && this._updater.state;
        if (st === 'progress') {
            this._setAboutUpdateStatus('更新正在下载中…');
            return;
        }
        if (st === 'downloaded') {
            this._setAboutUpdateStatus('更新已下载，重启生效', 'ok');
            this._setAboutUpdateAction('立即重启', 'install');
            return;
        }
        if (this._aboutChecking) return;
        this._aboutChecking = true;
        this._aboutUpdateSeen = '';
        this._updateProgress = null;
        this._updaterError = '';
        const btn = document.getElementById('btnAboutCheck');
        if (btn) btn.disabled = true;
        this._setAboutUpdateAction('');
        this._setAboutUpdateStatus('正在检查更新…');
        const r = await api.checkForUpdates().catch((e) => ({ ok: false, message: (e && e.message) || '检查失败' }));
        this._aboutChecking = false;
        if (btn) btn.disabled = false;
        if (r && r.ok) {
            if (!this._aboutUpdateSeen) this._setAboutUpdateStatus('检查完成，未发现新版本', 'ok');
        } else {
            const msg = (r && r.message) || '网络异常';
            if (/当前版本不支持在线自动更新/.test(msg)) {
                // 未生成 app-update.yml 的目录版 / 不支持自动更新的构建:不是网络错误,给手动入口。
                this._setAboutUpdateStatus('当前版本不支持自动更新', 'warn');
                this._setAboutUpdateAction('前往 Releases', 'releases');
            } else if (this._aboutUpdateSeen !== 'error') {
                this._setAboutUpdateStatus('检查更新失败：' + msg, 'error');
                this._setAboutUpdateAction('重试检查', 'check');
            }
        }
    },
    async aboutStartDownload() {
        const api = window.qingframe;
        if (!api || !api.startUpdateDownload) {
            this._setAboutUpdateStatus('当前版本不支持自动更新', 'warn');
            this._setAboutUpdateAction('前往 Releases', 'releases');
            return;
        }
        this._setAboutUpdateAction('');
        this._setAboutUpdateStatus('正在准备下载更新…');
        const r = await api.startUpdateDownload().catch((e) => ({ ok: false, message: (e && e.message) || '下载失败' }));
        if (r && r.alreadyRunning) {
            this._setAboutUpdateStatus('更新正在下载中…');
            this._setAboutUpdateAction('');
        } else if (r && r.ok === false) {
            if (r.latest) {
                this._updateInfo = null;
                this._setAboutUpdateStatus('已是最新版本', 'ok');
                this._setAboutUpdateAction('');
            } else {
                this._setAboutUpdateStatus('下载更新失败：' + ((r && r.message) || '网络异常'), 'error');
                this._setAboutUpdateAction(this._updateInfo ? '重试下载' : '重试检查', this._updateInfo ? 'download' : 'check');
            }
        } else if (this._aboutUpdateSeen !== 'downloaded') {
            // 正常情况下 downloaded 事件会先到;这里兜底,避免一直停在"准备下载"。
            this._setAboutUpdateStatus('更新已下载，重启生效', 'ok');
            this._setAboutUpdateAction('立即重启', 'install');
        }
    },
    async aboutUpdateActionClick() {
        const el = document.getElementById('aboutUpdateAction');
        const mode = el ? el.dataset.mode : '';
        const api = window.qingframe;
        if (mode === 'releases') {
            const r = await this.openExternal(this._aboutReleasesUrl());
            if (!r || !r.ok) this._setAboutUpdateStatus('打开 Releases 失败，请检查网络', 'error');
            return;
        }
        if (mode === 'install') { if (api && api.quitAndInstall) api.quitAndInstall(); return; }
        if (mode === 'download') { await this.aboutStartDownload(); return; }
        if (mode === 'check') { await this.checkUpdatesFromAbout(); }
    },
    showUpdateNotes() {
        const m = document.getElementById('updateNotesModal'), b = document.getElementById('updateNotesBody');
        if (!m || !b) return;
        const info = this._updateInfo;
        let note = (info && (info.releaseNotes || info.releaseNotesString)) || '';
        if (Array.isArray(note)) {
            // 多版本 releaseNotes 时优先展示当前待更新版本，取不到再退回最后一条
            const pick = note.find(n => n && String(n.version || '') === String((info && info.version) || ''))
                || note[note.length - 1];
            note = pick && (pick.note || pick.body || '');
        }
        const html = this.releaseNotesToHtml(String(note || '').trim());
        b.innerHTML = html || '<div class="rn-line">暂无更新说明</div>';
        m.style.display = 'flex';
    },
    releaseNotesToHtml(text) {
        const raw = String(text || '').trim();
        if (!raw) return '';
        // electron-builder / GitHub 有时把 releaseNotes 写成 HTML（<h2>、<ul>、<a>…），
        // 旧实现直接丢给 mdToHtml 会先转义，用户看到的是一屏标签源码。
        // 只有出现块级标签才走 HTML 分支：Markdown 里零星的 <br> 仍按 Markdown 渲染。
        if (!/<(?:p|div|ul|ol|li|h[1-6]|blockquote|pre|table|section|article|details|summary)\b[^>]*>/i.test(raw)) {
            return this.mdToHtml(raw);
        }
        const esc = (x) => String(x).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
        // 从远端来的内容只保留排版标签；脚本/样式/图片/表单等整棵子树丢弃。
        const BLOCKED = new Set(['script', 'style', 'iframe', 'object', 'embed', 'link', 'meta', 'img',
            'picture', 'source', 'video', 'audio', 'svg', 'math', 'form', 'input', 'button',
            'textarea', 'select', 'option', 'template', 'base', 'canvas']);
        const doc = new DOMParser().parseFromString(raw, 'text/html');
        const inline = (node) => {
            if (node.nodeType === 3) return esc(node.nodeValue);
            if (node.nodeType !== 1) return '';
            const tag = node.tagName.toLowerCase();
            if (BLOCKED.has(tag)) return '';
            if (tag === 'br') return '<br>';
            const inner = [...node.childNodes].map(inline).join('');
            if (tag === 'strong' || tag === 'b') return `<strong>${inner}</strong>`;
            if (tag === 'em' || tag === 'i') return `<em>${inner}</em>`;
            if (tag === 'code' || tag === 'kbd') return `<code>${inner}</code>`;
            if (tag === 'del' || tag === 's') return `<del>${inner}</del>`;
            if (tag === 'a') {
                const href = (node.getAttribute('href') || '').trim();
                return /^(https?:|mailto:)/i.test(href)
                    ? `<a href="${esc(href)}" target="_blank" rel="noopener noreferrer">${inner}</a>`
                    : inner;
            }
            return inner;
        };
        const block = (node) => {
            if (node.nodeType === 3) {
                const t = String(node.nodeValue || '').replace(/\s+/g, ' ').trim();
                return t ? `<div class="rn-line">${esc(t)}</div>` : '';
            }
            if (node.nodeType !== 1) return '';
            const tag = node.tagName.toLowerCase();
            if (BLOCKED.has(tag)) return '';
            if (tag === 'br') return '';
            if (/^h[1-6]$/.test(tag)) return `<div class="rn-h">${[...node.childNodes].map(inline).join('')}</div>`;
            if (tag === 'ul' || tag === 'ol') {
                const lis = [...node.children].filter(c => c.tagName.toLowerCase() === 'li');
                if (!lis.length) return [...node.childNodes].map(block).join('');
                return `<ul class="rn-list">${lis.map(li => `<li>${[...li.childNodes].map(inline).join('')}</li>`).join('')}</ul>`;
            }
            if (tag === 'p') {
                const inner = [...node.childNodes].map(inline).join('');
                return inner.trim() ? `<div class="rn-line">${inner}</div>` : '';
            }
            if (tag === 'pre') {
                const t = String(node.textContent || '').trim();
                return t ? `<div class="rn-line"><code>${esc(t).replace(/\r?\n/g, '<br>')}</code></div>` : '';
            }
            if (tag === 'li') {
                const inner = [...node.childNodes].map(inline).join('');
                return inner.trim() ? `<div class="rn-line">${inner}</div>` : '';
            }
            // div/section/details/summary/table 等容器：继续按块级渲染子节点
            return [...node.childNodes].map(block).join('');
        };
        return [...doc.body.childNodes].map(block).join('');
    },
    hideUpdateNotes() {
        const m = document.getElementById('updateNotesModal');
        if (m) m.style.display = 'none';
    },
    _onUpdaterEvent(ev) {
        if (!this._updater) this._updater = {};
        this._updater.state = ev.type;
        this._aboutUpdateSeen = ev.type;
        if (ev.type === 'available') this._updateInfo = { version: ev.version, releaseNotes: ev.releaseNotes };
        else if (ev.type === 'progress') this._updateProgress = Math.max(0, Math.min(100, Math.round((ev.percent || 0) * 10) / 10));
        else if (ev.type === 'error') this._updaterError = ev.message || '网络异常';
        this._syncAboutUpdaterEvent(ev);
        const $ = this.$;
        const b = $('updateBanner'), t = $('updateBannerText');
        if (!b || !t) return;
        const bar = $('updateProgressBar'), barWrap = $('updateProgressWrap'), act = $('btnUpdateAction');
        // 「下载慢？」只在还没下完时有用：available / progress / error 三态显示
        const slow = document.getElementById('btnUpdateSlow');
        const showSlow = (on) => { if (slow) slow.style.display = on ? '' : 'none'; };
        if (ev.type === 'available') {
            this._updateInfo = { version: ev.version, releaseNotes: ev.releaseNotes };
            t.textContent = '发现新版本 v' + (ev.version || '') + '，点击更新';
            if (barWrap) barWrap.style.display = 'none';
            if (act) { act.textContent = '立即更新'; act.disabled = false; }
            const nb = document.getElementById('btnUpdateNotes');
            if (nb) nb.style.display = '';
            showSlow(true);
            b.style.display = 'flex';
        } else if (ev.type === 'not-available') {
            this._updateInfo = null;
            if (this._checking) { this.setStatus('已是最新版本'); this._checking = false; }
            // 之前失败留下的横幅（重试后确认已是最新）一并收掉
            if (b) b.style.display = 'none';
            showSlow(false);
        } else if (ev.type === 'progress') {
            const p = Math.max(0, Math.min(100, Math.round((ev.percent || 0) * 10) / 10));
            if (barWrap) barWrap.style.display = '';
            if (bar) bar.style.width = p + '%';
            t.textContent = '正在下载更新 ' + p + '%';
            if (act) { act.textContent = '下载中…'; act.disabled = true; }
            showSlow(true);
            b.style.display = 'flex';
        } else if (ev.type === 'downloaded') {
            t.textContent = '更新已下载完成，重启即可生效';
            if (barWrap) barWrap.style.display = 'none';
            if (act) { act.textContent = '立即重启'; act.disabled = false; }
            showSlow(false);
            b.style.display = 'flex';
        } else if (ev.type === 'error') {
            t.textContent = (ev.stage === 'download' ? '下载更新失败：' : '检查更新失败：') + (ev.message || '网络异常');
            if (barWrap) barWrap.style.display = 'none';
            if (act) { act.textContent = '重试'; act.disabled = false; }
            showSlow(true);
            b.style.display = 'flex';
        } else {
            const nb = document.getElementById('btnUpdateNotes');
            if (nb) nb.style.display = 'none';
            showSlow(false);
        }
    },
    async checkUpdates(silent) {
        const api = window.qingframe;
        if (!api || !api.checkForUpdates) { this.setStatus('当前为开发模式，不检查更新'); return; }
        this._checking = true;
        const r = await api.checkForUpdates().catch(() => ({ ok: false, message: '检查失败' }));
        this._checking = false;
        if (!silent && r && !r.ok) this.setStatus('检查更新失败：' + ((r && r.message) || '网络异常'));
    },
    updateAction() {
        const st = this._updater && this._updater.state;
        const api = window.qingframe;
        if (!api) return;
        if (st === 'downloaded') { if (api.quitAndInstall) api.quitAndInstall(); return; }
        if (st === 'progress') return; // 下载中，按钮已禁用，别重复触发
        // 手上还没有「检查到的新版」（启动检查失败/超时，或只点过检查）时先重新检查，
        // 直接走下载会被主进程拒绝；检查到新版后 available 事件会把按钮变成「立即更新」。
        if (!this._updateInfo) { this.checkUpdates(false); return; }
        // available / error(下载失败) → 开始下载(或重试);主进程 downloadUpdate 会推送 progress 事件
        if (api.startUpdateDownload) {
            api.startUpdateDownload().then((r) => {
                if (!r || r.ok !== false) return;
                if (r.latest) {
                    this._updateInfo = null;
                    this._onUpdaterEvent({ type: 'not-available' });
                    this.setStatus('已是最新版本');
                    return;
                }
                this._onUpdaterEvent({ type: 'error', message: r.message || '下载失败', stage: 'download' });
            }).catch((e) => {
                this._onUpdaterEvent({ type: 'error', message: (e && e.message) || '下载失败', stage: 'download' });
            });
        } else this.checkUpdates(true);
    },
    hideUpdateBanner() {
        const b = document.getElementById('updateBanner');
        if (b) b.style.display = 'none';
    },

    // ── 诊断日志:环形缓冲记录操作/异常,一键导出(同 yt-dlp --verbose 思路) ──
    initDiag() {
        this._diagBuf = [];
        this.diagLog = (m) => {
            if (!this._diagBuf) this._diagBuf = [];
            this._diagBuf.push(new Date().toLocaleTimeString('zh-CN', { hour12: false }) + '  ' + String(m));
            if (this._diagBuf.length > 200) this._diagBuf = this._diagBuf.slice(-200);
        };
        window.addEventListener('error', (e) => { this.diagLog && this.diagLog('[异常] ' + (e && e.message)); });
        window.addEventListener('unhandledrejection', (e) => { this.diagLog && this.diagLog('[Promise异常] ' + ((e && e.reason && e.reason.message) || e.reason)); });
        // 「放后台久了回来卡死」类问题：日志里要能看出卡在哪一步。
        // ① 可见性切换——判断是切回来才开始卡的，还是后台期间就积累的；
        // ② 长任务——主线程被阻塞超过 800ms 就记一笔（渲染/烘焙/解码都会留下痕迹）。
        document.addEventListener('visibilitychange', () => {
            this.diagLog && this.diagLog('[可见性] ' + (document.hidden ? 'hidden' : 'visible'));
        });
        try {
            if (typeof PerformanceObserver === 'function') {
                const po = new PerformanceObserver((list) => {
                    for (const e of list.getEntries()) {
                        if (e && e.duration >= 800 && this.diagLog) {
                            this.diagLog('[长任务] ' + Math.round(e.duration) + 'ms');
                        }
                    }
                });
                po.observe({ entryTypes: ['longtask'] });
            }
        } catch (_) { /* 不支持 longtask 就当没有 */ }
        const bd = document.getElementById('btnExportDiag');
        if (bd) bd.addEventListener('click', () => this.exportDiagnostics());
        const bc = document.getElementById('btnCopyDiag');
        if (bc) bc.addEventListener('click', () => this.copyDiagnostics());
        const bo = document.getElementById('btnOpenDataDir');
        if (bo) bo.addEventListener('click', () => this.openDataDir());
    },
    async buildDiagnosticsText() {
        const api = window.qingframe;
        if (!api || !api.getAppInfo) return '';
        let info = {};
        try { info = (await api.getAppInfo()) || {}; } catch (e) { this.diagLog('[异常] 读取应用信息失败: ' + e.message); }
        const packageType = !info.packaged ? '开发模式' : (info.portable ? '便携版' : '安装版');
        const lines = [];
        lines.push('清框影 诊断日志');
        lines.push('生成时间: ' + new Date().toLocaleString('zh-CN', { hour12: false }));
        lines.push('版本: ' + (info.version || '未知'));
        lines.push('安装类型: ' + packageType);
        lines.push('Electron: ' + (info.electron || '') + ' · Chrome: ' + (info.chrome || '') + ' · Node: ' + (info.node || ''));
        lines.push('平台: ' + (info.platform || '') + ' ' + (info.arch || ''));
        lines.push('系统版本: ' + (info.osRelease || '未知'));
        lines.push('userData: ' + (info.userData || ''));
        lines.push('appPath: ' + (info.appPath || ''));
        lines.push('');
        lines.push('── 操作日志(最近 ' + ((this._diagBuf || []).length) + ' 条) ──');
        (this._diagBuf || []).forEach(l => lines.push(l));
        return lines.join('\n');
    },
    async exportDiagnostics() {
        const api = window.qingframe;
        if (!api || !api.getAppInfo) {
            this._setAboutDiagStatus('开发模式下不可导出诊断日志', 'warn');
            this.setStatus('开发模式下不可导出诊断日志');
            return;
        }
        this.diagLog('导出诊断日志');
        this._setAboutDiagStatus('正在生成诊断日志…');
        const text = await this.buildDiagnosticsText();
        if (!text) {
            this._setAboutDiagStatus('诊断信息生成失败', 'error');
            this.setStatus('诊断信息生成失败');
            return;
        }
        // 不用 catch 吞错:把 invoke 的真实失败原因透传出来(常见:主进程没重启,handler 未注册)
        let r;
        try { r = await api.saveDiagnosticsFile(text); }
        catch (e) { r = { ok: false, message: (e && e.message) || '保存失败' }; }
        if (r && r.ok) {
            const msg = '诊断日志已保存: ' + (r.path || '');
            this._setAboutDiagStatus(msg, 'ok');
            this.setStatus(msg);
        } else if (r && r.canceled) {
            this._setAboutDiagStatus('已取消导出诊断日志');
            this.setStatus('已取消导出诊断日志');
        } else {
            const msg = '诊断日志导出失败: ' + ((r && r.message) || '未知原因');
            this._setAboutDiagStatus(msg, 'error');
            this.setStatus(msg);
        }
    },
    async copyDiagnostics() {
        const api = window.qingframe;
        if (!api || !api.getAppInfo) {
            this._setAboutDiagStatus('开发模式下不可复制诊断信息', 'warn');
            this.setStatus('开发模式下不可复制诊断信息');
            return;
        }
        this.diagLog('复制诊断信息');
        this._setAboutDiagStatus('正在生成诊断信息…');
        const text = await this.buildDiagnosticsText();
        if (!text) {
            this._setAboutDiagStatus('诊断信息生成失败', 'error');
            this.setStatus('诊断信息生成失败');
            return;
        }
        let ok = false, message = '';
        // 主进程 clipboard 最稳;保留 navigator.clipboard 作为旧主进程/测试环境的回退。
        if (api.copyText) {
            const r = await api.copyText(text).catch((e) => ({ ok: false, message: (e && e.message) || '剪贴板不可用' }));
            ok = !!(r && r.ok);
            message = (r && r.message) || '';
        }
        if (!ok) {
            try {
                await navigator.clipboard.writeText(text);
                ok = true;
            } catch (e) {
                message = (e && e.message) || message || '剪贴板不可用';
            }
        }
        if (ok) {
            this._setAboutDiagStatus('诊断信息已复制到剪贴板', 'ok');
            this.setStatus('诊断信息已复制到剪贴板');
        } else {
            const msg = '复制失败: ' + (message || '剪贴板不可用');
            this._setAboutDiagStatus(msg, 'error');
            this.setStatus(msg);
        }
    },
    async openDataDir() {
        const api = window.qingframe;
        if (!api || !api.openDataDir) {
            this._setAboutDiagStatus('当前无法打开数据目录', 'warn');
            this.setStatus('当前无法打开数据目录');
            return;
        }
        this._setAboutDiagStatus('正在打开数据目录…');
        const r = await api.openDataDir().catch(() => ({ ok: false }));
        if (r && r.ok) {
            this._setAboutDiagStatus('已打开数据目录', 'ok');
        } else {
            const msg = '打开数据目录失败: ' + ((r && r.message) || '未知原因');
            this._setAboutDiagStatus(msg, 'error');
            this.setStatus(msg);
        }
    },

    // 导出时把用户元素按「预览画布 → 导出画布」的倍率缩放。主导出与拼图导出共用，
    // 避免两处各写一份后拼图又漏掉（旧 bug：拼图导出里 Logo 小一圈/看起来不存在）。
    // 只动尺寸与锚点偏移；rel 元素的位置是比例，不能再乘倍率。
    _scaleElPix(tpl, k) {
        if (!tpl || k === 1) return false;
        let any = false;
        (tpl.logoElements || []).forEach(el => {
            if (el.size) el.size *= k;
            if (typeof el.x !== 'number' && (el.offsetX || el.offsetY)) {
                if (el.offsetX) el.offsetX *= k;
                if (el.offsetY) el.offsetY *= k;
            }
            any = true;
        });
        ((tpl.decorConfig && tpl.decorConfig.stickers) || []).forEach(s => {
            s.x = (s.x || 0) * k; s.y = (s.y || 0) * k; s.scale = (s.scale || 1) * k;
            any = true;
        });
        ((tpl.decorConfig && tpl.decorConfig.textLines) || []).forEach(l => {
            if (l.align === 'free') {
                l.x = (l.x || 0) * k; l.y = (l.y || 0) * k; l.fontSize = (l.fontSize || 18) * k;
                any = true;
            }
        });
        return any;
    },

    // 导出时元素尺寸/锚点偏移要乘的倍数。抽成纯函数便于单测(见 tools/test-engine-invariants.js ⑥):
    //   beforeW  = 该图在导出通道(uiDprOverride=1)下按默认显示尺寸试渲染的画布宽度
    //   pathDpr  = 预览画布宽度 / 同模板试渲染宽度 —— 同一会话内恒定的通道比例(图层/卡片 = dpr,相框 = 1)
    // 返回 1 表示"预览与导出口径一致,不必再渲一次"。
    exportSizeScale(afterW, beforeW, pathDpr) {
        const p = (typeof pathDpr === 'number' && pathDpr > 0) ? pathDpr : 1;
        return afterW / Math.max(1, beforeW * p);
    },

    // 导出试渲染是否必要:口径与上面的 scaleElPix 完全一致。
    // 没有这些元素时 beforeW/k/pathDpr 都不参与任何绘制,整批导出可跳过 UI 尺寸试渲染。
    _hasScalableElements(tpl) {
        if (!tpl) return false;
        if ((tpl.logoElements || []).length) return true;
        if (((tpl.decorConfig && tpl.decorConfig.stickers) || []).length) return true;
        return (((tpl.decorConfig && tpl.decorConfig.textLines) || [])
            .some(l => l && l.align === 'free'));
    },

    // 导出色域：sRGB 是画布原生空间，不用动。P3 / Adobe RGB 必须在编码前把像素真的转过去，
    // 主进程再嵌入对应 ICC —— 只改文件标签会让颜色错得离谱。常量见文件顶部。
    exportColorSpace() {
        const sel = (this.dom && this.dom.selColorSpace) || document.getElementById('selColorSpace');
        const cs = sel && sel.value;
        // WebP 的编码器不写 ICC，硬转只会得到没有配置的错色文件
        if (this.dom && this.dom.selFormat && this.dom.selFormat.value === 'webp') return 'srgb';
        return (cs === 'p3' || cs === 'adobergb') ? cs : 'srgb';
    },

    applyExportColorSpace(cv) {
        const cs = this.exportColorSpace();
        if (!cv || cs === 'srgb') return cv;
        const out = document.createElement('canvas');
        out.width = cv.width; out.height = cv.height;
        const ctx = out.getContext('2d', { willReadFrequently: true });
        ctx.drawImage(cv, 0, 0);
        let img;
        try { img = ctx.getImageData(0, 0, out.width, out.height); }
        catch (e) { return cv; }
        const CS = window.QfsColorSpace;
        if (!CS || !CS.convertRgbaInPlace(img.data, cs)) return cv;
        ctx.putImageData(img, 0, 0);
        return out;
    },

    // 画布编码:JPEG 走异步 toBlob + 字节直传(实测与 toDataURL 逐字节相同,
    // 见 OPTIMIZATIONS.md 第六节),省掉 base64 的 +33% 体积与一趟编解码,也不长时间占住渲染线程。
    // PNG 的 toBlob 在 Chromium 里反而更慢,保持原来的同步路径。
    async _encodeExportCanvas(cv, mime, quality) {
        // 所有格式都优先走 toBlob:PNG 的 base64 比原始字节多 33%,8192² 时就是
        // 额外几十 MB 的字符串峰值。拿不到 Blob 时才回退到 toDataURL。
        if (typeof cv.toBlob === 'function') {
            try {
                const blob = await new Promise(res => cv.toBlob(res, mime, quality));
                if (blob && blob.size > 0) return { bytes: new Uint8Array(await blob.arrayBuffer()) };
            } catch (e) { /* 回退到同步编码 */ }
        }
        return { data: cv.toDataURL(mime, quality).split(',')[1] };
    },

    // 文件名只保留单段:真实文件来自 basename 本来就安全,但 .qfs 里的 name 是可控的,
    // 这里先收一次口,主进程还会再校验。
    safeExportBase(name) {
        let s = String(name == null ? '' : name).replace(/\.[^.]+$/, '');
        // eslint-disable-next-line no-control-regex
        s = s.replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').replace(/^\.+/, '').replace(/[. ]+$/, '').trim();
        return s.slice(0, 120) || 'photo';
    },

    // 导出文件名:按图片原有名称命名;同一名称重复时,首张保留原名,后续追加 _1、_2…
    dedupeExportNames(files) {
        for (const f of files) f.stem = this.safeExportBase(f.stem);
        const counts = new Map();
        for (const f of files) counts.set(f.stem, (counts.get(f.stem) || 0) + 1);
        const emitted = new Map();
        files.forEach(f => {
            const total = counts.get(f.stem);
            const idx = emitted.get(f.stem) || 0;
            emitted.set(f.stem, idx + 1);
            f.filename = (total === 1 || idx === 0) ? `${f.stem}.${f.ext}` : `${f.stem}_${idx}.${f.ext}`;
        });
        return files;
    },

    // 每张照片导出用哪个模板:有每图模板用其自身(单一存取口,Map 与 customSettings 恒同一对象);
    // 否则当前主图(ownerIdx,导出开始时的图)用 liveTemplate,其余用默认空模板
    exportTemplateFor(im, idx, ownerIdx, liveTemplate) {
        return this.getTpl(im) || (idx === ownerIdx ? liveTemplate : this.defaultTemplate());
    },

    // 拼图空格数:导出时这些格子会留成底色。判定口径与 engine 的 used[] 一致
    // (imageIndex 优先,imagePath 按文件名找),否则提醒的数字会和成品对不上。
    puzzleEmptySlotCount(tpl) {
        const pk = tpl && tpl.puzzle;
        if (!pk || !pk.enabled) return 0;
        const n = this.puzzleSlotCount(pk.layout || 'single');
        const slots = pk.slots || {};
        let empty = 0;
        for (let i = 0; i < n; i++) {
            const sc = slots[i] || {};
            if (sc.imageIndex != null && this.images[sc.imageIndex]) continue;
            if (sc.imagePath && this.images.some(x => x.name === sc.imagePath)) continue;
            empty++;
        }
        return empty;
    },

    // 导出进度:进度条 + 底部“第 n / N 张”标签
    /* 导出完成后的两个补救入口：只重试写盘失败的那几张、在资源管理器打开产物目录。
       showItemInFolder 的 IPC 早就在主进程注册好了(目录走 shell.openPath)，
       以前渲染层零调用，用户只知道「成功 30」，不知道文件落在哪。 */
    _syncExportActions() {
        const open = document.getElementById('btnExportOpen');
        const retry = document.getElementById('btnExportRetry');
        if (open) open.style.display = this._lastExportDest ? '' : 'none';
        if (retry) {
            retry.style.display = this._exportRetry ? '' : 'none';
            if (this._exportRetry) retry.textContent = `重试失败 ${this._exportRetry.files.length} 张`;
        }
    },

    async _retryFailedExport() {
        const r = this._exportRetry;
        if (!r || !r.files || !r.files.length) return;
        this._exportRetry = null;
        this._syncExportActions();
        this.setStatus(`正在重试 ${r.files.length} 张…`);
        let res;
        try { res = await window.qingframe.writeExportFiles({ location: r.loc, files: r.files }) || {}; }
        catch (e) { res = { ok: 0, fail: r.files.length, error: String((e && e.message) || e) }; }
        const ok = res.ok || 0, fail = res.fail || 0;
        // 写完就释放位图：重试是补救动作，不无限留着，也避免反复重试写出 _1 副本
        r.files.forEach(f => { f.data = null; f.bytes = null; });
        // 首轮全部失败时 _lastExportDest 是 null，重试成功后要把它补回来，
        // 否则用户看到「已写入」却仍然没有「打开导出位置」。
        if (ok > 0) {
            const loc = r.loc || {};
            const dir = loc.mode === 'dir' ? loc.dir
                : (loc.filePath ? String(loc.filePath).replace(/[\\/][^\\/]+$/, '') : '');
            if (dir) this._lastExportDest = dir;
        }
        this._syncExportActions();
        const why = (res.failures && res.failures[0] && res.failures[0].reason) || res.error || '写入失败';
        const names = (res.failures || []).slice(0, 2).map(f => f.name).join('、');
        this.setStatus(fail
            ? `重试完成：成功 ${ok}，仍失败 ${fail}${names ? `（${names}：${why}）` : ''}，请检查磁盘空间后重新导出`
            : `重试完成：${ok} 张已写入`);
    },

    _openExportDest() {
        const d = this._lastExportDest;
        const api = window.qingframe;
        if (!d || !api || !api.showItemInFolder) return;
        Promise.resolve(api.showItemInFolder(d)).then((r) => {
            if (!r || r.ok === false) this.setStatus('打开导出位置失败：' + ((r && r.message) || '路径不存在'));
        }).catch((e) => this.setStatus('打开导出位置失败：' + ((e && e.message) || e)));
    },

    showExportProgress(n, total, name) {
        const pct = Math.round(((n + 1) / total) * 100);
        const bar = document.getElementById('progressBar');
        if (bar) bar.style.width = pct + '%';
        this.progressWrap(true);
        const label = document.getElementById('exportProgressText');
        if (label) { label.style.display = ''; label.textContent = `导出中 ${n + 1}/${total} · ${pct}% · ${String(name || '').replace(/\.[^.]+$/, '')}`; }
        // 切到别的窗口也能从任务栏看到进度（写盘阶段由主进程继续推）
        const api = window.qingframe;
        if (api && api.setTaskbarProgress) api.setTaskbarProgress((n + 1) / total);
    },
    // 进度条容器:空闲时整条隐藏。此前它常驻一条 120×6 的空轨道,像状态栏里多了个坏滑块。
    // 必须写显式 display 值:不能写 ''(清掉内联样式会回落到 CSS 的 display:none,进度条就永远不出来了)。
    // on 时递增序号,供 resetProgress 判断"这 800ms 里有没有新导出接管"。
    progressWrap(on) {
        const wrap = document.querySelector('.progress-wrap');
        if (!wrap) return;
        if (on) { this._progressSeq = (this._progressSeq || 0) + 1; wrap.style.display = 'block'; }
        else wrap.style.display = 'none';
    },
    // 导出完成后在资源管理器中定位产物:单文件选中该文件,目录模式打开目录
    // 更新内容 markdown 轻渲染(先转义防注入,再处理标题/列表/加粗/代码)
    mdToHtml(text) {
        const esc = (x) => String(x).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
        const lines = String(text || '').split(/\r?\n/);
        const out = [];
        let inList = false;
        const closeList = () => { if (inList) { out.push('</ul>'); inList = false; } };
        for (const raw of lines) {
            const line = esc(raw);
            const h = line.match(/^(#{1,4})\s+(.*)/);
            if (h) { closeList(); out.push(`<div class="rn-h">${h[2]}</div>`); continue; }
            const li = line.match(/^[-*•]\s+(.*)/);
            if (li) {
                if (!inList) { out.push('<ul class="rn-list">'); inList = true; }
                out.push(`<li>${li[1]}</li>`); continue;
            }
            if (!line.trim()) { closeList(); continue; }
            closeList();
            out.push(`<div class="rn-line">${line.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>').replace(/`([^`]+)`/g, '<code>$1</code>')}</div>`);
        }
        closeList();
        return out.join('');
    },

    // 旧版相框引擎不读 exportScale，小图选 4096 会静默停在原尺寸，所以这里弹过
    // 「相框不放大」提示。engine-styles.js 早已按 exportScale 上采样到所选档位，
    // 这条提示与现实相反（会误导用户以为白选了大尺寸），现在保留函数只做隐藏。
    updateExportSizeNote() {
        const note = this.dom.exportSizeNote;
        if (!note) return;
        // 已经是隐藏且无文字时别再写 DOM（这是每次 input 都会走到的高频路径）
        if (note.style.display === 'none' && !note.textContent) return;
        note.style.display = 'none';
        note.textContent = '';
    },

    resetProgress() {
        const bar = document.getElementById('progressBar');
        const seq = this._progressSeq || 0;
        // 条先缩回 0(.2s 过渡),再整条收起;800ms 内若有新导出接管(序号变了),则把手让开
        if (bar) setTimeout(() => {
            if ((this._progressSeq || 0) !== seq) return;
            bar.style.width = '0';
            this.progressWrap(false);
        }, 800);
        const btnCancel = document.getElementById('btnExportCancel');
        if (btnCancel) btnCancel.style.display = 'none';
        const label = document.getElementById('exportProgressText');
        if (label) label.style.display = 'none';
        const api = window.qingframe;
        if (api && api.setTaskbarProgress) api.setTaskbarProgress(-1);
        delete this._exportAbort;
    }
});
