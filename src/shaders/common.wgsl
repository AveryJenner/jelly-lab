// common.wgsl — 所有渲染 Shader 共享的结构、绑定与工具函数（由 renderer.js 拼接在各 Shader 前）
// 坐标空间：世界空间 Y 向上；view 为右手相机空间（看向 −Z）；所有颜色均为线性 HDR。

struct Frame {
  viewProj: mat4x4f,
  view: mat4x4f,
  invViewProj: mat4x4f,
  lightViewProj: mat4x4f,   // 主光（Key Light）正交投影
  belowViewProj: mat4x4f,   // 自下而上的正交高度图（接触 AO）
  camPos: vec4f,            // xyz 相机位置，w = 厚度参考深度
  lightDir: vec4f,          // xyz 指向主光，w = 光源正交深度范围
  screen: vec4f,            // 宽、高、1/宽、1/高
  params: vec4f,            // x 时间, y Internal glow, z 模型编号, w 白腕进度
  params2: vec4f,           // x 光源参考距离, y IOR, z 曝光, w 高度图深度范围
  absorb: vec4f,            // 外壳 RGB 吸收系数 σa（每单位厚度）, w = 中性散射消光
  coreAbs: vec4f,           // 内核 RGB 消光系数, w = 内核散射强度
  coreCol: vec4f,           // 内核反照率颜色, w = 内核高光柔化
  scatter: vec4f,           // 外壳散射颜色, w = 散射强度
  dark: vec4f,              // 深色色素（表面色）, w = 吸收倍率
  light: vec4f,             // 浅色色素（腹部/白斑）, w = 吸收倍率
  sucker: vec4f,            // 吸盘颜色
  drop: vec4f,              // 附属液滴 σa
  fish: vec4f,              // 小鱼 σa
  fillDir: vec4f,           // 补光方向
  rimDir: vec4f,            // 轮廓光方向
  lightInfo: vec4f,         // 光源正交投影中心 xyz、半尺寸
  belowInfo: vec4f,         // 高度图中心 xz、半尺寸、近平面高度
  tint: vec4f,              // 地面颜色渗透用的凝胶色（线性）
}

@group(0) @binding(0) var<uniform> F: Frame;
@group(0) @binding(1) var<storage, read> skinned: array<vec4f>;  // 每顶点 2 个：位置、法线
@group(0) @binding(2) var<storage, read> attrs: array<vec4f>;    // 每顶点 3 个：静止位置+材质、静止法线+AO、扩展属性

@group(1) @binding(0) var sceneColor: texture_2d<f32>;
@group(1) @binding(1) var sceneZ: texture_2d<f32>;
@group(1) @binding(2) var thickTex: texture_2d<f32>;
@group(1) @binding(3) var shadowMap: texture_depth_2d;
@group(1) @binding(4) var lightThick: texture_2d<f32>;
@group(1) @binding(5) var belowMap: texture_depth_2d;
@group(1) @binding(6) var linSamp: sampler;
@group(1) @binding(7) var cmpSamp: sampler_comparison;

const PI = 3.14159265;
// 材质 ID
const M_SHELL = 0; const M_CORE = 1; const M_DROP = 2; const M_FISH = 3;
const M_EYE = 10; const M_SUCKER = 12; const M_TOOTH = 13; const M_BUBBLE = 14; const M_STOMACH = 15;

struct VOut {
  @builtin(position) pos: vec4f,
  @location(0) wp: vec3f,
  @location(1) nrm: vec3f,
  @location(2) rest: vec3f,
  @location(3) @interpolate(flat) mat: i32,
  @location(4) restN: vec3f,
  @location(5) ao: f32,
  @location(6) extra: vec4f,
  @location(7) vdepth: f32,
}

fn fetchVertex(vi: u32, vp: mat4x4f) -> VOut {
  var o: VOut;
  let p = skinned[vi * 2u].xyz;
  let n = skinned[vi * 2u + 1u].xyz;
  let a = attrs[vi * 3u];
  let b = attrs[vi * 3u + 1u];
  o.pos = vp * vec4f(p, 1.0);
  o.wp = p; o.nrm = n; o.rest = a.xyz; o.mat = i32(a.w + 0.5);
  o.restN = b.xyz; o.ao = b.w; o.extra = attrs[vi * 3u + 2u];
  o.vdepth = -(F.view * vec4f(p, 1.0)).z;
  return o;
}

// ---------------- 噪声 ----------------
fn hash31(p: vec3f) -> f32 {
  var q = fract(p * 0.1031);
  q += dot(q, q.zyx + 31.32);
  return fract((q.x + q.y) * q.z);
}
fn hash33(p: vec3f) -> vec3f {
  var q = fract(p * vec3f(0.1031, 0.1030, 0.0973));
  q += dot(q, q.yxz + 33.33);
  return fract((q.xxy + q.yxx) * q.zyx);
}
fn vnoise(p: vec3f) -> f32 {
  let i = floor(p); let f = fract(p);
  let u = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(hash31(i), hash31(i + vec3f(1, 0, 0)), u.x), mix(hash31(i + vec3f(0, 1, 0)), hash31(i + vec3f(1, 1, 0)), u.x), u.y),
             mix(mix(hash31(i + vec3f(0, 0, 1)), hash31(i + vec3f(1, 0, 1)), u.x), mix(hash31(i + vec3f(0, 1, 1)), hash31(i + vec3f(1, 1, 1)), u.x), u.y), u.z);
}
fn fbm(p: vec3f) -> f32 { return 0.5 * vnoise(p) + 0.27 * vnoise(p * 2.03 + 7.1) + 0.14 * vnoise(p * 4.1 + 3.3); }
// Worley：返回最近特征点距离
fn worley(p: vec3f) -> f32 {
  let i = floor(p); var d = 9.0;
  for (var z = -1; z <= 1; z++) { for (var y = -1; y <= 1; y++) { for (var x = -1; x <= 1; x++) {
    let c = i + vec3f(f32(x), f32(y), f32(z));
    let q = c + hash33(c);
    d = min(d, length(q - p));
  } } }
  return d;
}

