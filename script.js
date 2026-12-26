'use strict';

/* Setup */

const canvas = document.getElementById('pond');
const hint = document.getElementById('hint');
const title = document.getElementById('title');
const clockFace = document.getElementById('clock');
const calmMotion = matchMedia('(prefers-reduced-motion: reduce)');

const TAU = Math.PI * 2;
const rand = (a, b) => a + Math.random() * (b - a);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const lerp = (a, b, t) => a + (b - a) * t;
const smooth = t => { t = clamp(t, 0, 1); return t * t * (3 - 2 * t); };
const angleDiff = (a, b) => Math.atan2(Math.sin(a - b), Math.cos(a - b));

// Every screen shows about the same area of pond, measured in world units.
const POND_AREA = 690000;
let W = 0, H = 0, scale = 1;

let rocks = [], lamps = [], pads = [], blooms = [], flakes = [], trail = [];
let koi, start, goal, tub;
let phase = 'loading', phaseTime = 0, clock = 0, black = 1;
let resting = false, rest = 0; // with the cursor still, the pond settles: rest eases from 0 to 1

const REST_AFTER = 10, LOADING_TIME = 4;
const pointer = { x: 0, y: 0, px: 0, py: 0, vx: 0, vy: 0, presence: 0, inside: false, used: false, travel: 0, sound: 0, still: 0 };

/* Current: a small fluid simulation that carries the pads */

const CELL = 14;
let NX, NY, flowX, flowY, nextX, nextY, pressure, diverge, solid;

function createCurrent() {
  NX = Math.ceil(W / CELL) + 2;
  NY = Math.ceil(H / CELL) + 2;
  const n = NX * NY;
  [flowX, flowY, nextX, nextY, pressure, diverge] = Array.from({ length: 6 }, () => new Float32Array(n));
  solid = new Uint8Array(n);
  for (let j = 0; j < NY; j++) for (let i = 0; i < NX; i++) {
    const x = (i - 0.5) * CELL, y = (j - 0.5) * CELL;
    const edge = !i || !j || i === NX - 1 || j === NY - 1;
    if (edge || rocks.some(r => Math.hypot(r.x - x, r.y - y) < r.r)) solid[i + j * NX] = 1;
  }
}

function sample(field, x, y) {
  const gx = clamp(x / CELL + 0.5, 0, NX - 1.001), gy = clamp(y / CELL + 0.5, 0, NY - 1.001);
  const i = gx | 0, j = gy | 0, fx = gx - i, fy = gy - j, k = i + j * NX;
  return (field[k] * (1 - fx) + field[k + 1] * fx) * (1 - fy)
       + (field[k + NX] * (1 - fx) + field[k + NX + 1] * fx) * fy;
}

// Drag the water near a point towards a velocity.
function stir(x, y, vx, vy, radius, strength) {
  const reach = radius * 2;
  const i0 = Math.max(1, Math.floor((x - reach) / CELL)), i1 = Math.min(NX - 2, Math.ceil((x + reach) / CELL) + 1);
  const j0 = Math.max(1, Math.floor((y - reach) / CELL)), j1 = Math.min(NY - 2, Math.ceil((y + reach) / CELL) + 1);
  for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
    const k = i + j * NX;
    if (solid[k]) continue;
    const dx = (i - 0.5) * CELL - x, dy = (j - 0.5) * CELL - y;
    const w = Math.exp(-(dx * dx + dy * dy) / (radius * radius)) * strength;
    flowX[k] += (vx - flowX[k]) * w;
    flowY[k] += (vy - flowY[k]) * w;
  }
}

function stepCurrent(dt) {
  const fade = Math.exp(-0.5 * dt);
  for (let j = 1; j < NY - 1; j++) for (let i = 1; i < NX - 1; i++) {
    const k = i + j * NX;
    if (solid[k]) { nextX[k] = nextY[k] = 0; continue; }
    const x = (i - 0.5) * CELL - flowX[k] * dt, y = (j - 0.5) * CELL - flowY[k] * dt;
    nextX[k] = sample(flowX, x, y) * fade;
    nextY[k] = sample(flowY, x, y) * fade;
  }
  [flowX, nextX] = [nextX, flowX];
  [flowY, nextY] = [nextY, flowY];

  // Keep the water incompressible, which is what makes it curl into eddies.
  for (let j = 1; j < NY - 1; j++) for (let i = 1; i < NX - 1; i++) {
    const k = i + j * NX;
    diverge[k] = 0.5 * (flowX[k + 1] - flowX[k - 1] + flowY[k + NX] - flowY[k - NX]);
  }
  for (let n = 0; n < 16; n++) {
    for (let j = 1; j < NY - 1; j++) for (let i = 1; i < NX - 1; i++) {
      const k = i + j * NX;
      if (solid[k]) continue;
      const p = pressure[k];
      pressure[k] = ((solid[k + 1] ? p : pressure[k + 1]) + (solid[k - 1] ? p : pressure[k - 1])
        + (solid[k + NX] ? p : pressure[k + NX]) + (solid[k - NX] ? p : pressure[k - NX]) - diverge[k]) / 4;
    }
  }
  for (let j = 1; j < NY - 1; j++) for (let i = 1; i < NX - 1; i++) {
    const k = i + j * NX;
    if (solid[k]) continue;
    const p = pressure[k];
    flowX[k] -= 0.5 * ((solid[k + 1] ? p : pressure[k + 1]) - (solid[k - 1] ? p : pressure[k - 1]));
    flowY[k] -= 0.5 * ((solid[k + NX] ? p : pressure[k + NX]) - (solid[k - NX] ? p : pressure[k - NX]));
  }
}

/* ---------- Ripples: a wave equation on a height field, lit by the water shader ---------- */

const WAVE_CELL = 5;
let WX, WY, wave, wavePast, waveNext, waveRock, waveTime = 0;

function createWaves() {
  WX = Math.ceil(W / WAVE_CELL) + 1;
  WY = Math.ceil(H / WAVE_CELL) + 1;
  [wave, wavePast, waveNext] = Array.from({ length: 3 }, () => new Float32Array(WX * WY));
  waveRock = new Uint8Array(WX * WY);
  for (let j = 0; j < WY; j++) for (let i = 0; i < WX; i++) {
    const x = (i + 0.5) * WAVE_CELL, y = (j + 0.5) * WAVE_CELL;
    if (rocks.some(r => Math.hypot(r.x - x, r.y - y) < r.r * 0.9)) waveRock[i + j * WX] = 1;
  }
}

function splash(x, y, radius, height) {
  const r = radius / WAVE_CELL, cx = x / WAVE_CELL - 0.5, cy = y / WAVE_CELL - 0.5;
  for (let j = Math.max(1, Math.floor(cy - r * 2)); j <= Math.min(WY - 2, cy + r * 2); j++) {
    for (let i = Math.max(1, Math.floor(cx - r * 2)); i <= Math.min(WX - 2, cx + r * 2); i++) {
      wave[i + j * WX] += height * Math.exp(-((i - cx) ** 2 + (j - cy) ** 2) / (r * r));
    }
  }
}

function stepWaves(dt) {
  for (waveTime += dt; waveTime >= 1 / 60; waveTime -= 1 / 60) {
    for (let j = 1; j < WY - 1; j++) for (let k = j * WX + 1, end = k + WX - 2; k < end; k++) {
      if (waveRock[k]) continue;
      const lap = wave[k - 1] + wave[k + 1] + wave[k - WX] + wave[k + WX] - 4 * wave[k];
      waveNext[k] = (wave[k] + (wave[k] - wavePast[k]) * 0.986 + lap * 0.15) * 0.997;
    }
    [wavePast, wave, waveNext] = [wave, waveNext, wavePast];
  }
}

/* Pond layout */

// The repeating motif from the original pattern. Each column drops by half a tile.
// a = notch direction (degrees), w = notch half-width (radians), d = how much radius is left in the notch.
const MOTIF = 0.79, TILE = 376 * MOTIF;
const PAD_TYPES = [
  { x: 38, y: 57, r: 47, a: -112, w: 0.62, d: 0.12, nicks: [48], flowers: [] },
  { x: 160, y: 38, r: 45, tall: 1.13, a: 172, w: 0.42, d: 0.45, nicks: [], flowers: [[-20, -10, 19]] },
  { x: 246, y: 241, r: 49, a: 12, w: 0.4, d: 0.5, nicks: [-88], flowers: [[24, 21, 21]] },
  { x: 132, y: 146, r: 37, a: 8, w: 0.42, d: 0.6, nicks: [-38], flowers: [] },
  { x: 261, y: 122, r: 50, tall: 0.87, a: -100, w: 0.7, d: 0.35, nicks: [52], flowers: [[-17, -20, 16]] },
  { x: 380, y: 97, r: 44, tall: 1.18, a: 14, w: 0.62, d: 0.38, nicks: [212], flowers: [[23, -26, 23], [18, 20, 10, true]] },
  { x: 145, y: 280, r: 46, tall: 1.05, a: 78, w: 0.4, d: 0.5, nicks: [215], flowers: [[13, 9, 23]] },
  { x: 22, y: 165, r: 36, a: 186, w: 0.5, d: 0.4, nicks: [4], flowers: [] },
  { x: 253, y: 360, r: 42, a: 0, w: 0.24, d: 0.12, nicks: [228], flowers: [] },
];
const BLOOMS = [[77, 225], [85, 350], [317, 369]];

function eachTile(x0, y0, visit) {
  for (let c = -2; c * TILE < W + TILE; c++) for (let k = -3 - (c >> 1); (k + c / 2 - 1) * TILE < H; k++) {
    const x = x0 * MOTIF + c * TILE, y = y0 * MOTIF + c * TILE / 2 + k * TILE;
    if (x > -35 && x < W + 35 && y > -35 && y < H + 35) visit(x, y);
  }
}

const KOI_RADIUS = 10;

function reachable(list) {
  const s = 10, nx = Math.ceil(W / s), ny = Math.ceil(H / s), seen = new Uint8Array(nx * ny);
  const open = (i, j) => i > 1 && j > 1 && i < nx - 2 && j < ny - 2
    && !list.some(r => Math.hypot(r.x - i * s, r.y - j * s) < r.r + KOI_RADIUS + 14);
  const queue = [[Math.round(start.x / s), Math.round(start.y / s)]];
  while (queue.length) {
    const [i, j] = queue.pop();
    if (seen[i + j * nx] || !open(i, j)) continue;
    if (Math.hypot(i * s - goal.x, j * s - goal.y) < 20) return true;
    seen[i + j * nx] = 1;
    queue.push([i + 1, j], [i - 1, j], [i, j + 1], [i, j - 1]);
  }
  return false;
}

function lineBlocked(a, b, list, margin) {
  const dx = b.x - a.x, dy = b.y - a.y, len2 = dx * dx + dy * dy || 1;
  return list.some(r => {
    const t = clamp(((r.x - a.x) * dx + (r.y - a.y) * dy) / len2, 0, 1);
    return Math.hypot(a.x + dx * t - r.x, a.y + dy * t - r.y) < r.r + margin;
  });
}

const makeRock = (x, y, r) => ({ x, y, r, look: Math.floor(rand(0, ROCK_LOOKS)), a: rand(0, TAU), tint: rand(-1, 1) });

// A few boulder groups between koi and food. u runs along the pond's long side, v across it.
function layRocks() {
  const wide = W >= H, L = wide ? W : H, B = wide ? H : W;
  const at = (u, v) => wide ? { x: u, y: v } : { x: v, y: H - u };

  for (let attempt = 0; attempt < 3000; attempt++) {
    const sv = rand(0.3, 0.7) * B, gv = wide ? rand(165, B - 110) : rand(115, B - 95);
    start = at(L * 0.11, sv);
    goal = at(L * 0.86, gv);
    const groups = [];
    let side = Math.random() < 0.5 ? 1 : -1;
    for (const t of [0.24, 0.5, 0.76]) {
      const k = t + rand(-0.04, 0.04), off = side * rand(0.02, 0.2) * B;
      side = -side;
      const p = at(lerp(L * 0.11, L * 0.86, k), clamp(lerp(sv, gv, k) + off, 118, B - 118));
      const big = makeRock(p.x, p.y, rand(34, 50)), group = [big];
      let a = rand(0, TAU);
      for (let n = Math.random() < 0.45 ? 2 : 1; n > 0; n--, a += rand(1.6, 3)) {
        const r = rand(13, 25), d = big.r + r * 0.72;
        group.push(makeRock(p.x + Math.cos(a) * d, p.y + Math.sin(a) * d, r));
      }
      groups.push(group);
    }
    const lone = at(rand(0.1, 0.9) * L, rand(0.1, 0.9) * B);
    groups.push([makeRock(lone.x, lone.y, rand(13, 20))]);

    const list = groups.flat();
    const apart = groups.every((g, i) => groups.every((h, j) => j <= i
      || g.every(p => h.every(q => Math.hypot(p.x - q.x, p.y - q.y) > p.r + q.r + 62))));
    // Leave the koi room to turn between any stone and the shore.
    const offShore = list.every(r => Math.min(r.x, r.y, W - r.x, H - r.y) > r.r + 74);
    const nearEnds = list.some(r => Math.hypot(r.x - goal.x, r.y - goal.y) < r.r + 80 || Math.hypot(r.x - start.x, r.y - start.y) < r.r + 70);
    if (apart && offShore && !nearEnds && lineBlocked(start, goal, list, 4) && reachable(list)) return list;
  }
  return [makeRock((start.x + goal.x) / 2, (start.y + goal.y) / 2, 44)];
}

