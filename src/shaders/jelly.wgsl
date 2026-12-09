// jelly.wgsl — 双层透明凝胶材质 + 附件（眼睛、吸盘、牙齿、气泡、胃中小鱼）
//
// fs_jelly（外层 Clear Gel Shell，正面）：
//   厚度：thickTex.r（全部凝胶），thickTex.g（内核），按视线与相机前向夹角修正为路径长度
//   折射：refract(−V, N, 1/IOR) 的屏幕空间偏移，深度遮挡检查 + 屏幕边缘回退
//   吸收：T = exp(−σ_shell·(t−t_core) − σ_core·t_core)（RGB 独立，Beer-Lambert）
//   散射：包裹漫反射 + 前向散射（HG 相函数）+ 背光透射，光程由阴影图估计（自阴影着色）
//   内层（Milky Gel Core）：由内部几何厚度积分得到的乳白/深色体积散射
//   高光：GGX + Smith + Schlick，Metallic = 0，粗糙度含低强度程序化噪声；程序化摄影棚环境反射
// fs_opaque：附件着色，渲染到背景通道，因此凝胶内部的附件会被折射与吸收后看见。

@vertex fn vs_main(@builtin(vertex_index) vi: u32) -> VOut { return fetchVertex(vi, F.viewProj); }

struct Pig { absMul: vec3f, surf: vec3f, surfA: f32, rough: f32 }

fn segDist(p: vec2f, a: vec2f, b: vec2f) -> f32 {
  let pa = p - a; let ba = b - a;
  let h = clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0);
  return length(pa - ba * h);
}

// ---------------- 色素：全部在静止空间计算，形变时不滑动 ----------------
fn pigDolphin(in: VOut) -> Pig {
  let p = in.rest;
  let u = p.x; let v = in.extra.y; let fin = in.extra.w;
  // 披肩下缘顺着背鳍根部下沉，后段收拢到尾柄。
  let x = (u + 0.045) / 0.293;
  let capeLine = 0.53 - 0.45 * exp(-x * x) - 1.05 * (1.0 - smoothstep(-0.73, -0.36, u));
  let wave = -0.24 + 0.055 * sin(9.0*u + 0.7) + 0.20 * smoothstep(0.18,0.62,u);
  let smile = 0.086 + 0.032 * (1.0 - smoothstep(0.586,0.781,u)) + 0.008 * smoothstep(0.78,0.962,u);
  let lip = p.y - smile;
  let jaw = smoothstep(0.52,0.69,u);
  let upper = smoothstep(-0.003,0.006,lip);
  let cape = mix(smoothstep(capeLine-0.10,capeLine+0.08,v),upper,jaw);
  let belly = mix(1.0-smoothstep(wave-0.07,wave+0.05,v),1.0-upper,jaw)*(1.0-fin);
  let mouth = (1.0-smoothstep(0.0016,0.0052,abs(lip))) * smoothstep(0.584,0.619,u) * (1.0-smoothstep(0.915,0.949,u));
  let stripe = (1.0-smoothstep(0.003,0.012,segDist(p.xy,vec2f(0.561,0.137),vec2f(0.38,0.061)))) * smoothstep(0.1,0.16,abs(p.z));
  let air = vec2f((p.x-0.431)*1.9,p.z);
  let blow = (1.0-smoothstep(0.020,0.031,length(air))) * smoothstep(0.016,0.026,length(air+vec2f(0.015,0))) * smoothstep(0.26,0.30,p.y);
  let ink = clamp(max(stripe*0.09,max(mouth,blow)),0.0,1.0);
  let mask = max(cape*(1.0-belly),fin*0.66);
  // 成组的浅色耙痕随皮肤一起变形。
  let rake = smoothstep(0.943,1.0,cos((u+0.46*p.y)*274.0)) * (1.0-smoothstep(0.028,0.061,abs(u+0.46*p.y+0.061))) * smoothstep(0.13,0.18,p.y) * (1.0-smoothstep(0.22,0.275,p.y));
  var g: Pig;
  g.absMul = vec3f(mix(0.76,F.dark.w,mask)*mix(1.0,0.19,belly));
  g.surf = mix(mix(F.dark.rgb,F.light.rgb,belly),vec3f(0.003,0.011,0.025),ink) + vec3f(0.094)*rake;
  g.surfA = mix(mix(0.05+0.35*mask,0.78,belly),0.94,ink)*(1.0-0.68*fin);
  g.rough = 0.014;
  return g;
}