// ---------------- PBR ----------------
fn D_GGX(NoH: f32, a: f32) -> f32 { let a2 = a * a; let d = NoH * NoH * (a2 - 1.0) + 1.0; return a2 / (PI * d * d + 1e-7); }
fn V_Smith(NoV: f32, NoL: f32, a: f32) -> f32 {
  let k = a * 0.5;
  return 0.25 / ((NoV * (1.0 - k) + k) * (NoL * (1.0 - k) + k) + 1e-5);
}
fn F_Schlick(f0: f32, VoH: f32) -> f32 { return f0 + (1.0 - f0) * pow(1.0 - VoH, 5.0); }
fn specGGX(N: vec3f, V: vec3f, L: vec3f, rough: f32, f0: f32) -> f32 {
  let H = normalize(V + L);
  let NoL = max(dot(N, L), 0.0); let NoV = max(dot(N, V), 1e-3);
  let a = rough * rough;
  return D_GGX(max(dot(N, H), 0.0), a) * V_Smith(NoV, NoL, a) * F_Schlick(f0, max(dot(V, H), 0.0)) * NoL;
}

// ---------------- 程序化摄影棚环境 ----------------
// 灯光与柔光箱在世界空间固定，环境反射与相机视角一致。
fn rectLight(d: vec3f, c: vec3f, up0: vec3f, hw: f32, hh: f32, soft: f32) -> f32 {
  let cd = dot(d, c);
  if (cd <= 0.05) { return 0.0; }
  let r = normalize(cross(up0, c));
  let u = cross(c, r);
  let q = vec2f(dot(d, r), dot(d, u)) / cd;       // 投影到柔光箱平面（gnomonic）
  let s = max(soft, 0.002);
  let mx = smoothstep(hw + s, hw - s, abs(q.x));
  let my = smoothstep(hh + s, hh - s, abs(q.y));
  return mx * my;
}
fn studioEnv(d: vec3f, rough: f32) -> vec3f {
  let soft = 0.02 + rough * 0.9;
  // 暖色基底：顶部略亮，下方为地面反射
  var c = mix(vec3f(0.42, 0.39, 0.35), vec3f(0.74, 0.71, 0.66), smoothstep(-0.15, 0.7, d.y));
  if (d.y < 0.0) { c = mix(c, vec3f(0.62, 0.58, 0.51), smoothstep(0.0, -0.25, d.y)); }
  // 深色区域塑造轮廓（左右两侧的黑旗）
  let flag = smoothstep(0.55, 0.9, abs(dot(d, normalize(vec3f(1.0, 0.0, -0.3))))) * smoothstep(-0.1, 0.3, d.y);
  c *= 1.0 - 0.55 * flag;
  // 大型主柔光箱（左上前）
  c += vec3f(5.4, 5.32, 5.26) * rectLight(d, F.lightDir.xyz, vec3f(0.0, 1.0, 0.0), 0.57, 0.18, soft * 0.86 + 0.01);
  // 狭长条形灯（后上方轮廓光）
  c += vec3f(4.2, 4.4, 4.65) * rectLight(d, F.rimDir.xyz, vec3f(0.0, 1.0, 0.0), 0.07, 0.6, soft * 0.8 + 0.01);
  // 右前补光卡
  c += vec3f(1.5, 1.45, 1.38) * rectLight(d, F.fillDir.xyz, vec3f(0.0, 1.0, 0.0), 0.32, 0.16, soft * 1.12);
  return c;
}

// 光源空间投影
fn toLight(p: vec3f) -> vec3f {
  let c = F.lightViewProj * vec4f(p, 1.0);
  return vec3f(c.x * 0.5 + 0.5, 0.5 - c.y * 0.5, c.z);
}

// 主光穿过凝胶到达 p 的路径长度（世界单位）：p 的光源深度 − 阴影图中第一层表面深度
fn lightPathLength(p: vec3f) -> f32 {
  let l = toLight(p);
  let dim = vec2f(textureDimensions(shadowMap));
  var acc = 0.0;
  var offs = array<vec2f, 5>(vec2f(0, 0), vec2f(1.5, 0.5), vec2f(-0.5, 1.5), vec2f(-1.5, -0.5), vec2f(0.5, -1.5));
  for (var i = 0; i < 5; i++) {
    let o = offs[i];
    let uv = clamp(l.xy + o / dim, vec2f(0.0), vec2f(0.9999));
    let z = textureLoad(shadowMap, vec2i(uv * dim), 0);
    acc += max(l.z - z, 0.0);
  }
  return acc / 5.0 * F.lightDir.w;
}
