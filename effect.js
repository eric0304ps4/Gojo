const JOIN = 0.36;
const OPEN = 0.45;
const TRACKING_GAP = 0.24;
const GESTURE_GRACE = 0.16;
const MERGE = 0.24;
const CHARGE = 1.25;
const TIP_CHARGE = 0.95;
const FLIGHT = 0.75;
const BURST = 0.86;
const COLORS = [[62, 151, 255], [255, 42, 84]];
const ORB = [191, 74, 255];
const TAU = Math.PI * 2;
const tint = (rgb, alpha) => `rgba(${rgb.join(",")},${alpha})`;

const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
const sub = (a, b) => a.map((value, i) => value - b[i]);
const add = (a, b) => a.map((value, i) => value + b[i]);
const scale = (a, amount) => a.map(value => value * amount);
const mix = (a, b, amount) => add(a, scale(sub(b, a), amount));
const norm = a => Math.hypot(...a);
const dot = (a, b) => a.reduce((sum, value, i) => sum + value * b[i], 0);
const average = vectors => scale(vectors.reduce(add), 1 / vectors.length);
const PALM_EDGES = [[0, 5], [0, 9], [0, 17], [5, 17]];
const palmSize = points => Math.max(...PALM_EDGES.map(([a, b]) => norm(sub(points[a], points[b]))));
const hasJoints = points => points?.length === 21 && points.every(point =>
  Number.isFinite(point?.x) && Number.isFinite(point?.y) && Number.isFinite(point?.z));

export function readHand(result, sourceWidth, sourceHeight, width, height, mirrored) {
  const image = result.landmarks?.[0];
  const world = result.worldLandmarks?.[0];
  if (image?.length !== 21 || !image.every(point => Number.isFinite(point?.x) && Number.isFinite(point?.y))) return null;

  // Match the video's cover crop, including the front camera's mirror transform.
  const cover = Math.max(width / sourceWidth, height / sourceHeight);
  const points = image.map(({x, y}) => [
    ((mirrored ? 1 - x : x) - 0.5) * sourceWidth * cover + width / 2,
    (y - 0.5) * sourceHeight * cover + height / 2,
  ]);
  const size = palmSize(points);
  if (size < 5) return null;

  // Image landmarks' depth uses the same scale as x. Keep that scale when world landmarks are missing.
  const source = hasJoints(world) ? world : hasJoints(image) ? image : null;
  if (!source) return null;
  const yScale = source === image ? sourceHeight / sourceWidth : 1;
  const joints = source.map(({x, y, z}) => [mirrored ? -x : x, y * yScale, z]);
  const palmBases = [5, 9, 13, 17];
  const anchor = average([0, ...palmBases].map(index => points[index]));
  const axis = sub(average(palmBases.map(index => joints[index])), joints[0]);
  const axisLength = norm(axis);
  const worldSize = palmSize(joints);
  if (axisLength < 1e-6 || worldSize < 1e-6) return null;
  const palm = scale(axis, 1 / axisLength);

  const straight = [5, 9].map(base => {
    const chord = sub(joints[base + 3], joints[base]);
    const segments = [0, 1, 2].map(i => sub(joints[base + i + 1], joints[base + i]));
    const length = segments.reduce((sum, segment) => sum + norm(segment), 0);
    const span = norm(chord);
    return span > 0.79 * length && dot(chord, palm) > 0.12 * span
      && dot(chord, segments[2]) > 0.25 * span * norm(segments[2]);
  });
  const tips = [points[8], points[12]];
  const fingerAxis = sub(average([joints[8], joints[12]]), average([joints[5], joints[9]]));
  const aimLength = norm(fingerAxis);
  const aim = straight.every(Boolean) && aimLength > 1e-6 ? scale(fingerAxis, 1 / aimLength) : palm;
  // Comparing 3D distances avoids both projected overlap and a foreshortened palm inflating the gap.
  const gap = straight.every(Boolean) ? norm(sub(joints[8], joints[12])) / worldSize : Infinity;
  return { tips, straight, gap, size, aim, anchor };
}

export class GestureEffect {
  constructor() {
    this.phase = "idle";
    this.since = 0;
    this.pose = null;
    this.seen = -Infinity;
    this.joined = null;
    this.rearm = false;
    this.openSince = null;
    this.interruptedAt = null;
    this.tipSince = [null, null];
  }

  enter(phase, now) {
    this.phase = phase;
    this.since = now;
    this.joined = null;
    this.interruptedAt = null;
    if (phase === "idle" || phase === "flight") this.tipSince.fill(null);
  }

