import { focalLength } from "./effect.js";

const TAU = 2 * Math.PI;
const BLUE = [0.24, 0.57, 1];
const RED = [1, 0.17, 0.43];
const PURPLE = [0.72, 0.29, 1];
const WHITE = [1, 0.78, 1];
const add = (a, b) => a.map((value, i) => value + b[i]);
const scale = (a, f) => a.map(value => value * f);
const cross = ([x, y, z], [a, b, c]) => [y * c - z * b, z * a - x * c, x * b - y * a];
const unit = vector => scale(vector, 1 / Math.hypot(...vector));

// World units match canvas pixels at z = 0. Positive z leads away from the viewer.
const projection = `
uniform vec2 viewport;
uniform float focal;
vec4 project(vec3 point) {
  float distance = 1.0 + point.z / focal;
  return vec4(2.0 * point.xy / viewport * vec2(1.0, -1.0),
    1.08 * distance - 0.32, distance);
}`;

const sphereVertex = `${projection}
attribute vec3 vertex;
uniform vec3 center;
uniform float radius;
varying mediump vec3 normal;
void main() {
  normal = vertex;
  gl_Position = project(center + radius * vertex);
}`;

const sphereFragment = `
precision mediump float;
uniform float opacity;
varying vec3 normal;
void main() {
  vec3 n = normalize(normal);
  float rim = pow(1.0 - abs(n.z), 4.0);
  vec3 color = vec3(0.009, 0.003, 0.019) + rim * vec3(0.32, 0.12, 0.49);
  gl_FragColor = vec4(color, opacity);
}`;

const diskVertex = `${projection}
attribute vec2 vertex;
uniform vec3 center;
uniform float radius;
uniform float tilt;
varying mediump vec2 plane;
void main() {
  plane = vertex;
  vec2 point = vec2(vertex.x, vertex.y * 0.60);
  mat2 turn = mat2(cos(tilt), sin(tilt), -sin(tilt), cos(tilt));
  gl_Position = project(center + radius * vec3(turn * point, vertex.y * 0.80));
}`;

const diskFragment = `
precision mediump float;
uniform float opacity;
uniform float rotation;
varying vec2 plane;
void main() {
  float r = length(plane);
  if (r <= 0.55 || r >= 2.35) discard;
  float angle = atan(plane.y, plane.x);
  float spiral = 3.0 * (angle + 2.8 * log(r) - rotation);
  float lanes = cos(spiral + 0.28 * sin(spiral * 2.0 + r * 9.0));
  float ink = pow(max(0.0, lanes), 6.0);
  float wisps = pow(max(0.0, cos(spiral + r * 5.0 - 0.8)), 11.0);
  float ring = exp(-abs(r - 0.81) * 16.0);
  float fade = smoothstep(0.55, 0.76, r) * (1.0 - smoothstep(1.27, 2.35, r));
  float weight = (0.72 * ink + 0.20 * wisps + 0.29 * ring + 0.055) * fade;
  vec3 violet = mix(vec3(0.34, 0.14, 1.0), vec3(0.94, 0.23, 0.92), 0.5 + 0.5 * cos(angle - rotation));
  vec3 color = mix(violet, vec3(1.0, 0.83, 1.0), 0.52 * ink + 0.3 * ring);
  gl_FragColor = vec4(color, opacity * weight);
}`;

const sparkVertex = `${projection}
attribute vec3 vertex;
attribute vec4 color;
attribute float size;
uniform float maxSize;
varying mediump vec4 tint;
void main() {
  gl_Position = project(vertex);
  gl_PointSize = clamp(size / gl_Position.w, 1.0, maxSize);
  tint = color;
}`;

const sparkFragment = `
precision mediump float;
varying vec4 tint;
void main() {
  float radius = 2.0 * length(gl_PointCoord - 0.5);
  float falloff = max(0.0, 1.0 - radius);
  gl_FragColor = vec4(mix(tint.rgb, vec3(1.0), pow(falloff, 6.0) * 0.65),
    tint.a * falloff * falloff);
}`;