fn pigOrca(in: VOut) -> Pig {
  let u = in.rest.x; let v = in.extra.y; let side = abs(in.extra.z); let fin = in.extra.w;
  // 乳白腹带向尾侧抬升成火焰形，在头部顺着嘴角收束。
  let q = (u + 0.366) / 0.187;
  let band = -0.43 + 0.77 * exp(-q*q) - 0.08*sin(u*7.0) + 0.36*smoothstep(0.2,0.63,u);
  let jawLine = 0.108 + 0.011 * (1.0-smoothstep(0.66,0.99,u));
  let edge = mix((v-band)*0.18,in.rest.y-jawLine,smoothstep(0.47,0.67,u));
  let ventral = (1.0-smoothstep(-0.009,0.006,edge)) * smoothstep(-0.74,-0.49,u);
  let dx = u - 0.506;
  let ep = vec2f(dx/0.129,(in.rest.y-0.249+dx*0.155)/0.036);
  let eyeMark = (1.0-smoothstep(0.91,1.02,length(ep))) * smoothstep(0.35,0.60,side);
  let white = max(ventral,eyeMark)*(1.0-fin);
  let sx = u + 0.247 - 0.125*side;
  let saddle = (1.0-smoothstep(0.68,1.1,length(vec2f(sx/0.115,(v-1.0)/0.4))))*(1.0-fin);
  let dark = (1.0-white)*(1.0-0.54*saddle);
  let air = vec2f((u-0.5)*1.85,in.rest.z);
  let blow = (1.0-smoothstep(0.023,0.031,length(air))) * smoothstep(0.017,0.026,length(air+vec2f(0.015,0))) * smoothstep(0.30,0.34,in.rest.y);
  var g: Pig;
  g.absMul = vec3f(mix(0.22,F.dark.w,dark) * (1.0-0.21*fin));
  g.surf = mix(mix(F.light.rgb,F.dark.rgb,dark),vec3f(0.008),blow);
  g.surfA = mix(mix(0.14+0.18*fin,0.88,white)+0.21*saddle,0.91,blow)*(1.0-0.28*fin);
  g.rough = 0.005;
  return g;
}



fn pigOcto(in: VOut) -> Pig {
  var g: Pig; g.absMul = vec3f(1.0); g.surf = F.dark.rgb; g.surfA = 0.0; g.rough = 0.0;
  let r = in.rest; let armS = in.extra.x;
  // 五官在静止空间绘制，贴随皮肤。限制在前侧，避免图案投到背面和腕上。
  let face = smoothstep(.215,.28,r.z) * (1.0 - smoothstep(.405,.46,r.z));
  let dx = abs(r.x);
  let smile = .393 - .010*sin(PI*clamp(dx/.039,0.0,1.0));
  let d = length(vec2f(max(0.0,dx-.039), r.y-smile));
  let ink = face*(1.0-smoothstep(.003,.0065,d));
  let cheek = .61 * face * (1.0-smoothstep(.32,1.1,length((vec2f(dx,r.y)-vec2f(.218,.373))/vec2f(.05,.023))));
  // 白腕：从腕尖向根部逐渐出现乳白半透明色素
  let p = F.params.w;
  var white = 0.0;
  if (armS > 0.0) {
    let edge = 1.08 - p * 1.25;
    white = smoothstep(edge, edge + 0.22, armS);
  }
  g.absMul = vec3f(mix(1.0, .2, white));
  g.surf = mix(mix(F.light.rgb, vec3f(1.0,.235,.395), cheek), vec3f(.010,.012,.018), ink);
  g.surfA = max(max(.74*white, .88*cheek), ink);
  g.rough = .018;
  return g;
}

fn pigDumbo(in: VOut) -> Pig {
  var g: Pig;
  let r = in.rest;
  let rad = length(r.xz);
  let rim = max(1.-smoothstep(.03,.166,r.y),smoothstep(.46,.686,rad));
  let wing = smoothstep(.28,.422,abs(r.x))*smoothstep(.467,.63,r.y);
  let warm = mix(F.dark.rgb,F.scatter.rgb,smoothstep(.2,.73,r.y));
  g.absMul = vec3f(mix(1.02,.34,rim));
  g.surf = mix(mix(warm,F.dark.rgb,wing),F.light.rgb,rim);
  g.surfA = .18 + .76*rim+.24*wing;
  g.rough = .016;
  return g;
}