function layPads() {
  const list = [];
  PAD_TYPES.forEach((type, t) => eachTile(type.x, type.y, (x, y) => {
    list.push({ type: t, r: type.r * MOTIF, hx: x, hy: y, ha: rand(-0.15, 0.15) });
  }));
  BLOOMS.forEach(([bx, by]) => eachTile(bx, by, (x, y) => {
    list.push({ type: -1, r: 17, hx: x, hy: y, ha: rand(0, TAU) });
  }));

  // Ease the pattern apart so nothing rests on a rock, the food or the koi.
  const keepOut = [...rocks, { ...goal, r: 44 }, { ...start, r: 30 }];
  const relax = () => {
    for (const p of list) {
      for (const o of keepOut) {
        const dx = p.hx - o.x, dy = p.hy - o.y, d = Math.hypot(dx, dy) || 1, lap = p.r * 0.95 + o.r - d;
        if (lap > 0) { p.hx += dx / d * lap * 0.5; p.hy += dy / d * lap * 0.5; }
      }
      for (const q of list) {
        if (q === p) continue;
        const dx = p.hx - q.hx, dy = p.hy - q.hy, min = (p.r + q.r) * 0.95, d2 = dx * dx + dy * dy;
        if (d2 >= min * min) continue;
        const d = Math.sqrt(d2) || 1, lap = min - d;
        p.hx += dx / d * lap * 0.3; p.hy += dy / d * lap * 0.3;
      }
    }
  };
  for (let n = 0; n < 60; n++) relax();
  const crowding = p => {
    let most = 0;
    for (const o of keepOut) most = Math.max(most, p.r + o.r - Math.hypot(p.hx - o.x, p.hy - o.y));
    for (const q of list) if (q !== p) most = Math.max(most, p.r + q.r - Math.hypot(p.hx - q.hx, p.hy - q.hy));
    return most;
  };
  for (;;) { // where rocks took the space, lift out the most squashed pad
    let worst = null, most = 10;
    for (const p of list) { const c = crowding(p); if (c > most) { most = c; worst = p; } }
    if (!worst) break;
    list.splice(list.indexOf(worst), 1);
    for (let n = 0; n < 8; n++) relax();
  }
  return list.map(p => ({
    ...p, x: p.hx, y: p.hy, a: p.ha, vx: 0, vy: 0, spin: 0, slip: 0, press: 0,
    sway: rand(0, TAU), tint: rand(-1, 1), look: Math.random() < 0.5 ? 0 : 1,
  }));
}

function newPond() {
  rocks = layRocks();
  // One or two of the big boulders carry a lantern.
  lamps = rocks.filter(r => r.r > 33).sort(() => Math.random() - 0.5).slice(0, Math.random() < 0.35 ? 1 : 2)
    .map(r => ({ x: r.x - r.r * 0.05, y: r.y - r.r * 0.06, a: rand(0, TAU), beat: rand(0, 99) }));
  createCurrent();
  createWaves();
  const floating = layPads();
  pads = floating.filter(p => p.type >= 0);
  blooms = floating.filter(p => p.type < 0);
  trail = [];
  flakes = Array.from({ length: 22 }, (_, i) => {
    const a = i * 2.4, d = 8 * Math.sqrt(i + 0.4);
    return {
      hx: goal.x + Math.cos(a) * d + rand(-2, 2), hy: goal.y + Math.sin(a) * d + rand(-2, 2),
      x: 0, y: 0, vx: 0, vy: 0, r: rand(5, 8), a: rand(0, TAU), time: 1.6 + i * 0.08 + rand(0, 0.06),
      state: 'tub', fall: 0, look: i % FLAKE_LOOKS, tint: rand(-1, 1), flutter: rand(0, TAU),
    };
  });
  tub = { x: goal.x - 57, y: -140, a: 0 };
  koi = createKoi();
  pointer.used = false;
  phase = 'pour';
  phaseTime = 0;
}

/* Floating stuffs */

const PATH_WIDTH = 33, PATH_HOLD = 4.5, PATH_FADE = 3; 

function stepTrail(dt) {
  for (const t of trail) t.age += dt;
  while (trail.length && (trail[0].age > PATH_HOLD + PATH_FADE || trail.length > 220)) trail.shift();
  for (const t of trail) t.hold = 1 - smooth((t.age - PATH_HOLD) / PATH_FADE);
}

function stepFloaters(dt) {
  const all = [...pads, ...blooms];
  const pouring = phase === 'pour' && phaseTime > 0.8 && phaseTime < 4.6;
  for (const p of all) {
    // Average the current under the pad; uneven current makes it turn.
    let u = 0, v = 0, twist = 0;
    for (let n = 0; n < 6; n++) {
      const ox = Math.cos(n * TAU / 6) * p.r * 0.65, oy = Math.sin(n * TAU / 6) * p.r * 0.65;
      const fu = sample(flowX, p.x + ox, p.y + oy), fv = sample(flowY, p.x + ox, p.y + oy);
      u += fu / 6; v += fv / 6;
      twist += (ox * fv - oy * fu) / (p.r * p.r * 0.42 * 6);
    }

    // A swipe sweeps pads sideways onto its banks and holds the water open.
    let sx = 0, sy = 0, most = 0;
    for (const t of trail) {
      const dx = p.x - t.x, dy = p.y - t.y, reach = p.r + PATH_WIDTH;
      const d2 = dx * dx + dy * dy;
      if (d2 > reach * reach) continue;
      const lap = (reach - Math.sqrt(d2)) * t.hold;
      let side = dx * t.nx + dy * t.ny;
      if (Math.abs(side) < 3) side = p.tint; // dead centre: always pick the same bank
      const w = lap * lap * Math.sign(side);
      sx += t.nx * w; sy += t.ny * w;
      if (lap > most) most = lap;
    }
    p.press += ((most > 1 ? 1 : 0) - p.press) * Math.min(1, dt * (most > 1 ? 9 : 1));

    const hx = p.hx + Math.sin(clock * 0.5 + p.sway) * 2.5, hy = p.hy + Math.cos(clock * 0.41 + p.sway * 1.7) * 2.5;
    const pull = (0.5 + 0.6 * p.slip) * (1 - p.press * 0.9), carry = 2.6 * (1 - 0.45 * p.press);
    let ax = (u - p.vx) * 2.6 - (u * (2.6 - carry)) + (hx - p.x) * pull;
    let ay = (v - p.vy) * 2.6 - (v * (2.6 - carry)) + (hy - p.y) * pull;
    p.spin += ((twist - p.spin) * 1.8 + angleDiff(p.ha, p.a) * 0.3) * dt;
    const sl = Math.hypot(sx, sy);
    if (sl > 0) {
      const nx = sx / sl, ny = sy / sl, want = Math.min(most * 7, 300), along = p.vx * nx + p.vy * ny;
      if (want > along) { ax += nx * (want - along) * 9; ay += ny * (want - along) * 9; }
    }

    const push = (x, y, reach, force) => {
      const dx = p.x - x, dy = p.y - y, d = Math.hypot(dx, dy) || 1, k = 1 - d / (p.r + reach);
      if (k <= 0) return;
      const f = force * smooth(k * 1.6);
      ax += dx / d * f; ay += dy / d * f;
    };
    push(pointer.x, pointer.y, 42, 700 * pointer.presence);
    push(koi.x + Math.cos(koi.a) * 22, koi.y + Math.sin(koi.a) * 22, 16, 420); // pads part above the koi
    push(koi.spine[8].x, koi.spine[8].y, 13, 320);
    if (pouring) push(goal.x, goal.y, 58, 420);

    // Once the cursor has gone, a pad stranded far from home may slip past its
    // neighbours instead of bumping against them forever.
    const stray = smooth((Math.hypot(p.hx - p.x, p.hy - p.y) - 14) / 40);
    const quiet = 1 - pointer.presence * (1 - smooth((Math.hypot(p.x - pointer.x, p.y - pointer.y) - 130) / 90));
    p.slip += (stray * quiet * (1 - p.press) - p.slip) * dt * 0.8;

    for (const q of all) {
      if (q === p) continue;
      const dx = p.x - q.x, dy = p.y - q.y, d2 = dx * dx + dy * dy, min = (p.r + q.r) * 0.95;
      if (d2 >= min * min) continue;
      // Pads crowded onto the bank of a path may slide over one another.
      const soft = 1 - Math.max(0.94 * Math.max(p.slip, q.slip), 0.8 * Math.max(p.press, q.press));
      const d = Math.sqrt(d2) || 1, f = soft * (min - d) * 26 * (2 * q.r * q.r / (p.r * p.r + q.r * q.r));
      ax += dx / d * f; ay += dy / d * f;
    }
    for (const r of rocks) {
      const dx = p.x - r.x, dy = p.y - r.y, d = Math.hypot(dx, dy) || 1, lap = p.r * 0.93 + r.r - d;
      if (lap > 0) { const f = lap * 60 * (1 - 0.985 * p.slip); ax += dx / d * f; ay += dy / d * f; }
    }
    p.vx += ax * dt; p.vy += ay * dt;
    const speed = Math.hypot(p.vx, p.vy);
    if (speed > 420) { p.vx *= 420 / speed; p.vy *= 420 / speed; }
    p.x += p.vx * dt; p.y += p.vy * dt; p.a += p.spin * dt;
    if (speed > 35 && Math.random() < dt * 8) {
      splash(p.x + p.vx / speed * p.r, p.y + p.vy / speed * p.r, 9, Math.min(speed, 200) * 0.0011);
    }
  }
}

// The body is a chain of joints. It can only turn by swimming forwards along an
// arc, and no joint may bend past the curve of its tightest turn, so the fish can
// never fold into itself. Arc length: 73 of body, then 24 of tail fin.
const JOINTS = 21, BODY_JOINTS = 15, LINK = 4.9, TURN_RADIUS = 33, MAX_BEND = LINK / TURN_RADIUS * 1.08;

function createKoi() {
  const aim = Math.atan2(goal.y - start.y, goal.x - start.x);
  return {
    x: start.x, y: start.y, a: aim, speed: 20, turn: 0, stroke: 0, effort: 0.3, veer: 1, veerTime: 0, veerAge: 0, touch: 0, eating: false, roam: { x: 0, y: 0, time: 0, speed: 50 }, seed: rand(0, 50),
    spine: Array.from({ length: JOINTS }, (_, i) => ({ x: start.x - Math.cos(aim) * i * LINK, y: start.y - Math.sin(aim) * i * LINK, a: aim })),
  };
}

// Left to itself, the koi drifts from one open patch of water to the next.
function roam(dt) {
  const r = koi.roam;
  r.time -= dt;
  if (r.time > 0 && Math.hypot(r.x - koi.x, r.y - koi.y) > 60) return;
  for (let n = 0; n < 30; n++) {
    r.x = rand(70, W - 70); r.y = rand(70, H - 70);
    if (Math.hypot(r.x - koi.x, r.y - koi.y) > 180 && !rocks.some(o => Math.hypot(o.x - r.x, o.y - r.y) < o.r + 55)) break;
  }
  r.time = 14;
  r.speed = rand(38, 66);
}

