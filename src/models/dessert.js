// dessert.js — 04 / Dessert Jelly 经典倒扣模具果冻
// 外形：柱坐标 r = baseRadius(y) · (1 + amplitude(y) · cos(lobes · θ))
// 顶部平坦带轻微凹陷、圆润倒角，底部外扩并贴合桌面；波纹从顶部向底部逐渐增强。

import { smax, smin } from '../geometry/sdf.js';
import { smoothstep } from '../math.js';
import { material } from './palette.js';
import { SphereCollider, PlaneCollider, easeInOut } from './actuators.js';

const H = 0.5, RB = 0.47, RT = 0.33, LOBES = 12;

function baseRadius(y) {
  const t = Math.min(Math.max(y / H, 0), 1);
  // 上窄下宽：侧壁向下逐渐扩张，底部轻微外翻
  return RT + (RB - RT) * Math.pow(1 - t, 1.25) + 0.024 * Math.exp(-Math.max(y, 0) / 0.048);
}
function amplitude(y) {
  const t = Math.min(Math.max(y / H, 0), 1);
  return 0.043 + 0.057 * Math.pow(1 - t, 1.15);
}

export function dessertSDF(x, y, z) {
  const r = Math.hypot(x, z);
  const th = Math.atan2(z, x);
  const R = baseRadius(y), A = amplitude(y);
  const c = Math.cos(LOBES * th), s = Math.sin(LOBES * th);
  const rad = R * (1 + A * c);
  // 距离修正：考虑 θ 方向与 y 方向的半径变化率（梯度归一化）
  const dRdth = -R * A * LOBES * s;
  const dRdy = (baseRadius(y + 1e-3) - baseRadius(y - 1e-3)) / 2e-3;
  // 限制角向导数的有效范围，中心平台不受侧壁波纹影响。
  const side = (r - rad) / Math.sqrt(1 + (dRdth / Math.max(r, R * 0.85)) ** 2 + dRdy * dRdy);
  // 顶部：中心轻微下凹
  const dip = 0.009 * Math.max(0, 1 - (r / RT) ** 2);
  const top = y - (H - dip);
  let d = smax(side, top, 0.126);       // 圆润顶部倒角
  d = smax(d, -y, 0.038);              // 底面贴合桌面
  return d;
}

