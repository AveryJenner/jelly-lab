// ground.wgsl — 无限延伸摄影棚地面 + 无缝背景（全屏三角形，逐像素与 y=0 平面求交）
// 输出：HDR 场景颜色、线性深度（供折射遮挡判断）、硬件深度（frag_depth）
// 地面：暖中性色 + 轻微粗糙度变化、柔和漫反射、PCSS 软阴影（Beer-Lambert 彩色透射）、
//       基于自下而上高度图的接触 AO 与凝胶颜色渗透；远处平滑融入背景，无可见地平线。

struct FSOut { @builtin(position) pos: vec4f, @location(0) uv: vec2f }
@vertex fn vs_full(@builtin(vertex_index) vi: u32) -> FSOut {
  var o: FSOut;
  let p = vec2f(f32((vi << 1u) & 2u), f32(vi & 2u));
  o.pos = vec4f(p * 2.0 - 1.0, 0.0, 1.0);
  o.uv = vec2f(p.x, 1.0 - p.y);
  return o;
}

struct GOut { @location(0) color: vec4f, @location(1) z: vec4f, @builtin(frag_depth) depth: f32 }

fn backdrop(rd: vec3f) -> vec3f {
  // #DDD4C3 → #EDE8DE 的柔和竖向渐变（线性空间）
  return mix(vec3f(0.70, 0.655, 0.575), vec3f(0.80, 0.765, 0.69), smoothstep(-0.05, 0.6, rd.y));
}

const POISSON = array<vec2f, 16>(
  vec2f(-0.94, -0.40), vec2f(0.95, -0.77), vec2f(-0.09, -0.93), vec2f(0.34, 0.29),
  vec2f(-0.92, 0.46), vec2f(-0.38, -0.08), vec2f(0.55, -0.24), vec2f(-0.17, 0.66),
  vec2f(0.79, 0.30), vec2f(0.10, -0.42), vec2f(-0.53, -0.71), vec2f(0.46, 0.84),
  vec2f(-0.69, 0.08), vec2f(0.98, -0.07), vec2f(0.19, 0.96), vec2f(-0.33, 0.33));

// 主光软阴影：遮挡者平均深度 → 半影半径；在半影内对凝胶光程厚度做 Beer-Lambert 透射平均
fn groundShadow(p: vec3f) -> vec3f {
  let l = toLight(p);
  if (l.x < 0.0 || l.y < 0.0 || l.x > 1.0 || l.y > 1.0) { return vec3f(1.0); }
  let dim = vec2f(textureDimensions(shadowMap));
  var poisson = POISSON;
  var bsum = 0.0; var bc = 0.0;
  for (var i = 0; i < 16; i++) {
    let uv = clamp(l.xy + poisson[i] * 0.03, vec2f(0.0), vec2f(0.9999));
    let z = textureLoad(shadowMap, vec2i(uv * dim), 0);
    if (z < l.z - 0.001) { bsum += z; bc += 1.0; }
  }
  if (bc < 0.5) { return vec3f(1.0); }
  let dist = (l.z - bsum / bc) * F.lightDir.w;
  // 大型柔光箱：半影随遮挡距离线性增长
  let rad = clamp(dist * 0.112 / (2.0 * F.lightInfo.w) + 0.0015, 0.0015, 0.045);
  var T = vec3f(0.0);
  let rot = hash31(p * 91.0) * 6.2831;
  let cr = cos(rot); let sr = sin(rot);
  for (var i = 0; i < 16; i++) {
    let o = poisson[i];
    let ro = vec2f(o.x * cr - o.y * sr, o.x * sr + o.y * cr);
    let th = textureSampleLevel(lightThick, linSamp, l.xy + ro * rad, 0.0).rg;
    let tt = max(th.x, 0.0); let tc = clamp(th.y, 0.0, tt);
    // 外壳吸收 + 内核消光 + 中性散射损失（折射使光线偏离直线传播）
    T += exp(-F.absorb.rgb * (tt - tc) * 1.32 - F.coreAbs.rgb * tc * 0.5 - (F.absorb.w * 0.67 + 1.05) * tt);
  }
  return T / 16.0;
}