function stepKoi(dt) {
  const landed = resting ? [] : flakes.filter(p => p.state === 'floating');
  let food = null, best = Infinity;
  for (const p of landed) {
    const d = Math.hypot(p.x - koi.x, p.y - koi.y);
    if (d > 125 || lineBlocked(koi, p, rocks, KOI_RADIUS - 2)) continue;
    const cost = d + Math.abs(angleDiff(Math.atan2(p.y - koi.y, p.x - koi.x), koi.a)) * TURN_RADIUS;
    if (cost < best) { best = cost; food = p; }
  }
  koi.eating = !!food;
  if (resting) roam(dt);
  const target = food || (resting ? koi.roam : pointer.used ? pointer : null);

  let want = koi.a, speed = 0;
  if (target) {
    const dx = target.x - koi.x, dy = target.y - koi.y, d = Math.hypot(dx, dy);
    const aim = Math.atan2(dy, dx), off = angleDiff(aim, koi.a), side = Math.sign(off) || 1;
    // A point inside the turning circle can't be reached by turning: swim on, then come about.
    const cx = koi.x - Math.sin(koi.a) * side * TURN_RADIUS, cy = koi.y + Math.cos(koi.a) * side * TURN_RADIUS;
    const tooTight = koi.touch <= 0 && Math.hypot(target.x - cx, target.y - cy) < TURN_RADIUS * 0.94;
    if (food) {
      want = tooTight ? koi.a : aim;
      speed = clamp(d * 1.8, 42, 90);
    } else if (resting) {
      want = tooTight ? koi.a : aim;
      speed = koi.roam.speed;
    } else if (d > 46) {
      want = tooTight ? koi.a : aim;
      speed = clamp((d - 30) * 1.6, 45, 175) * lerp(0.6, 1, 0.5 + 0.5 * Math.cos(off));
    } else speed = 5; // hang in the water under the cursor
  } else {
    speed = 24;
    if (Math.hypot(start.x - koi.x, start.y - koi.y) > 45) want = Math.atan2(start.y - koi.y, start.x - koi.x);
    else want = koi.a + Math.sin(clock * 0.6) * 0.5;
  }

  // Look a little way ahead and bear off from stone and shore.
  const ahead = 24 + koi.speed * 0.3, hx = Math.cos(koi.a), hy = Math.sin(koi.a);
  koi.touch -= dt;
  koi.veerTime -= dt;
  koi.veerAge = koi.veerTime > 0 ? koi.veerAge + dt : 0;
  if (koi.veerAge > 3.5) { koi.veer = -koi.veer; koi.veerAge = 0; } // this way isn't working: try the other
  for (const r of rocks) {
    const dx = r.x - koi.x, dy = r.y - koi.y, along = dx * hx + dy * hy, across = -dx * hy + dy * hx;
    const room = r.r + KOI_RADIUS + 6;
    if (along < 0 || along > ahead + r.r || Math.abs(across) > room) continue;
    // Pick a way round and stick with it, or a nook between two stones would trap it.
    if (koi.veerTime <= 0) koi.veer = -Math.sign(across || 1);
    koi.veerTime = 1.2;
    want = koi.a + koi.veer * 1.1 * smooth(1.4 - (along - r.r) / ahead);
  }
  const fx = koi.x + hx * ahead, fy = koi.y + hy * ahead;
  if (fx < 16 || fy < 16 || fx > W - 16 || fy > H - 16) {
    if (!target || Math.hypot(target.x - koi.x, target.y - koi.y) > ahead) want = Math.atan2(H / 2 - koi.y, W / 2 - koi.x);
  }

  koi.speed += (speed - koi.speed) * Math.min(1, dt * (speed > koi.speed ? 2 : 1.5));
  const limit = koi.speed / TURN_RADIUS;
  koi.turn += (clamp(angleDiff(want, koi.a) * 3.2, -limit, limit) - koi.turn) * Math.min(1, dt * 8);
  koi.turn = clamp(koi.turn, -limit, limit);
  koi.a += koi.turn * dt;
  koi.x += (Math.cos(koi.a) * koi.speed + sample(flowX, koi.x, koi.y) * 0.06) * dt;
  koi.y += (Math.sin(koi.a) * koi.speed + sample(flowY, koi.x, koi.y) * 0.06) * dt;
  // Fish beat their tails in proportion to speed (a Strouhal number of about 0.3).
  koi.stroke += TAU * (0.45 + koi.speed * 0.016) * dt;
  koi.effort += (clamp(0.28 + koi.speed / 130 + Math.abs(koi.turn) * 0.15, 0, 1.15) - koi.effort) * Math.min(1, dt * 3);

  for (const r of rocks) {
    const dx = koi.x - r.x, dy = koi.y - r.y, d = Math.hypot(dx, dy) || 1, lap = r.r + KOI_RADIUS - d;
    if (lap <= 0) continue;
    koi.x += dx / d * lap; koi.y += dy / d * lap;
    koi.touch = 0.8; // nose against stone: turn now rather than swimming on
    // Slide along the stone in whichever direction the koi already leans.
    const tangent = Math.atan2(dy, dx) + (Math.cos(koi.a) * -dy + Math.sin(koi.a) * dx > 0 ? Math.PI / 2 : -Math.PI / 2);
    koi.a += clamp(angleDiff(tangent, koi.a) * 4, -1.8, 1.8) * dt;
  }
  koi.x = clamp(koi.x, 14, W - 14);
  koi.y = clamp(koi.y, 14, H - 14);

  // Each joint is towed by the one ahead, within its bending limit, and slowly straightens.
  const s = koi.spine, relax = Math.exp(-0.7 * dt);
  s[0].x = koi.x; s[0].y = koi.y; s[0].a = koi.a;
  for (let i = 1; i < s.length; i++) {
    const lead = s[i - 1], j = s[i];
    for (const r of rocks) {
      const dx = j.x - r.x, dy = j.y - r.y, d = Math.hypot(dx, dy) || 1, lap = r.r + 5 - d;
      if (lap > 0) { j.x += dx / d * lap; j.y += dy / d * lap; }
    }
    const bend = angleDiff(Math.atan2(lead.y - j.y, lead.x - j.x), lead.a) * relax;
    j.a = lead.a + clamp(bend, -MAX_BEND, MAX_BEND);
    j.x = lead.x - Math.cos(j.a) * LINK;
    j.y = lead.y - Math.sin(j.a) * LINK;
  }
  stir(s[8].x, s[8].y, Math.cos(koi.a) * koi.speed * 0.5, Math.sin(koi.a) * koi.speed * 0.5, 16, dt * 2);
  if (Math.random() < dt * koi.speed * 0.06) splash(s[16].x, s[16].y, 9, 0.09);

  const mx = koi.x + Math.cos(koi.a) * 4, my = koi.y + Math.sin(koi.a) * 4;
  for (const p of landed) {
    const d = Math.hypot(p.x - mx, p.y - my);
    if (d < 30) { // a gulp draws nearby flakes in
      const pull = Math.min(d, 48 * dt);
      p.x += (mx - p.x) / (d || 1) * pull; p.y += (my - p.y) / (d || 1) * pull;
    }
    if (d > 10) continue;
    p.state = 'eaten';
    splash(p.x, p.y, 9, -0.5);
    plink(rand(300, 430), 0.13);
  }
}

const MOUTH = 40, TILT = 2.2;

function stepPour() {
  const t = phaseTime;
  const inn = smooth(t / 1), out = smooth((t - 4.1) / 1);
  tub.y = lerp(-140, goal.y - 70, inn - out);
  let shake = 0; // a few loose taps of the wrist
  if (!calmMotion.matches) for (const tap of [1.75, 2.3, 2.75, 3.2]) if (t > tap) shake += Math.exp((tap - t) * 8) * Math.sin((t - tap) * 19) * 0.11;
  tub.a = TILT * (smooth((t - 0.6) / 1.05) - smooth((t - 3.6) / 0.6)) + shake;
}

function stepFlakes(dt) {
  const mx = tub.x + Math.sin(tub.a) * MOUTH, my = tub.y - Math.cos(tub.a) * MOUTH;
  for (const p of flakes) {
    if (p.state === 'tub' && phase === 'pour' && phaseTime > p.time) {
      p.state = 'falling'; p.fall = 0;
      p.sx = mx + rand(-7, 7); p.sy = my + rand(-5, 5);
    }
    if (p.state === 'falling') {
      p.fall += dt / 0.95;
      const k = Math.min(1, p.fall), sway = Math.sin(k * 9 + p.flutter) * (1 - k) * k * 34;
      p.x = lerp(p.sx, p.hx, smooth(k)) + sway;
      p.y = lerp(p.sy, p.hy, k ** 1.4);
      p.a += Math.cos(k * 9 + p.flutter) * dt * 5;
      if (k === 1) {
        p.state = 'floating';
        splash(p.x, p.y, 8, -0.25);
        plink(rand(620, 1000), 0.04);
      }
    } else if (p.state === 'floating') {
      const u = sample(flowX, p.x, p.y) * 0.3, v = sample(flowY, p.x, p.y) * 0.3;
      p.vx += ((u - p.vx) * 2.5 + (p.hx - p.x) * 1.6) * dt;
      p.vy += ((v - p.vy) * 2.5 + (p.hy - p.y) * 1.6) * dt;
      p.x += p.vx * dt; p.y += p.vy * dt;
      p.a += Math.sin(clock * 0.6 + p.flutter) * 0.12 * dt;
    }
  }
}


function stepPointer(dt) {
  pointer.presence += ((pointer.inside && !resting ? 1 : 0) - pointer.presence) * Math.min(1, dt * 3.5);
  const dx = pointer.x - pointer.px, dy = pointer.y - pointer.py, moved = Math.hypot(dx, dy);
  pointer.still = moved > 0.2 ? 0 : pointer.still + dt;
  const ease = Math.min(1, dt * 16);
  pointer.vx += (dx / dt - pointer.vx) * ease;
  pointer.vy += (dy / dt - pointer.vy) * ease;
  const speed = Math.hypot(pointer.vx, pointer.vy);
  if (moved > 0.2 && pointer.inside) {
    const cap = Math.min(1, 460 / speed) * 0.7;
    const stops = clamp(Math.ceil(moved / 12), 1, 40);
    pointer.travel += moved;
    for (let i = 1; i <= stops; i++) {
      const x = lerp(pointer.px, pointer.x, i / stops), y = lerp(pointer.py, pointer.y, i / stops);
      if (i % 2) stir(x, y, pointer.vx * cap, pointer.vy * cap, 34, Math.min(0.6, dt * 16));
      splash(x, y, 11, -Math.min(moved / stops, 12) * 0.011);
      if (pointer.travel >= 12 || stops > 1) trail.push({ x, y, nx: -dy / moved, ny: dx / moved, age: 0, hold: 1 });
    }
    if (pointer.travel >= 12) { pointer.sound += pointer.travel; pointer.travel = 0; }
    if (pointer.sound > 110) {
      pointer.sound = 0;
      if (Math.random() < 0.35) plink(rand(420, 1000), 0.035);
    }
  }
  pointer.px = pointer.x; pointer.py = pointer.y;
  setSwish(pointer.inside ? Math.min(1, speed / 900) : 0);
}

function stepRest(dt) {
  if (koi.eating) pointer.still = 0;
  const was = resting;
  resting = phase === 'swim' && pointer.still > REST_AFTER;
  if (resting !== was) {
    koi.roam.time = 0;
    canvas.classList.toggle('resting', resting);
    clockFace.classList.toggle('show', resting);
  }
  rest = clamp(rest + (resting ? dt / 4 : -dt / 1.2), 0, 1);
  if (resting) showTime();
}

// The browser's own local time, on a 24-hour clock.
let shownTime = '';
function showTime() {
  const now = new Date(), time = String(now.getHours()).padStart(2, '0') + String(now.getMinutes()).padStart(2, '0');
  if (time === shownTime) return;
  clockFace.querySelectorAll('span').forEach((digit, i) => {
    if (digit.textContent === time[i]) return;
    digit.textContent = time[i];
    digit.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 900, easing: 'ease' });
  });
  clockFace.dateTime = `${time.slice(0, 2)}:${time.slice(2)}`;
  shownTime = time;
}

// First load only: prepare the pond a few milliseconds at a time behind the title.
let ready = false, tinReady = false, fontReady = false, rocking = 0;
const materialWork = loadMaterials();

function prepare() {
  const until = performance.now() + (tinReady ? 8 : 400);
  const waitingForTin = !tinReady;
  while (!ready && performance.now() < until) {
    ready = !!materialWork.next().done;
    if (waitingForTin && tinReady) break;
  }
}

function stepLoading(dt) {
  if (!ready) {
    prepare();
    if (!tinReady || !fontReady) phaseTime = 0;                  // nothing to show yet
    else phaseTime = Math.min(phaseTime, LOADING_TIME + 0.15);   // a slow device keeps the title up until it's done
  }
  rocking += dt;
  const shown = smooth(phaseTime / 0.35) * (1 - smooth((phaseTime - LOADING_TIME - 0.2) / 0.35));
  title.style.opacity = shown;
  black = 1 - shown;
  pointer.px = pointer.x; pointer.py = pointer.y;
  if (phaseTime > LOADING_TIME + 0.6) { title.style.opacity = 0; black = 1; newPond(); }
}

