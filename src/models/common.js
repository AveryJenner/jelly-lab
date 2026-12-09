// common.js — 统一程序化建模管线
// SDF → Surface Nets（高精度渲染网格）→ 规则晶格四面体（低精度物理网格）→ 重心坐标绑定
// 并把外壳、内核、附件（眼睛/吸盘/牙齿/气泡）与附属软体（液滴/小鱼）合并为统一顶点流。

import { surfaceNets } from '../geometry/surfaceNets.js';
import { buildTetMesh } from '../geometry/tetrahedralMesh.js';
import { bindPoints } from '../geometry/skinning.js';
import { rng } from '../math.js';

// 材质 ID（与 WGSL 中保持一致）
export const MAT = { SHELL: 0, CORE: 1, DROP: 2, FISH: 3, EYE_DARK: 10, SUCKER: 12, TOOTH: 13, BUBBLE: 14, STOMACH: 15 };

// SDF 环境遮蔽烘焙（静止空间）：沿法线步进比较期望距离与实际距离
function bakeAO(sdf, P, N, count, step = 0.022) {
  const ao = new Float32Array(count);
  for (let v = 0; v < count; v++) {
    let occ = 0, wsum = 0;
    for (let i = 1; i <= 5; i++) {
      const h = step * i;
      const d = sdf(P[v * 3] + N[v * 3] * h, P[v * 3 + 1] + N[v * 3 + 1] * h, P[v * 3 + 2] + N[v * 3 + 2] * h);
      const w = 1 / (1 << (i - 1));
      occ += w * Math.max(0, h - d) / h; wsum += w;
    }
    ao[v] = Math.max(0, 1 - 1.1 * occ / wsum);
  }
  return ao;
}

// UV 球（用于眼球、气泡、液滴外形之外的附件）
export function uvSphere(c, r, seg = 14, ring = 10, scaleAxes = null) {
  const pos = [], nrm = [], idx = [];
  for (let j = 0; j <= ring; j++) {
    const v = j / ring, th = v * Math.PI;
    for (let i = 0; i <= seg; i++) {
      const u = i / seg, ph = u * Math.PI * 2;
      let nx = Math.sin(th) * Math.cos(ph), ny = Math.cos(th), nz = Math.sin(th) * Math.sin(ph);
      let px = nx * r, py = ny * r, pz = nz * r;
      if (scaleAxes) { px *= scaleAxes[0]; py *= scaleAxes[1]; pz *= scaleAxes[2]; }
      pos.push(c[0] + px, c[1] + py, c[2] + pz); if (scaleAxes) {
        const dx = nx / scaleAxes[0], dy = ny / scaleAxes[1], dz = nz / scaleAxes[2];
        const l = Math.hypot(dx, dy, dz);
        nrm.push(dx / l, dy / l, dz / l);
      } else nrm.push(nx, ny, nz);
    }
  }
  for (let j = 0; j < ring; j++) for (let i = 0; i < seg; i++) {
    const a = j * (seg + 1) + i, b = a + seg + 1;
    // 纬度由北向南增长，先沿经线切向再向南才能与外法线一致。
    if (j > 0) idx.push(a, a + 1, b);
    if (j + 1 < ring) idx.push(a + 1, b + 1, b);
  }
  return { positions: new Float32Array(pos), normals: new Float32Array(nrm), indices: new Uint32Array(idx) };
}

// 构建一个软体（物理网格 + 外壳渲染网格），供主体与附属模板共用
export function buildBody(spec) {
  const t0 = performance.now();
  const shell = surfaceNets(spec.sdf, spec.bmin, spec.bmax, spec.renderStep);
  const t1 = performance.now();
  const mesh = buildTetMesh(spec.sdf, spec.bmin, spec.bmax, spec.cell, { labelFn: spec.labelFn, threshold: spec.threshold });
  const t2 = performance.now();
  return { shell, mesh, timings: { surface: t1 - t0, tets: t2 - t1 } };
}

