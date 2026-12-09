// skinning.wgsl — GPU 蒙皮：渲染顶点 = 4 个物理节点的重心坐标加权
// 法线：使用节点平均形变梯度 F 的插值，n' = cof(F) · n_rest，cof(F) = [c1×c2, c2×c0, c0×c1]
// （cof(F) = det(F)·F^{-T}，对任意可逆 F 正确变换法线，且对重心外推顶点同样稳定）

struct Node { pos: vec4f, f0: vec4f, f1: vec4f, f2: vec4f }
@group(0) @binding(0) var<storage, read> nodes: array<Node>;
@group(0) @binding(1) var<storage, read> bindIdx: array<vec4u>;
@group(0) @binding(2) var<storage, read> bindW: array<vec4f>;
@group(0) @binding(3) var<storage, read> attrs: array<vec4f>;
@group(0) @binding(4) var<storage, read_write> outV: array<vec4f>;
@group(0) @binding(5) var<uniform> info: vec4u;

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let i = gid.x;
  if (i >= info.x) { return; }
  let id = bindIdx[i];
  let w = bindW[i];
  var p = vec3f(0.0);
  var c0 = vec3f(0.0); var c1 = vec3f(0.0); var c2 = vec3f(0.0);
  for (var k = 0u; k < 4u; k++) {
    let n = nodes[id[k]];
    p += n.pos.xyz * w[k];
    c0 += n.f0.xyz * w[k]; c1 += n.f1.xyz * w[k]; c2 += n.f2.xyz * w[k];
  }
  let rn = attrs[i * 3u + 1u].xyz;
  var nn = rn.x * cross(c1, c2) + rn.y * cross(c2, c0) + rn.z * cross(c0, c1);
  let l = length(nn);
  nn = select(rn, nn / l, l > 1e-8);
  outV[i * 2u] = vec4f(p, 1.0);
  outV[i * 2u + 1u] = vec4f(nn, 0.0);
}