function step(dt) {
  clock += dt;
  phaseTime += dt;
  if (phase === 'loading') { stepLoading(dt); return; }
  stepPointer(dt);
  stepRest(dt);
  stepTrail(dt);
  stepCurrent(dt);
  if (phase === 'pour') stepPour();
  stepFloaters(dt);
  stepFlakes(dt);
  stepKoi(dt);
  if (Math.random() < dt * 1.1) splash(rand(0, W), rand(0, H), rand(7, 10), -0.45);
  stepWaves(dt);

  if (phase === 'pour') {
    black = 1 - smooth(phaseTime / 1.1);
    if (phaseTime > 5.2) setPhase('swim');
  }
  if (phase !== 'fade' && flakes.every(p => p.state === 'eaten')) {
    if (phase !== 'fed') {
      setPhase('fed');
      splash(koi.x, koi.y, 16, 1.1);
      [392, 494, 587].forEach((f, i) => plink(f, 0.09, i * 0.17));
    } else if (phaseTime > 2.4) setPhase('fade');
  }
  if (phase === 'fade') {
    black = smooth(phaseTime / 1.8);
    if (phaseTime > 1.9) setPhase('loading');
  }
  hint.classList.toggle('show', phase === 'swim' && !pointer.used && !resting);
}

function setPhase(name) { phase = name; phaseTime = 0; }


const TEX = 256, ROCK_LOOKS = 6, FLAKE_LOOKS = 4;
const LAYER = { pad: 0, flower: 9, bud: 11, rock: 12, flake: 12 + ROCK_LOOKS, tub: 12 + ROCK_LOOKS + FLAKE_LOOKS, lamp: 13 + ROCK_LOOKS + FLAKE_LOOKS };
const LAYERS = LAYER.lamp + 1;

// Whole numbers in, a repeatable value from 0 to 1 out.
function hash(i, j) {
  let h = Math.imul(i, 374761393) + Math.imul(j, 668265263) | 0;
  h = Math.imul(h ^ h >>> 13, 1274126177);
  return ((h ^ h >>> 16) >>> 0) / 4294967296;
}
function noise(x, y) {
  const i = Math.floor(x), j = Math.floor(y), fx = x - i, fy = y - j;
  const u = fx * fx * (3 - 2 * fx), v = fy * fy * (3 - 2 * fy);
  const a = hash(i, j), b = hash(i, j + 1), top = a + (hash(i + 1, j) - a) * u;
  return top + (b + (hash(i + 1, j + 1) - b) * u - top) * v;
}
const fbm = (x, y) => noise(x, y) * 0.55 + noise(x * 2.1 + 7, y * 2.1) * 0.28 + noise(x * 4.3, y * 4.3 + 3) * 0.17;
const mix3 = (a, b, t) => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];


function* bake(paint, relief = 0) {
  const color = new Uint8ClampedArray(TEX * TEX * 4), surface = new Uint8ClampedArray(TEX * TEX * 4);
  const cells = new Array(TEX * TEX);
  for (let j = 0; j < TEX; j++) {
    for (let i = 0; i < TEX; i++) cells[i + j * TEX] = paint((i + 0.5) / TEX * 2 - 1, (j + 0.5) / TEX * 2 - 1);
    yield;
  }
  for (let j = 0; j < TEX; j++) for (let i = 0; i < TEX; i++) {
    const k = i + j * TEX, p = cells[k], o = k * 4;
    let [nx, ny] = p.n || [0, 0];
    if (relief) {
      const slope = relief * TEX / 4;
      nx -= (cells[i < TEX - 1 ? k + 1 : k].h - cells[i ? k - 1 : k].h) * slope;
      ny -= (cells[j < TEX - 1 ? k + TEX : k].h - cells[j ? k - TEX : k].h) * slope;
    }
    const len = Math.sqrt(nx * nx + ny * ny + 1);
    color[o] = p.c[0]; color[o + 1] = p.c[1]; color[o + 2] = p.c[2]; color[o + 3] = p.a * 255;
    surface[o] = (nx / len * 0.5 + 0.5) * 255; surface[o + 1] = (ny / len * 0.5 + 0.5) * 255;
    surface[o + 2] = clamp(p.rough, 0.05, 1) * 255; surface[o + 3] = (p.ao ?? 1) * 255;
  }
  return { color: new Uint8Array(color.buffer), surface: new Uint8Array(surface.buffer) };
}

const PAD_MARGIN = 1.22;

function bakePad(type, index) {
  const tall = Math.sqrt(type.tall || 1), notch = type.a * TAU / 360, N = 1440;
  const outline = nicks => Float32Array.from({ length: N }, (_, i) => {
    const a = i / N * TAU, off = Math.abs(angleDiff(a, notch));
    let r = 1 + 0.045 * Math.cos(2 * a + type.x) + 0.012 * Math.sin(9 * a + type.y);
    if (off < type.w) r *= type.d + (1 - type.d) * Math.pow(Math.sin(off / type.w * Math.PI / 2), 0.75);
    for (const nick of nicks) {
      const n = Math.abs(angleDiff(a, nick * TAU / 360));
      if (n < 0.085) r *= 0.82 + 0.18 * n / 0.085;
    }
    return r;
  });
  const edge = outline(type.nicks), whole = outline([]);
  const bx = Math.cos(notch) * type.d * 0.85, by = Math.sin(notch) * type.d * 0.85;
  const veins = Array.from({ length: 13 }, (_, i) => {
    const a = notch + type.w + 0.16 + (TAU - 2 * type.w - 0.32) * i / 12;
    const r = edge[Math.floor(((a % TAU) + TAU) % TAU / TAU * N) % N] * (i % 2 ? 0.95 : 0.88);
    return [Math.cos(a) * r - bx, Math.sin(a) * r - by];
  });
  const dew = Array.from({ length: 6 }, (_, i) => {
    const a = notch + Math.PI + (hash(index, i) - 0.5) * 4, r = 0.25 + hash(i, index + 9) * 0.5;
    return [Math.cos(a) * r, Math.sin(a) * r, 0.022 + hash(index + 3, i) * 0.032];
  });
  return bake((px, py) => {
    const x = px * PAD_MARGIN * tall, y = py * PAD_MARGIN / tall, rho = Math.hypot(x, y);
    if (rho > 1.16) return { c: [128, 70, 34], a: 0, h: 0, rough: 0.5, ao: 1 }; // open water
    const at = ((Math.atan2(y, x) + TAU) % TAU) / TAU * N, i = Math.floor(at) % N, f = at - Math.floor(at);
    const depth = line => { // distance in from the rim
      const slope = (line[(i + 3) % N] - line[(i + N - 3) % N]) / (6 * TAU / N);
      return (lerp(line[i], line[(i + 1) % N], f) - rho) / Math.hypot(1, slope / Math.max(rho, 0.15));
    };
    const inside = rho > 0.72 ? Math.min(depth(whole), depth(edge)) : depth(whole);
    let vein = 1;
    for (let n = 0; n < veins.length; n++) {
      const vx = veins[n][0], vy = veins[n][1], t = clamp(((x - bx) * vx + (y - by) * vy) / (vx * vx + vy * vy), 0, 1);
      const ex = x - bx - vx * t, ey = y - by - vy * t, d = Math.sqrt(ex * ex + ey * ey) + t * 0.004;
      if (d < vein) vein = d;
    }
    const line = Math.exp(-((vein / 0.013) ** 2)), grain = fbm(x * 7 + index * 9, y * 7), fine = noise(x * 38, y * 38);
    // Puffed leaf between sunken veins, with a softly curled rim.
    const h = 0.05 * (1 - Math.exp(-vein / 0.07)) + 0.055 * Math.exp(-Math.max(inside, 0) / 0.055) - 0.05 * rho * rho + 0.02 * grain + 0.0016 * fine;
    let c = mix3([104, 156, 16], [26, 98, 22], smooth(rho * 1.1));
    c = mix3(c, [150, 178, 30], Math.max(0, grain - 0.5) * 0.9);
    c = mix3(c, [22, 74, 14], line * 0.72);
    c = mix3([128, 70, 34], c, smooth(inside / 0.035));
    const out = { c, a: smooth(inside / 0.018 + 0.5), h, rough: 0.36 + 0.2 * grain + 0.1 * line, ao: 0.72 + 0.28 * smooth(vein / 0.05) };
    for (const [dx, dy, dr] of dew) {
      const ex = (x - dx) / dr, ey = (y - dy) / dr, e = Math.hypot(ex, ey);
      if (e < 1) {
        const k = smooth((1 - e) * 5);
        out.n = [ex * 1.5 * k, ey * 1.5 * k];
        out.rough = lerp(out.rough, 0.06, k);
        out.c = mix3(out.c, mix3(out.c, [205, 235, 150], 0.45), k * smooth(0.5 + (ex + ey) * 0.5)); // light gathers on the far side
      } else if (e < 1.5 && ex + ey > 0) out.ao *= 0.75 + 0.25 * (e - 1) * 2;
    }
    return out;
  }, 0.62);
}

const FLOWER_MARGIN = 1.1;

function bakeFlower(look) {
  const whorls = look
    ? [[10, 1, 0.2, 0.2, 0.25], [9, 0.8, 0.18, 0.65, 0.55], [7, 0.58, 0.155, 0.1, 0.9], [5, 0.36, 0.11, 0.5, 1.2]]
    : [[8, 1, 0.23, 0, 0.25], [8, 0.8, 0.2, 0.5, 0.6], [6, 0.54, 0.16, 0.25, 1]];
  return bake((px, py) => {
    const x = px * FLOWER_MARGIN, y = py * FLOWER_MARGIN, rho = Math.hypot(x, y), angle = Math.atan2(y, x);
    const out = { c: [244, 120, 140], a: 0, n: [0, 0], rough: 0.5, ao: 1 };
    if (rho > 1.06) return out;
    whorls.forEach(([count, length, width, turn, lift], w) => {
      const near = Math.round(angle / TAU * count - turn);
      for (const i of [near - 1, near + 1, near]) {
        const id = ((i % count) + count) % count, a = (i + turn) / count * TAU, ca = Math.cos(a), sa = Math.sin(a);
        const len = length * (0.93 + 0.08 * hash(id, w + look * 5));
        const along = x * ca + y * sa, across = -x * sa + y * ca, q = along / len;
        if (q <= 0 || q > 1.06 || Math.abs(across) > width + 0.06) continue;
        const wide = width * Math.pow(Math.max(0, Math.sin(Math.PI * Math.pow(Math.min(q, 1), 0.72))), 0.72);
        const cover = smooth((wide - Math.abs(across)) / 0.02 + 0.3) * (q < 1 ? 1 : 0);
        const shade = smooth((wide + 0.055 - Math.abs(across)) / 0.07) * (q < 1.06 ? 1 : 0);
        out.ao *= 1 - 0.4 * shade * (1 - cover);
        if (cover <= 0) continue;
        const k = clamp(across / (wide || 1), -1, 1), rib = Math.cos(k * 16) * 0.5 + 0.5;
        const nAlong = -lift * (0.25 + 0.75 * q) + smooth((q - 0.8) / 0.2) * 0.7, nAcross = -k * 0.75 + Math.sin(k * 16) * 0.05;
        let c = mix3([255, 196, 184], [228, 38, 88], Math.pow(q, 1.25) * (w === 0 ? 1 : 0.85));
        c = mix3(c, [255, 236, 228], Math.abs(k) ** 5 * 0.4 + rib * 0.06);
        out.c = mix3(out.c, c, cover);
        out.n = [lerp(out.n[0], nAlong * ca - nAcross * sa, cover), lerp(out.n[1], nAlong * sa + nAcross * ca, cover)];
        out.ao = lerp(out.ao, 0.62 + 0.38 * smooth(q * 1.5), cover);
        out.a = Math.max(out.a, cover);
      }
    });
    const core = smooth((0.19 - rho) / 0.03), hair = Math.sin(angle * 17 + rho * 30) * 0.5 + 0.5;
    if (core > 0) {
      const c = mix3([255, 196, 40], [226, 104, 10], hair * 0.6 + smooth(rho / 0.19) * 0.3);
      out.c = mix3(out.c, c, core);
      out.n = [lerp(out.n[0], x / 0.19 + (hair - 0.5) * 0.5, core), lerp(out.n[1], y / 0.19 + (hair - 0.5) * 0.4, core)];
      out.ao = lerp(out.ao, 0.7 + 0.3 * hair, core); out.rough = 0.6; out.a = Math.max(out.a, core);
    } else if (rho < 0.3) out.ao *= 0.6 + 0.4 * smooth((rho - 0.19) / 0.11);
    return out;
  });
}

