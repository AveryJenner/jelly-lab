// renderer.js — WebGPU 渲染管线
// 每帧通道顺序：
//  0) Compute：GPU 蒙皮（渲染顶点 ← 物理节点 + 形变梯度）
//  1) Shadow Map（主光深度）           2) Light Thickness（光源方向凝胶厚度，加性）
//  3) Below Height Map（接触 AO）       4) Camera Thickness（相机方向凝胶/内核厚度，加性）
//  5) Background：地面 + 背景 + 内部附件（气泡/胃中鱼）→ sceneColor / sceneZ / depth
//  6) 拷贝 sceneColor → hdr；Jelly：外壳正面采样 sceneColor（折射）与厚度 → hdr
//  7) Show mesh 线框（可选）            8) Post：PBR Neutral 色调映射 → 画布
// 设计要点：同一纹理不会在同一 Render Pass 中既被采样又被写入（背景通道使用替身纹理绑定）。

import { mat4, mul4, lookAt, ortho, perspective, invert4 } from './math.js';

const SHADOW_SIZE = 2048, LTHICK_SIZE = 1024, BELOW_SIZE = 512;
const FRAME_FLOATS = 160;

export class Renderer {
  constructor(canvas, onError) {
    this.canvas = canvas;
    this.onError = onError;
    this.model = null;
    this.lost = false;
  }

  async init(shaderSources) {
    if (!navigator.gpu) throw new Error('WebGPU is not available in this browser. Please use a recent Chrome, Edge or Safari Technology Preview with WebGPU enabled.');
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) throw new Error('No suitable GPU adapter was found. WebGPU could not be initialised on this device.');
    this.adapterInfo = adapter.info || {};
    const device = await adapter.requestDevice({
      requiredLimits: { maxStorageBuffersPerShaderStage: Math.min(8, adapter.limits.maxStorageBuffersPerShaderStage) },
    });
    this.device = device;
    device.lost.then((info) => { this.lost = true; if (info.reason !== 'destroyed') this.onError(`The GPU device was lost (${info.reason || 'unknown'}): ${info.message}`); });
    device.addEventListener('uncapturederror', (e) => { console.error(e.error); this.onError('WebGPU error: ' + e.error.message); });
    this.context = this.canvas.getContext('webgpu');
    this.format = navigator.gpu.getPreferredCanvasFormat();
    this.srgbOut = this.format.endsWith('-srgb');
    this.context.configure({ device, format: this.format, alphaMode: 'opaque' });

    // ---------- Shader 模块（含编译错误检测） ----------
    const mk = async (label, code) => {
      const m = device.createShaderModule({ label, code });
      const info = await m.getCompilationInfo();
      const errs = info.messages.filter((x) => x.type === 'error');
      if (errs.length) throw new Error(`Shader compilation failed (${label}): ` + errs.map((e) => `line ${e.lineNum}: ${e.message}`).join('; '));
      return m;
    };
    const C = shaderSources.common;
    this.mods = {
      skin: await mk('skinning', shaderSources.skinning),
      shadow: await mk('shadow', C + shaderSources.shadow),
      thick: await mk('thickness', C + shaderSources.thickness),
      ground: await mk('ground', C + shaderSources.ground),
      jelly: await mk('jelly', C + shaderSources.jelly),
      post: await mk('post', shaderSources.post),
    };

