import { GestureEffect, drawEffect, readHand } from "./effect.js";

const SDK = "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.21";
const LOCAL_MODEL = new URL("../Mediapipi_demo-main/Mediapipi_demo-main/hand_landmarker.task", import.meta.url);
const MODEL = "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task";
const video = document.querySelector("#camera");
const canvas = document.querySelector("#effects");
const context = canvas.getContext("2d");
const start = document.querySelector("#start");
const demo = document.querySelector("#demo");
const flip = document.querySelector("#flip");
const mode = document.querySelector("#mode");
const gesture = document.querySelector("#gesture");
const charge = document.querySelector("#charge");
const status = document.querySelector("#status");

let stream;
let landmarker;
let modelLoading;
let facing = "user";
let session = 0;
let view = "demo";
let effect = new GestureEffect();
let demoStarted = performance.now();
let lastVideoTime = -1;
let lastInference = -Infinity;
const hints = {
  idle: "將一隻手放進畫面",
  tips: "蒼・赫　食指與中指併攏",
  merging: "蒼與赫正在融合",
  charged: "虛式・茈　蓄力中",
  ready: "虛式・茈　蓄力完成，甩腕釋放",
  flight: "虛式・茈　釋放",
  burst: "虛式・茈　爆裂",
};

async function loadModelBytes() {
  // Use the existing local model when bundled with the site. Pages can fall back to Google's copy.
  const local = await fetch(LOCAL_MODEL).catch(() => null);
  if (local?.ok && !local.headers.get("content-type")?.includes("text/html")) {
    return new Uint8Array(await local.arrayBuffer());
  }
  const response = await fetch(MODEL);
  if (!response.ok) throw new Error("Cannot load the MediaPipe hand model");
  return new Uint8Array(await response.arrayBuffer());
}

async function loadLandmarker() {
  if (landmarker) return landmarker;
  if (!modelLoading) {
    modelLoading = (async () => {
      const [{ FilesetResolver, HandLandmarker }, modelAssetBuffer] = await Promise.all([
        import(`${SDK}/vision_bundle.mjs`), loadModelBytes(),
      ]);
      const files = await FilesetResolver.forVisionTasks(`${SDK}/wasm`);
      // Use the CPU/WASM delegate for a consistent path on mobile Safari.
      landmarker = await HandLandmarker.createFromOptions(files, {
        baseOptions: { modelAssetBuffer, delegate: "CPU" }, runningMode: "VIDEO", numHands: 1,
      });
      return landmarker;
    })().finally(() => { modelLoading = null; });
  }
  return modelLoading;
}

function releaseCamera() {
  stream?.getTracks().forEach(track => track.stop());
  stream = null;
  video.srcObject = null;
  video.hidden = true;
  flip.hidden = true;
}

function showDemo(message = "目前播放手勢示範。相機影像會在裝置上處理。") {
  session++;
  releaseCamera();
  effect = new GestureEffect();
  view = "demo";
  demoStarted = performance.now();
  mode.textContent = "手勢示範";
  start.textContent = "啟用相機";
  start.disabled = false;
  status.textContent = message;
}

async function startCamera(requestedFacing) {
  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
    showDemo("iPhone 請用 Safari 開啟 HTTPS 網址，才能使用相機。目前播放示範。");
    return;
  }

  const attempt = ++session;
  releaseCamera();
  start.disabled = true;
  view = "loading";
  mode.textContent = "相機啟動中";
  status.textContent = "請允許 Safari 使用相機。";
  let cameraReady = false;
  try {
    const camera = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: { ideal: requestedFacing }, width: { ideal: 640 }, height: { ideal: 480 } },
    });
    if (attempt !== session) {
      camera.getTracks().forEach(track => track.stop());
      return;
    }
    stream = camera;
    const track = camera.getVideoTracks()[0];
    facing = track.getSettings().facingMode || requestedFacing;
    video.classList.toggle("mirrored", facing === "user");
    video.srcObject = camera;
    video.hidden = false;
    await video.play();
    if (attempt !== session) return;
    cameraReady = true;
    status.textContent = "正在載入手部辨識模型。";
    await loadLandmarker();
    if (attempt !== session) return;

    track.addEventListener("ended", () => {
      if (attempt === session) showDemo("相機已中斷。點「啟用相機」可以重試。");
    });
    if (track.readyState !== "live") throw new Error("Camera stream ended during startup");
    effect = new GestureEffect();
    lastVideoTime = -1;
    lastInference = -Infinity;
    view = "camera";
    mode.textContent = "即時相機";
    start.textContent = "關閉相機";
    start.disabled = false;
    flip.hidden = false;
    status.textContent = facing === "user" ? "前鏡頭已啟用。將一隻手放進畫面。" : "後鏡頭已啟用。將一隻手放進畫面。";
  } catch (error) {
    if (attempt !== session) return;
    if (error.name === "NotAllowedError") {
      showDemo("相機權限未開啟。請在 Safari 的網站設定允許相機，再重試。");
    } else if (cameraReady) {
      showDemo("手部辨識未能啟動。請確認網路連線後重試，目前播放示範。");
    } else {
      showDemo("相機無法開啟。請確認相機可用後重試，目前播放示範。");
    }
  }
}