  chargedRadius(now) {
    return this.chargeSize * (0.25 + 0.45 * this.chargeProgress(now));
  }

  chargeProgress(now) {
    return clamp(((this.interruptedAt ?? now) - this.since) / CHARGE, 0, 1);
  }

  tipProgress(index, now) {
    const since = this.tipSince[index];
    return since === null ? 0 : clamp((now - since) / TIP_CHARGE, 0, 1);
  }

  isBursting(now) {
    return this.phase === "flight" && now - this.since >= FLIGHT;
  }

  purpleFrame(width, height, now) {
    const span = Math.min(width, height);
    const elapsed = Math.max(0, now - this.since);
    if (this.phase === "flight") {
      const { center, direction, radius } = this.launch;
      return { phase: this.isBursting(now) ? "burst" : "flight", direction,
        radius: Math.min(radius, 0.16 * span), project: makeFlight(center, direction, width, height),
        progress: this.isBursting(now) ? (elapsed - FLIGHT) / BURST : elapsed / FLIGHT };
    }
    if (this.phase === "merging" || this.phase === "charged") {
      const amount = this.phase === "charged" ? 1 : Math.min(1, ((this.interruptedAt ?? now) - this.since) / MERGE);
      const radius = this.phase === "charged" ? this.chargedRadius(now) : this.pose.size * (0.12 + 0.13 * amount);
      const center = average(this.pose.tips);
      return { phase: "charge", center, radius: Math.min(radius, 0.16 * span), opacity: amount,
        world: [center[0] - width / 2, center[1] - height / 2, 0] };
    }
    return null;
  }

  update(pose, now) {
    if (this.rearm) {
      if (pose?.gap >= OPEN) {
        this.openSince ??= now;
        if (now - this.openSince >= GESTURE_GRACE) this.rearm = false;
      } else {
        this.openSince = null;
      }
    }
    if (this.phase === "flight") {
      if (now - this.since < FLIGHT + BURST) return;
      this.enter("idle", now);
    }
    if (!pose) {
      this.joined = null;
      this.interruptedAt ??= now;
      if (now - this.seen >= GESTURE_GRACE) {
        this.pose = null;
        this.enter("idle", now);
      }
      return;
    }

    const followsHand = this.pose && now - this.seen <= TRACKING_GAP
      && norm(sub(pose.anchor, this.pose.anchor)) <= 2.4 * Math.max(pose.size, this.pose.size);
    if (followsHand) {
      const blend = 1 - Math.exp(-(now - this.seen) / 0.027);
      const aim = mix(this.pose.aim, pose.aim, blend);
      const length = norm(aim);
      pose = { ...pose, tips: pose.tips.map((tip, i) => mix(this.pose.tips[i], tip, blend)),
        aim: length > 1e-6 ? scale(aim, 1 / length) : pose.aim };
    } else {
      this.tipSince.fill(null);
      this.enter("tips", now);
    }
    this.pose = pose;
    this.seen = now;
    pose.straight.forEach((straight, i) => {
      this.tipSince[i] = straight ? (this.tipSince[i] ?? now) : null;
    });
    if (this.phase === "idle") this.enter("tips", now);
    const apart = pose.gap >= OPEN;
    if (this.phase === "merging" || this.phase === "charged") {
      if (apart) {
        this.interruptedAt ??= now;
        if (now - this.interruptedAt >= GESTURE_GRACE) this.enter("tips", now);
        return;
      }
      if (this.interruptedAt !== null) {
        if (now - this.interruptedAt >= GESTURE_GRACE) {
          this.enter("tips", now);
        } else {
          this.since += now - this.interruptedAt;
          this.interruptedAt = null;
        }
      }
    }

    if (this.phase === "tips") {
      if (this.rearm || pose.gap > JOIN) this.joined = null;
      else if (this.joined === null) this.joined = now;
      else if (now - this.joined >= 0.16) this.enter("merging", now);
    } else if (this.phase === "merging") {
      if (now - this.since >= MERGE) {
        this.chargeSize = pose.size;
        this.enter("charged", now);
      }
    } else if (this.phase === "charged") {
      if (this.chargeProgress(now) === 1) {
        this.launch = { center: average(pose.tips), direction: pose.aim, radius: this.chargedRadius(now) };
        this.rearm = true;
        this.openSince = null;
        this.enter("flight", now);
      }
    }
  }
}

export function focalLength(width, height) {
  return 1.25 * Math.min(width, height);
}