    // ---------- 绑定布局 ----------
    const V = GPUShaderStage.VERTEX, Fs = GPUShaderStage.FRAGMENT, Cs = GPUShaderStage.COMPUTE;
    this.bgl0 = device.createBindGroupLayout({ entries: [
      { binding: 0, visibility: V | Fs, buffer: { type: 'uniform' } },
      { binding: 1, visibility: V, buffer: { type: 'read-only-storage' } },
      { binding: 2, visibility: V, buffer: { type: 'read-only-storage' } },
    ] });
    this.bgl1 = device.createBindGroupLayout({ entries: [
      { binding: 0, visibility: Fs, texture: { sampleType: 'float' } },
      { binding: 1, visibility: Fs, texture: { sampleType: 'unfilterable-float' } },
      { binding: 2, visibility: Fs, texture: { sampleType: 'float' } },
      { binding: 3, visibility: Fs, texture: { sampleType: 'depth' } },
      { binding: 4, visibility: Fs, texture: { sampleType: 'float' } },
      { binding: 5, visibility: Fs, texture: { sampleType: 'depth' } },
      { binding: 6, visibility: Fs, sampler: { type: 'filtering' } },
      { binding: 7, visibility: Fs, sampler: { type: 'comparison' } },
    ] });
    this.bglSkin = device.createBindGroupLayout({ entries: [
      { binding: 0, visibility: Cs, buffer: { type: 'read-only-storage' } },
      { binding: 1, visibility: Cs, buffer: { type: 'read-only-storage' } },
      { binding: 2, visibility: Cs, buffer: { type: 'read-only-storage' } },
      { binding: 3, visibility: Cs, buffer: { type: 'read-only-storage' } },
      { binding: 4, visibility: Cs, buffer: { type: 'storage' } },
      { binding: 5, visibility: Cs, buffer: { type: 'uniform' } },
    ] });
    this.bglPost = device.createBindGroupLayout({ entries: [
      { binding: 0, visibility: Fs, texture: { sampleType: 'float' } },
      { binding: 1, visibility: Fs, buffer: { type: 'uniform' } },
    ] });
    const L0 = device.createPipelineLayout({ bindGroupLayouts: [this.bgl0] });
    const L01 = device.createPipelineLayout({ bindGroupLayouts: [this.bgl0, this.bgl1] });