function fitCanvas() {
  const pixelRatio = Math.min(devicePixelRatio || 1, 2);
  const width = Math.max(1, Math.round(canvas.clientWidth * pixelRatio));
  const height = Math.max(1, Math.round(canvas.clientHeight * pixelRatio));
  if (canvas.width !== width || canvas.height !== height) {
    const ratio = width / canvas.width;
    if (effect.launch) {
      const { center, radius } = effect.launch;
      effect.launch.center = [center[0] * ratio, center[1] * height / canvas.height];
      effect.launch.radius = radius * ratio;
    }
    // Reacquire fingertip geometry when the cover crop changes, such as after rotation.
    if (effect.phase !== "flight") effect = new GestureEffect();
    canvas.width = width;
    canvas.height = height;
    lastVideoTime = -1;
    if (view === "demo" && effect.phase !== "flight") demoStarted = performance.now();
  }
}

function demoPose(elapsed) {
  const width = canvas.width;
  const height = canvas.height;
  const size = 0.22 * Math.min(width, height);
  const close = Math.max(0, Math.min(1, (elapsed - 0.40) / 0.50));
  const flick = Math.max(0, Math.min(1, (elapsed - 2.72) / 0.15));
  const center = [width * (0.41 + 0.11 * flick), height * (0.57 - 0.06 * flick)];
  const halfGap = size * (0.55 - 0.47 * close);
  const angle = flick * 0.85;
  return {
    tips: [[center[0] - halfGap, center[1] - halfGap * 0.24],
      [center[0] + halfGap, center[1] + halfGap * 0.24]],
    straight: [true, true], gap: 2 * halfGap / size, size,
    palm: [0.6 * Math.sin(angle), -Math.cos(angle), -0.8 * Math.sin(angle)], side: "demo",
  };
}

function drawDemoGuides(pose) {
  const { tips, size } = pose;
  const x = (tips[0][0] + tips[1][0]) / 2;
  const y = (tips[0][1] + tips[1][1]) / 2;
  context.save();
  context.globalCompositeOperation = "destination-over";
  context.strokeStyle = "#b79cda80";
  context.lineWidth = size * 0.021;
  context.lineCap = "round";
  context.lineJoin = "round";
  context.beginPath();
  context.moveTo(x - size * 0.22, y + size * 1.27);
  context.quadraticCurveTo(x - size * 0.7, y + size * 0.88, x - size * 0.47, y + size * 0.62);
  context.quadraticCurveTo(x - size * 0.36, y + size * 0.50, x - size * 0.28, y + size * 0.73);
  context.quadraticCurveTo(x + size * 0.73, y + size * 0.57, x + size * 0.32, y + size * 1.18);
  context.stroke();
  for (const [index, tip] of tips.entries()) {
    const offset = index ? 1 : -1;
    context.beginPath();
    context.moveTo(x + offset * size * 0.24, y + size * 0.78);
    context.lineTo(tip[0] + offset * size * 0.11, tip[1] + size * 0.42);
    context.lineTo(...tip);
    context.stroke();
  }
  context.restore();
}

function tick(ms) {
  requestAnimationFrame(tick);
  fitCanvas();
  const now = ms / 1000;
  let simulated;
  if (view === "demo") {
    if (ms - demoStarted > 4350) {
      effect = new GestureEffect();
      demoStarted = ms;
    }
    const elapsed = Math.max(0, (ms - demoStarted) / 1000);
    simulated = elapsed < 2.99 ? demoPose(elapsed) : null;
    effect.update(simulated, now);
  } else if (view === "camera" && video.readyState >= 2 && video.videoWidth) {
    if (video.currentTime !== lastVideoTime && ms - lastInference >= 30) {
      lastVideoTime = video.currentTime;
      lastInference = ms;
      try {
        const result = landmarker.detectForVideo(video, ms);
        effect.update(readHand(result, video.videoWidth, video.videoHeight, canvas.width, canvas.height, facing === "user"), now);
      } catch {
        showDemo("手部辨識中斷。點「啟用相機」可以重試。");
      }
    } else if (effect.phase === "flight" && ms - lastInference > 150) {
      effect.update(null, now);
    }
  }

  if (view === "loading") {
    context.clearRect(0, 0, canvas.width, canvas.height);
    gesture.textContent = "等待相機與模型";
    charge.style.transform = "scaleX(0)";
    return;
  }
  drawEffect(context, canvas.width, canvas.height, effect, now);
  if (simulated) drawDemoGuides(simulated);
  const progress = effect.phase === "charged" ? effect.chargeProgress(now) : 0;
  const phase = progress === 1 ? "ready" : effect.isBursting(now) ? "burst" : effect.phase;
  if (gesture.textContent !== hints[phase]) gesture.textContent = hints[phase];
  charge.style.transform = `scaleX(${progress})`;
}

start.addEventListener("click", () => view === "camera" ? showDemo() : startCamera(facing));
demo.addEventListener("click", () => showDemo());
flip.addEventListener("click", () => startCamera(facing === "user" ? "environment" : "user"));
window.addEventListener("pagehide", () => showDemo());
requestAnimationFrame(tick);
