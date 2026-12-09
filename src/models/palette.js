// palette.js — 由"给定厚度下的透射颜色"反推 Beer-Lambert 吸收系数
// σ = −ln(T) / t_ref，使厚度 t_ref 处的透射色等于设计色；更厚 → 更浓郁，更薄 → 更清透。
import { hexToLinear } from './math.js';

export function sigmaFrom(hex, tRef) {
  return hexToLinear(hex).map((c) => -Math.log(Math.max(c, 0.003)) / tRef);
}

// 构造完整材质参数
export function material(o) {
  const lin = (h) => (typeof h === 'string' ? hexToLinear(h) : h);
  const absorb = sigmaFrom(o.shell, o.ref ?? 0.3);
  return {
    absorb,
    neutral: o.neutral ?? 0.25,
    coreAbs: o.coreAbs ?? [6, 6, 5.5],
    coreK: o.coreK ?? 7,
    coreCol: lin(o.core ?? [0.9, 0.9, 0.9]),
    scatter: lin(o.scatter ?? o.shell),
    scatterK: o.scatterK ?? 0.9,
    dark: lin(o.dark ?? [0.05, 0.05, 0.05]),
    darkAbs: o.darkAbs ?? 1.0,
    light: lin(o.light ?? [0.9, 0.9, 0.9]),
    lightAbs: o.lightAbs ?? 1.0,
    sucker: lin(o.sucker ?? '#f4e6d4'),
    drop: sigmaFrom(o.drop ?? o.shell, (o.ref ?? 0.3) * 2.5),
    fish: sigmaFrom('#f5a524', 0.12),
    ior: o.ior ?? 1.38,
    tint: absorb.map((s) => Math.exp(-s * 0.12)),
  };
}