export function makeFlight(center, direction, width, height) {
  const bounds = [width, height];
  const principal = scale(bounds, 0.5);
  const origin = sub(center.map((value, i) => clamp(value, 0, bounds[i])), principal);
  const lateral = scale(direction.slice(0, 2), 0.73 * Math.min(...bounds));
  const depth = direction[2] * (direction[2] < 0 ? 0.54 : 0.92);
  const delta = sub(lateral, scale(origin, depth));
  const from = add(origin, principal);
  const edgeDistances = delta.map((value, i) => {
    if (Math.abs(value) < 1e-6) return Infinity;
    return ((value > 0 ? bounds[i] : 0) - from[i]) / value;
  });
  const advance = Math.min(1 / (1 + depth), 0.86 * Math.min(...edgeDistances));
  const travel = advance / (1 - depth * advance);
  const focal = focalLength(width, height);
  return progress => {
    const distance = travel * progress;
    const perspective = 1 / (1 + depth * distance);
    const plane = add(origin, scale(lateral, distance));
    return { center: add(principal, scale(plane, perspective)), perspective,
      world: [...plane, focal * depth * distance] };
  };
}

function glow(ctx, [x, y], radius, rgb, opacity) {
  if (opacity <= 0 || radius <= 0) return;
  const reach = radius * 2.4;
  const gradient = ctx.createRadialGradient(x, y, 0, x, y, reach);
  gradient.addColorStop(0, tint(rgb, 0.95));
  gradient.addColorStop(0.24, tint(rgb, 0.42));
  gradient.addColorStop(1, tint(rgb, 0));
  ctx.globalAlpha = opacity;
  ctx.fillStyle = gradient;
  ctx.fillRect(x - reach, y - reach, reach * 2, reach * 2);
  ctx.globalAlpha = 1;
}

function orbit(ctx, [x, y], radius, tilt, angle, rgb, opacity) {
  ctx.globalAlpha = opacity;
  ctx.lineWidth = Math.max(1, radius * 0.055);
  ctx.strokeStyle = tint(rgb, 0.92);
  ctx.beginPath();
  ctx.ellipse(x, y, radius, radius * 0.33, tilt, angle, angle + 2.15);
  ctx.stroke();
  ctx.globalAlpha = 1;
}

function drawTip(ctx, [x, y], radius, i, now, opacity, progress) {
  const rgb = COLORS[i];
  glow(ctx, [x, y], radius, rgb, opacity);
  const core = radius * (0.3 + progress * 0.32);
  const gradient = ctx.createRadialGradient(x - core * 0.23, y - core * 0.27, 0, x, y, core);
  gradient.addColorStop(0, "#fff5ff");
  gradient.addColorStop(0.3, tint(rgb, 0.98));
  gradient.addColorStop(0.83, tint(rgb, 0.25));
  gradient.addColorStop(1, tint(rgb, 0.85));
  ctx.globalAlpha = opacity;
  ctx.fillStyle = gradient;
  ctx.beginPath();
  ctx.arc(x, y, core, 0, TAU);
  ctx.fill();
  const spin = now * (i ? -8 : 8);
  orbit(ctx, [x, y], radius * 0.88, i ? 0.64 : -0.64, spin, rgb, opacity * 0.9);
  orbit(ctx, [x, y], radius * 1.15, i ? -0.4 : 0.4, -spin * 0.8, rgb, opacity * progress);
}

function drawPurple(ctx, [x, y], radius, now, opacity) {
  const tilt = -0.34 + 0.16 * Math.sin(now * 1.3);
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(tilt);
  ctx.scale(1, 0.60);
  const gradient = ctx.createRadialGradient(0, 0, radius * 0.57, 0, 0, radius * 2.35);
  gradient.addColorStop(0, "#f4bdff00");
  gradient.addColorStop(0.15, "#f4bdff");
  gradient.addColorStop(0.48, "#ab53f4b8");
  gradient.addColorStop(1, "#7744fa00");
  ctx.strokeStyle = gradient;
  ctx.globalAlpha = opacity;
  ctx.lineWidth = Math.max(1, 0.10 * radius);
  for (let arm = 0; arm < 3; arm++) {
    ctx.beginPath();
    for (let step = 0; step <= 35; step++) {
      const r = 0.62 + 1.73 * step / 35;
      const angle = arm * TAU / 3 + now * 3.7 - 2.8 * Math.log(r);
      ctx.lineTo(radius * r * Math.cos(angle), radius * r * Math.sin(angle));
    }
    ctx.stroke();
  }
  ctx.restore();

  ctx.globalCompositeOperation = "source-over";
  ctx.globalAlpha = opacity;
  ctx.fillStyle = "#080312";
  ctx.strokeStyle = "#b172f2";
  ctx.lineWidth = Math.max(1, radius * 0.035);
  ctx.beginPath();
  ctx.arc(x, y, radius * 0.64, 0, TAU);
  ctx.fill();
  ctx.stroke();
  ctx.globalCompositeOperation = "lighter";
  ctx.globalAlpha = 1;
}

