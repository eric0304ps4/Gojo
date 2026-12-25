import { GestureEffect, drawEffect, readHand } from "./effect.js";
import { createScene } from "./scene.js";
import { canRecord, createRecording } from "./recording.js";

const SDK = "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.21";
const MODEL = "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task";
const video = document.querySelector("#camera");
const canvas = document.querySelector("#effects");
const context = canvas.getContext("2d");
const scene = document.querySelector("#scene");
const drawScene = createScene(scene);
const start = document.querySelector("#start");
const demo = document.querySelector("#demo");
const flip = document.querySelector("#flip");
const mode = document.querySelector("#mode");
const gesture = document.querySelector("#gesture");
const charge = document.querySelector("#charge");
const status = document.querySelector("#status");
const record = document.querySelector("#record");
const recordStatus = document.querySelector("#record-status");
const recordingPanel = document.querySelector("#recording");
const recordingPreview = document.querySelector("#recording-preview");
const download = document.querySelector("#download");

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
let recording;
let recordingRequested = false;
let recordingUrl;
let recordingStarted = 0;
const hints = {
  idle: "將一隻手放進畫面",
  tips: "伸出食指或中指蓄力",
  merging: "蒼與赫正在融合",
  charged: "虛式・茈　蓄滿即發射",
  flight: "虛式・茈　自動發射",
  burst: "虛式・茈　爆裂",
};
const techniqueNames = ["蒼", "赫"];
const demoSteps = [
  { duration: 1.45, straight: [true, false] },
  { duration: 1.45, straight: [false, true] },
  { duration: 4.35, straight: [true, true], aim: [0.38, -0.22, -0.898] },
  { duration: 4.35, straight: [true, true], aim: [-0.49, -0.29, 0.822] },
];
const modeLabels = { demo: "手勢示範", loading: "相機啟動中", camera: "即時相機" };
let demoStep = 0;

function showRecordStatus(message) {
  recordStatus.hidden = false;
  recordStatus.textContent = message;
}

function finishRecording(blob, error) {
  recording = null;
  record.disabled = view === "loading";
  record.textContent = "開始錄影";
  delete record.dataset.recording;
  if (!blob) {
    showRecordStatus("沒有可儲存的錄影，請再試一次。");
    return;
  }
  if (recordingUrl) URL.revokeObjectURL(recordingUrl);
  recordingUrl = URL.createObjectURL(blob);
  recordingPreview.src = recordingUrl;
  download.href = recordingUrl;
  const extension = blob.type.startsWith("video/mp4") ? "mp4" : "webm";
  download.download = `Gojo-${new Date().toISOString().replace(/[:.]/g, "-")}.${extension}`;
  recordingPanel.hidden = false;
  showRecordStatus(error ? "錄影中斷，已保留錄下的部分。" : "錄影完成，可以預覽或下載影片。");
}

function stopRecording() {
  if (recordingRequested) {
    recordingRequested = false;
    record.disabled = false;
  }
  if (!recording || record.disabled) return;
  record.disabled = true;
  showRecordStatus("正在儲存影片…");
  recording.stop();
}

function toggleRecording() {
  if (recording) {
    stopRecording();
    return;
  }
  recordingRequested = true;
  record.disabled = true;
}

function beginRecording(ms, use3D) {
  recordingRequested = false;
  record.disabled = false;
  try {
    recording = createRecording({ effects: canvas, scene: use3D ? scene : null,
      video: view === "camera" ? video : null, mirrored: facing === "user", onFinish: finishRecording });
    recordingStarted = ms;
    recordingPreview.pause();
    record.textContent = "停止錄影";
    record.dataset.recording = "";
    showRecordStatus("錄影中 0:00（無聲）");
  } catch {
    showRecordStatus("這個瀏覽器目前無法錄影，請使用支援網頁錄影的 Safari 或 Chrome。");
  }
}

async function loadModelBytes() {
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
        minHandDetectionConfidence: 0.44, minHandPresenceConfidence: 0.42,
      });
      return landmarker;
    })().finally(() => { modelLoading = null; });
  }
  return modelLoading;
}

function releaseCamera() {
  if (stream) stopRecording();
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
  demoStep = 0;
  start.textContent = "啟用相機";
  start.disabled = false;
  if (!recording) record.disabled = !canRecord;
  status.textContent = message;
}

async function startCamera(requestedFacing) {
  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
    showDemo("iPhone 請用 Safari 開啟 HTTPS 網址，才能使用相機。目前播放示範。");
    return;
  }

  const attempt = ++session;
  stopRecording();
  releaseCamera();
  start.disabled = true;
  record.disabled = true;
  view = "loading";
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
    start.textContent = "關閉相機";
    start.disabled = false;
    if (!recording) record.disabled = !canRecord;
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
    scene.width = width;
    scene.height = height;
    lastVideoTime = -1;
    if (view === "demo" && effect.phase !== "flight") demoStarted = performance.now();
  }
}