const backdropVertex = `
attribute vec2 vertex;
void main() {
  gl_Position = vec4(vertex, 0.0, 1.0);
}`;

const backdropFragment = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
uniform vec2 viewport;
uniform vec2 impact;
uniform vec2 crop;
uniform float waveRadius;
uniform float waveStrength;
uniform float lensRadius;
uniform float lensStrength;
uniform float mirror;
uniform bool camera;
uniform sampler2D footage;

vec3 demo(vec2 point, vec2 uv) {
  vec2 center = (uv - vec2(0.48, 0.53)) * vec2(1.0, 0.92);
  float light = exp(-dot(center, center) * 8.0);
  vec3 base = mix(vec3(0.073, 0.047, 0.115), vec3(0.18, 0.12, 0.28), light);
  float rings = abs(fract(length((point - vec2(0.025, 0.02)) * vec2(0.9, 1.0)) * 7.5) - 0.5);
  float hatch = abs(fract(dot(point, vec2(0.84, 0.54)) * 18.0) - 0.5);
  vec3 ink = vec3(0.10, 0.07, 0.14);
  return base + ink * (0.55 * (1.0 - smoothstep(0.0, 0.032, rings))
    + 0.31 * (1.0 - smoothstep(0.0, 0.046, hatch)));
}

void main() {
  vec2 pixel = vec2(gl_FragCoord.x, viewport.y - gl_FragCoord.y);
  float span = min(viewport.x, viewport.y);
  vec2 warped = pixel;
  if (waveStrength > 0.0 || lensStrength > 0.0) {
    vec2 delta = (pixel - impact) / span;
    float distance = length(delta);
    float band = (distance - waveRadius) / 0.065;
    float envelope = exp(-band * band * 1.1);
    float ripple = waveStrength * (sin(band * 4.5) * envelope
      + 0.16 * exp(-distance * distance * 32.0));
    vec2 radial = delta / max(distance, 0.001);
    float r = distance / max(lensRadius, 0.001);
    float pull = smoothstep(0.35, 0.83, r) * (1.0 - smoothstep(0.85, 2.85, r));
    vec2 tangent = vec2(-radial.y, radial.x);
    warped += span * (radial * ripple + (radial * 0.30 + tangent * 0.44) * pull * lensRadius * lensStrength);
  }
  vec2 uv = warped / viewport;
  if (camera) {
    float alpha = smoothstep(0.0002, 0.005, length(warped - pixel) / span);
    if (alpha <= 0.0) discard;
    vec2 sampleAt = (uv - 0.5) * crop + 0.5;
    sampleAt.x = mix(sampleAt.x, 1.0 - sampleAt.x, mirror);
    gl_FragColor = vec4(texture2D(footage, sampleAt).rgb * alpha, alpha);
  } else {
    gl_FragColor = vec4(demo((warped - viewport * 0.5) / span, uv), 1.0);
  }
}`;

function program(gl, vertex, fragment) {
  const compile = (type, source) => {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader));
    return shader;
  };
  const program = gl.createProgram();
  const shaders = [compile(gl.VERTEX_SHADER, vertex), compile(gl.FRAGMENT_SHADER, fragment)];
  shaders.forEach(shader => gl.attachShader(program, shader));
  gl.linkProgram(program);
  shaders.forEach(shader => gl.deleteShader(shader));
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program));
  return program;
}

function createBackdrop(gl) {
  const shader = program(gl, backdropVertex, backdropFragment);
  const quad = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, quad);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  const vertex = gl.getAttribLocation(shader, "vertex");
  const uniforms = Object.fromEntries(["viewport", "impact", "crop", "waveRadius", "waveStrength", "lensRadius", "lensStrength", "mirror", "camera", "footage"]
    .map(name => [name, gl.getUniformLocation(shader, name)]));
  const texture = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 255]));
  let footageTime;
  let footageSource;

  return (width, height, frame, vortex, video, mirrored) => {
    const shock = frame?.phase === "burst" && frame.progress < 1;
    let crop = [1, 1];
    if (video) {
      if ((!shock && !vortex) || video.readyState < 2 || !video.videoWidth || !video.videoHeight) {
        footageTime = undefined;
        footageSource = undefined;
        return;
      }
      const { videoWidth, videoHeight, currentTime, srcObject } = video;
      // Match the displayed object-fit cover crop before sampling the live frame.
      const cover = Math.max(width / videoWidth, height / videoHeight);
      crop = [width / (videoWidth * cover), height / (videoHeight * cover)];
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, texture);
      if (currentTime !== footageTime || srcObject !== footageSource) {
        try {
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, video);
        } catch {
          return;
        }
        if (gl.getError() !== gl.NO_ERROR) return;
        footageTime = currentTime;
        footageSource = srcObject;
      }
    } else {
      footageTime = undefined;
      footageSource = undefined;
    }

    let center = vortex?.center ?? [0, 0];
    let radius = 0;
    let strength = 0;
    if (shock) {
      const fade = 1 - frame.progress;
      const end = frame.project(1);
      const size = frame.radius * end.perspective / Math.min(width, height);
      center = end.center;
      radius = 0.04 + Math.min(0.66, 0.28 + size * 2.4) * (1 - fade ** 1.6);
      strength = (0.037 + Math.min(0.039, size * 0.24)) * fade ** 0.8;
    }
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    gl.useProgram(shader);
    gl.uniform2f(uniforms.viewport, width, height);
    gl.uniform2fv(uniforms.impact, center);
    gl.uniform2fv(uniforms.crop, crop);
    gl.uniform1f(uniforms.waveRadius, radius);
    gl.uniform1f(uniforms.waveStrength, strength);
    gl.uniform1f(uniforms.lensRadius, vortex ? frame.radius * vortex.perspective / Math.min(width, height) : 0);
    gl.uniform1f(uniforms.lensStrength, vortex ? (frame.opacity ?? 1) : 0);
    gl.uniform1f(uniforms.mirror, mirrored ? 1 : 0);
    gl.uniform1i(uniforms.camera, video ? 1 : 0);
    gl.uniform1i(uniforms.footage, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, quad);
    gl.enableVertexAttribArray(vertex);
    gl.vertexAttribPointer(vertex, 2, gl.FLOAT, false, 0, 0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.disableVertexAttribArray(vertex);
    gl.enable(gl.BLEND);
    gl.enable(gl.DEPTH_TEST);
  };
}

function sphereMesh() {
  const rings = 24;
  const segments = 32;
  const vertices = [];
  const indices = [];
  for (let ring = 0; ring <= rings; ring++) {
    const latitude = Math.PI * ring / rings;
    for (let segment = 0; segment <= segments; segment++) {
      const longitude = TAU * segment / segments;
      vertices.push(Math.sin(latitude) * Math.cos(longitude), Math.cos(latitude),
        Math.sin(latitude) * Math.sin(longitude));
      if (ring < rings && segment < segments) {
        const a = ring * (segments + 1) + segment;
        const b = a + segments + 1;
        indices.push(a, a + 1, b, a + 1, b + 1, b);
      }
    }
  }
  return { vertices: new Float32Array(vertices), indices: new Uint16Array(indices) };
}

function infall(spark, center, radius, tilt, now, opacity) {
  const cos = Math.cos(tilt);
  const sin = Math.sin(tilt);
  for (let i = 0; i < 30; i++) {
    const age = (i / 30 + now * (0.48 + i % 3 * 0.07)) % 1;
    const distance = radius * (2.45 - 1.73 * age);
    const angle = i * 2.4 + 1.2 * now + 9.5 * age ** 1.8;
    const x = distance * Math.cos(angle);
    const y = distance * Math.sin(angle);
    const position = add(center, [x * cos - y * 0.60 * sin, x * sin + y * 0.60 * cos, y * 0.80]);
    spark(position, i % 5 === 0 ? BLUE : i % 7 === 0 ? RED : WHITE,
      radius * (0.08 + 0.07 * age), Math.sin(Math.PI * age) * opacity * 0.83);
  }
}

function flight(spark, frame, distance, now) {
  const { project, radius, direction } = frame;
  const axis = unit([direction[0], direction[1], direction[2] * (direction[2] < 0 ? 0.92 : 1.58)]);
  const side = unit(cross(Math.abs(axis[1]) > 0.88 ? [1, 0, 0] : [0, 1, 0], axis));
  const up = cross(axis, side);

  for (let i = 1; i <= 20; i++) {
    const fraction = i / 20;
    const behind = distance - fraction * 0.24;
    if (behind < 0) break;
    const center = project(behind).world;
    const fade = 1 - fraction;
    const width = radius * (0.65 + 0.5 * fraction);
    const angle = fraction * 15 - now * 15;
    const twist = add(scale(side, Math.cos(angle) * width), scale(up, Math.sin(angle) * width));
    spark(add(center, twist), i % 4 === 0 ? BLUE : PURPLE, radius * 0.19, fade * 0.48);
    spark(add(center, scale(twist, -1)), i % 5 === 0 ? RED : WHITE, radius * 0.14, fade * 0.41);
  }
}

function burst(spark, frame) {
  const { project, radius, progress } = frame;
  const center = project(1).world;
  const fade = 1 - progress;
  const spread = 1 - fade ** 2;
  spark(center, WHITE, radius * (2 + spread * 3), fade ** 6);
  for (let i = 0; i < 72; i++) {
    const z = 1 - (2 * i + 1) / 72;
    const angle = i * 2.399963;
    const circle = Math.sqrt(1 - z * z);
    const vector = [circle * Math.cos(angle), circle * Math.sin(angle), z];
    const distance = radius * (0.28 + spread * (2.5 + 1.6 * Math.sin(i * 3) ** 2));
    const color = i % 4 === 0 ? BLUE : i % 4 === 1 ? RED : WHITE;
    for (let step = 0; step < 4; step++) {
      const distanceAlong = distance * (1 - step * 0.058 * fade);
      spark(add(center, scale(vector, distanceAlong)), color, radius * (0.23 - step * 0.036), fade * (0.86 - step * 0.19));
    }
  }
  for (let i = 0; i < 72; i++) {
    const angle = TAU * i / 72;
    const size = radius * (0.27 + spread * 3.25);
    const y = size * Math.sin(angle);
    spark(add(center, [size * Math.cos(angle), y * 0.57, y * 0.82]), PURPLE, radius * 0.26, fade * 0.58);
  }
}

function createRenderer(gl) {
  const sphere = program(gl, sphereVertex, sphereFragment);
  const disk = program(gl, diskVertex, diskFragment);
  const sparks = program(gl, sparkVertex, sparkFragment);
  const backdrop = createBackdrop(gl);
  const sphereBuffer = gl.createBuffer();
  const indexBuffer = gl.createBuffer();
  const diskBuffer = gl.createBuffer();
  const sparkBuffer = gl.createBuffer();
  const maxSize = gl.getParameter(gl.ALIASED_POINT_SIZE_RANGE)[1];
  const { vertices, indices } = sphereMesh();
  gl.bindBuffer(gl.ARRAY_BUFFER, sphereBuffer);
  gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.STATIC_DRAW);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indexBuffer);
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);
  gl.bindBuffer(gl.ARRAY_BUFFER, diskBuffer);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-2.35, -2.35, 2.35, -2.35, -2.35, 2.35, 2.35, 2.35]), gl.STATIC_DRAW);
  gl.enable(gl.DEPTH_TEST);
  gl.enable(gl.BLEND);
  gl.clearColor(0, 0, 0, 0);

  function setup(program, width, height) {
    gl.useProgram(program);
    gl.uniform2f(gl.getUniformLocation(program, "viewport"), width, height);
    gl.uniform1f(gl.getUniformLocation(program, "focal"), focalLength(width, height));
  }

  function attribute(program, name, size, stride, offset) {
    const location = gl.getAttribLocation(program, name);
    gl.enableVertexAttribArray(location);
    gl.vertexAttribPointer(location, size, gl.FLOAT, false, stride, offset);
    return location;
  }

  return (width, height, frame, now, video, mirrored) => {
    gl.viewport(0, 0, width, height);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    const isFlying = frame?.phase === "flight";
    const progress = isFlying ? frame.progress : 0;
    const distance = 0.8 * progress + 0.2 * progress ** 2;
    const vortex = isFlying ? frame.project(distance) : frame?.phase === "charge" && frame.opacity > 0
      ? { center: frame.center, world: frame.world, perspective: 1 } : null;
    backdrop(width, height, frame, vortex, video, mirrored);
    if (!frame || frame.progress >= 1) return;
    const particles = [];
    const spark = (point, color, size, alpha) => particles.push(...point, ...color, alpha, size);
    if (frame.phase === "burst") {
      burst(spark, frame);
    } else if (vortex) {
      const center = vortex.world;
      const opacity = isFlying ? 1 : frame.opacity;
      const radius = frame.radius;
      const tilt = -0.34 + 0.16 * Math.sin(now * 1.3);
      if (isFlying) flight(spark, frame, distance, now);
      setup(sphere, width, height);
      gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.bindBuffer(gl.ARRAY_BUFFER, sphereBuffer);
      const vertex = attribute(sphere, "vertex", 3, 0, 0);
      gl.uniform3fv(gl.getUniformLocation(sphere, "center"), center);
      gl.uniform1f(gl.getUniformLocation(sphere, "radius"), radius * 0.64);
      gl.uniform1f(gl.getUniformLocation(sphere, "opacity"), opacity);
      gl.enable(gl.CULL_FACE);
      gl.drawElements(gl.TRIANGLES, indices.length, gl.UNSIGNED_SHORT, 0);
      gl.disable(gl.CULL_FACE);
      gl.disableVertexAttribArray(vertex);

      setup(disk, width, height);
      gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.depthMask(false);
      gl.bindBuffer(gl.ARRAY_BUFFER, diskBuffer);
      const diskVertex = attribute(disk, "vertex", 2, 0, 0);
      gl.uniform3fv(gl.getUniformLocation(disk, "center"), center);
      gl.uniform1f(gl.getUniformLocation(disk, "radius"), radius);
      gl.uniform1f(gl.getUniformLocation(disk, "tilt"), tilt);
      gl.uniform1f(gl.getUniformLocation(disk, "rotation"), (now * 3.7) % TAU);
      gl.uniform1f(gl.getUniformLocation(disk, "opacity"), opacity);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      gl.disableVertexAttribArray(diskVertex);
      gl.depthMask(true);

      infall(spark, center, radius, tilt, now, opacity);
    }

    setup(sparks, width, height);
    gl.uniform1f(gl.getUniformLocation(sparks, "maxSize"), maxSize);
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.depthMask(false);
    gl.bindBuffer(gl.ARRAY_BUFFER, sparkBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(particles), gl.DYNAMIC_DRAW);
    const attributes = [attribute(sparks, "vertex", 3, 32, 0), attribute(sparks, "color", 4, 32, 12),
      attribute(sparks, "size", 1, 32, 28)];
    gl.drawArrays(gl.POINTS, 0, particles.length / 8);
    attributes.forEach(location => gl.disableVertexAttribArray(location));
    gl.depthMask(true);
  };
}

export function createScene(canvas) {
  const gl = canvas.getContext("webgl", { alpha: true, antialias: true });
  if (!gl) return () => false;
  let render;
  const initialize = () => {
    try {
      render = createRenderer(gl);
    } catch (error) {
      console.warn("3D preview unavailable", error);
    }
  };
  canvas.addEventListener("webglcontextlost", event => {
    event.preventDefault();
    render = null;
  });
  canvas.addEventListener("webglcontextrestored", initialize);
  initialize();
  return (frame, now, video, mirrored) => {
    if (!render || gl.isContextLost()) return false;
    render(canvas.width, canvas.height, frame, now, video, mirrored);
    return true;
  };
}