const bakeBud = () => bake((x, y) => {
  const r = Math.hypot(x, y) / 0.9, a = Math.atan2(y, x) + r * 1.1;
  const seam = Math.abs(Math.sin(a * 1.5)) * r, line = Math.exp(-((seam / 0.09) ** 2));
  return {
    c: mix3(mix3([255, 160, 160], [222, 44, 92], r * 0.8), [255, 232, 222], line * 0.7),
    a: smooth((1 - r) / 0.03), n: [x * 1.6 * r + line * 0.2, y * 1.6 * r - line * 0.2], rough: 0.42, ao: 1 - 0.35 * line * r,
  };
});

const ROCK_MARGIN = 1.25;

function bakeRock(look) {
  const o = look * 17.3;
  const cuts = Array.from({ length: 9 }, (_, i) => {
    const a = (i + hash(look, i)) / 9 * TAU, tilt = 0.5 + hash(i, look) * 0.9;
    return [Math.cos(a) * tilt, Math.sin(a) * tilt, 0.86 + hash(look + 5, i) * 0.4 + tilt * 0.28];
  });
  return bake((px, py) => {
    const x = px * ROCK_MARGIN, y = py * ROCK_MARGIN, a = Math.atan2(y, x), rho = Math.hypot(x, y);
    const r = 1 + 0.07 * Math.sin(2 * a + o) + 0.045 * Math.sin(3 * a + o * 2) + 0.02 * Math.sin(7 * a + o), t = rho / r;
    if (t > 1.08) return { c: [34, 38, 36], a: 0, h: 0, rough: 0.2, ao: 0.5 };
    const rough = fbm(x * 3 + o, y * 3), grit = noise(x * 22 + o, y * 22), speck = noise(x * 55, y * 55 + o);
    let h = Math.sqrt(Math.max(0, 1 - Math.min(t, 1) ** 2.4));
    for (const [cx, cy, d] of cuts) h = Math.min(h, d - cx * x - cy * y); // chipped flat faces
    h = Math.max(h, 0) + rough * 0.26 + grit * 0.025 + speck * 0.008;
    let c = mix3([92, 90, 88], [150, 142, 130], rough * 1.1 + (speck - 0.5) * 0.35);
    c = mix3(c, [122, 88, 62], smooth((noise(x * 1.7 + o * 2, y * 1.7) - 0.55) * 3) * 0.45);
    const moss = smooth((fbm(x * 2.2 - o, y * 2.2 + 4) - 0.52) * 7) * smooth((0.95 - t) * 5);
    c = mix3(c, mix3([62, 104, 18], [128, 158, 34], speck), moss * 0.85);
    const wet = smooth((t - 0.74) / 0.14);
    return { c: mix3(c, [34, 38, 36], wet * 0.7), a: smooth((1 - t) / 0.025 + 0.4), h: h + moss * (0.03 + 0.03 * speck), rough: lerp(0.68 + 0.2 * moss, 0.2, wet), ao: 1 - 0.5 * smooth((t - 0.55) / 0.45) };
  }, 0.75);
}

const FLAKE_COLORS = [[190, 92, 48], [204, 164, 96], [128, 126, 78], [158, 62, 50]];

const bakeFlake = look => {
  const o = look * 7.7, sides = 6 + look % 2;
  const snaps = Array.from({ length: sides }, (_, i) => {
    const a = (i + hash(look, i) * 0.75) / sides * TAU;
    return [Math.cos(a), Math.sin(a), 0.44 + hash(i + 3, look) * 0.42];
  });
  const fa = hash(look, 40) * TAU, fx = Math.cos(fa), fy = Math.sin(fa);
  return bake((x, y) => {
    const chip = (noise(x * 9 + o, y * 9) - 0.5) * 0.09 + (noise(x * 24, y * 24 + o) - 0.5) * 0.045;
    let inside = 1;
    for (const [cx, cy, d] of snaps) inside = Math.min(inside, d - cx * x - cy * y);
    inside += chip;
    if (inside < -0.1) return { c: FLAKE_COLORS[look], a: 0, h: 0, rough: 0.4, ao: 1 };
    const grain = fbm(x * 4 + o, y * 4), fibre = noise((x * fx + y * fy) * 34 + o, (y * fx - x * fy) * 7), fold = x * fx + y * fy - 0.08;
    let c = mix3(FLAKE_COLORS[look].map(v => v * 0.72), FLAKE_COLORS[look], grain * 1.4 + (fibre - 0.5) * 0.3);
    c = mix3(c, [236, 206, 160], smooth(1 - inside / 0.07) * 0.35); // thin edges let light through
    return { c, a: smooth(inside / 0.03 + 0.4) * 0.96, h: Math.hypot(fold, 0.09) * 0.42 + 0.2 * (x * fy - y * fx) ** 2 + 0.05 * grain + 0.012 * fibre, rough: 0.42, ao: 1 };
  }, 0.8);
};

function bakeSolid(half, pitch, distance, material) {
  const cp = Math.cos(pitch), sp = Math.sin(pitch), pixel = half * 2 / TEX;
  return bake((px, py) => {
    const sx = px * half, sy = -py * half;
    const at = t => [sx, sy * cp + sp * (90 - t), -sy * sp + cp * (90 - t)];
    let t = 20, near = 1e9, nearT = t;
    for (let n = 0; n < 70 && t < 160; n++) {
      const p = at(t), d = distance(p[0], p[1], p[2]);
      if (d < near) { near = d; nearT = t; }
      if (d < 0.03) break;
      t += d * 0.85;
    }
    const cover = 1 - near / (pixel * 1.6);
    if (cover <= 0) return { c: [40, 36, 34], a: 0, rough: 0.5, ao: 0 };
    const [x, y, z] = at(nearT), e = 0.12;
    let nx = distance(x + e, y, z) - distance(x - e, y, z), ny = distance(x, y + e, z) - distance(x, y - e, z), nz = distance(x, y, z + e) - distance(x, y, z - e);
    const len = Math.hypot(nx, ny, nz) || 1;
    nx /= len; ny /= len; nz /= len;
    let shut = 0; // how closely other surfaces crowd this point
    for (const r of [1.2, 2.8, 5.5]) shut += Math.max(0, r - distance(x + nx * r, y + ny * r, z + nz * r)) / r;
    const m = material(x, y, z, nx, ny, nz, clamp(1 - shut * 0.36, 0, 1));
    const bx = m.bump ? m.bump[0] : 0, by = m.bump ? m.bump[1] : 0;
    const facing = Math.max(0.1, ny * sp + nz * cp);
    return { ...m, a: clamp(cover, 0, 1), n: [clamp((nx + bx) / facing, -5, 5), clamp((-(ny * cp - nz * sp) + by) / facing, -5, 5)] };
  });
}

function box(x, y, z, bx, by, bz, round = 0) {
  const qx = Math.abs(x) - bx + round, qy = Math.abs(y) - by + round, qz = Math.abs(z) - bz + round;
  const ox = qx > 0 ? qx : 0, oy = qy > 0 ? qy : 0, oz = qz > 0 ? qz : 0;
  const inner = qx > qy ? (qx > qz ? qx : qz) : (qy > qz ? qy : qz);
  return Math.sqrt(ox * ox + oy * oy + oz * oz) + (inner < 0 ? inner : 0) - round;
}

const TUB_HALF = 50, TIN = 26;

const bakeTub = () => bakeSolid(TUB_HALF, 0.4, (x, y, z) => {
  const rad = Math.hypot(x, z);
  const wall = Math.max(Math.abs(rad - TIN + 0.8) - 0.8, Math.abs(y) - 37);
  const bottom = Math.max(rad - TIN, Math.abs(y + 35) - 2);
  const rim = Math.min(Math.hypot(rad - TIN, y - 37.2), Math.hypot(rad - TIN, y + 37.2)) - 1.5;
  const bead = Math.min(Math.hypot(rad - TIN + 0.5, y - 31.5), Math.hypot(rad - TIN + 0.5, y + 31.5)) - 1.1;
  const heap = rad < TIN + 2 && y > 8 ? Math.max(rad - TIN + 1.6, y - 26 - 2.6 * noise(x * 0.32 + 5, z * 0.32) - 1.6 * noise(x * 0.9, z * 0.9)) * 0.7 : 9;
  return Math.min(wall, bottom, rim, bead, heap);
}, (x, y, z, nx, ny, nz, open) => {
  const rad = Math.hypot(x, z), turn = Math.atan2(x, z), along = turn * TIN;
  if (rad < TIN - 1.9 && y < 34 && ny > 0.1) { // flakes
    let near = 9, second = 9, id = 0;
    for (let n = 0; n < 34; n++) {
      const d = Math.hypot(x - (hash(n, 3) * 2 - 1) * 24, z - (hash(7, n) * 2 - 1) * 24) / 8 + hash(n, n) * 0.4;
      if (d < near) { second = near; near = d; id = n; } else if (d < second) second = d;
    }
    const c = FLAKE_COLORS[id % FLAKE_LOOKS].map(v => v * (0.55 + 0.35 * hash(id, 2)));
    return { c, bump: [(hash(id, 1) - 0.5) * 0.9, (hash(1, id) - 0.5) * 0.9], rough: 0.6, ao: (0.45 + 0.55 * smooth((second - near) / 0.25)) * smooth((TIN - rad) / 9 + 0.25) };
  }
  const outside = rad > TIN - 0.9, grime = fbm(along * 0.09 + 3, y * 0.09), scuff = noise(along * 0.5 + 20, y * 0.13), grit = noise(along * 1.9, y * 1.9);
  const brushed = noise(along * 0.12, y * 5) - 0.5;
  const metal = { c: mix3([150, 150, 146], [96, 84, 70], smooth((grime - 0.5) * 3) * 0.8), bump: [0, brushed * 0.25], rough: 0.24 + grime * 0.05, ao: open * (outside ? 1 : 0.45) };
  const torn = 28.6 + (noise(along * 0.35, y > 0 ? 1 : 9) - 0.5) * 1.6;
  if (!outside || Math.abs(y) > torn || scuff * 0.7 + grit * 0.3 > 0.84) return metal;
  // Printed label
  let c = mix3([34, 54, 52], [48, 70, 62], grit * 0.7);
  if (Math.abs(Math.abs(y) - 25) < 0.45) c = [150, 134, 96];
  const px = Math.abs(along), py = Math.abs(y - 1);
  if (px < 17 && py < 19) {
    c = mix3([186, 172, 142], [202, 190, 162], grit);
    if (px > 15.4 && px < 16 || py > 17.4 && py < 18) c = [92, 70, 52];
    // a small ink drawing of a carp, bent mid-swim
    const u = (along + 11) / 19, mid = 6 + Math.sin(u * 3.4) * 2.2, half = u < 0.76 ? 3.6 * Math.pow(Math.max(0, Math.sin(Math.PI * u * 1.08)), 0.6) : (u - 0.7) * 13;
    if (u > 0 && u < 1.06 - (u > 0.76 ? 0.12 * (1 - Math.abs(y - mid) / 4) : 0) && Math.abs(y - mid) < half) c = mix3([104, 40, 30], [138, 62, 42], noise(along * 1.4, y * 2.6));
    // lines of small print
    for (const [row, wide] of [[-4.5, 11], [-8, 13], [-11, 9]]) {
      if (Math.abs(y - row) < (row === -4.5 ? 0.95 : 0.55) && px < wide && noise(along * 0.8 + row, 2) > 0.3 && noise(along * 2.6 + row, 7) > 0.25) c = [74, 58, 48];
    }
  }
  c = mix3(c, [70, 58, 42], smooth((grime - 0.48) * 3) * 0.5);                        // tea-coloured stains
  c = mix3(c, [168, 160, 142], smooth((scuff - 0.68) * 7) * 0.4);                      // rubbed print
  c = mix3(c, [120, 108, 88], smooth((Math.abs(y) - torn + 1.4) / 1.4) * 0.6);         // frayed edge
  return { c, bump: [(grit - 0.5) * 0.12, (grime - 0.5) * 0.25], rough: 0.62 + 0.15 * grime, ao: open };
});

const LAMP_HALF = 27;

