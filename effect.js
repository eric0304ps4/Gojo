const JOIN = 0.36;
const OPEN = 0.45;
const FLICK_WINDOW = 0.24;
const MERGE = 0.24;
const FLIGHT = 0.50;
const BURST = 0.62;
const COLORS = [[56, 140, 255], [255, 65, 96]];
const ORB = [208, 100, 255];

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
    return this.chargeSize * (0.25 + 0.45 * clamp((now - this.since) / 1.25, 0, 1));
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

function glow(ctx, [x, y], radius, rgb, opacity = 1, sphere = false) {
  if (opacity <= 0 || radius <= 0) return;
  const tint = alpha => `rgba(${rgb.join(",")},${alpha})`;
  const gradient = ctx.createRadialGradient(x, y, 0, x, y, radius * 2.6);
  gradient.addColorStop(0, tint(1));
  gradient.addColorStop(0.22, tint(0.5));
  gradient.addColorStop(1, tint(0));
  ctx.globalAlpha = opacity;
  ctx.fillStyle = gradient;
  ctx.fillRect(x - radius * 2.6, y - radius * 2.6, radius * 5.2, radius * 5.2);

  const core = radius * (sphere ? 0.58 : 0.24);
  const highlight = ctx.createRadialGradient(x - core * 0.27, y - core * 0.3, 0, x, y, core);
  highlight.addColorStop(0, "#fff7ff");
  highlight.addColorStop(sphere ? 0.45 : 0.7, tint(0.95));
  highlight.addColorStop(1, tint(0));
  ctx.fillStyle = highlight;
  ctx.beginPath();
  ctx.arc(x, y, core, 0, 2 * Math.PI);
  ctx.fill();
  ctx.globalAlpha = 1;
}

function drawBurst(ctx, center, radius, span, progress) {
  if (progress >= 1) return;
  const spread = 1 - (1 - progress) ** 2;
  const reach = spread * Math.min(2.8 * radius, 0.27 * span);
  const fade = (1 - progress) ** 1.5;
  glow(ctx, center, radius * (1 + spread), ORB, (1 - progress) ** 5, true);

  ctx.globalAlpha = fade * 0.8;
  ctx.strokeStyle = "#e8a8ff";
  ctx.lineWidth = Math.max(1, radius * 0.06 * (1 - progress));
  ctx.beginPath();
  ctx.arc(...center, radius * 0.22 + reach, 0, 2 * Math.PI);
  ctx.stroke();
  ctx.globalAlpha = 1;

  for (let i = 0; i < 18; i++) {
    const z = 1 - 2 * (i + 0.5) / 18;
    const angle = i * 2.4;
    const perspective = 1 / (1 + 0.32 * z * spread);
    const distance = (0.22 * radius + reach) * Math.sqrt(1 - z * z) * perspective;
    const point = add(center, scale([Math.cos(angle), Math.sin(angle)], distance));
    glow(ctx, point, Math.max(1.3, radius * 0.12 * perspective), i % 3 === 0 ? COLORS[i % 2] : ORB, fade);
  }
}

export function drawEffect(ctx, width, height, effect, now) {
  ctx.clearRect(0, 0, width, height);
  ctx.globalCompositeOperation = "lighter";
  const span = Math.min(width, height);
  const elapsed = Math.max(0, now - effect.since);

  if (effect.phase === "flight") {
    const { center, direction, radius } = effect.launch;
    const project = makeFlight(center, direction, width, height);
    const base = Math.min(radius, 0.14 * span);
    if (elapsed >= FLIGHT) {
      const end = project(1);
      drawBurst(ctx, end.center, base * end.perspective, span, (elapsed - FLIGHT) / BURST);
    } else {
      const progress = elapsed / FLIGHT;
      const distance = 0.66 * progress + 0.34 * progress ** 2;
      for (const [offset, opacity] of [[0.16, 0.16], [0.09, 0.32], [0.04, 0.5], [0, 1]]) {
        const point = project(Math.max(0, distance - offset));
        glow(ctx, point.center, base * point.perspective, ORB,
          opacity * (offset ? Math.min(1, distance / offset) : 1), offset === 0);
      }
    }
  } else if (effect.phase !== "idle" && effect.pose) {
    const { tips, straight, size } = effect.pose;
    const center = average(tips);
    const amount = effect.phase === "charged" ? 1 : effect.phase === "merging" ? Math.min(1, elapsed / MERGE) : 0;
    if (amount < 1) {
      tips.forEach((tip, i) => {
        if (effect.phase === "tips" && !straight[i]) return;
        glow(ctx, mix(tip, center, amount ** 2), size * 0.16, COLORS[i], 1 - amount);
      });
    }
    if (amount > 0) {
      const radius = effect.phase === "charged" ? effect.chargedRadius(now) : size * (0.12 + 0.13 * amount);
      glow(ctx, center, Math.min(radius, 0.14 * span), ORB, amount, true);
    }
  }

  ctx.globalCompositeOperation = "source-over";
}
