// postprocess.wgsl — HDR → Khronos PBR Neutral Tone Mapping → 显示颜色空间
// 若画布格式为 *-srgb，硬件自动编码；否则在此手动进行线性 → sRGB 编码（避免重复 Gamma）。

struct PostU { exposure: f32, srgbOut: f32, outputSize: vec2f }
@group(0) @binding(0) var hdr: texture_2d<f32>;
@group(0) @binding(1) var<uniform> P: PostU;

struct FSOut { @builtin(position) pos: vec4f, @location(0) uv: vec2f }
@vertex fn vs_full(@builtin(vertex_index) vi: u32) -> FSOut {
  var o: FSOut;
  let p = vec2f(f32((vi << 1u) & 2u), f32(vi & 2u));
  o.pos = vec4f(p * 2.0 - 1.0, 0.0, 1.0);
  o.uv = vec2f(p.x, 1.0 - p.y);
  return o;
}

fn tonemapNeutral(c0: vec3f) -> vec3f {
  let startCompression = 0.8 - 0.04;
  let desaturation = 0.15;
  let x = min(c0.r, min(c0.g, c0.b));
  let offset = select(0.04, x - 6.25 * x * x, x < 0.08);
  var color = c0 - offset;
  let peak = max(color.r, max(color.g, color.b));
  if (peak < startCompression) { return color; }
  let d = 1.0 - startCompression;
  let newPeak = 1.0 - d * d / (peak + d - startCompression);
  color *= newPeak / peak;
  let g = 1.0 - 1.0 / (desaturation * (peak - newPeak) + 1.0);
  return mix(color, vec3f(newPeak), g);
}

fn toSRGB(c: vec3f) -> vec3f {
  let lo = c * 12.92;
  let hi = 1.055 * pow(max(c, vec3f(0.0)), vec3f(1.0 / 2.4)) - 0.055;
  return select(hi, lo, c <= vec3f(0.0031308));
}

// 在线性 HDR 空间按像素覆盖面积合并，再执行色调映射。
// 1.5 倍与非整数视口都需计算边界权重，避免相机移动时隔列明暗交替。
fn resolveHDR(pixel: vec2f) -> vec3f {
  let size = vec2f(textureDimensions(hdr));
  if (all(size == P.outputSize)) { return textureLoad(hdr, vec2i(pixel), 0).rgb; }
  let span = size / P.outputSize;
  let start = pixel * span;
  let end = min(size, (pixel + 1.0) * span);
  var sum = vec3f(0);
  for (var y = i32(start.y); y < i32(ceil(end.y)); y++) {
    for (var x = i32(start.x); x < i32(ceil(end.x)); x++) {
      let p = vec2f(f32(x), f32(y));
      let weight = min(end, p + 1.0) - max(start, p);
      sum += textureLoad(hdr, vec2i(x,y), 0).rgb * weight.x * weight.y;
    }
  }
  return sum / (span.x * span.y);
}

@fragment fn fs_post(in: FSOut) -> @location(0) vec4f {
  let c = resolveHDR(floor(in.pos.xy)) * P.exposure;
  var m = tonemapNeutral(max(c, vec3f(0.0)));
  if (P.srgbOut < 0.5) { m = toSRGB(clamp(m, vec3f(0.0), vec3f(1.0))); }
  // 轻微抖动，避免浅色背景出现色带
  let n = fract(sin(dot(in.pos.xy, vec2f(12.9898, 78.233))) * 43758.5453) - 0.5;
  m += n / 255.0;
  return vec4f(m, 1.0);
}
