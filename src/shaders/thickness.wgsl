// thickness.wgsl — 相机视角的凝胶厚度
// 关闭深度测试、双面绘制、加性混合：thickness = Σ(背面线性深度) − Σ(正面线性深度)
// 对多个封闭网格（交叠的章鱼腕、尾鳍与身体）只累积真实介质区间，不会把空气间隙计入厚度。
// R = 全部凝胶厚度，G = 乳白/深色内核厚度。深度相对参考值以降低 fp16 误差。

@vertex fn vs_main(@builtin(vertex_index) vi: u32) -> VOut { return fetchVertex(vi, F.viewProj); }

@fragment fn fs_thick(in: VOut, @builtin(front_facing) ff: bool) -> @location(0) vec4f {
  let d = in.vdepth - F.camPos.w;
  let s = select(1.0, -1.0, ff);
  if (in.mat == M_CORE) { return vec4f(0.0, s * d, 0.0, 0.0); }
  return vec4f(s * d, 0.0, 0.0, 0.0);
}

// Show mesh：四面体边线叠加（节点缓冲直接作为顶点缓冲）
struct LOut { @builtin(position) pos: vec4f, @location(0) h: f32 }
@vertex fn vs_lines(@location(0) p: vec4f) -> LOut {
  var o: LOut; o.pos = F.viewProj * vec4f(p.xyz, 1.0); o.h = p.y; return o;
}
@fragment fn fs_lines(in: LOut) -> @location(0) vec4f {
  return vec4f(0.09, 0.13, 0.17, 0.42);
}
