// 黉韵砖纹 · 掌纹交互砖雕  H5 主逻辑
// 状态机：SCAN_HOME → DESC_READ → CAMERA_AUTH → HAND_CALIBRATE → PARTICLE_INTERACT
// 手势识别走 MediaPipe Tasks Vision（CDN，动态 import），失败自动降级为鼠标/触控模式。

import { ParticleField } from "./particles.js";
import { GestureEngine } from "./gesture.js";

const PATTERNS = window.PATTERNS;
const NARRATIVE = window.NARRATIVE;

/* ---------- 状态 ---------- */
const State = {
  phase: "SCAN_HOME",
  currentId: null,   // 当前交互的纹样 id
  cameraEnabled: false,
};

const screens = {
  intro: document.getElementById("screen-intro"),
  camera: document.getElementById("screen-camera"),
  particle: document.getElementById("screen-particle"),
};

function showScreen(key) {
  Object.values(screens).forEach((s) => s.removeAttribute("data-active"));
  screens[key].setAttribute("data-active", "true");
  if (key === "intro") document.body.style.overflow = "";
  else document.body.style.overflow = "hidden";
}

const PHASE_PROGRESS = {
  SCAN_HOME: 12, DESC_READ: 30, CAMERA_AUTH: 55, HAND_CALIBRATE: 78, PARTICLE_INTERACT: 100,
};
function setPhase(p) {
  State.phase = p;
  document.getElementById("phase-rail").style.setProperty("--p", (PHASE_PROGRESS[p] || 0) + "%");
}

function toast(msg, ms = 2600) {
  const t = document.createElement("div");
  t.className = "toast";
  t.textContent = msg;
  document.body.appendChild(t);
  setTimeout(() => { t.style.opacity = "0"; t.style.transition = "opacity .4s"; }, ms - 400);
  setTimeout(() => t.remove(), ms);
}

/* ---------- 页面1：渲染六款纹样 ---------- */
function renderIntro() {
  const list = document.getElementById("pattern-list");
  list.innerHTML = PATTERNS.map((p) => `
    <article class="pcard" id="pcard-${p.id}">
      <div class="pcard-head">
        <span class="pcard-no">${p.no}</span>
        <span class="pcard-cat">${p.category}</span>
      </div>
      <h2 class="pcard-name">${p.name}</h2>
      <div class="compare">
        <figure class="cmp-fig orig">
          <img src="${p.orig}" alt="${p.name} 故居实拍原砖" loading="lazy" />
          <figcaption class="cmp-tag">故居实拍原砖</figcaption>
        </figure>
        <figure class="cmp-fig erch">
          <img src="${p.erch}" alt="${p.name} 艺术二创纹样" loading="lazy" />
          <figcaption class="cmp-tag">艺术二创纹样</figcaption>
        </figure>
      </div>
      <p class="pcard-visual">${p.visual}</p>
      <div class="sect-title">文化脉络</div>
      <ul class="culture-list">${p.culture.map((c) => `<li>${c}</li>`).join("")}</ul>
      <div class="pcard-meta">
        <div class="meta-box"><span class="k">民俗寓意</span><span class="v"><span class="meaning-pill">${p.meaning}</span></span></div>
        <div class="meta-box"><span class="k">空间排布</span><span class="v">${p.place}</span></div>
        <div class="meta-box"><span class="k">具体位置</span><span class="v">${p.location}</span></div>
        <div class="meta-box"><span class="k">空间属性</span><span class="v">${p.attribute}</span></div>
      </div>
      <div class="pcard-cta">
        <button class="primary-btn" data-interact="${p.id}">开启掌间粒子交互</button>
        <button class="ghost-btn" data-onlyview="${p.id}">仅浏览图文</button>
      </div>
    </article>`).join("");

  document.getElementById("narrative").innerHTML = `
    <h2>${NARRATIVE.title}</h2>
    <div class="thread-grid">
      ${NARRATIVE.threads.map((t) => `<div class="thread"><h3>${t.h}</h3><p>${t.p}</p></div>`).join("")}
    </div>`;

  list.querySelectorAll("[data-interact]").forEach((btn) =>
    btn.addEventListener("click", () => startInteraction(Number(btn.dataset.interact)))
  );
  list.querySelectorAll("[data-onlyview]").forEach((btn) =>
    btn.addEventListener("click", () => toast("纯图文浏览模式：上下滑动查看本款纹样的原图、二创与寓意。"))
  );
}

