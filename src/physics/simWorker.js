// simWorker.js — 物理线程（Web Worker，ES Module）
// 建模与 XPBD 求解在独立线程运行，主线程只负责渲染与交互，避免同步阻塞。
// 主线程 → Worker：load / step / param / action / reset / grabStart / grabMove / twist / grabEnd
// Worker → 主线程：loaded（渲染数据）/ frame（节点位置+形变梯度、附属物状态、实时读数）/ error

import { buildModelData, createWorld } from '../modelLoader.js';
import { Grab } from './grab.js?v=11';
import { skinPoint } from '../geometry/skinning.js';
import { UNIT_CM } from './xpbd.js';
import dolphin from '../models/dolphin.js';
import octopus from '../models/octopus.js';
import orca from '../models/orca.js';
import dessert from '../models/dessert.js';
import dumbo from '../models/dumbo.js?v=10.1';
import nudi from '../models/nudi.js?v=10.2';

const DEFS = { dolphin, octopus, orca, dessert, dumbo, nudi };
const cache = new Map();
let S = null;           // 当前模拟会话
const pool = [];        // 节点数据缓冲池（与主线程 ping-pong 传递）

function post(msg, transfer) { self.postMessage(msg, transfer || []); }

function makeApp(data, world) {
  const app = {
    world, buildData: data.built, time: 0, unitCm: UNIT_CM,
    massGrams: data.massGrams, densityRest: data.densityRest,
    whiteProgress: 0, stomachActive: null, trackRest: data.trackRest,
    restVolume: world.bodyVolume(world.bodies[0]),
    track(name) { const t = data.trackers[name]; return skinPoint(world.x, t.idx, t.w, 0, [0, 0, 0]); },
    volumeRatio() { return world.bodyVolume(world.bodies[0]) / app.restVolume; },
    propBodies(key) { return data.propSlots.filter((p) => p.key === key).map((p) => world.bodies[p.bodyIndex]); },
    activeProps(key) { return app.propBodies(key).filter((b) => b.active).length; },
    spawnOrder: [],
    spawn(key, pos, vel, yaw = 0, spin = 0) {
      const list = app.propBodies(key);
      let b = list.find((x) => !x.active);
      if (!b) { // 回收最早生成的
        const old = app.spawnOrder.find((x) => list.includes(x));
        b = old || list[0];
        app.releaseGrab(b);
      }
      app.spawnOrder = app.spawnOrder.filter((x) => x !== b); app.spawnOrder.push(b);
      world.spawn(b, pos, vel, yaw, spin);
      return b;
    },
    releaseGrab(b) {
      if (S && S.grab && world.bodies[S.grab.body] === b) { world.grab = null; S.grab = null; post({ type: 'grabCancelled' }); }
    },
  };
  return app;
}

function load(key, params) {
  const def = DEFS[key];
  let data = cache.get(key);
  if (!data) { data = buildModelData(def); cache.set(key, data); }
  const world = createWorld(data, { firmness: params.firmness, damping: params.damping, substeps: 7, selfCollision: true });
  const app = makeApp(data, world);
  const ctl = def.createController(app);
  S = { key, def, data, world, app, ctl, grab: null, acc: 0, lastReadout: -1, perf: [], quiet: 0, sleeping: false, anchor: world.x.slice() };
  const b0 = world.bodies[0];
  const edges = new Uint32Array(world.edges.subarray(b0.e0 * 2, b0.e1 * 2));
  const a = data.assembled;
  post({
    type: 'loaded', key,
    render: { attrA: a.attrA, attrB: a.attrB, attrC: a.attrC, bindIdx: a.bindIdx, bindW: a.bindW, indices: a.indices, ranges: a.ranges, vertexCount: a.vertexCount },
    edges, nodeCount: world.n, bounds: data.bounds, buildMs: data.buildMs,
    bodies: world.bodies.map((b) => ({ n0: b.n0, n1: b.n1, cell: b.cell, kind: b.kind })),
    stats: { nodes: b0.n1 - b0.n0, tets: b0.t1 - b0.t0, verts: a.vertexCount, tris: a.indexCount / 3 },
  });
}

function wake() {
  S.sleeping = false;
  S.quiet = 0;
}

// 比较半秒内相对于同一姿态的位移，防止把回弹换向和缓慢滑动误判为静止。
// 分体判断，避免少量移动的水滴或小鱼被主体的大量静止节点掩盖。
function checkRest(driving) {
  const { world, anchor } = S;
  if (driving || S.grab) { S.quiet = 0; return; }
  const x = world.x;
  if (!S.quiet) anchor.set(x);
  for (const b of world.bodies) {
    if (!b.active) continue;
    // 分开限制整体漂移和均方位移，避免个别接触点交替震荡让整个物体无法休眠。
    const n = b.n1 - b.n0;
    let sum = 0, sx = 0, sy = 0, sz = 0;
    for (let i = b.n0 * 3; i < b.n1 * 3; i += 3) {
      const dx = x[i] - anchor[i], dy = x[i + 1] - anchor[i + 1], dz = x[i + 2] - anchor[i + 2];
      sx += dx; sy += dy; sz += dz;
      sum += dx * dx + dy * dy + dz * dz;
    }
    if (sum > n * .0013 ** 2 || sx * sx + sy * sy + sz * sz > (n * .0007) ** 2) {
      S.quiet = 0;
      return;
    }
  }
  if (++S.quiet >= 31) {
    // 保留落稳后的形状，清掉残余速度，唤醒时从当前姿态继续。
    world.v.fill(0);
    world.p.set(x);
    S.sleeping = true;
  }
}