fn pigNudi(in: VOut) -> Pig {
  var g: Pig;
  let r = in.rest;
  let gold = in.extra.y;
  let violet = in.extra.z;
  let side = in.extra.w;
  let edge = smoothstep(.05,.94,in.extra.x);
  // Small milky ovals in a staggered line along the dorsal ridge.
  let spots = array<vec3f,7>(vec3f(-.665,.008,.028),vec3f(-.512,.002,.031),
    vec3f(-.340,-.006,.035),vec3f(-.15,.006,.038),vec3f(.055,-.008,.039),
    vec3f(.247,.0,.041),vec3f(.427,.013,.036));
  var pearl = 0.;
  for(var i=0;i<7;i++){
    let spot = spots[i];
    let d = length((vec2f(r.x,side)-spot.xy)*vec2f(.86,1.));
    pearl = max(pearl,1.-smoothstep(.64*spot.z,1.26*spot.z,d));
  }
  pearl *= smoothstep(.20,.29,r.y);
  let body = mix(F.dark.rgb,F.light.rgb,edge);
  g.surf = mix(mix(mix(body,F.dark.rgb * vec3f(.77,.12,.75),violet),F.sucker.rgb,gold),vec3f(1.08,1.08,1.36),pearl);
  g.surfA = mix(mix(.25+.49*edge,.63,violet),.94,max(gold,pearl));
  g.absMul = vec3f((1.-.81*edge)*(1.-.93*gold));
  g.rough = 0.0;
  return g;
}


fn pigDessert(in: VOut) -> Pig {
  var g: Pig; g.absMul = vec3f(1.0 + 0.06 * (fbm(in.rest * 3.0) - 0.5)); g.surf = vec3f(0.0); g.surfA = 0.0; g.rough = 0.0;
  return g;
}

fn hgPhase(c: f32, gg: f32) -> f32 { let g2 = gg * gg; return (1.0 - g2) / (4.0 * PI * pow(1.0 + g2 - 2.0 * gg * c, 1.5)); }