/* ---------- 共享：摄像头 + 手势引擎 ---------- */
let camStream = null;
let gesture = null;       // GestureEngine 实例
let field = null;         // ParticleField 实例
let calibTimer = null;    // 校准计时

async function getCamera() {
  if (camStream) return camStream;
  camStream = await navigator.mediaDevices.getUserMedia({
    video: { facingMode: "user", width: { ideal: 960 }, height: { ideal: 720 } },
    audio: false,
  });
  return camStream;
}

function stopCamera() {
  if (camStream) { camStream.getTracks().forEach((t) => t.stop()); camStream = null; }
  if (gesture) { gesture.stop(); }
}

/* ---------- 进入交互 ---------- */
function startInteraction(id) {
  State.currentId = id;
  setPhase("CAMERA_AUTH");
  document.getElementById("cam-target").textContent =
    PATTERNS.find((p) => p.id === id).shortName;
  const authCard = document.getElementById("auth-card");
  authCard.hidden = false;
  showScreen("camera");
}

/* ---------- 授权流程 ---------- */
document.getElementById("auth-allow").addEventListener("click", beginCalibration);
document.getElementById("auth-deny").addEventListener("click", () => {
  toast("已切换无摄像头模式，可用鼠标 / 手指拖动操控粒子。");
  enterParticle(false);
});
document.getElementById("cam-back").addEventListener("click", backToIntro);
document.getElementById("pi-back").addEventListener("click", backToIntro);
document.getElementById("pi-switch").addEventListener("click", switchPattern);

function backToIntro() {
  stopCamera();
  if (field) { field.destroy(); field = null; }
  setPhase("DESC_READ");
  showScreen("intro");
  const card = document.getElementById("pcard-" + State.currentId);
  if (card) card.scrollIntoView({ behavior: "instant", block: "start" });
}

/* ---------- 页面2：校准 ---------- */
async function beginCalibration() {
  setPhase("HAND_CALIBRATE");
  document.getElementById("auth-card").hidden = true;
  const video = document.getElementById("cam-video");
  const hint = document.getElementById("cam-hint");

  let stream;
  try {
    stream = await getCamera();
  } catch (e) {
    toast("无法开启摄像头（权限被拒或设备不支持），已切换无摄像头模式。");
    enterParticle(false);
    return;
  }
  video.srcObject = stream;
  await video.play().catch(() => {});

  gesture = new GestureEngine();
  const ok = await gesture.init(video).catch(() => false);
  if (!ok) {
    toast("手势模型加载失败，已切换无摄像头模式。");
    enterParticle(false);
    return;
  }

  const ring = document.getElementById("cam-ring");
  const ringProg = document.getElementById("ring-progress");
  const DASH = 578;
  let stableMs = 0, lastT = performance.now(), elapsed = 0;
  const overlay = document.getElementById("cam-overlay");

  cancelCalib();
  function tick(now) {
    const dt = now - lastT; lastT = now; elapsed += dt;
    const r = gesture.latest();
    gesture.draw(overlay, video, r);

    if (r && r.present) {
      stableMs += dt;
      ring.classList.add("detected");
      hint.textContent = "识别成功，请保持手掌…";
    } else {
      stableMs = Math.max(0, stableMs - dt * 1.6);
      ring.classList.remove("detected");
      hint.textContent = "请将手掌置于画面中心";
    }
    const prog = Math.min(1, stableMs / 2000);
    ringProg.style.strokeDashoffset = String(DASH * (1 - prog));

    if (prog >= 1) { cancelCalib(); enterParticle(true); return; }
    if (elapsed > 8000 && stableMs < 400) {
      cancelCalib();
      toast("超时未识别到手掌，已切换无摄像头模式。");
      enterParticle(false);
      return;
    }
    calibTimer = requestAnimationFrame(tick);
  }
  calibTimer = requestAnimationFrame(tick);
}

function cancelCalib() { if (calibTimer) { cancelAnimationFrame(calibTimer); calibTimer = null; } }