function step(msg) {
  if (!S) return;
  const { world, ctl, app } = S;
  if (msg.buffer) pool.push(msg.buffer);
  const h = 1 / 60;
  let steps = 0, solved = 0, ms = 0;
  if (!msg.paused) {
    S.acc += Math.min(msg.dt, 0.1) * msg.speed;
    while (S.acc >= h && steps < 2) {
      // 进入休眠后主线程停止请求新帧，处理在途消息时跳过求解。
      if (!S.sleeping) {
        const t0 = performance.now();
        const driving = ctl.update(h);
        world.stepFrame(h);
        checkRest(driving);
        ms += performance.now() - t0;
        solved++;
      }
      app.time += h;
      S.acc -= h; steps++;
    }
    if (S.acc > h) S.acc = 0; // 落后过多时丢弃累积时间，切回标签页不会"爆炸"
  }
  // 自适应子步数（5–9），在性能不足时降低约束迭代成本
  if (solved) {
    S.perf.push(ms / solved); if (S.perf.length > 30) S.perf.shift();
    if (S.perf.length === 30) {
      const avg = S.perf.reduce((x, y) => x + y, 0) / 30;
      if (avg > 11 && world.substeps > 5) { world.substeps--; S.perf.length = 0; }
      else if (avg < 5 && world.substeps < 9) { world.substeps++; S.perf.length = 0; }
    }
  }
  const need = world.n * 16;
  let buf = pool.pop();
  if (!buf || buf.byteLength !== need * 4) buf = new ArrayBuffer(need * 4);
  const arr = new Float32Array(buf);
  world.packNodes(arr);
  const out = {
    type: 'frame', sleeping: S.sleeping, nodes: buf, active: world.bodies.map((b) => b.active), stomach: app.stomachActive,
    white: app.whiteProgress, time: app.time, substeps: world.substeps, physMs: S.perf.length ? S.perf[S.perf.length - 1] : 0,
    centroid: world.centroid(world.bodies[0]),
  };
  if (app.time - S.lastReadout > 0.2 || msg.paused || S.sleeping) {
    S.lastReadout = app.time;
    out.readouts = ctl.readouts();
    const b = world.bodies[0];
    out.health = { inverted: world.invertedTets(b), nanResets: b.nanResets || 0, volume: app.volumeRatio() };
  }
  post(out, [buf]);
}

self.onmessage = (e) => {
  const m = e.data;
  try {
    switch (m.type) {
      case 'load': load(m.key, m.params); break;
      case 'step': step(m); break;
      case 'param':
        if (S) {
          const { world } = S;
          if (m.firmness !== undefined && m.firmness !== world.firmness) { world.firmness = m.firmness; wake(); }
          if (m.damping !== undefined && m.damping !== world.damping) { world.damping = m.damping; wake(); }
        }
        break;
      case 'action': if (S) { wake(); const st = S.ctl.action(m.id); post({ type: 'actionState', id: m.id, state: st }); } break;
      case 'reset':
        if (S) {
          S.world.grab = null; S.grab = null;
          wake();
          S.ctl.reset();
          S.acc = 0; S.lastReadout = -1;
          // 重置后立即刷新计数与按钮，忽略之前飞行中的开关回执。
          for (const b of S.world.bodies) { if (b.kind === 'prop') S.world.park(b); else S.world.resetBody(b); }
          // 临时碰撞体由各模型的 reset 移除，保留虎鲸的常驻颌部接触。
          S.app.spawnOrder = [];
          post({ type: 'resetDone' });
        }
        break;
      case 'grabStart': {
        if (!S) break;
        const b = S.world.bodies[m.body];
        if (!b || !b.active) break;
        wake();
        const cell = b.cell, prop = b.kind === 'prop';
        // 腕尖和两片嘴唇常在同一抓取半径内，只牵引点中的区域。
        let region = null;
        if (!prop && m.rest && (S.key === 'octopus' || S.key === 'orca')) {
          const label = S.data.built.main.vertexLabel(...m.rest);
          if (label || S.key === 'octopus') region = label;
        }
        // 头部较重，扩大受力面，让响应更快，同时保留腕尖的局部柔性。
        const r = cell * (prop ? 3 : region === 0 ? 3.8 : 2.18);
        const g = new Grab(S.world, m.body, m.point, r, prop ? r : cell * 4.5, m.axis, region, m.viewHeight);
        // 使用输入事件时间，避免多个鼠标事件挤在同一物理帧时产生错误抛速。
        g.setTarget(m.point, m.time);
        S.grab = g; S.world.grab = g;
        break;
      }
      case 'grabMove': if (S && S.grab) S.grab.setTarget(m.point, m.time); break;
      case 'twist': if (S && S.grab) S.grab.angle = Math.max(-4, Math.min(4, m.angle)); break;
      case 'grabEnd': if (S && S.grab) { if (!m.cancelled) S.grab.release(m.time); S.grab = null; S.world.grab = null; } break;
    }
  } catch (err) {
    post({ type: 'error', request: m.type, message: (err && err.message) || String(err), stack: err && err.stack });
  }
};