@fragment fn fs_jelly(in: VOut, @builtin(front_facing) ff: bool) -> @location(0) vec4f {
  let pix = vec2i(in.pos.xy);
  var N = normalize(in.nrm);
  // 屏幕空间法线方差只拓宽跨越高曲率区域的高光。导数必须在分支前求值。
  let nx = dpdx(N); let ny = dpdy(N);
  let variance = min(0.008, 0.12 * (dot(nx,nx) + dot(ny,ny)));
  if (!ff) { N = -N; }
  let V = normalize(F.camPos.xyz - in.wp);
  let NoV = clamp(dot(N, V), 1e-3, 1.0);
  let camFwd = -vec3f(F.view[0].z, F.view[1].z, F.view[2].z);
  let cosr = max(dot(-V, camFwd), 0.3);
  let th = textureLoad(thickTex, pix, 0);
  var t = max(th.r, 0.0) / cosr;
  var tc = clamp(th.g / cosr, 0.0, t);

  // ---- 材质参数 ----
  var sigma = F.absorb.rgb;
  var coreA = F.coreAbs.rgb;
  var coreK = F.coreAbs.w;
  var coreC = F.coreCol.rgb;
  var scat = F.scatter.rgb;
  var scatK = F.scatter.w;
  var rough = 0.13;
  var g: Pig; g.absMul = vec3f(1.0); g.surf = vec3f(0.0); g.surfA = 0.0; g.rough = 0.0;
  let model = i32(F.params.z + 0.5);
  if (in.mat == M_DROP) {
    sigma = F.drop.rgb; tc = 0.0; scatK = 0.4;
  } else if (in.mat == M_FISH) {
    sigma = F.fish.rgb; tc = 0.0; scat = vec3f(1.0, 0.75, 0.4); scatK = 1.2;
  } else {
    if (model == 0) { g = pigDolphin(in); }
    else if (model == 1) { g = pigOcto(in); }
    else if (model == 2) { g = pigOrca(in); }
    else if (model == 4) { g = pigDumbo(in); }
    else if (model == 5) { g = pigNudi(in); }
    else { g = pigDessert(in); }
    sigma *= g.absMul;
  }
  let whale = model == 0 || model == 2;
  // 海蛞蝓整层外皮用完全粗糙的表面，跳过亮面果冻的噪声和 0.3 上限。
  let matte = model == 5 && in.mat == M_SHELL;
  if (matte) {
    rough = 1.0;
  } else {
    rough = clamp(rough + g.rough + (fbm(in.rest * 22.0) - 0.5) * select(0.07, 0.024, whale), 0.08, 0.3);
    rough = sqrt(sqrt(rough*rough*rough*rough + variance));
  }
  // 微观法线扰动（静止空间噪声，随形变一起移动）
  let nz = vec3f(vnoise(in.rest * 60.0), vnoise(in.rest * 60.0 + 11.0), vnoise(in.rest * 60.0 + 23.0)) - 0.5;
  N = normalize(N + nz * select(select(0.008, 0.002, whale), 0.004, model == 1));

  let ior = F.params2.y;
  let f0 = pow((ior - 1.0) / (ior + 1.0), 2.0);
  let Fr = F_Schlick(f0, NoV);

  // ---- 屏幕空间折射 ----
  let uv0 = in.pos.xy * F.screen.zw;
  let Rr = refract(-V, N, 1.0 / ior);
  let s = min(t, 0.38) * select(0.31, 0.235, model == 3) + 0.003;
  let pa = F.viewProj * vec4f(in.wp + Rr * s, 1.0);
  let pb = F.viewProj * vec4f(in.wp - V * s, 1.0);
  var delta = (pa.xy / pa.w - pb.xy / pb.w) * vec2f(0.5, -0.5);
  delta = clamp(delta, vec2f(-0.06), vec2f(0.06));
  var uvR = uv0 + delta;
  let edge = smoothstep(0.0, 0.04, min(min(uvR.x, 1.0 - uvR.x), min(uvR.y, 1.0 - uvR.y)));
  uvR = mix(uv0, uvR, edge);
  uvR = clamp(uvR, vec2f(0.001), vec2f(0.999));
  // 折射射线穿过前景时，退回原始采样位置。
  let direct = textureLoad(sceneColor, pix, 0);
  let bent = textureSampleLevel(sceneColor, linSamp, uvR, 0.0);
  let zR = textureLoad(sceneZ, vec2i(uvR * F.screen.xy), 0).r;
  let aligned = zR < in.vdepth;
  let bg = select(bent.rgb, direct.rgb, aligned);

  // 内部附件按可见光程截断吸收。
  let sceneD = select(zR, textureLoad(sceneZ, pix, 0).r, aligned);
  let gap = max((sceneD - in.vdepth) / cosr, 0.0);
  let visible = min(t, gap);
  tc = clamp(visible - 0.5 * (t - tc), 0.0, tc);
  t = visible;

  // ---- 光照 ----
  let L = F.lightDir.xyz; let Lf = F.fillDir.xyz; let Lr = F.rimDir.xyz;
  let keyCol = vec3f(2.6, 2.52, 2.4);
  let fillCol = vec3f(0.55, 0.56, 0.6);
  let rimCol = vec3f(1.5, 1.52, 1.6);
  let path = lightPathLength(in.wp);
  let Tk = exp(-sigma * path * 0.7 - F.absorb.w * path);   // 主光穿过凝胶后的彩色衰减（自阴影）
  let surfLit = exp(-6.0 * path);                           // 表面直接受光（被自身遮挡时为 0）
  let ao = in.ao * mix(0.6, 1.0, smoothstep(0.0, 0.1, in.wp.y));
  let amb = studioEnv(N, 1.0) * 0.32 * ao;

  // ---- Beer-Lambert 透射 ----
  let shellPath = max(t - tc, 0.0);
  let Tview = exp(-sigma * shellPath - coreA * tc - F.absorb.w * t);
  var col = bg * Tview;

  // ---- 外壳散射（近似次表面散射）----
  let glow = F.params.y;
  let NoL = dot(N, L);
  let wrapD = max((NoL + 0.6) / 1.6, 0.0);
  let fwd = hgPhase(dot(-V, L), 0.45) * 4.0 * PI;
  let back = pow(clamp(dot(V, -Lr), 0.0, 1.0), 3.0);
  let thin = exp(-sigma * t * 0.5);
  let scatAmt = (1.0 - exp(-scatK * (t + 0.02) * 2.2));
  var inS = keyCol * Tk * (0.34 * wrapD + 0.16 * fwd * thin) + amb * 1.25 + fillCol * max(dot(N, Lf) * 0.5 + 0.5, 0.0) * 0.3;
  inS += rimCol * back * thin * 1.2;
  col += scat * scatAmt * inS * exp(-sigma * t * 0.3) * (0.6 + 1.0 * glow);

  // ---- 内层乳白凝胶（体积散射）----
  if (tc > 0.0) {
    let coreAmt = 1.0 - exp(-coreK * tc);
    let coreLight = amb * 0.86 + keyCol * Tk * 0.19 * wrapD + rimCol * back * 0.25;

    col += coreC * coreAmt * coreLight * exp(-sigma * shellPath * 0.5) * (0.45 + 1.1 * glow);
  }

  // ---- 表层色素（薄的散射色素层）----
  if (g.surfA > 0.0) {
    let pd = g.surf * (keyCol * 0.19 * wrapD * surfLit + amb * 0.68 + vec3f(0.37,0.40,0.46) * ao + fillCol * 0.19 * max(dot(N, Lf), 0.0));
    col = mix(col, pd, g.surfA);
  }

  // ---- 能量守恒的高光与反射 ----
  col *= (1.0 - Fr);
  let Rv = reflect(-V, N);
  col += studioEnv(Rv, rough) * Fr * mix(0.55, 1.0, ao);
  col += keyCol * min(1.8, specGGX(N, V, L, rough, f0)) * surfLit * 0.66;
  col += rimCol * min(3.0, specGGX(N, V, Lr, select(rough * 0.92, rough, matte), f0)) * 0.38;
  col += fillCol * specGGX(N, V, Lf, select(rough + 0.1, rough, matte), f0) * 0.6;
  return vec4f(col, 1.0);
}

