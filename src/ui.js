// ui.js — 英文界面（标题、模型切换、控制面板、实时读数、提示、错误）
const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };

export class UI {
  constructor(models, h) {
    this.h = h;
    this.models = models;
    this.loading = false;
    this.paused = false;
    const sw = $('switcher');
    this.navButtons = {};
    for (const m of models) {
      const b = el('button', '', m.label);
      b.addEventListener('click', () => h.onModel(m.key));
      sw.appendChild(b); this.navButtons[m.key] = b;
    }
    $('insideToggle').addEventListener('click', () => {
      const open = $('inside').hidden;
      $('inside').hidden = !open;
      $('insideToggle').setAttribute('aria-expanded', String(open));
    });
    $('panelHandle').addEventListener('click', () => {
      const p = $('panel'); p.classList.toggle('open');
      $('panelHandle').setAttribute('aria-expanded', String(p.classList.contains('open')));
    });
    $('slow').addEventListener('change', (e) => h.onSpeed(e.target.checked ? 0.25 : 1));
    $('mesh').addEventListener('change', (e) => h.onMesh(e.target.checked));
    $('pause').addEventListener('click', () => h.onPause());
    const touch = matchMedia('(pointer: coarse)').matches;
    $('hint').innerHTML = touch ? 'Touch and pull · Use two fingers to twist'
      : 'Drag the jelly to pull it · Scroll to twist<br>Drag the table to orbit · Right-drag to pan';
    // 阻止面板上的手势冒泡到画布
    for (const id of ['panel', 'switcher', 'insideToggle', 'inside']) $(id).addEventListener('wheel', (e) => e.stopPropagation(), { passive: true });
  }

  setModel(def, st) {
    for (const [k, b] of Object.entries(this.navButtons)) b.classList.toggle('on', k === def.key);
    $('kickerNum').textContent = 'NO. ' + def.number;
    $('title').textContent = def.title;
    $('desc').textContent = def.description;
    $('specNum').textContent = def.number;
    document.title = def.title + ' — JELLY LAB';
    const inside = $('inside'); inside.innerHTML = '';
    const dl = el('dl');
    for (const [k, v] of Object.entries(def.inside)) { dl.appendChild(el('dt', '', k)); dl.appendChild(el('dd', '', v)); }
    inside.appendChild(dl);
    // 防止热切换后无效的色板索引阻断整个加载队列。
    if (!def.palettes[st.palette]) st.palette = 0;
    // 色块
    const sw = $('swatches'); sw.innerHTML = '';
    def.palettes.forEach((p, i) => {
      const b = el('button', 'swatch' + (i === st.palette ? ' on' : ''));
      const ball = el('span', 'ball');
      ball.style.setProperty('--c0', p.swatch[0]); ball.style.setProperty('--c1', p.swatch[1]);
      b.appendChild(ball); b.appendChild(el('span', '', p.name));
      b.addEventListener('click', () => {
        for (const c of sw.children) c.classList.remove('on');
        b.classList.add('on');
        this.setAccent(p.swatch[1]);
        this.h.onPalette(def.key, i);
      });
      sw.appendChild(b);
    });
    this.setAccent(def.palettes[st.palette].swatch[1]);
    // 滑块
    const sl = $('sliders'); sl.innerHTML = '';
    const mk = (label, key) => {
      const wrap = el('div', 'slider');
      const row = el('div', 'row'); row.appendChild(el('span', '', label));
      const num = el('span', 'mono', st[key].toFixed(2)); row.appendChild(num);
      const r = el('input'); r.type = 'range'; r.min = '0'; r.max = '1'; r.step = '0.01'; r.value = String(st[key]);
      r.style.setProperty('--fill', st[key] * 100 + '%');
      // 触控滚动可能从滑槽开始。浏览器接管手势时撤销按下瞬间的误调。
      let initial;
      r.addEventListener('pointerdown', () => { initial = r.value; });
      r.addEventListener('pointercancel', () => {
        if (initial === undefined || initial === r.value) return;
        r.value = initial;
        r.dispatchEvent(new Event('input'));
      });
      r.addEventListener('input', () => {
        const v = parseFloat(r.value); num.textContent = v.toFixed(2); r.style.setProperty('--fill', v * 100 + '%');
        this.h.onSlider(def.key, key, v);
      });
      wrap.appendChild(row); wrap.appendChild(r); sl.appendChild(wrap);
    };
    mk('Firmness', 'firmness');
    mk('Internal damping', 'damping');
    if (def.showGlow) mk('Internal glow', 'glow');
    // 专属动作
    const ac = $('actions'); ac.innerHTML = '';
    this.actionButtons = {};
    for (const a of def.actions) {
      const b = el('button', 'btn ' + (a.primary ? 'primary' : 'outline'), a.label);
      b.addEventListener('click', () => this.h.onAction(a.id));
      ac.appendChild(b); this.actionButtons[a.id] = b;
    }
    const reset = el('button', 'btn outline' + (def.actions.length % 2 === 0 ? ' wide' : ''), 'Reset');
    reset.addEventListener('click', () => this.h.onReset());
    ac.appendChild(reset);
    this.syncActions();
    // 读数
    const ro = $('readouts'); ro.innerHTML = '';
    this.readoutVals = def.readoutLabels.map((l) => {
      const c = el('div', 'readout'); c.appendChild(el('div', 'lab', l));
      const v = el('div', 'val', '—'); c.appendChild(v); ro.appendChild(c);
      return v;
    });
  }

  setAccent(c) { document.documentElement.style.setProperty('--accent', c); }
  setActionState(id, on) {
    const b = this.actionButtons && this.actionButtons[id];
    if (b && typeof on === 'boolean') b.classList.toggle('on', on);
  }
  clearActionStates() { if (this.actionButtons) for (const b of Object.values(this.actionButtons)) b.classList.remove('on'); }
  setReadouts(list) {
    if (!this.readoutVals) return;
    list.forEach((r, i) => {
      const v = this.readoutVals[i]; if (!v) return;
      const html = r.v + (r.u ? '<small>' + r.u + '</small>' : '');
      if (v._last !== html) { v.innerHTML = html; v._last = html; }
    });
  }
  // 暂停时只允许改参数和重置，避免积压动作或凭空生成道具。
  syncActions() {
    for (const b of Object.values(this.actionButtons || {})) b.disabled = this.loading || this.paused;
    const reset = $('actions').lastElementChild;
    if (reset) reset.disabled = this.loading;
  }
  setLoading(b) { this.loading = b; this.syncActions(); }
  setPaused(p) { this.paused = p; this.syncActions(); $('pause').textContent = p ? 'Resume' : 'Pause'; $('pause').classList.toggle('primary', p); }
  status(text) { const s = $('status'); if (text) { s.textContent = text; s.classList.add('show'); } else s.classList.remove('show'); }
  error(title, msg) { $('errTitle').textContent = title; $('errMsg').textContent = msg; $('error').hidden = false; }
}