/* ---------- 页面3：粒子交互 ---------- */
function enterParticle(withCamera) {
  State.cameraEnabled = withCamera;
  setPhase("PARTICLE_INTERACT");
  cancelCalib();

  const pat = PATTERNS.find((p) => p.id === State.currentId);
  document.getElementById("pi-name").textContent = `${pat.no}｜${pat.shortName}`;
  setParticleBg(pat.erch);

  const pip = document.getElementById("cam-pip");
  const mouseHint = document.getElementById("mouse-hint");
  const guide = document.getElementById("gesture-guide");

  showScreen("particle");

  const canvas = document.getElementById("particle-canvas");
  if (field) field.destroy();
  field = new ParticleField(canvas, pat.erch, window.PALETTE);
  
  const _setMode = field.setMode.bind(field);
  const screenEl = document.getElementById("screen-particle");
  field.setMode = (m) => { _setMode(m); screenEl.dataset.mode = field.mode; };
  screenEl.dataset.mode = "idle";
  field.start();

  if (withCamera) {
    pip.hidden = false;
    mouseHint.hidden = true;
    const pv = document.getElementById("pip-video");
    pv.srcObject = camStream;
    pv.play().catch(() => {});
    const pipOverlay = document.getElementById("pip-overlay");
    const gestureLabel = document.getElementById("pip-gesture");

    gesture.onFrame((r) => {
      gesture.draw(pipOverlay, pv, r, true);
      applyGesture(r, gestureLabel, guide);
    });
    gesture.resume();
  } else {
    pip.hidden = true;
    mouseHint.hidden = false;
    guide.querySelectorAll(".gg-item").forEach((el) => el.classList.remove("active"));
    bindMouseControls(canvas);
  }
}

const GESTURE_LABELS = { scatter: "手指前伸 · 散开", swing: "摆掌 · 聚合旋转", restore: "张开 · 复原", idle: "等待手势" };

// ✨ 重新核准校对后的中央翻译官逻辑
function applyGesture(r, labelEl, guide) {
  if (!field) return;
  let mode = "idle";
  
  if (r && r.present) {
    // 💡 严格执行底层映射关系修正
    if (r.gesture === "open") {
      mode = "restore"; // 五指张开 对应 粒子复原静止
    } else if (r.gesture === "swing") {
      mode = "swing";   // 左右摆掌 对应 粒子聚合旋转
    } else if (r.gesture === "point") {
      mode = "scatter"; // 指尖前伸 对应 粒子散开游走
    } else {
      mode = field.mode === "idle" ? "scatter" : field.mode;
    }

    if (mode === "scatter" && r.tip) {
      field.setPointer(1 - r.tip.x, r.tip.y, true);
    }
  }
  
  field.setMode(mode);
  
  labelEl.textContent = GESTURE_LABELS[mode] || "—";
  guide.querySelectorAll(".gg-item").forEach((el) =>
    el.classList.toggle("active", el.dataset.g === mode)
  );
}

/* ---------- 鼠标 / 触控降级控制 ---------- */
function bindMouseControls(canvas) {
  const rect = () => canvas.getBoundingClientRect();
  let down = false;
  const pos = (e) => {
    const r = rect();
    const cx = (e.touches ? e.touches[0].clientX : e.clientX) - r.left;
    const cy = (e.touches ? e.touches[0].clientY : e.clientY) - r.top;
    return { x: cx / r.width, y: cy / r.height };
  };
  const move = (e) => {
    const p = pos(e);
    field.setPointer(p.x, p.y, true);
    field.setMode(down ? "swing" : "scatter");
  };
  const start = (e) => { down = true; field.setMode("swing"); move(e); };
  const end = () => { down = false; field.setMode("restore"); };

  canvas.onmousemove = move;
  canvas.onmousedown = start;
  window.onmouseup = end;
  canvas.ontouchmove = (e) => { e.preventDefault(); move(e); };
  canvas.ontouchstart = (e) => { e.preventDefault(); start(e); };
  canvas.ontouchend = end;
}

function setParticleBg(src) {
  const bg = document.getElementById("particle-bg");
  bg.src = src;
  bg.hidden = false;
}

function switchPattern() {
  const idx = PATTERNS.findIndex((p) => p.id === State.currentId);
  const next = PATTERNS[(idx + 1) % PATTERNS.length];
  State.currentId = next.id;
  const pat = next;
  document.getElementById("pi-name").textContent = `${pat.no}｜${pat.shortName}`;
  setParticleBg(pat.erch);
  if (field) field.setImage(pat.erch);
  toast(`已切换：${pat.shortName}`, 1600);
}

/* ---------- 初始化 ---------- */
renderIntro();
setPhase("DESC_READ");
showScreen("intro");

window.__brick = { State, get field() { return field; } };