// ---------------- 背面通道：凝胶内表面反射（含全反射） ----------------
// 先把背面画进场景颜色（预乘 alpha 混合），正面折射采样时即可透过凝胶看到远侧波纹、
// 内表面高光与全反射亮边，形成真实的内部层次。
@fragment fn fs_jellyBack(in: VOut) -> @location(0) vec4f {
  let N = -normalize(in.nrm);                 // 朝向介质内部
  let V = normalize(F.camPos.xyz - in.wp);
  let ior = F.params2.y;
  let c = clamp(dot(N, V), 0.0, 1.0);
  // 介质 → 空气：超过临界角全反射
  let s2 = (1.0 - c * c) * ior * ior;
  var Fr = 1.0;
  if (s2 < 1.0) { let f0 = pow((ior - 1.0) / (ior + 1.0), 2.0); Fr = F_Schlick(f0, sqrt(1.0 - s2)); }
  let R = reflect(-V, N);
  var sigma = F.absorb.rgb;
  if (in.mat == M_DROP) { sigma = F.drop.rgb; } else if (in.mat == M_FISH) { sigma = F.fish.rgb; }
  // 临界角附近用窄过渡带减轻背面闪烁，保留远侧模具棱线。
  // 背面的反射也要展宽，避免透过薄裙边看到锐利的灯带。
  let matte = i32(F.params.z + 0.5) == 5 && in.mat == M_SHELL;
  let refl = studioEnv(R, select(0.17, 1.0, matte)) * exp(-sigma * 0.055);
  Fr = mix(Fr, smoothstep(0.84, 1.14, s2), 0.68);
  // 贴地的底面与地面共面，不参与内反射（避免深度冲突噪点）
  let a = clamp(Fr * 0.68, 0.0, 0.85) * smoothstep(0.006, 0.035, in.wp.y);
  return vec4f(refl * a, a);
}

// ---------------- 附件 ----------------
fn simpleShadow(p: vec3f) -> f32 {
  let l = toLight(p);
  if (l.x < 0.0 || l.y < 0.0 || l.x > 1.0 || l.y > 1.0) { return 1.0; }
  var s = 0.0;
  let px = 1.0 / vec2f(textureDimensions(shadowMap));
  for (var j = -1; j <= 1; j++) { for (var i = -1; i <= 1; i++) {
    s += textureSampleCompareLevel(shadowMap, cmpSamp, l.xy + vec2f(f32(i), f32(j)) * px * 1.5, l.z - 0.002);
  } }
  return s / 9.0;
}