function drawBurst(ctx, center, radius, span, progress) {
  if (progress >= 1) return;
  const spread = 1 - (1 - progress) ** 2;
  const reach = spread * Math.min(3.25 * radius, 0.38 * span);
  const fade = (1 - progress) ** 1.5;
  glow(ctx, center, radius * (1 + spread), ORB, (1 - progress) ** 3);
  glow(ctx, center, radius * 0.66, [255, 237, 255], (1 - progress) ** 5);

  for (const [stretch, rgb, opacity] of [[1, ORB, 0.86], [0.67, COLORS[0], 0.53], [0.53, COLORS[1], 0.44]]) {
    const ring = radius * 0.28 + reach * stretch;
    ctx.globalAlpha = fade * opacity;
    ctx.strokeStyle = tint(rgb, 1);
    ctx.lineWidth = Math.max(1, radius * 0.1 * fade);
    ctx.beginPath();
    ctx.ellipse(...center, ring, ring * 0.83, -0.45, 0, TAU);
    ctx.stroke();
  }

  ctx.lineCap = "round";
  const particles = 40;
  for (let i = 0; i < particles; i++) {
    const z = 1 - 2 * (i + 0.5) / particles;
    const angle = i * 2.4;
    const perspective = 1 / (1 + 0.4 * z * spread);
    const distance = (0.3 * radius + reach * (0.65 + 0.48 * Math.sin(i * 5) ** 2)) * Math.sqrt(1 - z * z) * perspective;
    const direction = [Math.cos(angle), Math.sin(angle)];
    const point = add(center, scale(direction, distance));
    const trail = add(point, scale(direction, -Math.min(distance, radius * 0.9 * fade)));
    ctx.globalAlpha = fade;
    ctx.strokeStyle = tint(i % 3 === 0 ? COLORS[i % 2] : [238, 166, 255], 1);
    ctx.lineWidth = Math.max(1, radius * 0.065 * perspective * fade);
    ctx.beginPath();
    ctx.moveTo(...trail);
    ctx.lineTo(...point);
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
}

function drawFlight(ctx, project, base, now, progress) {
  const distance = 0.8 * progress + 0.2 * progress ** 2;
  const head = project(distance);
  const radius = base * head.perspective;
  for (let i = 1; i <= 18; i++) {
    const fraction = i / 18;
    const behind = distance - 0.24 * fraction;
    if (behind < 0) break;
    const point = project(behind);
    const angle = fraction * 15 - now * 15;
    const spread = radius * (0.65 + 0.5 * fraction);
    const position = add(point.center, [spread * Math.cos(angle), 0.65 * spread * Math.sin(angle)]);
    glow(ctx, position, radius * 0.09, i % 4 === 0 ? COLORS[i % 2] : ORB, (1 - fraction) * 0.62);
  }
  drawPurple(ctx, head.center, radius, now, 1);
}

export function drawEffect(ctx, width, height, effect, now, frame, use3D) {
  ctx.clearRect(0, 0, width, height);
  ctx.save();
  ctx.globalCompositeOperation = "lighter";
  const span = Math.min(width, height);

  if (effect.phase === "flight") {
    if (!use3D) {
      const { phase, project, radius, progress } = frame;
      if (phase === "burst") {
        const end = project(1);
        drawBurst(ctx, end.center, radius * end.perspective, span, progress);
      } else {
        drawFlight(ctx, project, radius, now, progress);
      }
    }
  } else if (effect.phase !== "idle" && effect.pose) {
    const { tips, straight, size } = effect.pose;
    const center = average(tips);
    const amount = frame?.opacity ?? 0;
    if (amount < 1) {
      tips.forEach((tip, i) => {
        if (effect.phase === "tips" && !straight[i]) return;
        const [x, y] = sub(tip, center);
        const spin = amount * Math.PI;
        const rotated = [x * Math.cos(spin) - y * Math.sin(spin), x * Math.sin(spin) + y * Math.cos(spin)];
        const progress = effect.tipProgress(i, now);
        const radius = Math.min(size * 0.37, 0.09 * span) * (0.35 + 0.65 * progress);
        drawTip(ctx, add(center, scale(rotated, 1 - amount)), radius, i, now, 1 - amount, progress);
      });
    }
    if (frame?.opacity > 0 && !use3D) {
      drawPurple(ctx, frame.center, frame.radius, now, frame.opacity);
    }
  }

  ctx.restore();
}
