// collision.js — 空间哈希宽阶段 + 粒子对窄阶段（自碰撞 / 附属物体与身体碰撞）
// 每个物理帧重建一次哈希并生成候选粒子对（查询半径带安全余量），
// 各子步内对候选对做位置投影。排除直接拓扑相邻（静止距离过近）的同体节点对。

export class SpatialHash {
  constructor(maxCount) {
    this.size = Math.max(1024, maxCount * 2);
    this.cellStart = new Int32Array(this.size + 1);
    this.entries = new Int32Array(maxCount);
    this.pairs = new Int32Array(maxCount * 24);
    this.pairCount = 0;
  }
  hash(i, j, k) { return Math.abs((i * 92837111) ^ (j * 689287499) ^ (k * 283923481)) % this.size; }

  // list: 参与碰撞的节点索引；spacing：哈希单元尺寸；maxDist：候选对最大距离
  build(x, list, count, spacing) {
    const cs = this.cellStart, inv = 1 / spacing;
    cs.fill(0);
    for (let a = 0; a < count; a++) {
      const n = list[a] * 3;
      cs[this.hash(Math.floor(x[n] * inv), Math.floor(x[n + 1] * inv), Math.floor(x[n + 2] * inv))]++;
    }
    let start = 0;
    for (let h = 0; h < this.size; h++) { start += cs[h]; cs[h] = start; }
    cs[this.size] = start;
    for (let a = 0; a < count; a++) {
      const n = list[a] * 3;
      const h = this.hash(Math.floor(x[n] * inv), Math.floor(x[n + 1] * inv), Math.floor(x[n + 2] * inv));
      cs[h]--; this.entries[cs[h]] = list[a];
    }
    this.spacing = spacing;
  }

  // 生成候选对：accept(i, j) 返回 true 表示需要检测
  findPairs(x, list, count, maxDist, radius, accept) {
    const inv = 1 / this.spacing, md2 = maxDist * maxDist;
    let pc = 0; const cap = this.pairs.length / 2;
    for (let a = 0; a < count; a++) {
      const i = list[a], n = i * 3;
      const xi = x[n], yi = x[n + 1], zi = x[n + 2];
      const ci = Math.floor(xi * inv), cj = Math.floor(yi * inv), ck = Math.floor(zi * inv);
      for (let dk = -1; dk <= 1; dk++) for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
        const h = this.hash(ci + di, cj + dj, ck + dk);
        for (let e = this.cellStart[h]; e < this.cellStart[h + 1]; e++) {
          const j = this.entries[e];
          if (j <= i) continue;
          const m = j * 3;
          const dx = x[m] - xi, dy = x[m + 1] - yi, dz = x[m + 2] - zi;
          const rr = radius[i] + radius[j] + maxDist;
          if (dx * dx + dy * dy + dz * dz > rr * rr) continue;
          if (!accept(i, j)) continue;
          if (pc < cap) { this.pairs[pc * 2] = i; this.pairs[pc * 2 + 1] = j; pc++; }
        }
      }
    }
    this.pairCount = pc;
    return pc;
  }
}
