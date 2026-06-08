// 粒子场：把二创纹样图按像素采样成粒子，支持三种状态
//  scatter  指尖前伸 → 粒子炸裂，跟随指针四散游走，原轮廓消失
//  swing    摆掌     → 粒子聚拢拼回完整平面纹样，整体缓慢自转
//  restore  张开     → 粒子沿原轨迹归位，复原静止完整纹样
//  idle     默认聚拢成形

export class ParticleField {
  constructor(canvas, imgSrc, palette) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d", { alpha: true });
    this.palette = palette || {};
    this.particles = [];
    this.mode = "idle";
    this.prevMode = "idle";
    this.rotation = 0;
    this.rotSpeed = 0;
    this.pointer = { x: 0.5, y: 0.5, active: false };
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.running = false;
    this.img = null;
    this._raf = null;
    this._onResize = () => this.resize();
    this.setImage(imgSrc);
  }

  resize() {
    const c = this.canvas;
    const w = c.clientWidth || window.innerWidth;
    const h = c.clientHeight || window.innerHeight;
    c.width = Math.round(w * this.dpr);
    c.height = Math.round(h * this.dpr);
    this.W = c.width; this.H = c.height;
    this.cx = this.W / 2; this.cy = this.H / 2;
    if (this.img) this._rebuildTargets();
  }

  setImage(src) {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => {
      this.img = img;
      if (!this.W) this.resize();
      this._sampleImage(img);
    };
    img.src = src;
  }

  // 以离屏 canvas 采样图片像素，跳过接近背景色（青砖深灰黑）的像素
  _sampleImage(img) {
    const SAMP = 150; // 采样网格边长
    const off = document.createElement("canvas");
    off.width = SAMP; off.height = SAMP;
    const octx = off.getContext("2d", { willReadFrequently: true });
    // 等比 contain 绘制
    const ar = img.width / img.height;
    let dw = SAMP, dh = SAMP, dx = 0, dy = 0;
    if (ar > 1) { dh = SAMP / ar; dy = (SAMP - dh) / 2; }
    else { dw = SAMP * ar; dx = (SAMP - dw) / 2; }
    octx.drawImage(img, dx, dy, dw, dh);
    const data = octx.getImageData(0, 0, SAMP, SAMP).data;

    const pts = [];
    const step = 2; // 每 2 像素取一个，控制粒子数
    for (let y = 0; y < SAMP; y += step) {
      for (let x = 0; x < SAMP; x += step) {
        const i = (y * SAMP + x) * 4;
        const r = data[i], g = data[i + 1], b = data[i + 2], a = data[i + 3];
        if (a < 30) continue;
        const lum = 0.299 * r + 0.587 * g + 0.114 * b;
        // 跳过接近深底色的暗像素（背景）
        if (lum < 42 && Math.abs(r - 26) < 26 && Math.abs(g - 22) < 26 && Math.abs(b - 18) < 26) continue;
        pts.push({ nx: x / SAMP, ny: y / SAMP, r, g, b });
      }
    }
    this._samples = pts;
    this._buildParticles();
  }

  _buildParticles() {
    const pts = this._samples || [];
    const arr = [];
    for (const p of pts) {
      arr.push({
        // 归一化目标位置（图中心为原点，[-0.5,0.5]）
        ox: p.nx - 0.5, oy: p.ny - 0.5,
        // 当前屏幕坐标
        x: Math.random() * this.W, y: Math.random() * this.H,
        vx: 0, vy: 0,
        r: p.r, g: p.g, b: p.b,
        size: 1.4 + Math.random() * 1.4,
        seed: Math.random() * Math.PI * 2,
        drift: 0.4 + Math.random() * 0.9,
      });
    }
    this.particles = arr;
    this._rebuildTargets();
  }

  // 计算每个粒子的成形目标屏幕坐标（含整体缩放）
  _rebuildTargets() {
    if (!this.particles.length) return;
    const span = Math.min(this.W, this.H) * 0.62; // 纹样占屏比例
    this.span = span;
    for (const p of this.particles) {
      p.tx = this.cx + p.ox * span;
      p.ty = this.cy + p.oy * span;
    }
  }

  setMode(mode) {
    if (this.mode === mode) return;
    this.prevMode = this.mode;
    this.mode = mode;

    // 👈 新增：根據不同狀態，翻轉底圖的透明度
    const bgElement = document.getElementById("particle-bg");
    if (bgElement) {
      if (mode === "restore" || mode === "idle") {
        bgElement.style.opacity = "0.8"; // 復原態/靜止態：底圖明顯
      } else {
        bgElement.style.opacity = "0.15"; // 擴散態/旋轉態：底圖變暗
      }
    }
  }

  setPointer(nx, ny, active) {
    this.pointer.x = nx; this.pointer.y = ny; this.pointer.active = active;
  }

  start() {
    if (this.running) return;
    this.running = true;
    window.addEventListener("resize", this._onResize);
    this.resize();
    const loop = () => {
      if (!this.running) return;
      this._step();
      this._render();
      this._raf = requestAnimationFrame(loop);
    };
    this._raf = requestAnimationFrame(loop);
  }

  destroy() {
    this.running = false;
    if (this._raf) cancelAnimationFrame(this._raf);
    window.removeEventListener("resize", this._onResize);
  }

  _step() {
    const t = performance.now() / 1000;
    const px = this.pointer.x * this.W, py = this.pointer.y * this.H;

    // 摆掌时整体匀速自转加速到上限；其它状态减速归零
    if (this.mode === "swing") this.rotSpeed = Math.min(this.rotSpeed + 0.0006, 0.012);
    else this.rotSpeed *= 0.92;
    this.rotation += this.rotSpeed;

    const cos = Math.cos(this.rotation), sin = Math.sin(this.rotation);

    for (const p of this.particles) {
      let tx, ty;

      if (this.mode === "scatter") {
        // 跟随指尖四散游走：以指针为漂浮中心，按粒子固有半径环绕游走
        const ang = t * p.drift + p.seed;
        const rad = (60 + p.seed * 40) * (1 + 0.5 * Math.sin(t * 0.7 + p.seed));
        tx = px + Math.cos(ang) * rad;
        ty = py + Math.sin(ang) * rad;
        // 离指针越远飘散范围越大
        tx += Math.sin(t * 1.3 + p.seed * 2) * 30;
        ty += Math.cos(t * 1.1 + p.seed * 2) * 30;
      } else if (this.mode === "swing") {
        // 聚拢成完整平面纹样并整体自转
        const rx = p.ox * this.span, ry = p.oy * this.span;
        tx = this.cx + rx * cos - ry * sin;
        ty = this.cy + rx * sin + ry * cos;
      } else {
        // idle / restore：归位到静止完整造型
        tx = p.tx; ty = p.ty;
      }

      // 弹性趋近目标（restore 更快、scatter 更柔）
      const k = this.mode === "scatter" ? 0.045 : (this.mode === "restore" ? 0.16 : 0.1);
      p.vx += (tx - p.x) * k;
      p.vy += (ty - p.y) * k;
      p.vx *= 0.82; p.vy *= 0.82;
      p.x += p.vx; p.y += p.vy;
    }
  }

  _render() {
    const ctx = this.ctx;
    // 拖尾：半透明清屏製造光跡
    ctx.globalCompositeOperation = "source-over";
    ctx.fillStyle = "rgba(26,22,18,0.30)";
    ctx.fillRect(0, 0, this.W, this.H);

    // 渲染粒子
    ctx.globalCompositeOperation = "screen";
    
    // 👈 新增：根據模式決定粒子本身的基礎透明度
    // 如果是 idle 或 restore，粒子變很透明 (0.15)；互動時正常 (0.95)
    const baseAlpha = (this.mode === "idle" || this.mode === "restore") ? 0.6 : 0.95;

    for (let i = 0; i < this.particles.length; i++) {
      const p = this.particles[i];
      
      // 修改：將原本的 ctx.fillStyle 改為動態控制 rgba 的 alpha 值
      // 假設你原本用的是金色調 (232, 200, 128)
      ctx.fillStyle = `rgba(232, 200, 128, ${baseAlpha})`;
      
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
      ctx.fill();
    }
  }
}
