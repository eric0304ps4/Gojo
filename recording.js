const FPS = 30;
const MAX_EDGE = 1280;
const FORMATS = ["video/mp4", "video/webm;codecs=vp8", "video/webm", ""];

export const canRecord = typeof MediaRecorder === "function"
  && typeof HTMLCanvasElement.prototype.captureStream === "function";

export function createRecording({ effects, scene, video, mirrored, onFinish }) {
  const output = document.createElement("canvas");
  const { width, height } = effects;
  const scale = Math.min(1, MAX_EDGE / Math.max(width, height));
  output.width = Math.max(2, Math.round(width * scale / 2) * 2);
  output.height = Math.max(2, Math.round(height * scale / 2) * 2);
  const ctx = output.getContext("2d", { alpha: false });
  composite(scene, effects, video, mirrored);
  const stream = output.captureStream(FPS);
  const release = () => stream.getTracks().forEach(track => track.stop());
  const chunks = [];
  let recorder;
  let failure;
  let lastFrame = -Infinity;

  for (const mimeType of FORMATS) {
    if (mimeType && MediaRecorder.isTypeSupported && !MediaRecorder.isTypeSupported(mimeType)) continue;
    try {
      const candidate = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 3_000_000 });
      candidate.ondataavailable = ({ data }) => {
        if (data.size) chunks.push(data);
      };
      candidate.onerror = ({ error }) => { failure = error; };
      candidate.onstop = () => {
        release();
        const type = chunks[0]?.type || candidate.mimeType || mimeType;
        onFinish(chunks.length ? new Blob(chunks, { type }) : null, failure);
      };
      candidate.start(1000);
      recorder = candidate;
      break;
    } catch (error) {
      failure = error;
    }
  }
  if (!recorder) {
    release();
    throw failure ?? new Error("No recording format available");
  }
  failure = null;

  function composite(scene, effects, video, mirrored) {
    const scale = Math.min(output.width / effects.width, output.height / effects.height);
    const width = effects.width * scale;
    const height = effects.height * scale;
    ctx.fillStyle = "#161026";
    ctx.fillRect(0, 0, output.width, output.height);
    ctx.save();
    try {
      ctx.translate((output.width - width) / 2, (output.height - height) / 2);
      if (video?.readyState >= 2 && video.videoWidth && video.videoHeight) {
        const cover = Math.max(width / video.videoWidth, height / video.videoHeight);
        const sourceWidth = width / cover;
        const sourceHeight = height / cover;
        ctx.save();
        try {
          if (mirrored) {
            ctx.translate(width, 0);
            ctx.scale(-1, 1);
          }
          ctx.drawImage(video, (video.videoWidth - sourceWidth) / 2, (video.videoHeight - sourceHeight) / 2,
            sourceWidth, sourceHeight, 0, 0, width, height);
        } finally {
          ctx.restore();
        }
      }
      // Read the freshly rendered WebGL frame before the browser clears its drawing buffer.
      if (scene) ctx.drawImage(scene, 0, 0, width, height);
      ctx.drawImage(effects, 0, 0, width, height);
    } finally {
      ctx.restore();
    }
  }

  return {
    draw(now, scene, effects, video, mirrored) {
      if (recorder.state !== "recording" || now - lastFrame < 1000 / FPS - 1) return;
      lastFrame = now;
      composite(scene, effects, video, mirrored);
    },
    stop() {
      if (recorder.state !== "inactive") recorder.stop();
    },
  };
}
