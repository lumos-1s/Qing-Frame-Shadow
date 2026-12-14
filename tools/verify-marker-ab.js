// A/B 对照：旧硬阈值抠底 vs 新向导抠底核心，对同一批白底输入。
// 旧算法 = backgroundMask 后直接置 alpha=0（无 erode / 无羽化），复刻旧 cutBackground。
// 新算法 = matteWhiteBackground（自适应去白边 + 羽化）。
const fs = require('fs');
const path = require('path');
const { PNG } = require('pngjs');
const { backgroundMask, matteWhiteBackground } = require('./matting-core.js');

const BACKUP = '.tmp/edge-backup';
const OUT = '.tmp/marker-verify/ab-compare.png';

function onWhite(png) {
    const out = new PNG({ width: png.width, height: png.height });
    for (let i = 0; i < png.width * png.height; i++) {
        const a = png.data[i * 4 + 3] / 255;
        for (let c = 0; c < 3; c++) out.data[i*4+c] = Math.round(png.data[i*4+c] * a + 255 * (1-a));
        out.data[i*4+3] = 255;
    }
    return out;
}

// 复刻旧 cutBackground：四边 flood fill（容差14）→ 命中直接 alpha=0
function oldMatte(d, W, H) {
    const bg = backgroundMask(d, W, H, 14);
    for (let i = 0; i < W * H; i++) if (bg[i]) d[i*4+3] = 0;
}

// 边缘偏白比例（实心边缘像素里亮度 >200 的占比）
function whitePct(png) {
    const { width: W, height: H, data: d } = png;
    const solid = new Uint8Array(W*H);
    for (let i = 0; i < W*H; i++) solid[i] = d[i*4+3] >= 250 ? 1 : 0;
    let white = 0, total = 0;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        const p = y*W+x;
        if (!solid[p]) continue;
        if (!(x===0||y===0||x===W-1||y===H-1||!solid[p-1]||!solid[p+1]||!solid[p-W]||!solid[p+W])) continue;
        const lum = d[p*4]*.299 + d[p*4+1]*.587 + d[p*4+2]*.114;
        total++; if (lum > 200) white++;
    }
    return total ? white/total*100 : 0;
}

// 并排拼图：每张图左=旧算法 右=新算法，中灰背景
function sheet(pairs, outPath) {
    const TW = 560, PAD = 12, GAP = 8, BG = 122;
    const imgs = [];
    for (const { oldPng, newPng } of pairs) {
        for (const png of [oldPng, newPng]) {
            const scale = TW / png.width, w = TW, h = Math.round(png.height * scale);
            const im = new PNG({ width: w, height: h });
            for (let i = 0; i < w*h; i++) { im.data[i*4]=BG; im.data[i*4+1]=BG; im.data[i*4+2]=BG; im.data[i*4+3]=255; }
            for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
                const sx=Math.min(png.width-1,Math.floor(x/scale)), sy=Math.min(png.height-1,Math.floor(y/scale));
                const si=(sy*png.width+sx)*4, di=(y*w+x)*4, a=png.data[si+3]/255;
                for (let c=0;c<3;c++) im.data[di+c]=Math.round(png.data[si+c]*a+BG*(1-a));
            }
            imgs.push(im);
        }
    }
    const W = PAD*2 + TW*2 + GAP;
    const H = PAD*2 + imgs.reduce((s,im)=>s+im.height+GAP,-GAP);
    const out = new PNG({ width: W, height: H });
    for (let i=0;i<W*H;i++){out.data[i*4]=30;out.data[i*4+1]=30;out.data[i*4+2]=30;out.data[i*4+3]=255;}
    let y=PAD;
    imgs.forEach((im,i)=>{ PNG.bitblt(im,out,0,0,im.width,im.height, PAD+(i%2)*(TW+GAP), y); if(i%2) y+=im.height+GAP; });
    fs.mkdirSync(path.dirname(outPath),{recursive:true});
    fs.writeFileSync(outPath, PNG.sync.write(out));
}

const files = fs.readdirSync(BACKUP).filter(f=>/\.png$/i.test(f)).sort();
const pairs = [];
console.log('A/B 对照（左列=旧硬阈值抠底，右列=新向导抠底）\n');
console.log('文件'.padEnd(22), '旧白边%'.padStart(9), '新白边%'.padStart(9), '改善'.padStart(9));
for (const name of files) {
    const orig = PNG.sync.read(fs.readFileSync(path.join(BACKUP, name)));
    const oldInput = onWhite(orig), newInput = onWhite(orig);
    oldMatte(oldInput.data, oldInput.width, oldInput.height);
    matteWhiteBackground(newInput.data, newInput.width, newInput.height);
    const o = whitePct(oldInput), n = whitePct(newInput);
    console.log(name.padEnd(22), o.toFixed(1).padStart(9), n.toFixed(1).padStart(9), `${(o-n).toFixed(1)}pp`.padStart(9));
    pairs.push({ oldPng: oldInput, newPng: newInput });
}
sheet(pairs, OUT);
console.log('\n对照图:', OUT, '（每行：左=旧 右=新）');