    // ---------- 管线 ----------
    const add = { color: { srcFactor: 'one', dstFactor: 'one', operation: 'add' }, alpha: { srcFactor: 'one', dstFactor: 'one', operation: 'add' } };
    const thickFmt = 'rgba16float';
    this.thickFmt = thickFmt;
    const depthOnly = (entry, mod) => device.createRenderPipeline({
      layout: L0, vertex: { module: mod, entryPoint: entry },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'less', depthBias: 2, depthBiasSlopeScale: 1.5 },
    });
    this.pipes = {};
    this.pipes.shadow = depthOnly('vs_light', this.mods.shadow);
    this.pipes.below = depthOnly('vs_below', this.mods.shadow);
    this.pipes.lthick = device.createRenderPipeline({
      layout: L0, vertex: { module: this.mods.shadow, entryPoint: 'vs_light' },
      fragment: { module: this.mods.shadow, entryPoint: 'fs_lightThick', targets: [{ format: thickFmt, blend: add }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
    });
    this.pipes.thick = device.createRenderPipeline({
      layout: L0, vertex: { module: this.mods.thick, entryPoint: 'vs_main' },
      fragment: { module: this.mods.thick, entryPoint: 'fs_thick', targets: [{ format: thickFmt, blend: add }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
    });
    this.pipes.ground = device.createRenderPipeline({
      layout: L01, vertex: { module: this.mods.ground, entryPoint: 'vs_full' },
      fragment: { module: this.mods.ground, entryPoint: 'fs_ground', targets: [{ format: 'rgba16float' }, { format: 'r32float' }] },
      primitive: { topology: 'triangle-list' },
      depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'always' },
    });
    this.pipes.attach = device.createRenderPipeline({
      layout: L01, vertex: { module: this.mods.jelly, entryPoint: 'vs_main' },
      fragment: { module: this.mods.jelly, entryPoint: 'fs_opaque', targets: [{ format: 'rgba16float' }, { format: 'r32float' }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'less' },
    });
    // 贴在外壳上的小物件与凝胶共用深度，避免后方吸盘投到脸上。
    this.pipes.surface = device.createRenderPipeline({
      layout: L01, vertex: { module: this.mods.jelly, entryPoint: 'vs_main' },
      fragment: { module: this.mods.jelly, entryPoint: 'fs_surface', targets: [{ format: 'rgba16float' }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'less' },
    });
    this.pipes.jelly = device.createRenderPipeline({
      layout: L01, vertex: { module: this.mods.jelly, entryPoint: 'vs_main' },
      fragment: { module: this.mods.jelly, entryPoint: 'fs_jelly', targets: [{ format: 'rgba16float' }] },
      primitive: { topology: 'triangle-list', cullMode: 'back', frontFace: 'ccw' },
      depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'less' },
    });
    this.pipes.jellyBack = device.createRenderPipeline({
      layout: L01, vertex: { module: this.mods.jelly, entryPoint: 'vs_main' },
      fragment: { module: this.mods.jelly, entryPoint: 'fs_jellyBack', targets: [{ format: 'rgba16float', blend: {
        color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' }, alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' } } }, { format: 'r32float', writeMask: 0 }] },
      primitive: { topology: 'triangle-list', cullMode: 'front', frontFace: 'ccw' },
      depthStencil: { format: 'depth32float', depthWriteEnabled: false, depthCompare: 'less' },
    });
    this.pipes.lines = device.createRenderPipeline({
      layout: L0,
      vertex: { module: this.mods.thick, entryPoint: 'vs_lines', buffers: [{ arrayStride: 64, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x4' }] }] },
      fragment: { module: this.mods.thick, entryPoint: 'fs_lines', targets: [{ format: 'rgba16float', blend: {
        color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'add' }, alpha: { srcFactor: 'one', dstFactor: 'one', operation: 'add' } } }] },
      primitive: { topology: 'line-list' },
      depthStencil: { format: 'depth32float', depthWriteEnabled: false, depthCompare: 'always' },
    });
    this.pipes.post = device.createRenderPipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [this.bglPost] }),
      vertex: { module: this.mods.post, entryPoint: 'vs_full' },
      fragment: { module: this.mods.post, entryPoint: 'fs_post', targets: [{ format: this.format }] },
      primitive: { topology: 'triangle-list' },
    });
    this.pipes.skin = device.createComputePipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [this.bglSkin] }),
      compute: { module: this.mods.skin, entryPoint: 'main' },
    });

    // ---------- 共享资源 ----------
    this.frameBuf = device.createBuffer({ size: FRAME_FLOATS * 4, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.frameData = new Float32Array(FRAME_FLOATS);
    this.postBuf = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.linSamp = device.createSampler({ magFilter: 'linear', minFilter: 'linear', addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge' });
    this.cmpSamp = device.createSampler({ compare: 'less', magFilter: 'linear', minFilter: 'linear' });
    const T = GPUTextureUsage;
    this.shadowTex = device.createTexture({ size: [SHADOW_SIZE, SHADOW_SIZE], format: 'depth32float', usage: T.RENDER_ATTACHMENT | T.TEXTURE_BINDING });
    this.lthickTex = device.createTexture({ size: [LTHICK_SIZE, LTHICK_SIZE], format: thickFmt, usage: T.RENDER_ATTACHMENT | T.TEXTURE_BINDING });
    this.belowTex = device.createTexture({ size: [BELOW_SIZE, BELOW_SIZE], format: 'depth32float', usage: T.RENDER_ATTACHMENT | T.TEXTURE_BINDING });
    this.dummyColor = device.createTexture({ size: [1, 1], format: 'rgba16float', usage: T.TEXTURE_BINDING });
    this.dummyZ = device.createTexture({ size: [1, 1], format: 'r32float', usage: T.TEXTURE_BINDING });
    this.width = 0; this.height = 0;
  }

  // ---------- 尺寸相关资源 ----------
  resize(w, h) {
    w = Math.max(2, Math.floor(w)); h = Math.max(2, Math.floor(h));
    if (this.width && w === this.canvas.width && h === this.canvas.height) return;
    this.canvas.width = w; this.canvas.height = h;
    // 输出与拾取仍用画布尺寸。颜色、厚度、深度和折射用同一套高分辨率坐标。
    const scale = Math.max(1, Math.min(1.5, Math.sqrt(4800000 / (w*h)),
      this.device.limits.maxTextureDimension2D / Math.max(w, h)));
    w = Math.round(w * scale); h = Math.round(h * scale);
    this.width = w; this.height = h;
    const d = this.device, T = GPUTextureUsage;
    for (const k of ['sceneColor', 'sceneZ', 'sceneDepth', 'thickTex', 'hdrTex']) if (this[k]) this[k].destroy();
    this.sceneColor = d.createTexture({ size: [w, h], format: 'rgba16float', usage: T.RENDER_ATTACHMENT | T.TEXTURE_BINDING | T.COPY_SRC });
    this.sceneZ = d.createTexture({ size: [w, h], format: 'r32float', usage: T.RENDER_ATTACHMENT | T.TEXTURE_BINDING });
    this.sceneDepth = d.createTexture({ size: [w, h], format: 'depth32float', usage: T.RENDER_ATTACHMENT });
    this.thickTex = d.createTexture({ size: [w, h], format: this.thickFmt, usage: T.RENDER_ATTACHMENT | T.TEXTURE_BINDING });
    this.hdrTex = d.createTexture({ size: [w, h], format: 'rgba16float', usage: T.RENDER_ATTACHMENT | T.TEXTURE_BINDING | T.COPY_DST });
    const common = [
      { binding: 2, resource: this.thickTex.createView() },
      { binding: 3, resource: this.shadowTex.createView() },
      { binding: 4, resource: this.lthickTex.createView() },
      { binding: 5, resource: this.belowTex.createView() },
      { binding: 6, resource: this.linSamp },
      { binding: 7, resource: this.cmpSamp },
    ];
    this.bg1Jelly = d.createBindGroup({ layout: this.bgl1, entries: [
      { binding: 0, resource: this.sceneColor.createView() }, { binding: 1, resource: this.sceneZ.createView() }, ...common] });
    this.bg1Back = d.createBindGroup({ layout: this.bgl1, entries: [
      { binding: 0, resource: this.dummyColor.createView() }, { binding: 1, resource: this.dummyZ.createView() }, ...common] });
    this.bgPost = d.createBindGroup({ layout: this.bglPost, entries: [
      { binding: 0, resource: this.hdrTex.createView() }, { binding: 1, resource: { buffer: this.postBuf } }] });
  }

  // ---------- 模型专属资源 ----------
  setModel(data, nodeCount, edges) {
    this.releaseModel();
    const d = this.device, B = GPUBufferUsage;
    const mkBuf = (arr, usage) => {
      const b = d.createBuffer({ size: Math.max(16, arr.byteLength), usage: usage | B.COPY_DST });
      d.queue.writeBuffer(b, 0, arr);
      return b;
    };
    const nv = data.vertexCount;
    // 交错静态属性：每顶点 3 × vec4
    const attrs = new Float32Array(nv * 12);
    for (let v = 0; v < nv; v++) {
      attrs.set(data.attrA.subarray(v * 4, v * 4 + 4), v * 12);
      attrs.set(data.attrB.subarray(v * 4, v * 4 + 4), v * 12 + 4);
      attrs.set(data.attrC.subarray(v * 4, v * 4 + 4), v * 12 + 8);
    }
    const m = {
      nodeCount, vertexCount: nv,
      nodeBuf: d.createBuffer({ size: nodeCount * 64, usage: B.STORAGE | B.VERTEX | B.COPY_DST }),
      bindIdx: mkBuf(data.bindIdx, B.STORAGE),
      bindW: mkBuf(data.bindW, B.STORAGE),
      attrs: mkBuf(attrs, B.STORAGE),
      skinned: d.createBuffer({ size: nv * 32, usage: B.STORAGE }),
      index: mkBuf(data.indices, B.INDEX),
      edges: mkBuf(edges, B.INDEX),
      edgeCount: edges.length,
      info: mkBuf(new Uint32Array([nv, 0, 0, 0]), B.UNIFORM),
    };
    m.bg0 = d.createBindGroup({ layout: this.bgl0, entries: [
      { binding: 0, resource: { buffer: this.frameBuf } }, { binding: 1, resource: { buffer: m.skinned } }, { binding: 2, resource: { buffer: m.attrs } }] });
    m.bgSkin = d.createBindGroup({ layout: this.bglSkin, entries: [
      { binding: 0, resource: { buffer: m.nodeBuf } }, { binding: 1, resource: { buffer: m.bindIdx } }, { binding: 2, resource: { buffer: m.bindW } },
      { binding: 3, resource: { buffer: m.attrs } }, { binding: 4, resource: { buffer: m.skinned } }, { binding: 5, resource: { buffer: m.info } }] });
    this.model = m;
    return m;
  }

  releaseModel() {
    const m = this.model;
    if (!m) return;
    for (const k of ['nodeBuf', 'bindIdx', 'bindW', 'attrs', 'skinned', 'index', 'edges', 'info']) m[k].destroy();
    this.model = null;
  }

  // ---------- 每帧 ----------
  // view: {camera, lightDir, fillDir, rimDir, center, radius, material, time, glow, modelId, white, showMesh, draws}
  render(nodes, view) {
    const m = this.model;
    if (!m || this.lost) return;
    const d = this.device;
    if (nodes.length !== m.nodeCount * 16) return;
    d.queue.writeBuffer(m.nodeBuf, 0, nodes);
    this.writeFrame(view);
    d.queue.writeBuffer(this.postBuf, 0, new Float32Array([view.exposure, this.srgbOut ? 1 : 0, this.canvas.width, this.canvas.height]));

    const enc = d.createCommandEncoder();
    // 0) GPU 蒙皮
    {
      const cp = enc.beginComputePass();
      cp.setPipeline(this.pipes.skin); cp.setBindGroup(0, m.bgSkin);
      cp.dispatchWorkgroups(Math.ceil(m.vertexCount / 64));
      cp.end();
    }
    const D = view.draws;
    const drawList = (pass, list) => { for (const r of list) pass.drawIndexed(r.count, 1, r.first, 0, 0); };
    // 1) 阴影图
    {
      const p = enc.beginRenderPass({ colorAttachments: [], depthStencilAttachment: { view: this.shadowTex.createView(), depthClearValue: 1, depthLoadOp: 'clear', depthStoreOp: 'store' } });
      p.setPipeline(this.pipes.shadow); p.setBindGroup(0, m.bg0); p.setIndexBuffer(m.index, 'uint32');
      drawList(p, D.jelly); drawList(p, D.opaque);
      p.end();
    }
    // 2) 光源方向厚度
    {
      const p = enc.beginRenderPass({ colorAttachments: [{ view: this.lthickTex.createView(), clearValue: [0, 0, 0, 0], loadOp: 'clear', storeOp: 'store' }] });
      p.setPipeline(this.pipes.lthick); p.setBindGroup(0, m.bg0); p.setIndexBuffer(m.index, 'uint32');
      drawList(p, D.jelly); drawList(p, D.core);
      p.end();
    }
    // 3) 自下而上高度图
    {
      const p = enc.beginRenderPass({ colorAttachments: [], depthStencilAttachment: { view: this.belowTex.createView(), depthClearValue: 1, depthLoadOp: 'clear', depthStoreOp: 'store' } });
      p.setPipeline(this.pipes.below); p.setBindGroup(0, m.bg0); p.setIndexBuffer(m.index, 'uint32');
      drawList(p, D.jelly);
      p.end();
    }
    // 4) 相机方向厚度
    {
      const p = enc.beginRenderPass({ colorAttachments: [{ view: this.thickTex.createView(), clearValue: [0, 0, 0, 0], loadOp: 'clear', storeOp: 'store' }] });
      p.setPipeline(this.pipes.thick); p.setBindGroup(0, m.bg0); p.setIndexBuffer(m.index, 'uint32');
      drawList(p, D.jelly); drawList(p, D.core);
      p.end();
    }
    // 5) 背景：地面 + 附件
    {
      const p = enc.beginRenderPass({
        colorAttachments: [
          { view: this.sceneColor.createView(), clearValue: [0, 0, 0, 1], loadOp: 'clear', storeOp: 'store' },
          { view: this.sceneZ.createView(), clearValue: [1e4, 0, 0, 0], loadOp: 'clear', storeOp: 'store' }],
        depthStencilAttachment: { view: this.sceneDepth.createView(), depthClearValue: 1, depthLoadOp: 'clear', depthStoreOp: 'store' },
      });
      p.setBindGroup(0, m.bg0); p.setBindGroup(1, this.bg1Back);
      p.setPipeline(this.pipes.ground); p.draw(3);
      p.setPipeline(this.pipes.attach); p.setIndexBuffer(m.index, 'uint32');
      drawList(p, D.inner);
      // 凝胶背面（内表面反射）
      p.setPipeline(this.pipes.jellyBack);
      drawList(p, D.jelly);
      p.end();
    }
    // 6) 凝胶
    enc.copyTextureToTexture({ texture: this.sceneColor }, { texture: this.hdrTex }, [this.width, this.height]);
    {
      const p = enc.beginRenderPass({
        colorAttachments: [{ view: this.hdrTex.createView(), loadOp: 'load', storeOp: 'store' }],
        depthStencilAttachment: { view: this.sceneDepth.createView(), depthLoadOp: 'load', depthStoreOp: 'store' },
      });
      p.setBindGroup(0, m.bg0); p.setBindGroup(1, this.bg1Jelly);
      p.setPipeline(this.pipes.jelly); p.setIndexBuffer(m.index, 'uint32');
      drawList(p, D.jelly);
      p.setPipeline(this.pipes.surface);
      drawList(p, D.opaque);
      // 7) 四面体网格叠加
      if (view.showMesh) {
        p.setPipeline(this.pipes.lines); p.setBindGroup(0, m.bg0);
        p.setVertexBuffer(0, m.nodeBuf); p.setIndexBuffer(m.edges, 'uint32');
        p.drawIndexed(m.edgeCount);
      }
      p.end();
    }
    // 8) 后处理
    {
      const p = enc.beginRenderPass({ colorAttachments: [{ view: this.context.getCurrentTexture().createView(), clearValue: [0, 0, 0, 1], loadOp: 'clear', storeOp: 'store' }] });
      p.setPipeline(this.pipes.post); p.setBindGroup(0, this.bgPost); p.draw(3);
      p.end();
    }
    d.queue.submit([enc.finish()]);
  }

  writeFrame(v) {
    const f = this.frameData; f.fill(0);
    const cam = v.camera;
    f.set(cam.viewProj, 0); f.set(cam.view, 16); f.set(cam.invViewProj, 32);
    // 主光正交投影：以模型中心为中心，按半径包围；中心按纹素对齐以避免阴影闪烁
    const S = v.radius * 1.25 + 0.25, Dl = 6;
    const texel = (2 * S) / SHADOW_SIZE;
    const c = v.center.map((x) => Math.round(x / (texel * 4)) * texel * 4);
    const L = v.lightDir;
    const eye = [c[0] + L[0] * Dl, c[1] + L[1] * Dl, c[2] + L[2] * Dl];
    const lv = lookAt(eye, c, Math.abs(L[1]) > 0.95 ? [0, 0, 1] : [0, 1, 0]);
    const lp = ortho(-S, S, -S, S, 0.1, Dl * 2);
    f.set(mul4(lp, lv), 48);
    // 自下而上高度图
    const Sb = v.radius * 1.1 + 0.3, range = 1.6, nearY = -0.01;
    const bv = lookAt([c[0], nearY, c[2]], [c[0], nearY + 1, c[2]], [0, 0, 1]);
    const bp = ortho(-Sb, Sb, -Sb, Sb, 0, range);
    f.set(mul4(bp, bv), 64);
    let o = 80;
    const put = (a, b, cc, dd) => { f[o++] = a; f[o++] = b; f[o++] = cc; f[o++] = dd; };
    put(cam.eye[0], cam.eye[1], cam.eye[2], cam.refDepth);
    put(L[0], L[1], L[2], Dl * 2 - 0.1);
    put(this.width, this.height, 1 / this.width, 1 / this.height);
    put(v.time, v.glow, v.modelId, v.white);
    put(Dl - 0.1, v.material.ior, v.exposure, range);
    const M = v.material;
    put(...M.absorb, M.neutral); put(...M.coreAbs, M.coreK); put(...M.coreCol, 0); put(...M.scatter, M.scatterK);
    put(...M.dark, M.darkAbs); put(...M.light, M.lightAbs); put(...M.sucker, 0); put(...M.drop, 0); put(...M.fish, 0);
    put(...v.fillDir, 0); put(...v.rimDir, 0);
    put(c[0], c[1], c[2], S);
    put(c[0], c[2], Sb, nearY);
    put(...M.tint, 0);
    this.device.queue.writeBuffer(this.frameBuf, 0, f);
  }

  destroy() {
    this.releaseModel();
    if (this.device) this.device.destroy();
  }
}
