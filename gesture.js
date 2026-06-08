// 手势引擎：MediaPipe Tasks Vision HandLandmarker
// 动态从 CDN 加载；判定三类动作 point(指尖前伸) / swing(摆掌) / open(五指张开)
// init 失败返回 false，由调用方降级为鼠标模式。

const VISION_CDN = "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14";
const WASM_BASE = VISION_CDN + "/wasm";
const MODEL_URL =
  "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task";

export class GestureEngine {
  constructor() {
    this.landmarker = null;
    this.video = null;
    this.last = null;       // 最近一帧识别结果
    this.cb = null;         // onFrame 回调
    this._raf = null;
    this._running = false;
    this._swingHist = [];   // 掌心 x 历史，用于判定摆动
  }

  async init(video) {
    this.video = video;
    try {
      const vision = await import(/* @vite-ignore */ `${VISION_CDN}/vision_bundle.mjs`);
      const { HandLandmarker, FilesetResolver } = vision;
      const fileset = await FilesetResolver.forVisionTasks(WASM_BASE);
      this.landmarker = await HandLandmarker.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: MODEL_URL, delegate: "GPU" },
        runningMode: "VIDEO",
        numHands: 1,
      });
      this._running = true;
      this._spin();
      return true;
    } catch (e) {
      console.warn("[gesture] init failed:", e);
      return false;
    }
  }

  onFrame(cb) { this.cb = cb; }
  latest() { return this.last; }

  resume() { if (!this._running) { this._running = true; this._spin(); } }
  stop() {
    this._running = false;
    if (this._raf) cancelAnimationFrame(this._raf);
    if (this.landmarker) { try { this.landmarker.close(); } catch (_) {} this.landmarker = null; }
  }

  _spin() {
    const tick = () => {
      if (!this._running || !this.landmarker || !this.video) return;
      if (this.video.readyState >= 2) {
        let res = null;
        try { res = this.landmarker.detectForVideo(this.video, performance.now()); } catch (_) {}
        this.last = this._interpret(res);
        if (this.cb) this.cb(this.last);
      }
      this._raf = requestAnimationFrame(tick);
    };
    this._raf = requestAnimationFrame(tick);
  }

  // 把 landmark 解析成 {present, gesture, tip, palm, landmarks}
  _interpret(res) {
    if (!res || !res.landmarks || !res.landmarks.length) {
      this._swingHist.length = 0;
      return { present: false, gesture: "none" };
    }
    const lm = res.landmarks[0]; // 21 个关键点，归一化坐标
    const wrist = lm[0];
    const palm = this._avg([lm[0], lm[5], lm[9], lm[13], lm[17]]);
    const scale = this._dist(wrist, lm[9]) || 0.0001;

    // 各指是否伸展：调优距离系数，提高张开双掌的识别灵敏度
    const tips = [8, 12, 16, 20];
    const extended = tips.map((i) => this._dist(lm[i], palm) / scale > 1.35);
    const thumbExt = this._dist(lm[4], palm) / scale > 1.15;
    const extCount = extended.filter(Boolean).length + (thumbExt ? 1 : 0);

    // 记录并检测摆掌状态
    this._swingHist.push(palm.x);
    if (this._swingHist.length > 14) this._swingHist.shift();
    const swing = this._isSwinging();

    let gesture;
    // ✋ 核心修复：优先判断摆掌，防止在晃动过程中因手指数量波动被 open 截胡
    if (swing) {
      gesture = "swing";                    // 左右摆掌 -> 聚合旋转
    } else if (extCount >= 4) {
      gesture = "open";                     // 五指张开（静止状态）-> 复原纹样
    } else if (extended[0] && extCount <= 2) {
      gesture = "point";                    // 食指前伸为主 -> 散开
    } else {
      gesture = extCount >= 3 ? "open" : "point";
    }

    return {
      present: true,
      gesture,
      tip: { x: lm[8].x, y: lm[8].y },   // 食指尖
      palm: { x: palm.x, y: palm.y },
      landmarks: lm,
    };
  }

  _isSwinging() {
    const h = this._swingHist;
    if (h.length < 10) return false;
    let dirChanges = 0, amp = 0;
    for (let i = 2; i < h.length; i++) {
      const d1 = h[i - 1] - h[i - 2];
      const d2 = h[i] - h[i - 1];
      // 适当放宽摆动幅度门槛，让检测更灵敏
      if (d1 * d2 < 0 && Math.abs(d2) > 0.002) dirChanges++;
      amp += Math.abs(d2);
    }
    return dirChanges >= 2 && amp > 0.08;
  }

  _avg(pts) {
    const s = pts.reduce((a, p) => ({ x: a.x + p.x, y: a.y + p.y }), { x: 0, y: 0 });
    return { x: s.x / pts.length, y: s.y / pts.length };
  }
  _dist(a, b) { return Math.hypot(a.x - b.x, a.y - b.y); }

  // 在 overlay canvas 上描手部骨架
  draw(canvas, video, r, small = false) {
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    const w = video.videoWidth || video.clientWidth;
    const h = video.videoHeight || video.clientHeight;
    if (canvas.width !== w) { canvas.width = w; canvas.height = h; }
    ctx.clearRect(0, 0, w, h);
    if (!r || !r.present || !r.landmarks) return;

    const CONN = [[0,1],[1,2],[2,3],[3,4],[0,5],[5,6],[6,7],[7,8],[5,9],[9,10],[10,11],[11,12],
      [9,13],[13,14],[14,15],[15,16],[13,17],[17,18],[18,19],[19,20],[0,17]];
    ctx.strokeStyle = "rgba(201,159,94,0.85)";
    ctx.lineWidth = small ? 2 : 3;
    ctx.beginPath();
    for (const [a, b] of CONN) {
      const p = r.landmarks[a], q = r.landmarks[b];
      ctx.moveTo(p.x * w, p.y * h); ctx.lineTo(q.x * w, q.y * h);
    }
    ctx.stroke();
    ctx.fillStyle = "#E8C880";
    for (const p of r.landmarks) {
      ctx.beginPath(); ctx.arc(p.x * w, p.y * h, small ? 2.5 : 4, 0, 6.283); ctx.fill();
    }
  }
}