export const dessertSpec = () => ({
  sdf: dessertSDF,
  bmin: [-0.58, 0, -0.58], bmax: [0.58, H + 0.02, 0.58],
  renderStep: 0.0105,
  cell: 0.085,
  // 内部少量乳白组织：不需要（甜品为纯净凝胶）；气泡
  bubbles: { count: 52, rmin: 0.0025, rmax: 0.012, depth: 0.019, seed: 11 },
  stiffFn: (x, y) => 1.0 + 0.25 * smoothstep(0.15, 0, y), // 底部略硬（模拟桌面附着的致密层）
  height: H,
});
export default {
  key: 'dessert', label: 'Dessert', number: '048', modelId: 3,
  title: 'Dessert Jelly',
  description: 'A classic fluted jelly dessert, freshly unmoulded. Press it, stretch it, and watch the ripples settle.',
  inside: {
    Shape: 'Cylindrical SDF: r = baseRadius(y) · (1 + amplitude(y) · cos(12θ)), gradient-normalised, with a rounded top bevel, a soft central dip and a flared foot clipped flat against the table. Twelve flutes deepen from top to bottom.',
    Colour: 'Pure single-layer gel: RGB Beer–Lambert absorption from the live thickness buffer, screen-space refraction of the studio floor, a few trapped bubbles and a colour-tinted transmitted shadow.',
    Simulation: 'XPBD shape matching + signed-volume constraints on a 5-tet lattice whose bottom layer sits exactly on the floor; floor friction pins the base while the top lags behind.',
    Interaction: 'Poke drives a kinematic sphere into the top, Squish lowers a horizontal press plate and lets volume preservation bulge the sides, Wobble applies a short height-weighted lateral impulse. Grab the top to lift it.',
  },
  defaults: { firmness: 0.32, damping: 0.22, glow: 0.4 },
  showGlow: false,
  camera: { az: 0.5, el: 0.42, fill: 0.5 },
  palettes: [
    { name: 'Berry', swatch: ['#f5bac6', '#d989a0'], ...material({ shell: '#f5bac6', scatter: '#f5bac6', ref: 0.73, scatterK: 0.26, neutral: 0.045 }) },
    { name: 'Vanilla', swatch: ['#f7e2af', '#d7b570'], ...material({ shell: '#f7e2af', scatter: '#f7e2af', ref: 0.73, scatterK: 0.26, neutral: 0.045 }) },
    { name: 'Grape', swatch: ['#d3e9bc', '#9dc18b'], ...material({ shell: '#d3e9bc', scatter: '#d3e9bc', ref: 0.73, scatterK: 0.26, neutral: 0.045 }) },
    { name: 'Blueberry', swatch: ['#cfcbea', '#9995c5'], ...material({ shell: '#cfcbea', scatter: '#cfcbea', ref: 0.73, scatterK: 0.26, neutral: 0.045 }) },
  ],
  actions: [{ id: 'poke', label: 'Poke', primary: true }, { id: 'squish', label: 'Squish' }, { id: 'wobble', label: 'Wobble' }],
  readoutLabels: ['MASS', 'VOLUME', 'HEIGHT', 'WIDTH'],

  build() {
    return { main: dessertSpec(), parts: () => [], trackers: {} };
  },

  createController(app) {
    const { world } = app;
    const body = world.bodies[0];
    let pokeT = -1, squishT = -1, wobT = -1, wobDir = [1, 0];
    let poker = null, press = null;
    const remove = (c) => { const i = world.colliders.indexOf(c); if (i >= 0) world.colliders.splice(i, 1); };
    return {
      action(id) {
        if (id === 'poke') { pokeT = 0; if (!poker) { poker = new SphereCollider(body, [0, 1, 0], 0.11); world.colliders.push(poker); } }
        if (id === 'squish') { squishT = 0; if (!press) { press = new PlaneCollider(body, 1); world.colliders.push(press); } }
        if (id === 'wobble') { wobT = 0; const a = Math.random() * Math.PI * 2; wobDir = [Math.cos(a), Math.sin(a)]; }
      },
      update(dt) {
        const bb = world.bounds(body);
        if (pokeT >= 0 && poker) {
          pokeT += dt;
          // 短促的局部向下按压：0.14 s 压入 0.13，随即抬起
          const cx = (bb.min[0] + bb.max[0]) / 2, cz = (bb.min[2] + bb.max[2]) / 2;
          let depth;
          if (pokeT < 0.14) depth = 0.13 * easeInOut(pokeT / 0.14);
          else if (pokeT < 0.2) depth = 0.13;
          else depth = 0.13 * (1 - easeInOut((pokeT - 0.2) / 0.1));
          poker.c[0] = cx; poker.c[2] = cz;
          poker.c[1] = H + poker.r - depth;
          if (pokeT > 0.32) { remove(poker); poker = null; pokeT = -1; }
        }
        if (squishT >= 0 && press) {
          squishT += dt;
          // 水平压板：0.5 s 压到 55% 高度，保持 0.45 s 后迅速释放
          let y;
          if (squishT < 0.5) y = H + 0.03 - (H * 0.45 + 0.03) * easeInOut(squishT / 0.5);
          else y = H * 0.55;
          press.y = y;
          if (squishT > 0.95) { remove(press); press = null; squishT = -1; }
        }
        if (wobT >= 0) {
          wobT += dt;
          // 侧面短暂横向冲量（按高度加权），底部由桌面摩擦约束
          if (wobT < 0.05) {
            for (let n = body.n0; n < body.n1; n++) {
              const h = Math.max(world.x[n * 3 + 1], 0) / H;
              const k = 2.6 * Math.pow(h, 1.3) * dt / 0.05;
              world.v[n * 3] += wobDir[0] * k; world.v[n * 3 + 2] += wobDir[1] * k;
            }
          } else wobT = -1;
        }
        // 动作执行中（含等待与保持阶段）禁止休眠。
        return pokeT >= 0 || squishT >= 0 || wobT >= 0;
      },
      reset() { if (poker) remove(poker); if (press) remove(press); poker = press = null; pokeT = squishT = wobT = -1; },
      readouts() {
        const bb = world.bounds(body);
        return [
          { v: Math.round(app.massGrams).toLocaleString('en-US').replace(/,/g, ' '), u: 'g' },
          { v: (app.volumeRatio() * 100).toFixed(1), u: '%' },
          { v: ((bb.max[1] - Math.max(bb.min[1], 0)) * app.unitCm).toFixed(1), u: 'cm' },
          { v: (Math.max(bb.max[0] - bb.min[0], bb.max[2] - bb.min[2]) * app.unitCm).toFixed(1), u: 'cm' },
        ];
      },
    };
  },
};