const JOIN = 0.36;
const OPEN = 0.45;
const FLICK_WINDOW = 0.24;
const MERGE = 0.24;
const CHARGE = 1.25;
const FLIGHT = 0.50;
const BURST = 0.62;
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

export function readHand(result, sourceWidth, sourceHeight, width, height, mirrored) {
  const image = result.landmarks?.[0];
  const world = result.worldLandmarks?.[0];
  if (image?.length !== 21 || world?.length !== 21) return null;

  // Match the video's cover crop, including the front camera's mirror transform.
  const cover = Math.max(width / sourceWidth, height / sourceHeight);
  const points = image.map(({x, y}) => [
    ((mirrored ? 1 - x : x) - 0.5) * sourceWidth * cover + width / 2,
    (y - 0.5) * sourceHeight * cover + height / 2,
  ]);
  const joints = world.map(({x, y, z}) => [mirrored ? -x : x, y, z]);
  const axis = sub(average([5, 9, 13, 17].map(index => joints[index])), joints[0]);
  const axisLength = norm(axis);
  const size = Math.max(norm(sub(points[9], points[0])), norm(sub(points[5], points[17])));
  const worldSize = Math.max(norm(sub(joints[9], joints[0])), norm(sub(joints[5], joints[17])));
  if (axisLength < 1e-6 || worldSize < 1e-6 || size < 8) return null;
  const palm = scale(axis, 1 / axisLength);

  const straight = [5, 9].map(base => {
    const chord = sub(joints[base + 3], joints[base]);
    const length = [0, 1, 2].reduce((sum, i) => sum + norm(sub(joints[base + i + 1], joints[base + i])), 0);
    const span = norm(chord);
    return span > 0.87 * length && dot(chord, palm) > 0.30 * span;
  });
  const tips = [points[8], points[12]];
  const gap = straight.every(Boolean)
    ? Math.max(norm(sub(joints[8], joints[12])) / worldSize, 0.85 * norm(sub(tips[0], tips[1])) / size)
    : Infinity;
  const side = result.handedness?.[0]?.[0]?.categoryName ?? result.handednesses?.[0]?.[0]?.categoryName;
  return { tips, straight, gap, size, palm, side };
}

export class GestureEffect {
  constructor() {
    this.phase = "idle";
    this.since = 0;
    this.pose = null;
    this.seen = -Infinity;
    this.joined = null;
    this.opened = null;
    this.rearm = false;
    this.motion = [];
  }

  enter(phase, now) {
    this.phase = phase;
    this.since = now;
    this.joined = this.opened = null;
    this.motion.length = 0;
  }

  chargedRadius(now) {
    return this.chargeSize * (0.25 + 0.45 * this.chargeProgress(now));
  }

  chargeProgress(now) {
    return clamp((now - this.since) / CHARGE, 0, 1);
  }

  isBursting(now) {
    return this.phase === "flight" && now - this.since >= FLIGHT;
  }

  flick(now, palm) {
    this.motion.push({ now, palm });
    this.motion = this.motion.filter(sample => now - sample.now <= FLICK_WINDOW);
    for (let i = 0; i < this.motion.length - 2; i++) {
      const origin = this.motion[i];
      const displacement = sub(palm, origin.palm);
      const length = norm(displacement);
      if (length < Math.max(0.32, 2.5 * (now - origin.now))) continue;
      const direction = scale(displacement, 1 / length);
      const followsArc = this.motion.slice(i + 1, -1).some(sample => {
        const advance = dot(sub(sample.palm, origin.palm), direction);
        return advance >= 0.07 && advance <= length - 0.07;
      });
      if (followsArc) return direction;
    }
    return null;
  }

