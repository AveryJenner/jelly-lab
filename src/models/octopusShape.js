// 圆润的外套膜与八条独立卷曲的短腕，正面朝 +z。
import { ellipsoid, variableRadiusCurve, smin, smax } from '../geometry/sdf.js';
import { rng, smoothstep } from '../math.js';

export const ARM_COUNT = 8;
const R = rng(42);
// 每条腕的个体差异：长度、侧向弯曲、卷曲量、扭转方向
export const ARMS = [];
for (let i = 0; i < ARM_COUNT; i++) {
  const base = ((i + 0.5) / ARM_COUNT) * Math.PI * 2 + (R() - 0.5) * 0.18;
  ARMS.push({
    angle: base,
    length: 0.715 + R() * 0.09,
    sway: (R() - 0.5) * 0.49,            // 平贴桌面部分的侧向弯曲（弧度）
    curl: 0.71 + R() * 0.15,            // 外侧三分之一的卷曲总角（×π）
    twist: (i % 2 ? 1 : -1) * (0.38 + R() * 0.28),
    delay: R() * 0.25,
    flat: 0.57 + (R() - 0.5) * 0.06,     // 平贴段比例
  });
}

export const armRadius = (s) => 0.076 * Math.pow(1 - s, 0.84) + 0.047;
export const ARM_SAMPLES = 40;

// 生成腕的中心线与局部坐标系。curlScale 控制卷曲程度（动作驱动时改变）。
// 返回 {P, T, B, Nd, r, s}：T 切线，B 侧向，Nd 背侧方向（平贴时朝上）。
export function armFrame(a, curlScale = 1, liftScale = 1) {
  const n = ARM_SAMPLES, L = a.length;
  const P = [], T = [], B = [], Nd = [], r = [], S = [];
  const r0 = 0.18;
  let x = Math.cos(a.angle) * r0, z = Math.sin(a.angle) * r0, y = 0.12;
  let heading = a.angle;
  const flatEnd = a.flat * (1 - 0.12 * (curlScale - 1));
  const phiTotal = a.curl * Math.PI * curlScale;
  let phi = 0;
  const ds = L / n;
  let fx = 0, fz = 0;
  for (let i = 0; i <= n; i++) {
    const s = i / n;
    const rad = armRadius(s);
    let dx, dy, dz, bx, bz, nx, ny, nz;
    if (s <= flatEnd) {
      // 平贴段：在水平面内带侧向弯曲，中心高度从身体下方过渡到腕半径（贴桌面）
      heading = a.angle + a.sway * s;
      dx = Math.cos(heading); dy = 0; dz = Math.sin(heading);
      bx = -dz; bz = dx; nx = 0; ny = 1; nz = 0;
      fx = dx; fz = dz;
    } else {
      // 卷曲段：在竖直平面内向上、向内（背侧）卷成圆环，曲率向腕尖增大（螺旋收紧）
      const u = (s - flatEnd) / (1 - flatEnd);
      const kappaMean = phiTotal / ((1 - flatEnd) * L);
      const kappa = kappaMean * (0.59 + 0.82 * u) * liftScale;
      phi += kappa * ds;
      const c = Math.cos(phi), sn = Math.sin(phi);
      dx = fx * c; dy = sn; dz = fz * c;
      bx = -fz; bz = fx;
      nx = -fx * sn; ny = c; nz = -fz * sn;
    }
    P.push([x, y, z]); T.push([dx, dy, dz]); B.push([bx, 0, bz]); Nd.push([nx, ny, nz]); r.push(rad); S.push(s);
    // 推进
    x += dx * ds; z += dz * ds;
    if (s <= flatEnd) {
      const target = armRadius(s + 1 / n) + 0.004;
      y += (target - y) * Math.min(1, 0.35 + s * 2);
    } else y += dy * ds;
  }
  return { P, T, B, Nd, r, S };
}

// 扭转角：沿腕逐渐增加，使吸盘面朝外翻
export const twistAt = (a, s) => a.twist * smoothstep(0.3, 0.78, s);

const armSdfs = ARMS.map((a) => {
  const f = armFrame(a);
  return variableRadiusCurve(f.P, f.r, 0.12);
});

// 两个圆截面体构成大头和软底座，五官随静止空间一起形变。
const crown = ellipsoid([0, .15, 0], [.406, .155, .395]);
const mantle = ellipsoid([0, .473, -.018], [.443, .397, .413]);
export function octoBody(x, y, z) {
  return smin(crown(x,y,z), mantle(x,y,z), .104);
}

export function octopusSDF(x, y, z) {
  let d = octoBody(x, y, z);
  let da = 1e9;
  for (let i = 0; i < ARM_COUNT; i++) da = Math.min(da, armSdfs[i](x, y, z));
  d = smin(d, da, 0.09);    // 腕根与身体之间的蹼状融合
  d = smax(d, -y, 0.016);
  return d;
}

// 区域标签：距中心较远处按最近的腕分配 1..8，使相邻腕在物理网格中彼此分离
export function octoLabel(x, y, z) {
  const rr = Math.hypot(x, z);
  if (rr < 0.36) return 0;
  let best = 1e9, bi = 0;
  for (let i = 0; i < ARM_COUNT; i++) { const d = armSdfs[i](x, y, z); if (d < best) { best = d; bi = i; } }
  // 只有真正属于腕的区域才分配腕标签；头部等身体区域保持 0，避免形成孤立的悬挂单元
  if (y > 0.3 && rr < 0.55) return 0;
  if (octoBody(x,y,z) < best - 0.01) return 0;
  return bi + 1;
}

// 最近腕参数（用于白腕色素、卷曲驱动、刚度）
export function armParam(x, y, z, frames) {
  let best = 1e9, bi = -1, bs = 0, bk = 0;
  for (let i = 0; i < ARM_COUNT; i++) {
    const f = frames[i];
    for (let k = 0; k < f.P.length; k++) {
      const p = f.P[k];
      const d = (x - p[0]) ** 2 + (y - p[1]) ** 2 + (z - p[2]) ** 2;
      if (d < best) { best = d; bi = i; bk = k; bs = f.S[k]; }
    }
  }
  return { arm: bi, k: bk, s: bs, dist: Math.sqrt(best) };
}

// 单一圆形夹心，外部保留透明边缘。
export const octoCoreSDF = ellipsoid([0, .444, -.05], [.292, .265, .26]);