function bakeLamp() {
  const found = [0, 0, 0, 0]; // distance to each part, reused to keep the bake quick
  const parts = (x, y, z) => {
    const ax = Math.abs(x), az = Math.abs(z), q = Math.max(ax, az), side = Math.min(ax, az);
    const roof = Math.max((q - 14.2 + (y - 6) * 0.95) * 0.72, 4.5 - y, y - 17);
    // Timbers stand proud of the paper: hips, eaves, a middle rail and a centre bar.
    const lines = Math.min(Math.abs(q - side) * 0.7 - 0.9, (14.2 - q) - 1.5, Math.abs(q - 8.6) - 0.45, side - 0.45);
    found[0] = roof;
    found[1] = Math.max(roof - 0.9, lines);
    found[2] = Math.min(box(x, y + 17, z, 16.4, 2, 16.4, 1), box(x, y + 21, z, 19, 2.4, 19, 1.6));
    found[3] = Math.min(box(x, y - 16.2, z, 4.3, 1.1, 4.3, 0.5), Math.hypot(x, (y - 18.6) * 0.9, z) - 2.4);
    return Math.min(found[0], found[1], found[2], found[3]);
  };
  return bakeSolid(LAMP_HALF, Math.PI / 2, parts, (x, y, z, nx, ny, nz, open) => {
    parts(x, y, z);
    const part = found.indexOf(Math.min(...found)), q = Math.max(Math.abs(x), Math.abs(z)), side = Math.abs(x) > Math.abs(z) ? z : x;
    const fine = fbm(x * 0.4 + 3, z * 0.4), grain = noise(side * 2.2, q * 0.35 + 9), shaded = c => c.map(v => v * (0.35 + 0.65 * open));
    if (part === 0) { // paper, brightest above the flame
      const flame = Math.exp(-((x * x + z * z) / 95)), fibre = noise(x * 1.5, z * 1.5);
      return { c: mix3([228, 108, 32], [255, 210, 128], flame), rough: 0.8, ao: (0.26 + 0.74 * flame) * (0.85 + 0.15 * fibre) * (0.45 + 0.55 * open) };
    }
    if (part === 1) return { c: shaded(mix3([66, 40, 26], [100, 64, 42], grain)), rough: 0.5, ao: 0.04 };
    if (part === 2) return { c: shaded(mix3([96, 92, 86], [138, 130, 118], fine)), bump: [(fine - 0.5) * 0.6, (noise(x * 1.3, z * 1.3) - 0.5) * 0.4], rough: 0.7, ao: 0.02 + 0.30 * smooth((19 - q) / 6) };
    return { c: shaded([70, 66, 64]), rough: 0.32, ao: 0 };
  });
}

/* ---------- Shaders ---------- */

const LIGHTING = `#version 300 es
precision highp float;
uniform vec2 uWorld; uniform float uFade; uniform float uTime;
out vec4 frag;
const vec3 L = normalize(vec3(-.52, -.60, .74));
const vec3 SUN = vec3(.60, .78, 1.0) * 2.75; // moonlight
const vec3 FLAME = vec3(1., .47, .15);
uniform vec3 uLamp[2]; // x, y, brightness
float hash(vec2 p) { p = fract(p * vec2(.1031, .1030)); p += dot(p, p.yx + 33.33); return fract((p.x + p.y) * p.x * 97.); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + 1.), f.x), f.y);
}
// Night sky, with the moon spread wide behind thin cloud.
vec3 sky(vec3 r, float rough) {
  vec3 c = mix(vec3(.015, .05, .055), vec3(.16, .26, .31), smoothstep(-.1, 1., r.z));
  float w = dot(r, normalize(vec3(-.62, -.72, .62)));
  return c + vec3(.72, .86, 1.) * 1.9 * smoothstep(.90 - rough * .75, .97 + rough * .1, w) * (1. - rough * .8);
}
// Metal-free Cook-Torrance (GGX) with a sky reflection; "thin" lets light soak through leaves and petals.
vec3 shade(vec3 base, vec3 N, float rough, float ao, float thin) {
  const vec3 V = vec3(0, 0, 1);
  vec3 Hv = normalize(L + V);
  float nl = dot(N, L), nv = max(N.z, .05), nh = max(dot(N, Hv), 0.), vh = max(Hv.z, 0.);
  float a = rough * rough, a2 = a * a, d = nh * nh * (a2 - 1.) + 1.;
  float D = a2 / (3.1416 * d * d), k = (rough + 1.) * (rough + 1.) / 8., lit = max(nl, 0.);
  float G = (nv / (nv * (1. - k) + k)) * (lit / (lit * (1. - k) + k));
  float F = .04 + .96 * pow(1. - vh, 5.);
  float Fenv = .04 + (1. - rough) * .96 * pow(1. - nv, 5.);
  float soft = mix(lit, max((nl + .5) / 1.5, 0.), thin);
  vec3 ambient = mix(vec3(.05, .10, .10), vec3(.34, .42, .46), .5 + .5 * dot(N, normalize(vec3(-.2, -.5, .8))));
  vec3 c = base * (SUN * soft * mix(1., ao, .55) + ambient * ao);
  c += base * base * SUN * thin * .22 * max(-nl + .4, 0.);
  c += SUN * min(D * G * F / (4. * nv * max(lit, .05)), 4.) * lit;
  return c + sky(reflect(-V, N), rough) * Fenv * ao * 1.6;
}
// Warm light from the lanterns, which hang a little above the water.
vec3 lamplight(vec3 base, vec3 N, float rough, float thin, vec2 world) {
  vec3 sum = vec3(0);
  for (int i = 0; i < 2; i++) {
    vec3 to = vec3(uLamp[i].xy - world, 34.);
    float d2 = dot(to.xy, to.xy), fall = uLamp[i].z / (1. + d2 / 2600.) * smoothstep(290., 40., sqrt(d2));
    vec3 l = normalize(to);
    float nl = dot(N, l), nh = max(dot(N, normalize(l + vec3(0, 0, 1))), 0.), gloss = mix(120., 6., rough);
    sum += FLAME * fall * (base * mix(max(nl, 0.), max((nl + .4) / 1.4, 0.), thin) + .035 * pow(nh, gloss) * (gloss + 8.) / 25. * max(nl, 0.));
  }
  return sum;
}
vec3 finish(vec3 c, vec2 world, vec3 lamp) {
  vec2 q = world / uWorld - vec2(.44, .40);
  c = c * mix(.105, .034, smoothstep(.08, .85, length(q))) + lamp; // night: a dim pool of moonlight near the top left
  c = c * (1. + c * .12) / (1. + c * .82);
  float grey = dot(c, vec3(.3, .59, .11));
  c = max(mix(vec3(grey), c, 1.24), 0.);
  return pow(c, vec3(1. / 2.2)) * uFade;
}`;

const SPRITE_VS = `#version 300 es
layout(location=0) in vec2 corner; layout(location=1) in vec4 place; layout(location=2) in vec4 look;
uniform vec2 uWorld;
out vec3 vUv; out vec2 vWorld; flat out vec2 vTurn; flat out vec3 vLook;
void main() {
  vTurn = vec2(cos(place.w), sin(place.w));
  vWorld = place.xy + mat2(vTurn.x, vTurn.y, -vTurn.y, vTurn.x) * corner * place.z;
  vUv = vec3(corner * .5 + .5, look.x); vLook = look.yzw;
  gl_Position = vec4(vWorld / uWorld * vec2(2, -2) + vec2(-1, 1), 0, 1);
}`;
const SPRITE_FS = `${LIGHTING}
precision highp sampler2DArray;
uniform sampler2DArray uColor, uSurface;
in vec3 vUv; in vec2 vWorld; flat in vec2 vTurn; flat in vec3 vLook; // look: shadow?, alpha, tint
void main() {
  if (vLook.x > .5) { frag = vec4(vec3(0), textureLod(uColor, vUv, 3.).a * vLook.y * uFade); return; }
  vec4 c = texture(uColor, vUv), s = texture(uSurface, vUv);
  if (c.a < .004) discard;
  vec2 n = s.xy * 2. - 1.;
  n = vec2(n.x * vTurn.x - n.y * vTurn.y, n.x * vTurn.y + n.y * vTurn.x);
  vec3 N = normalize(vec3(n, sqrt(max(.02, 1. - dot(n, n)))));
  vec3 base = pow(c.rgb, vec3(2.2)) * (1. + vLook.z * vec3(.34, .10, -.15));
  float thin = vUv.z < 8.5 ? .35 : vUv.z < 11.5 ? .7 : 0.;
  float grey = dot(base, vec3(.3, .59, .11));
  if (vUv.z < 8.5) base = mix(base, grey * vec3(.86, 1., .96), .56);        // lilies lose their colour at night
  else if (vUv.z < 11.5) base = mix(base, grey * vec3(1.05, .96, 1.), .46);
  else if (vUv.z < 17.5) base = mix(base, grey * vec3(.95, 1., 1.), .45);    // and so does the moss
  float food = vUv.z > 21.5 ? 2.6 : vUv.z > 17.5 ? 3. : 1.;                      // food and tub stay readable
  vec3 warm = lamplight(base, N, s.z, thin, vWorld) * 1.9;
  if (vUv.z > 22.5) { warm = base * (s.w * 4.2 * max(uLamp[0].z, uLamp[1].z) + .05); s.w = 1.; base *= 2.2; }
  float a = c.a * vLook.y;
  vec3 lit = shade(base, N, s.z, s.w, thin);
  if (vUv.z > 21.5 && vUv.z < 22.5) lit += base * sky(reflect(vec3(0, 0, -1), N), .35) * s.w * 2.2 * smoothstep(.36, .28, s.z); // bare metal
  frag = vec4(finish(lit * food, vWorld, warm) * a, a);
}`;

const WATER_VS = `#version 300 es
layout(location=0) in vec2 corner; uniform vec2 uWorld; out vec2 vWorld;
void main() { vWorld = (corner * .5 + .5) * uWorld; gl_Position = vec4(corner * vec2(1, -1), 0, 1); }`;
const WATER_FS = `${LIGHTING}
uniform vec2 uKoi[4]; uniform sampler2D uWave; uniform vec2 uWaveSize; uniform float uSurfacePass;
in vec2 vWorld;
float height(vec2 cell) { // smooth bicubic lookup, so ripples stay round
  vec2 p = cell - .5, f = fract(p); p -= f;
  vec2 f2 = f * f, f3 = f2 * f, g = 1. - f;
  vec2 w0 = g * g * g / 6., w1 = (4. - 6. * f2 + 3. * f3) / 6., w3 = f3 / 6., w2 = 1. - w0 - w1 - w3;
  vec2 a = w0 + w1, b = w2 + w3, u = p - .5 + w1 / a, v = p + 1.5 + w3 / b;
  return mix(mix(texture(uWave, vec2(v.x, v.y) / uWaveSize).r, texture(uWave, vec2(u.x, v.y) / uWaveSize).r, a.x),
             mix(texture(uWave, vec2(v.x, u.y) / uWaveSize).r, texture(uWave, vec2(u.x, u.y) / uWaveSize).r, a.x), a.y);
}
void main() {
  vec2 c = vWorld / ${WAVE_CELL.toFixed(1)}, e = vec2(.8, 0);
  float x0 = height(c - e.xy), x1 = height(c + e.xy), y0 = height(c - e.yx), y1 = height(c + e.yx);
  vec2 slope = vec2(x1 - x0, y1 - y0) * 1.15;
  vec2 q = vWorld * .017;
  slope += (vec2(noise(q + uTime * .13), noise(q.yx + 9. - uTime * .11)) - .5) * .16;
  vec3 N = normalize(vec3(-slope, 1.));
  if (uSurfacePass < .5) {
    float bed = noise(vWorld * .006 + 3.) * .6 + noise(vWorld * .021 + slope * 2.) * .4;
    float focus = clamp((x0 + x1 + y0 + y1 - 4. * height(c)) * -2.2, -.3, 1.); // caustic light under each crest
    vec3 col = mix(vec3(.0022, .0062, .0070), vec3(.0075, .0235, .0225), bed) * (1. + focus * 1.5) + sky(reflect(vec3(0, 0, -1), N), .5) * .010;
    float glow = 0.; // the koi lights the water around it, barely
    for (int i = 0; i < 4; i++) { vec2 d = vWorld - uKoi[i]; glow += exp(-dot(d, d) / 1500.) + .35 * exp(-dot(d, d) / 6500.); }
    vec3 warm = lamplight(vec3(.020, .024, .022), N, .5, 1., vWorld) * 1.2;
    vec3 lit = finish(col * 1.35, vWorld, warm) + vec3(1., .50, .24) * glow * .022 * uFade;
    frag = vec4(lit + (hash(gl_FragCoord.xy) - .5) / 255., 1.);           // dither, so the dark never bands
    return;
  }
  vec3 Hv = normalize(L + vec3(0, 0, 1));
  float glint = pow(max(dot(N, Hv), 0.), 260.) * 1.4;
  vec3 col = sky(reflect(vec3(0, 0, -1), N), .35) * min(.55 * pow(1. - N.z, 1.4), .05) + SUN * glint * .02;
  vec3 shine = vec3(0); // lantern light stretching across the ripples
  for (int i = 0; i < 2; i++) {
    vec3 to = vec3(uLamp[i].xy - vWorld, 46.);
    float facing = max(dot(reflect(-normalize(to), normalize(vec3(-slope * 2.2, 1.))), vec3(0, 0, 1)), 0.);
    shine += FLAME * uLamp[i].z * pow(facing, 14.) * smoothstep(260., 20., length(to.xy)) * .10;
  }
  frag = vec4(finish(col, vWorld, shine), .10);
}`;