  update(pose, now) {
    if (this.phase === "flight") {
      if (pose?.gap >= OPEN) this.rearm = false;
      if (now - this.since < FLIGHT + BURST) return;
      this.enter("idle", now);
    }
    if (!pose) {
      this.joined = null;
      this.motion.length = 0;
      if (now - this.seen >= 0.12) {
        this.pose = null;
        this.enter("idle", now);
      }
      return;
    }

    if (this.pose && pose.side === this.pose.side && now - this.seen <= FLICK_WINDOW) {
      const blend = 1 - Math.exp(-(now - this.seen) / 0.027);
      pose = { ...pose, tips: pose.tips.map((tip, i) => mix(this.pose.tips[i], tip, blend)) };
    } else {
      this.enter("tips", now);
    }
    this.pose = pose;
    this.seen = now;
    if (this.phase === "idle") this.enter("tips", now);
    const apart = pose.gap >= OPEN;
    if (apart) this.rearm = false;

    if (this.phase === "tips") {
      if (this.rearm || pose.gap > JOIN) this.joined = null;
      else if (this.joined === null) this.joined = now;
      else if (now - this.joined >= 0.16) this.enter("merging", now);
    } else if (this.phase === "merging") {
      if (apart) this.enter("tips", now);
      else if (now - this.since >= MERGE) {
        this.chargeSize = pose.size;
        this.enter("charged", now);
        this.flick(now, pose.palm);
      }
    } else if (this.phase === "charged") {
      if (!apart) this.opened = null;
      else if (this.opened === null) this.opened = now;
      else if (now - this.opened >= 0.28) {
        this.enter("tips", now);
        return;
      }

      const direction = this.flick(now, pose.palm);
      if (direction) {
        this.launch = { center: average(pose.tips), direction, radius: this.chargedRadius(now) };
        this.rearm = !apart;
        this.enter("flight", now);
      }
    }
  }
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
  return progress => {
    const distance = travel * progress;
    const perspective = 1 / (1 + depth * distance);
    return { center: add(principal, scale(add(origin, scale(lateral, distance)), perspective)), perspective };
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

function drawTip(ctx, [x, y], radius, i, now, opacity) {
  const rgb = COLORS[i];
  glow(ctx, [x, y], radius, rgb, opacity);
  orbit(ctx, [x, y], radius * 0.81, i ? 0.64 : -0.64, now * (i ? -6 : 6), rgb, opacity * 0.9);
  ctx.globalAlpha = opacity;
  ctx.fillStyle = "#fff3ff";
  ctx.beginPath();
  ctx.arc(x, y, radius * 0.23, 0, TAU);
  ctx.fill();
  ctx.globalAlpha = 1;
}

function drawPurple(ctx, [x, y], radius, now, opacity, tilt = -0.55) {
  glow(ctx, [x, y], radius * 1.3, ORB, opacity * 0.83);
  const angle = now * 6;
  orbit(ctx, [x, y], radius * 1.24, tilt, angle, COLORS[0], opacity * 0.85);
  orbit(ctx, [x, y], radius * 1.13, tilt + 1.05, -angle, COLORS[1], opacity * 0.8);

  const gradient = ctx.createRadialGradient(x - radius * 0.24, y - radius * 0.29, 0, x, y, radius * 0.8);
  gradient.addColorStop(0, "#fff6ff");
  gradient.addColorStop(0.3, "#eab4ff");
  gradient.addColorStop(0.57, "#ae48f5");
  gradient.addColorStop(0.83, "#391064");
  gradient.addColorStop(1, "#9a39f1");
  ctx.globalCompositeOperation = "source-over";
  ctx.globalAlpha = opacity;
  ctx.fillStyle = gradient;
  ctx.beginPath();
  ctx.arc(x, y, radius * 0.8, 0, TAU);
  ctx.fill();
  ctx.globalCompositeOperation = "lighter";
  orbit(ctx, [x, y], radius * 0.98, tilt + 0.43, angle + 1.3, [241, 168, 255], opacity);

  // Hold each lightning shape briefly so it reads as a spark instead of a rotating spoke.
  const pulse = Math.floor(now * 15);
  ctx.globalAlpha = opacity * 0.82;
  ctx.strokeStyle = "#e7a5ff";
  ctx.lineWidth = Math.max(1, radius * 0.026);
  ctx.beginPath();
  for (let i = 0; i < 3; i++) {
    const angle = i * TAU / 3 + Math.sin(pulse * 5.13 + i * 2.1) * 0.65;
    const reach = radius * (1.36 + 0.32 * Math.sin(pulse + i) ** 2);
    ctx.moveTo(x + radius * 0.78 * Math.cos(angle), y + radius * 0.78 * Math.sin(angle));
    ctx.lineTo(x + radius * 1.13 * Math.cos(angle + 0.18), y + radius * 1.13 * Math.sin(angle + 0.18));
    ctx.lineTo(x + radius * 1.07 * Math.cos(angle - 0.06), y + radius * 1.07 * Math.sin(angle - 0.06));
    ctx.lineTo(x + reach * Math.cos(angle + 0.16), y + reach * Math.sin(angle + 0.16));
  }
  ctx.stroke();
  ctx.globalAlpha = 1;
}

function drawBurst(ctx, center, radius, span, progress) {
  if (progress >= 1) return;
  const spread = 1 - (1 - progress) ** 2;
  const reach = spread * Math.min(3.25 * radius, 0.38 * span);
  const fade = (1 - progress) ** 1.5;
  glow(ctx, center, radius * (1 + spread), ORB, (1 - progress) ** 3);
  glow(ctx, center, radius * 0.42, [255, 237, 255], (1 - progress) ** 5);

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
  for (let i = 0; i < 32; i++) {
    const z = 1 - 2 * (i + 0.5) / 32;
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

export function drawEffect(ctx, width, height, effect, now) {
  ctx.clearRect(0, 0, width, height);
  ctx.save();
  ctx.globalCompositeOperation = "lighter";
  const span = Math.min(width, height);
  const elapsed = Math.max(0, now - effect.since);

  if (effect.phase === "flight") {
    const { center, direction, radius } = effect.launch;
    const project = makeFlight(center, direction, width, height);
    const base = Math.min(radius, 0.16 * span);
    if (elapsed >= FLIGHT) {
      const end = project(1);
      drawBurst(ctx, end.center, base * end.perspective, span, (elapsed - FLIGHT) / BURST);
    } else {
      const progress = elapsed / FLIGHT;
      const distance = 0.66 * progress + 0.34 * progress ** 2;
      const point = project(distance);
      const tilt = Math.atan2(direction[1], direction[0]);
      for (const [offset, opacity, color] of [[0.22, 0.23, COLORS[0]], [0.13, 0.4, COLORS[1]], [0.065, 0.57, ORB]]) {
        const trail = project(Math.max(0, distance - offset));
        const trailRadius = base * trail.perspective * (1 - offset * 2);
        glow(ctx, trail.center, trailRadius, color, opacity * Math.min(1, distance / offset));
      }
      drawPurple(ctx, point.center, base * point.perspective, now, 1, tilt);
    }
  } else if (effect.phase !== "idle" && effect.pose) {
    const { tips, straight, size } = effect.pose;
    const center = average(tips);
    const amount = effect.phase === "charged" ? 1 : effect.phase === "merging" ? Math.min(1, elapsed / MERGE) : 0;
    if (amount < 1) {
      tips.forEach((tip, i) => {
        if (effect.phase === "tips" && !straight[i]) return;
        const [x, y] = sub(tip, center);
        const spin = amount * Math.PI;
        const rotated = [x * Math.cos(spin) - y * Math.sin(spin), x * Math.sin(spin) + y * Math.cos(spin)];
        drawTip(ctx, add(center, scale(rotated, 1 - amount)), size * 0.15, i, now, 1 - amount);
      });
    }
    if (amount > 0) {
      const radius = effect.phase === "charged" ? effect.chargedRadius(now) : size * (0.12 + 0.13 * amount);
      drawPurple(ctx, center, Math.min(radius, 0.16 * span), now, amount);
    }
  }

  ctx.restore();
}
