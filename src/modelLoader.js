// modelLoader.js — 模型 CPU 数据准备（建模 + 物理网格 + 绑定），结果按模型缓存，
// 切换模型时只重建 GPU 资源与物理世界状态，不重复求值 SDF。
import { buildBody, assemble } from './models/common.js';
import { bindPoints } from './geometry/skinning.js';
import { SoftWorld, UNIT_CM } from './physics/xpbd.js';

export const DENSITY = 1.06; // 明胶凝胶密度 g/cm³

export function buildModelData(def) {
  const t0 = performance.now();
  const built = def.build();
  const mainBody = buildBody(built.main);
  const templates = {};
  const bodies = [{ mesh: mainBody.mesh, stiffFn: built.main.stiffFn, kind: 'main' }];
  const propSlots = [];
  for (const p of built.props || []) {
    const t = buildBody(p.spec);
    templates[p.key] = t;
    for (let i = 0; i < p.count; i++) {
      propSlots.push({ key: p.key, bodyIndex: bodies.length, matId: p.matId });
      bodies.push({ mesh: t.mesh, kind: 'prop' });
    }
  }
  // 计算节点偏移（与 SoftWorld 中的布局一致）
  let n0 = 0; const offsets = [];
  for (const b of bodies) { offsets.push(n0); n0 += b.mesh.nodeCount; }
  const parts = built.parts ? built.parts(mainBody) : [];
  const assembled = assemble(built.main, mainBody, {
    parts, props: propSlots.map((s) => ({ template: templates[s.key], n0: offsets[s.bodyIndex], bodyIndex: s.bodyIndex, matId: s.matId })),
  });
  // 追踪点（实时读数、喷水孔等）
  const trackers = {}, trackRest = {};
  for (const [k, p] of Object.entries(built.trackers || {})) {
    const b = bindPoints(new Float32Array([p[0], p[1], p[2]]), 1, mainBody.mesh, p.length > 3 ? () => p[3] : null);
    trackers[k] = b; trackRest[k] = [p[0], p[1], p[2]];
  }
  // 静止包围盒
  const P = mainBody.shell.positions;
  const mn = [1e9, 1e9, 1e9], mx = [-1e9, -1e9, -1e9];
  for (let i = 0; i < P.length; i += 3) for (let c = 0; c < 3; c++) { mn[c] = Math.min(mn[c], P[i + c]); mx[c] = Math.max(mx[c], P[i + c]); }
  const realVolumeCm3 = mainBody.shell.volume * UNIT_CM ** 3;
  return {
    def, built, mainBody, templates, bodies, propSlots, assembled, trackers, trackRest,
    bounds: { min: mn, max: mx },
    massGrams: realVolumeCm3 * DENSITY,
    densityRest: DENSITY,
    buildMs: performance.now() - t0,
  };
}

export function createWorld(data, params) {
  return new SoftWorld(data.bodies, params);
}
