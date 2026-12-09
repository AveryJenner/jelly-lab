// shadow.wgsl — 光源空间的三个通道
// 1) vs_light（仅深度）：主光阴影图，用于遮挡者搜索（PCSS 半影）与凝胶内部的光程估计
// 2) fs_lightThick：加性混合累积 Σ(背面距离) − Σ(正面距离) = 光线穿过的凝胶总厚度
//    R = 全部凝胶厚度，G = 内核厚度。用于 Beer-Lambert 彩色透射阴影（厚处更深、薄鳍更浅）
// 3) vs_below（仅深度）：自下而上的正交高度图，供地面接触 AO 与颜色渗透使用

@vertex fn vs_light(@builtin(vertex_index) vi: u32) -> VOut { return fetchVertex(vi, F.lightViewProj); }
@vertex fn vs_below(@builtin(vertex_index) vi: u32) -> VOut { return fetchVertex(vi, F.belowViewProj); }

@fragment fn fs_lightThick(in: VOut, @builtin(front_facing) ff: bool) -> @location(0) vec4f {
  // 相对参考平面的距离，减小 fp16 累积误差
  let d = in.pos.z * F.lightDir.w - F.params2.x;
  let s = select(1.0, -1.0, ff);
  if (in.mat == M_CORE) { return vec4f(0.0, s * d, 0.0, 0.0); }
  return vec4f(s * d, 0.0, 0.0, 0.0);
}