function demoPose(elapsed, { straight, aim = [0, -1, 0] }) {
  const width = canvas.width;
  const height = canvas.height;
  const size = 0.22 * Math.min(width, height);
  const paired = straight.every(Boolean);
  const close = paired ? Math.max(0, Math.min(1, (elapsed - 0.40) / 0.50)) : 0;
  const center = [width * (0.50 - aim[0] * 0.28), height * 0.54];
  const halfGap = size * (0.55 - 0.47 * close);
  return {
    tips: [[center[0] - halfGap, center[1] - halfGap * 0.24],
      [center[0] + halfGap, center[1] + halfGap * 0.24]],
    straight, gap: paired ? 2 * halfGap / size : Infinity, size,
    aim, anchor: center,
  };
}

function drawDemoGuides(pose, frame) {
  const { tips, size } = pose;
  const x = (tips[0][0] + tips[1][0]) / 2;
  const y = (tips[0][1] + tips[1][1]) / 2;
  context.save();
  context.globalCompositeOperation = "destination-over";
  context.strokeStyle = "#b79cda80";
  context.lineWidth = size * 0.021;
  context.lineCap = "round";
  context.lineJoin = "round";
  if (frame?.phase === "charge") {
    context.beginPath();
    context.rect(0, 0, canvas.width, canvas.height);
    context.moveTo(frame.center[0] + frame.radius * 0.67, frame.center[1]);
    context.arc(...frame.center, frame.radius * 0.67, 0, Math.PI * 2);
    context.clip("evenodd");
  }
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
    if (pose.straight[index]) {
      context.lineTo(tip[0] + offset * size * 0.11, tip[1] + size * 0.42);
      context.lineTo(...tip);
    } else {
      context.quadraticCurveTo(x + offset * size * 0.51, y + size * 0.41, x + offset * size * 0.29, y + size * 0.62);
    }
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
    if (ms - demoStarted > demoSteps[demoStep].duration * 1000) {
      effect = new GestureEffect();
      demoStarted = ms;
      demoStep = (demoStep + 1) % demoSteps.length;
    }
    const elapsed = Math.max(0, (ms - demoStarted) / 1000);
    simulated = elapsed < 2.65 ? demoPose(elapsed, demoSteps[demoStep]) : null;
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
    } else if (ms - lastInference > 150) {
      effect.update(null, now);
    }
  }

  const loading = view === "loading";
  const frame = loading ? null : effect.purpleFrame(canvas.width, canvas.height, now);
  const use3D = drawScene(frame, now, view === "demo" ? null : video, facing === "user");
  const modeText = `${modeLabels[view]} · ${use3D ? "3D" : "2.5D"}`;
  if (mode.textContent !== modeText) mode.textContent = modeText;
  if (loading) {
    context.clearRect(0, 0, canvas.width, canvas.height);
    gesture.textContent = "等待相機與模型";
    charge.style.transform = "scaleX(0)";
    return;
  }
  drawEffect(context, canvas.width, canvas.height, effect, now, frame, use3D);
  if (simulated && effect.phase !== "flight") drawDemoGuides(simulated, frame);
  if (recordingRequested) beginRecording(ms, use3D);
  if (recording && !record.disabled) {
    try {
      recording.draw(ms, use3D ? scene : null, canvas, view === "camera" ? video : null, facing === "user");
      const seconds = Math.max(0, Math.floor((ms - recordingStarted) / 1000));
      const time = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
      const message = `錄影中 ${time}（無聲）`;
      if (recordStatus.textContent !== message) recordStatus.textContent = message;
    } catch {
      stopRecording();
    }
  }
  let progress = 0;
  let label = hints[effect.phase];
  let technique = "purple";
  if (effect.phase === "tips") {
    const [index, middle] = effect.pose.straight;
    if (index || middle) {
      const finger = index ? 0 : 1;
      technique = index && middle ? "dual" : index ? "blue" : "red";
      progress = index && middle ? Math.min(effect.tipProgress(0, now), effect.tipProgress(1, now)) : effect.tipProgress(finger, now);
      const name = index && middle ? "蒼・赫" : techniqueNames[finger];
      label = progress === 1 ? `${name}　蓄力完成` : `${name}　蓄力中`;
    }
  } else if (effect.phase === "charged") {
    progress = effect.chargeProgress(now);
  } else if (effect.isBursting(now)) {
    label = hints.burst;
  } else if (frame?.phase === "flight") {
    const depth = frame.direction[2];
    if (depth < -0.35) label = "虛式・茈　朝鏡頭飛出";
    else if (depth > 0.35) label = "虛式・茈　朝遠處飛出";
  }
  if (gesture.textContent !== label) gesture.textContent = label;
  if (charge.dataset.technique !== technique) charge.dataset.technique = technique;
  charge.style.transform = `scaleX(${progress})`;
}

start.addEventListener("click", () => view === "camera" ? showDemo() : startCamera(facing));
demo.addEventListener("click", () => showDemo());
flip.addEventListener("click", () => startCamera(facing === "user" ? "environment" : "user"));
record.hidden = false;
record.disabled = !canRecord;
if (!canRecord) showRecordStatus("這個瀏覽器不支援網頁錄影。");
record.addEventListener("click", toggleRecording);
document.addEventListener("visibilitychange", () => {
  if (document.hidden) stopRecording();
});
window.addEventListener("pagehide", () => {
  stopRecording();
  showDemo();
});
requestAnimationFrame(tick);