struct AOut { @location(0) color: vec4f, @location(1) z: vec4f }

fn shadePart(in: VOut, ff: bool) -> vec3f {
  var N = normalize(in.nrm);
  if (!ff) { N = -N; }
  let V = normalize(F.camPos.xyz - in.wp);
  let NoV = clamp(dot(N, V), 1e-3, 1.0);
  let L = F.lightDir.xyz;
  let keyCol = vec3f(2.6, 2.52, 2.4);
  let sh = simpleShadow(in.wp + N * 0.004);
  let amb = studioEnv(N, 1.0) * 0.35 * in.ao;
  let NoL = max(dot(N, L), 0.0);
  var col = vec3f(0.0);
  var rough = 0.3; var f0 = 0.04; var specK = 1.0;
  if (in.mat == M_EYE) {
    // 深色湿润的小眼睛
    col = vec3f(0.012, 0.012, 0.016) * (amb + keyCol * NoL * sh);
    rough = 0.12; f0 = 0.026; specK = 0.61;
  } else if (in.mat == M_SUCKER) {
    // 橡胶吸盘：乳白/奶油色、半透明边缘、中心内凹更暗
    let cup = in.extra.x;
    let c = F.sucker.rgb;
    let wrapD = max((dot(N, L) + 0.5) / 1.5, 0.0);
    col = c * (vec3f(0.46) + amb * 0.78 + keyCol * wrapD * sh * 0.18) * mix(1.0, 0.65, smoothstep(0.35, 1.0, cup));
    col += c * pow(1.0 - NoV, 2.0) * 0.22;                       // 边缘透光
    rough = 0.35; specK = 0.6;
  } else if (in.mat == M_TOOTH) {
    let c = mix(vec3f(.51,.385,.31), vec3f(1.0,.92,.77), smoothstep(0.0,.48,in.extra.x));
    // 糖白色牙齿由前方补光照亮，避免背光下发灰。
    col = c * (vec3f(0.48, 0.51, 0.54) + amb * 0.64 + keyCol * max((dot(N, L) + 0.4) / 1.4, 0.0) * sh * 0.21);
    rough = 0.18;
  } else if (in.mat == M_BUBBLE) {
    // 被困气泡：明亮中心、细微暗边、小型折射亮点
    let rim = smoothstep(0.18, 0.82, 1.0 - NoV);
    // 气泡中心透出介质色，暗环与高光由观察角决定。
    col = mix(mix(F.tint.rgb, vec3f(0.82), 0.28), vec3f(0.055), rim);
    col += vec3f(2.2) * pow(max(dot(N, normalize(V + L)), 0.0), 39.0);
    rough = 0.10; specK = 0.50;
  } else {
    // 胃中小鱼
    let c = vec3f(0.95, 0.55, 0.12);
    col = c * (amb + keyCol * max((dot(N, L) + 0.5) / 1.5, 0.0) * 0.35);
    rough = 0.2;
  }
  let Fr = F_Schlick(f0, NoV);
  col += studioEnv(reflect(-V, N), rough) * Fr * specK;
  col += keyCol * min(1.25, specGGX(N, V, L, rough, f0)) * sh * specK;
  if (in.mat == M_EYE) {
    // 小面积前方柔光卡，在深色瞳孔上保留独立的角膜反射。
    let card = normalize(vec3f(-0.46, 0.84, 0.36));
    col += vec3f(1.45, 1.43, 1.36) * smoothstep(0.978, 0.999, dot(reflect(-V, N), card));
  }
  return col;
}

// 气泡和胃里的小鱼需要参与折射，眼睛、牙齿与吸盘只绘制露出表皮的部分。
@fragment fn fs_opaque(in: VOut, @builtin(front_facing) ff: bool) -> AOut {
  return AOut(vec4f(shadePart(in, ff), 1.0), vec4f(in.vdepth));
}
@fragment fn fs_surface(in: VOut, @builtin(front_facing) ff: bool) -> @location(0) vec4f {
  return vec4f(shadePart(in, ff), 1.0);
}