const FOG_FS = `${LIGHTING}
uniform vec2 uKoi[4];
in vec2 vWorld;
void main() {
  vec2 p = vWorld * .0052 + vec2(uTime * .016, -uTime * .007);
  vec2 warp = vec2(noise(p * 1.3 + 5. + uTime * .02), noise(p * 1.3 + 11.));
  float mist = noise(p + warp * 1.4) * .5 + noise(p * 2.3 + warp * 2. - uTime * .012) * .3 + noise(p * 4.9 + warp) * .2;
  float dense = .10 + .62 * smoothstep(.36, .74, mist);
  dense *= 1. - .45 * exp(-dot(vWorld - uKoi[1], vWorld - uKoi[1]) / 5200.); // thinner around the koi
  vec3 halo = vec3(0);
  for (int i = 0; i < 2; i++) { // mist glows where lantern light passes through it
    float d = length(vWorld - uLamp[i].xy);
    dense *= 1. - .6 * uLamp[i].z * exp(-d * d / 2600.); // the flame burns the mist off close by
    halo += vec3(1., .56, .24) * uLamp[i].z * (.12 * exp(-d / 30.) + .13 * exp(-d / 85.)) * (.45 + 1.1 * mist);
  }
  vec3 c = mix(vec3(.050, .068, .082), vec3(.125, .158, .180), smoothstep(.40, .80, mist)) * dense + halo + (hash(gl_FragCoord.xy + fract(uTime)) - .5) / 200.;
  frag = vec4(max(c, 0.) * uFade, dense);
}`;

const KOI_VS = `#version 300 es
layout(location=0) in vec4 place; layout(location=1) in vec3 part;
uniform vec2 uWorld; uniform vec2 uOffset;
out vec2 vWorld, vAlong; out vec3 vPart;
void main() {
  vWorld = place.xy + uOffset; vAlong = place.zw; vPart = part;
  gl_Position = vec4(vWorld / uWorld * vec2(2, -2) + vec2(-1, 1), 0, 1);
}`;
const KOI_FS = `${LIGHTING}
uniform float uSeed, uShadow;
in vec2 vWorld, vAlong; in vec3 vPart; // part: 0-1 nose to tail, -1..1 across, kind (0 body, 1 tail, 2 side fin)
void main() {
  float s = vPart.x, v = vPart.y, edge = 1. - abs(v);
  float a = smoothstep(0., fwidth(v) * 1.5, edge);
  vec2 t = normalize(vAlong), b = vec2(-t.y, t.x);
  vec3 base; vec3 n; float rough, ao = 1., thin = 0.;
  if (vPart.z > .5) {
    float rays = sin(v * 26. + s * 3. * v);
    base = mix(vec3(.96, .72, .58), vec3(1., .90, .82), s);
    base = mix(base, vec3(.93, .24, .05), (1. - s) * .55);
    n = vec3(rays * .22, (.5 - s) * .3, 1.);
    rough = .35; thin = .8;
    if (vPart.z < 1.5) { // forked tail
      float end = .52 + .46 * pow(abs(v), 1.3);
      a *= 1. - smoothstep(end - .04, end, s);
    }
    a *= mix(.95, .55, s) * (.86 + .14 * rays);
  } else {
    float across = v * .93;
    n = vec3(across, 0., sqrt(1. - across * across));
    n.y += smoothstep(.13, 0., s) * .8 - .1;                               // rounded snout; y points at the nose
    // Overlapping scales, behind the head
    vec2 g = vec2(s * 34., asin(clamp(across, -1., 1.)) * 5.2);
    g.y += mod(floor(g.x), 2.) * .5;
    vec2 cell = vec2(fract(g.x), fract(g.y) - .5);
    float scale = length(vec2(cell.x * .9, cell.y * 1.15)), body = smoothstep(.20, .27, s) * smoothstep(1., .85, s);
    n.xy += vec2(cell.y, -(cell.x - .45)) * .42 * body;
    vec2 p = vec2(s * 4.6 + uSeed, v * .55 + uSeed * 1.7);
    float blot = noise(p) * .62 + noise(p * 2.3 + 4.) * .3 + noise(p * 6.) * .08;
    float red = smoothstep(.455, .485, blot + .07 * smoothstep(.3, .08, abs(s - .13)));
    base = mix(vec3(.95, .88, .79), mix(vec3(.90, .085, .012), vec3(.96, .19, .02), noise(p * 3.)), red);
    base *= 1. - .22 * body * smoothstep(.45, .75, scale);
    float gill = exp(-pow((s - .215 - .03 * (1. - v * v)) / .008, 2.)) * smoothstep(.25, .6, abs(v));
    base *= 1. - .4 * gill;
    float fin = exp(-pow(v / .09, 2.)) * smoothstep(.34, .38, s) * smoothstep(.72, .6, s); // dorsal fin, folded
    base = mix(base, base * vec3(1., .82, .7), fin * .7); n.x += sign(v) * fin * .5;
    float eye = length(vec2((s - .085) * 9., abs(v) - .74));
    base = mix(base, vec3(.012, .010, .010), smoothstep(.17, .13, eye));
    rough = mix(.27, .06, smoothstep(.17, .13, eye));
    ao = mix(.55, 1., sqrt(max(0., 1. - v * v)));
    thin = .15;
  }
  if (uShadow > 0.) { frag = vec4(0, 0, 0, a * uShadow * uFade); return; }
  vec3 N = normalize(vec3(b * n.x + t * n.y, n.z));
  vec3 c = shade(base, N, rough, ao, thin) * vec3(3.0, 2.5, 2.1) + base * .34; // a touch brighter than the pond, as if lit from within
  frag = vec4(finish(c, vWorld, lamplight(base, N, rough, .3, vWorld) * 1.5) * a, a);
}`;


const gl = canvas.getContext('webgl2', { alpha: false, antialias: true, powerPreference: 'high-performance' });
if (!gl) {
  hint.textContent = 'This pond needs WebGL 2. Please try a newer browser.';
  hint.classList.add('show');
  throw new Error('WebGL 2 is not available');
}

function program(vertex, fragment) {
  const p = gl.createProgram();
  for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]]) {
    const s = gl.createShader(type);
    gl.shaderSource(s, source);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
    gl.attachShader(p, s);
  }
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
  const seen = {};
  return { p, at: name => name in seen ? seen[name] : (seen[name] = gl.getUniformLocation(p, name)) };
}

const spriteProgram = program(SPRITE_VS, SPRITE_FS);
const waterProgram = program(WATER_VS, WATER_FS);
const fogProgram = program(WATER_VS, FOG_FS);
const koiProgram = program(KOI_VS, KOI_FS);

const quad = gl.createBuffer();
gl.bindBuffer(gl.ARRAY_BUFFER, quad);
gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);

function vertexArray(buffers) {
  const vao = gl.createVertexArray();
  gl.bindVertexArray(vao);
  for (const [buffer, stride, attributes, each] of buffers) {
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    for (const [slot, size, offset] of attributes) {
      gl.enableVertexAttribArray(slot);
      gl.vertexAttribPointer(slot, size, gl.FLOAT, false, stride * 4, offset * 4);
      gl.vertexAttribDivisor(slot, each);
    }
  }
  return vao;
}
const spriteBuffer = gl.createBuffer(), koiBuffer = gl.createBuffer();
const waterShape = vertexArray([[quad, 2, [[0, 2, 0]], 0]]);
const spriteShape = vertexArray([[quad, 2, [[0, 2, 0]], 0], [spriteBuffer, 8, [[1, 4, 0], [2, 4, 4]], 1]]);
const koiShape = vertexArray([[koiBuffer, 7, [[0, 4, 0], [1, 3, 4]], 0]]);

const waveTexture = gl.createTexture();
const materials = [gl.createTexture(), gl.createTexture()];

const recipes = [
  [LAYER.tub, bakeTub], [LAYER.lamp, bakeLamp],
  ...PAD_TYPES.map((type, i) => [LAYER.pad + i, () => bakePad(type, i)]),
  [LAYER.flower, () => bakeFlower(0)], [LAYER.flower + 1, () => bakeFlower(1)], [LAYER.bud, bakeBud],
  ...Array.from({ length: ROCK_LOOKS }, (_, i) => [LAYER.rock + i, () => bakeRock(i)]),
  ...Array.from({ length: FLAKE_LOOKS }, (_, i) => [LAYER.flake + i, () => bakeFlake(i)]),
];

function* loadMaterials() {
  const aniso = gl.getExtension('EXT_texture_filter_anisotropic');
  for (const texture of materials) {
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, texture);
    gl.texStorage3D(gl.TEXTURE_2D_ARRAY, Math.log2(TEX) + 1, gl.RGBA8, TEX, TEX, LAYERS);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    if (aniso) gl.texParameterf(gl.TEXTURE_2D_ARRAY, aniso.TEXTURE_MAX_ANISOTROPY_EXT, 4);
  }
  for (const [layer, recipe] of recipes) {
    const baked = yield* recipe();
    const last = layer === recipes[recipes.length - 1][0];
    [baked.color, baked.surface].forEach((pixels, t) => {
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, materials[t]);
      gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, layer, TEX, TEX, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      if (layer === LAYER.tub || last) gl.generateMipmap(gl.TEXTURE_2D_ARRAY);
    });
    if (layer === LAYER.tub) tinReady = true;
  }
}

const spriteData = new Float32Array(8 * 1200);
let sprites = 0;
function sprite(layer, x, y, half, a, tint = 0, alpha = 1, shadow = 0) {
  if (sprites < 1200) spriteData.set([x, y, half, a, layer, shadow, alpha, tint], sprites++ * 8);
}

function raised(layer, x, y, half, a, lift, tint = 0, dark = 0.5) {
  sprite(layer, x + lift * 0.7, y + lift * 0.85, half * 1.03, a, 0, dark, 1);
  sprite(layer, x, y, half, a, tint);
}

function placeSprites() {
  sprites = 0;
  if (phase === 'loading') {
    const rock = Math.sin(rocking / 1.3 * TAU) * (calmMotion.matches ? 0.12 : 0.42);
    sprite(LAYER.tub, W / 2 + rock * 16, H * 0.585, TUB_HALF * 0.72, rock);
    return;
  }
  const seen = 1 - smooth(rest * 1.4);
  if (seen > 0) for (const p of flakes) if (p.state === 'floating') {
    sprite(LAYER.flake + p.look, p.x + 0.7, p.y + 0.85, p.r * 1.34, p.a, 0, 0.4 * seen, 1);
    sprite(LAYER.flake + p.look, p.x, p.y, p.r * 1.3, p.a, p.tint * 0.5, seen);
  }
  for (const p of pads) {
    const type = PAD_TYPES[p.type], c = Math.cos(p.a), s = Math.sin(p.a);
    raised(LAYER.pad + p.type, p.x, p.y, p.r * PAD_MARGIN, p.a, 6, p.tint, 0.6);
    for (const [fx, fy, r, bud] of type.flowers) {
      const x = p.x + (fx * c - fy * s) * MOTIF, y = p.y + (fx * s + fy * c) * MOTIF;
      raised(bud ? LAYER.bud : LAYER.flower + p.look, x, y, r * MOTIF * FLOWER_MARGIN * 1.08, p.a + p.sway, bud ? 3 : 5, p.tint * 0.4);
    }
  }
  for (const r of rocks) {
    sprite(LAYER.rock + r.look, r.x + 2, r.y + 3, r.r * ROCK_MARGIN * 1.16, r.a, 0, 0.65, 1);
    raised(LAYER.rock + r.look, r.x, r.y, r.r * ROCK_MARGIN, r.a, r.r * 0.3, r.tint * 0.4, 0.55);
  }
  for (const l of lamps) raised(LAYER.lamp, l.x, l.y, LAMP_HALF, l.a, 7, 0, 0.7);
  for (const b of blooms) raised(LAYER.flower + b.look, b.x, b.y, 18 * FLOWER_MARGIN * 1.08, b.a, 5, b.tint * 0.4);
  if (phase === 'pour') raised(LAYER.tub, tub.x, tub.y, TUB_HALF, tub.a, 20, 0, 0.5);
  for (const p of flakes) if (p.state === 'falling') raised(LAYER.flake + p.look, p.x, p.y, p.r * 1.3 * (1.3 - 0.3 * p.fall), p.a, 14 * (1 - p.fall) + 1.6, p.tint * 0.5);
}