// 组合统一顶点流
export function assemble(spec, body, extras = {}) {
  const { shell, mesh } = body;
  const groups = []; // {kind, matId, positions, normals, indices, attr?(4/v), ao?, labelOf?, bodyOffset?}
  const sAO = bakeAO(spec.sdf, shell.positions, shell.normals, shell.positions.length / 3);
  groups.push({ name: 'shell', kind: 'shell', matId: MAT.SHELL, ...shell, ao: sAO, attr: spec.shellAttr ? spec.shellAttr(shell.positions, shell.normals) : null, labelOf: spec.vertexLabel });
  if (spec.coreSdf) {
    const core = surfaceNets(spec.coreSdf, spec.bmin, spec.bmax, spec.coreStep || spec.renderStep * 1.6);
    groups.push({ name: 'core', kind: 'core', matId: MAT.CORE, ...core, labelOf: spec.vertexLabel });
  }
  for (const g of extras.parts || []) groups.push(g);
  // 内部气泡：在凝胶内部（远离表面）随机分布
  if (spec.bubbles) {
    const R = rng(spec.bubbles.seed || 7);
    let placed = 0, tries = 0;
    const pts = [];
    while (placed < spec.bubbles.count && tries++ < 20000) {
      const x = spec.bmin[0] + (spec.bmax[0] - spec.bmin[0]) * R();
      const y = spec.bmin[1] + (spec.bmax[1] - spec.bmin[1]) * R();
      const z = spec.bmin[2] + (spec.bmax[2] - spec.bmin[2]) * R();
      const r = spec.bubbles.rmin + (spec.bubbles.rmax - spec.bubbles.rmin) * Math.pow(R(), 2.2);
      const d = spec.sdf(x, y, z);
      if (d > -r - spec.bubbles.depth) continue;
      if (spec.bubbles.accept && !spec.bubbles.accept(x, y, z)) continue;
      if (pts.some((p) => Math.hypot(p[0] - x, p[1] - y, p[2] - z) < p[3] + r + 0.04)) continue;
      pts.push([x, y, z, r]); placed++;
      const sp = uvSphere([x, y, z], r, 10, 7, [1, 0.85 + 0.3 * R(), 1]);
      groups.push({ name: 'bubble', kind: 'inner', matId: MAT.BUBBLE, ...sp, labelOf: spec.vertexLabel });
    }
  }

  // ---- 合并 ----
  let nv = 0, ni = 0;
  for (const g of groups) { nv += g.positions.length / 3; ni += g.indices.length; }
  const props = extras.props || []; // [{template:{shell, mesh}, bodyIndex, n0, matId}]
  for (const p of props) { nv += p.template.shell.positions.length / 3; ni += p.template.shell.indices.length; }
  const attrA = new Float32Array(nv * 4), attrB = new Float32Array(nv * 4), attrC = new Float32Array(nv * 4);
  const bindIdx = new Uint32Array(nv * 4), bindW = new Float32Array(nv * 4);
  const indices = new Uint32Array(ni);
  const ranges = { shell: [], core: [], opaque: [], inner: [], prop: [], stomach: [] };
  let vo = 0, io = 0;
  const pushGroup = (g, bind, rangeKey, extra = {}) => {
    const n = g.positions.length / 3;
    for (let v = 0; v < n; v++) {
      const o = (vo + v) * 4;
      attrA[o] = g.restPositions ? g.restPositions[v * 3] : g.positions[v * 3];
      attrA[o + 1] = g.restPositions ? g.restPositions[v * 3 + 1] : g.positions[v * 3 + 1];
      attrA[o + 2] = g.restPositions ? g.restPositions[v * 3 + 2] : g.positions[v * 3 + 2];
      attrA[o + 3] = g.matIds ? g.matIds[v] : g.matId;
      attrB[o] = g.normals[v * 3]; attrB[o + 1] = g.normals[v * 3 + 1]; attrB[o + 2] = g.normals[v * 3 + 2];
      attrB[o + 3] = g.ao ? g.ao[v] : 1;
      if (g.attr) for (let q = 0; q < 4; q++) attrC[o + q] = g.attr[v * 4 + q];
      for (let q = 0; q < 4; q++) { bindIdx[o + q] = bind.idx[v * 4 + q] + (extra.nodeOffset || 0); bindW[o + q] = bind.w[v * 4 + q]; }
    }
    for (let i = 0; i < g.indices.length; i++) indices[io + i] = g.indices[i] + vo;
    const r = { first: io, count: g.indices.length, name: g.name, ...extra };
    ranges[rangeKey].push(r);
    vo += n; io += g.indices.length;
    return r;
  };
  let worst = 0;
  for (const g of groups) {
    const n = g.positions.length / 3;
    const lab = g.labelOf ? (v, x, y, z) => g.labelOf(x, y, z, v) : null;
    const bind = bindPoints(g.positions, n, mesh, lab);
    worst = Math.min(worst, bind.worst);
    const key = g.kind === 'shell' ? 'shell' : g.kind === 'core' ? 'core' : g.kind === 'inner' ? 'inner' : g.kind === 'stomach' ? 'stomach' : 'opaque';
    pushGroup(g, bind, key, { slot: g.slot });
  }
  for (const p of props) {
    const t = p.template;
    if (!t.bind) t.bind = bindPoints(t.shell.positions, t.shell.positions.length / 3, t.mesh, null);
    const g = { name: 'prop', positions: t.shell.positions, normals: t.shell.normals, indices: t.shell.indices, matId: p.matId, ao: null };
    pushGroup(g, t.bind, 'prop', { nodeOffset: p.n0, body: p.bodyIndex });
  }
  return { attrA, attrB, attrC, bindIdx, bindW, indices, ranges, vertexCount: nv, indexCount: ni, bindWorst: worst };
}