fn belowHeight(xz: vec2f) -> f32 {
  let c = F.belowViewProj * vec4f(xz.x, 0.0, xz.y, 1.0);
  let uv = vec2f(c.x * 0.5 + 0.5, 0.5 - c.y * 0.5);
  if (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) { return 10.0; }
  let dim = vec2f(textureDimensions(belowMap));
  let z = textureLoad(belowMap, vec2i(uv * dim), 0);
  if (z >= 0.9999) { return 10.0; }
  return z * F.params2.w + F.belowInfo.w;
}

// 接触 AO：高度图上的圆盘采样，凝胶越低越近遮蔽越强（随形变实时更新）
fn contactAO(p: vec3f) -> vec2f {
  var poisson = POISSON;
  var occ = 0.0;
  let h0 = belowHeight(p.xz);
  for (var i = 0; i < 16; i++) {
    let r = 0.03 + 0.12 * f32(i) / 15.0;
    let h = belowHeight(p.xz + poisson[i] * r);
    occ += clamp(1.0 - h / (0.04 + r * 0.8), 0.0, 1.0);
  }
  occ /= 16.0;
  let contact = 1.0 - smoothstep(0.0, 0.035, h0);
  return vec2f(occ, contact);
}

@fragment fn fs_ground(in: FSOut) -> GOut {
  var o: GOut;
  let ndc = vec2f(in.uv.x * 2.0 - 1.0, 1.0 - in.uv.y * 2.0);
  let p0 = F.invViewProj * vec4f(ndc, 0.0, 1.0);
  let p1 = F.invViewProj * vec4f(ndc, 1.0, 1.0);
  let ro = p0.xyz / p0.w;
  let rd = normalize(p1.xyz / p1.w - ro);
  let bgc = backdrop(rd);
  if (rd.y > -1e-4) {
    o.color = vec4f(bgc, 1.0); o.z = vec4f(1e4); o.depth = 1.0;
    return o;
  }
  let t = -ro.y / rd.y;
  let hit = ro + rd * t;
  // 地面材质：极轻微的粗糙度/明度变化
  let n1 = fbm(vec3f(hit.xz * 2.2, 0.5));
  let n2 = vnoise(vec3f(hit.xz * 31.0, 1.7));
  let albedo = vec3f(0.80, 0.748, 0.66) * (0.975 + 0.04 * n1 + 0.012 * n2);
  let sh = groundShadow(hit);
  let ao = contactAO(hit);
  let L = F.lightDir.xyz;
  let key = vec3f(0.81, 0.78, 0.74) * max(L.y, 0.0) * sh;
  let fill = vec3f(0.08, 0.08, 0.085) * max(F.fillDir.y, 0.0);
  let amb = vec3f(0.289, 0.278, 0.269) * (1.0 - 0.65 * ao.x) * (1.0 - 0.62 * ao.y);
  // 颜色渗透：接触区域带上凝胶的颜色
  let bleed = mix(vec3f(1.0), F.tint.rgb, clamp(ao.x * 0.78, 0.0, 0.54));
  var col = albedo * (key + fill + amb) * bleed;
  // 非常微弱的光泽（粗糙地面上的主光高光）
  let V = -rd;
  col += vec3f(0.6) * specGGX(vec3f(0, 1, 0), V, L, 0.75, 0.03) * sh * 0.25;
  // 远处平滑过渡到背景
  let fade = smoothstep(3.5, 13.0, t) ;
  col = mix(col, bgc, fade);
  o.color = vec4f(col, 1.0);
  let clip = F.viewProj * vec4f(hit, 1.0);
  o.depth = clamp(clip.z / clip.w, 0.0, 0.99999);
  o.z = vec4f(-(F.view * vec4f(hit, 1.0)).z);
  return o;
}