const koiData = new Float32Array(7 * 6000);
let koiVerts = 0;

function ribbon(path, half, kind, columns) {
  const vertex = (i, v) => {
    const p = path[i], w = half(p.u) * v;
    koiData.set([p.x - Math.sin(p.a) * w, p.y + Math.cos(p.a) * w, Math.cos(p.a), Math.sin(p.a), p.u, v, kind], koiVerts++ * 7);
  };
  for (let i = 0; i < path.length - 1; i++) for (let c = 0; c < columns; c++) {
    const v0 = c / columns * 2 - 1, v1 = (c + 1) / columns * 2 - 1;
    vertex(i, v0); vertex(i + 1, v0); vertex(i, v1);
    vertex(i, v1); vertex(i + 1, v0); vertex(i + 1, v1);
  }
}

const koiWidth = u => 9.4 * Math.pow(clamp(u / 0.3, 0, 1), 0.5) * (1 - 0.8 * smooth((u - 0.3) / 0.72)) * smooth(u * 30 + 0.02);

function swimmingSpine() {
  const s = koi.spine, body = BODY_JOINTS * LINK;
  const point = d => { // d = distance back from the nose
    const k = clamp(d / LINK, 0, JOINTS - 1.001), i = Math.floor(k), f = k - i, u = d / body;
    const a = s[i].a + angleDiff(s[i + 1].a, s[i].a) * f;
    // A wave travels down the body and grows towards the tail, as in real carp.
    const sway = koi.effort * (0.35 - 0.9 * u + 7 * u * u) * 0.92 * Math.sin(koi.stroke - u * TAU * 0.95);
    return { x: lerp(s[i].x, s[i + 1].x, f) - Math.sin(a) * sway, y: lerp(s[i].y, s[i + 1].y, f) + Math.cos(a) * sway };
  };
  const pts = Array.from({ length: 53 }, (_, i) => point(i * 1.86));
  pts.forEach((p, i) => {
    const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)];
    p.a = Math.atan2(a.y - b.y, a.x - b.x);
  });
  return pts;
}

function buildKoi() {
  koiVerts = 0;
  const pts = swimmingSpine(), bodyEnd = 39;
  const fin = (at, side, spread, length, width) => {
    const root = pts[at], w = koiWidth(at / bodyEnd) * 0.75 * side;
    const flap = Math.sin(koi.stroke * 0.5 + (side > 0 ? 0 : 0.6)) * 0.16, path = [];
    let x = root.x - Math.sin(root.a) * w, y = root.y + Math.cos(root.a) * w;
    for (let i = 0; i <= 8; i++) {
      const u = i / 8, a = root.a - side * (spread + flap - u * 0.5); // the tip trails behind the root
      path.push({ x, y, a, u });
      x -= Math.cos(a) * length / 8; y -= Math.sin(a) * length / 8;
    }
    ribbon(path, u => width * Math.pow(Math.sin(Math.PI * Math.min(1, 0.1 + u * 0.88)), 0.7), 2, 6);
  };
  for (const side of [-1, 1]) {
    fin(10, side, 1.15 - koi.speed * 0.0022, 21, 6);
    fin(23, side, 0.75, 11, 3.4);
  }
  ribbon(pts.slice(bodyEnd - 2).map((p, i, all) => ({ ...p, u: i / (all.length - 1) })), u => 2 + 10.5 * Math.pow(u, 0.8), 1, 12);
  ribbon(pts.slice(0, bodyEnd + 1).map((p, i) => ({ ...p, u: i / bodyEnd })), koiWidth, 0, 10);
}

function use(prog, light = (1 - black) * (1 - 0.58 * smooth(rest))) {
  gl.useProgram(prog.p);
  gl.uniform2f(prog.at('uWorld'), W, H);
  gl.uniform1f(prog.at('uFade'), light);
  gl.uniform1f(prog.at('uTime'), clock);
  gl.uniform3fv(prog.at('uLamp'), [0, 1].flatMap(i => {
    const l = lamps[i];
    if (!l) return [0, 0, 0];
    const t = clock + l.beat, flicker = calmMotion.matches ? 0 : Math.sin(t * 2.1) * 0.04 + Math.sin(t * 7.3) * 0.03 + Math.sin(t * 13.7) * 0.02;
    return [l.x, l.y, 1 + flicker];
  }));
}

const koiPoints = () => [1, 5, 9, 13].flatMap(i => [koi.spine[i].x, koi.spine[i].y]);

function drawWater(surface) {
  use(waterProgram);
  gl.uniform1i(waterProgram.at('uWave'), 0);
  gl.uniform2f(waterProgram.at('uWaveSize'), WX, WY);
  gl.uniform1f(waterProgram.at('uSurfacePass'), surface);
  gl.uniform2fv(waterProgram.at('uKoi'), koiPoints());
  gl.bindVertexArray(waterShape);
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
}

function drawSprites(light) {
  placeSprites();
  use(spriteProgram, light);
  materials.forEach((texture, i) => { gl.activeTexture(gl.TEXTURE1 + i); gl.bindTexture(gl.TEXTURE_2D_ARRAY, texture); });
  gl.uniform1i(spriteProgram.at('uColor'), 1);
  gl.uniform1i(spriteProgram.at('uSurface'), 2);
  gl.bindVertexArray(spriteShape);
  gl.bindBuffer(gl.ARRAY_BUFFER, spriteBuffer);
  gl.bufferData(gl.ARRAY_BUFFER, spriteData.subarray(0, sprites * 8), gl.DYNAMIC_DRAW);
  gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, sprites);
}

function draw() {
  gl.viewport(0, 0, canvas.width, canvas.height);
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  if (phase === 'loading') {
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    drawSprites((1 - black) * 1.7);
    return;
  }

  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, waveTexture);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.R16F, WX, WY, 0, gl.RED, gl.FLOAT, wave);
  for (const [key, value] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR],
    [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, key, value);
  drawWater(0);

  buildKoi();
  use(koiProgram, (1 - black) * (1 - 0.3 * smooth(rest))); // the koi dims less than the pond around it
  gl.uniform1f(koiProgram.at('uSeed'), koi.seed);
  gl.bindVertexArray(koiShape);
  gl.bindBuffer(gl.ARRAY_BUFFER, koiBuffer);
  gl.bufferData(gl.ARRAY_BUFFER, koiData.subarray(0, koiVerts * 7), gl.DYNAMIC_DRAW);
  for (const [x, y, dark] of [[8, 11, 0.16], [10, 13, 0.16], [12, 15, 0.16], [0, 0, 0]]) {
    gl.uniform2f(koiProgram.at('uOffset'), x, y);
    gl.uniform1f(koiProgram.at('uShadow'), dark);
    gl.drawArrays(gl.TRIANGLES, 0, koiVerts);
  }
  drawWater(1);

  drawSprites();

  use(fogProgram);
  gl.uniform2fv(fogProgram.at('uKoi'), koiPoints());
  gl.bindVertexArray(waterShape);
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
}

canvas.addEventListener('webglcontextlost', e => e.preventDefault());
canvas.addEventListener('webglcontextrestored', () => location.reload());

// Audio

let audio = null, master, swish;

function createAudio() {
  const Audio = window.AudioContext || window.webkitAudioContext;
  if (!Audio) return;
  audio = new Audio();
  master = audio.createGain();
  master.gain.setValueAtTime(0, 0);
  master.gain.linearRampToValueAtTime(0.8, 1.5);
  master.connect(audio.destination);

  const buffer = audio.createBuffer(1, audio.sampleRate * 5, audio.sampleRate), data = buffer.getChannelData(0);
  let last = 0;
  for (let i = 0; i < data.length; i++) data[i] = (last = (last + 0.02 * (Math.random() * 2 - 1)) / 1.02) * 3.5;
  const blend = Math.floor(audio.sampleRate / 2), loop = data.length - blend; // cross-fade so the loop has no click
  for (let i = 0; i < blend; i++) data[i] = lerp(data[loop + i], data[i], i / blend);
  const layer = (filter, freq, level) => {
    const src = audio.createBufferSource(), f = audio.createBiquadFilter(), g = audio.createGain();
    src.buffer = buffer; src.loop = true; src.loopEnd = loop / audio.sampleRate;
    f.type = filter; f.frequency.value = freq; g.gain.value = level;
    src.connect(f).connect(g).connect(master);
    src.start();
    return g.gain;
  };
  const lap = layer('lowpass', 420, 0.16);
  const lfo = audio.createOscillator(), depth = audio.createGain();
  lfo.frequency.value = 0.17; depth.gain.value = 0.07;
  lfo.connect(depth).connect(lap); lfo.start();
  swish = layer('bandpass', 760, 0);
}

function wakeAudio() {
  if (audio && audio.state !== 'running' && !document.hidden) audio.resume().catch(() => { /* not allowed yet; the next press tries again */ });
}

function setSwish(level) {
  if (audio) swish.setTargetAtTime(level * 0.75, audio.currentTime, 0.15);
}

function plink(freq, volume, delay = 0) {
  if (!audio || audio.state !== 'running') return;
  const t = audio.currentTime + delay, osc = audio.createOscillator(), g = audio.createGain();
  osc.frequency.setValueAtTime(freq, t);
  osc.frequency.exponentialRampToValueAtTime(freq * 1.7, t + 0.09);
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(volume, t + 0.012);
  g.gain.exponentialRampToValueAtTime(0.0001, t + 0.32);
  osc.connect(g).connect(master);
  osc.start(t); osc.stop(t + 0.35);
}

for (const type of ['pointerdown', 'pointerup', 'keydown']) addEventListener(type, wakeAudio);
document.addEventListener('visibilitychange', () => {
  if (audio && document.hidden) audio.suspend(); else wakeAudio(); // no sound from a background tab
});


function movePointer(e) {
  const x = e.clientX / scale, y = e.clientY / scale;
  if (!pointer.inside) { pointer.px = x; pointer.py = y; pointer.vx = pointer.vy = 0; }
  pointer.x = x; pointer.y = y;
  pointer.inside = true;
  if (phase !== 'pour' || phaseTime > 3.6) pointer.used = true; // the koi waits for the food
}
const leavePointer = () => { pointer.inside = false; };

canvas.addEventListener('pointerdown', movePointer);
for (const type of ['pointerdown', 'keydown']) addEventListener(type, () => { pointer.still = 0; });
canvas.addEventListener('pointermove', movePointer);
canvas.addEventListener('pointerleave', leavePointer);
canvas.addEventListener('pointercancel', leavePointer);
canvas.addEventListener('pointerup', e => { if (e.pointerType !== 'mouse') leavePointer(); });

function resize() {
  const w = innerWidth, h = innerHeight;
  if (!w || !h) return;
  const dpr = Math.min(devicePixelRatio || 1, 2);
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  scale = Math.sqrt(w * h / POND_AREA);
  W = w / scale; H = h / scale;
  if (phase === 'loading') return; // the pond is laid out when the title ends
  black = 1;
  newPond();
}

let lastW = innerWidth, lastH = innerHeight, resizeTimer;
addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => {
    if (W && innerWidth === lastW && Math.abs(innerHeight - lastH) < 120) return;
    lastW = innerWidth; lastH = innerHeight;
    resize();
  }, 200);
});

let previous = 0;
function frame(now) {
  requestAnimationFrame(frame);
  if (!W) return;
  const dt = clamp((now - previous) / 1000, 0.001, 0.034);
  previous = now;
  step(dt);
  draw();
}

const useTitle = () => { fontReady = true; };
document.fonts.load('400 60px "Playpen Sans"', 'Kohaku').then(useTitle, useTitle);
setTimeout(useTitle, 1500);
createAudio();
wakeAudio();
resize();
requestAnimationFrame(frame);
