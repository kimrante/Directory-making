(() => {
  'use strict';

  // ================= 기본 설정 =================
  const STORAGE_KEY = 'directory-policy:v1';
  const COLORS = ['#4f7cff', '#22a06b', '#e5a50a', '#e5484d', '#8e4ec6', '#0ea5b7', '#f76b15', '#6b7280'];
  const NODE_W = 200;
  const MIN_SCALE = 0.2;
  const MAX_SCALE = 2.5;

  const $ = (s) => document.querySelector(s);
  const canvas = $('#canvas');
  const world = $('#world');
  const edgesSvg = $('#edges');
  const blocksLayer = $('#blocks');
  const panelBody = $('#panel-body');

  let state = emptyState();
  let selected = null; // { type: 'node' | 'link', id }
  const blockEls = new Map();

  function emptyState() {
    return { version: 1, nodes: [], links: [], view: { x: 80, y: 80, scale: 1 } };
  }

  const uid = (p) => p + Math.random().toString(36).slice(2, 8) + Date.now().toString(36).slice(-4);
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const byId = (id) => state.nodes.find((n) => n.id === id);
  const linkById = (id) => state.links.find((l) => l.id === id);
  const childrenOf = (id) => state.nodes.filter((n) => n.parentId === id);
  const displayName = (n) => (n && n.name.trim()) || '(이름 없음)';

  function descendants(id) {
    const out = new Set();
    const stack = [id];
    while (stack.length) {
      const cur = stack.pop();
      for (const ch of childrenOf(cur)) {
        if (!out.has(ch.id)) { out.add(ch.id); stack.push(ch.id); }
      }
    }
    return out;
  }

  function pathOf(node) {
    const parts = [];
    const seen = new Set();
    let n = node;
    while (n && !seen.has(n.id)) {
      seen.add(n.id);
      parts.unshift(displayName(n));
      n = n.parentId ? byId(n.parentId) : null;
    }
    return '/' + parts.join('/');
  }

  // ================= 저장 / 상태 표시 =================
  let saveTimer = null;
  function save() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
        setStatus('브라우저에 자동 저장됨');
      } catch (e) {
        setStatus('자동 저장 실패');
      }
    }, 250);
  }

  function setStatus(text) { $('#status').textContent = text; }

  let toastTimer = null;
  function toast(text) {
    const el = $('#toast');
    el.textContent = text;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2200);
  }

  // 불러온 데이터를 검사하고 정리
  function normalize(d) {
    if (!d || typeof d !== 'object' || !Array.isArray(d.nodes)) {
      throw new Error('Directory Policy 형식의 JSON 파일이 아닙니다.');
    }
    const ids = new Set();
    const nodes = [];
    for (const n of d.nodes) {
      if (!n || typeof n.id !== 'string' || ids.has(n.id)) continue;
      ids.add(n.id);
      nodes.push({
        id: n.id,
        name: String(n.name ?? ''),
        owner: String(n.owner ?? ''),
        attrs: Array.isArray(n.attrs)
          ? n.attrs.filter((a) => a && typeof a === 'object').map((a) => ({ key: String(a.key ?? ''), value: String(a.value ?? '') }))
          : [],
        color: /^#[0-9a-f]{6}$/i.test(n.color) ? n.color : COLORS[0],
        x: Number.isFinite(+n.x) ? +n.x : 0,
        y: Number.isFinite(+n.y) ? +n.y : 0,
        parentId: typeof n.parentId === 'string' && n.parentId !== n.id ? n.parentId : null,
      });
    }
    const map = new Map(nodes.map((n) => [n.id, n]));
    for (const n of nodes) if (n.parentId && !map.has(n.parentId)) n.parentId = null;
    // 순환 참조 끊기
    for (const n of nodes) {
      const seen = new Set([n.id]);
      let p = n.parentId;
      while (p) {
        if (seen.has(p)) { n.parentId = null; break; }
        seen.add(p);
        p = map.get(p)?.parentId;
      }
    }
    const links = [];
    const linkIds = new Set();
    for (const l of Array.isArray(d.links) ? d.links : []) {
      if (!l || !map.has(l.from) || !map.has(l.to) || l.from === l.to) continue;
      let id = typeof l.id === 'string' ? l.id : uid('l');
      if (linkIds.has(id)) id = uid('l');
      linkIds.add(id);
      links.push({ id, from: l.from, to: l.to, label: String(l.label ?? '') });
    }
    const v = d.view || {};
    return {
      version: 1,
      nodes,
      links,
      view: {
        x: Number.isFinite(+v.x) ? +v.x : 80,
        y: Number.isFinite(+v.y) ? +v.y : 80,
        scale: Number.isFinite(+v.scale) ? clamp(+v.scale, MIN_SCALE, MAX_SCALE) : 1,
      },
    };
  }

  // ================= 그리기 =================
  function render() {
    blocksLayer.innerHTML = '';
    blockEls.clear();
    for (const n of state.nodes) {
      const el = document.createElement('div');
      el.className = 'block';
      el.dataset.id = n.id;
      fillBlock(el, n);
      blocksLayer.appendChild(el);
      blockEls.set(n.id, el);
    }
    applySelectionClass();
    renderEdges();
    applyView();
    $('#empty-hint').classList.toggle('show', state.nodes.length === 0);
  }

  function fillBlock(el, n) {
    el.style.left = n.x + 'px';
    el.style.top = n.y + 'px';
    el.style.setProperty('--c', n.color);
    el.innerHTML =
      '<div class="b-head"><span class="b-icon" aria-hidden="true">📁</span><span class="b-name"></span></div>' +
      '<div class="b-owner"></div>' +
      '<ul class="b-attrs"></ul>' +
      '<button class="b-add" type="button" title="하위 폴더 추가" aria-label="하위 폴더 추가">+</button>' +
      '<div class="b-handle" title="끌어서 다른 폴더와 선으로 연결"></div>';
    el.querySelector('.b-name').textContent = displayName(n);
    const owner = el.querySelector('.b-owner');
    if (n.owner.trim()) {
      owner.textContent = '👤 ' + n.owner.trim();
    } else {
      owner.textContent = '담당자 미지정';
      owner.classList.add('empty');
    }
    const ul = el.querySelector('.b-attrs');
    for (const a of n.attrs) {
      if (!a.key.trim() && !a.value.trim()) continue;
      const li = document.createElement('li');
      const k = document.createElement('span');
      k.className = 'k';
      k.textContent = a.key.trim() || '속성';
      const v = document.createElement('span');
      v.className = 'v';
      v.textContent = a.value;
      li.append(k, v);
      ul.appendChild(li);
    }
  }

  function updateBlock(id) {
    const n = byId(id);
    const el = blockEls.get(id);
    if (n && el) fillBlock(el, n);
    applySelectionClass();
    renderEdges();
  }

  function applySelectionClass() {
    for (const [id, el] of blockEls) {
      el.classList.toggle('selected', !!selected && selected.type === 'node' && selected.id === id);
    }
  }

  function box(id) {
    const n = byId(id);
    const el = blockEls.get(id);
    return { x: n.x, y: n.y, w: el ? el.offsetWidth : NODE_W, h: el ? el.offsetHeight : 60 };
  }

  // 두 블럭을 잇는 곡선 좌표
  function curve(a, b) {
    const ac = a.x + a.w / 2;
    const bc = b.x + b.w / 2;
    const dir = bc >= ac ? 1 : -1;
    const sx = dir > 0 ? a.x + a.w : a.x;
    const ex = dir > 0 ? b.x : b.x + b.w;
    const sy = a.y + a.h / 2;
    const ey = b.y + b.h / 2;
    const d = Math.max(40, Math.abs(ex - sx) / 2);
    return { sx, sy, c1x: sx + dir * d, c1y: sy, c2x: ex - dir * d, c2y: ey, ex, ey };
  }

  const pathD = (c) => `M${c.sx},${c.sy} C${c.c1x},${c.c1y} ${c.c2x},${c.c2y} ${c.ex},${c.ey}`;

  function bezierPoint(c, t) {
    const u = 1 - t;
    return {
      x: u * u * u * c.sx + 3 * u * u * t * c.c1x + 3 * u * t * t * c.c2x + t * t * t * c.ex,
      y: u * u * u * c.sy + 3 * u * u * t * c.c1y + 3 * u * t * t * c.c2y + t * t * t * c.ey,
    };
  }

  let tempLink = null; // 선 연결 중 { from, x, y }

  function renderEdges() {
    let h =
      '<defs>' +
      '<marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0L10,5L0,10z" fill="#8b93a7"/></marker>' +
      '<marker id="arrow-sel" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M0,0L10,5L0,10z" fill="#4f7cff"/></marker>' +
      '</defs>';
    // 상하위(트리) 연결
    for (const n of state.nodes) {
      if (!n.parentId) continue;
      const p = byId(n.parentId);
      if (!p) continue;
      h += `<path class="edge tree" stroke="${esc(p.color)}" d="${pathD(curve(box(p.id), box(n.id)))}"/>`;
    }
    // 자유 선 연결
    for (const l of state.links) {
      if (!byId(l.from) || !byId(l.to)) continue;
      const c = curve(box(l.from), box(l.to));
      const d = pathD(c);
      const sel = selected && selected.type === 'link' && selected.id === l.id;
      h += `<path class="edge link${sel ? ' sel' : ''}" marker-end="url(#${sel ? 'arrow-sel' : 'arrow'})" d="${d}"/>`;
      h += `<path class="link-hit" data-link="${esc(l.id)}" d="${d}"/>`;
      if (l.label.trim()) {
        const m = bezierPoint(c, 0.5);
        h += `<text class="link-label" x="${m.x}" y="${m.y}">${esc(l.label.trim())}</text>`;
      }
    }
    if (tempLink) {
      const a = box(tempLink.from);
      const c = curve(a, { x: tempLink.x, y: tempLink.y, w: 0, h: 0 });
      h += `<path class="edge temp" d="${pathD(c)}"/>`;
    }
    edgesSvg.innerHTML = h;
  }

  // ================= 화면 이동 / 확대 =================
  function applyView() {
    const v = state.view;
    world.style.transform = `translate(${v.x}px, ${v.y}px) scale(${v.scale})`;
    canvas.style.backgroundSize = `${24 * v.scale}px ${24 * v.scale}px`;
    canvas.style.backgroundPosition = `${v.x}px ${v.y}px`;
    $('#zoom-reset').textContent = Math.round(v.scale * 100) + '%';
  }

  function toWorld(cx, cy) {
    const r = canvas.getBoundingClientRect();
    const v = state.view;
    return { x: (cx - r.left - v.x) / v.scale, y: (cy - r.top - v.y) / v.scale };
  }

  function zoomAt(cx, cy, factor) {
    const r = canvas.getBoundingClientRect();
    const v = state.view;
    const ns = clamp(v.scale * factor, MIN_SCALE, MAX_SCALE);
    const k = ns / v.scale;
    const px = cx - r.left;
    const py = cy - r.top;
    v.x = px - (px - v.x) * k;
    v.y = py - (py - v.y) * k;
    v.scale = ns;
    applyView();
    save();
  }

  function zoomCenter(factor) {
    const r = canvas.getBoundingClientRect();
    zoomAt(r.left + r.width / 2, r.top + r.height / 2, factor);
  }

  function bounds() {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const n of state.nodes) {
      const b = box(n.id);
      minX = Math.min(minX, b.x);
      minY = Math.min(minY, b.y);
      maxX = Math.max(maxX, b.x + b.w);
      maxY = Math.max(maxY, b.y + b.h);
    }
    return { minX, minY, maxX, maxY, w: maxX - minX, h: maxY - minY };
  }

  function fit() {
    const v = state.view;
    if (!state.nodes.length) {
      v.x = 80; v.y = 80; v.scale = 1;
      applyView();
      return;
    }
    const r = canvas.getBoundingClientRect();
    const b = bounds();
    const pad = 50;
    const s = clamp(Math.min((r.width - pad * 2) / Math.max(b.w, 1), (r.height - pad * 2) / Math.max(b.h, 1)), MIN_SCALE, 1.2);
    v.scale = s;
    v.x = r.width / 2 - (b.minX + b.w / 2) * s;
    v.y = r.height / 2 - (b.minY + b.h / 2) * s;
    applyView();
    save();
  }

  // ================= 폴더 / 연결 조작 =================
  function addNode(opts = {}) {
    const n = {
      id: uid('n'),
      name: opts.name ?? '새 폴더',
      owner: opts.owner ?? '',
      attrs: opts.attrs ?? [],
      color: opts.color ?? COLORS[state.nodes.length % COLORS.length],
      x: Math.round(opts.x ?? 0),
      y: Math.round(opts.y ?? 0),
      parentId: opts.parentId ?? null,
    };
    state.nodes.push(n);
    return n;
  }

  function nextChildPos(parent, excludeId) {
    const pb = box(parent.id);
    const kids = childrenOf(parent.id).filter((k) => k.id !== excludeId);
    const x = parent.x + pb.w + 70;
    if (!kids.length) return { x, y: parent.y };
    let bottom = -Infinity;
    for (const k of kids) {
      const kb = box(k.id);
      bottom = Math.max(bottom, kb.y + kb.h);
    }
    return { x, y: bottom + 20 };
  }

  function addRootAt(x, y) {
    const n = addNode({ x: x - NODE_W / 2, y: y - 30 });
    render();
    select({ type: 'node', id: n.id }, true);
    save();
  }

  function addChild(pid) {
    const p = byId(pid);
    if (!p) return;
    const pos = nextChildPos(p);
    const n = addNode({ parentId: pid, color: p.color, x: pos.x, y: pos.y });
    render();
    select({ type: 'node', id: n.id }, true);
    save();
  }

  function moveSubtree(id, dx, dy) {
    const ids = descendants(id);
    ids.add(id);
    for (const sid of ids) {
      const n = byId(sid);
      n.x = Math.round(n.x + dx);
      n.y = Math.round(n.y + dy);
      const el = blockEls.get(sid);
      if (el) { el.style.left = n.x + 'px'; el.style.top = n.y + 'px'; }
    }
  }

  function attach(id, targetId) {
    const n = byId(id);
    const t = byId(targetId);
    if (!n || !t || id === targetId) return;
    if (descendants(id).has(targetId)) {
      toast('자기 하위 폴더 안으로는 넣을 수 없어요.');
      save();
      return;
    }
    if (n.parentId === targetId) {
      // 이미 하위 폴더: 놓은 위치를 그대로 유지
      save();
      return;
    }
    n.parentId = targetId;
    const pos = nextChildPos(t, id);
    moveSubtree(id, pos.x - n.x, pos.y - n.y);
    renderEdges();
    renderPanel();
    save();
    toast(`'${displayName(n)}' → '${displayName(t)}' 의 하위 폴더로 붙였어요.`);
  }

  function detach(id) {
    const n = byId(id);
    if (!n || !n.parentId) return;
    n.parentId = null;
    moveSubtree(id, 30, 30);
    renderEdges();
    renderPanel();
    save();
    toast('상위 연결을 해제했어요.');
  }

  function deleteNode(id) {
    const n = byId(id);
    if (!n) return;
    const sub = descendants(id);
    if (sub.size && !confirm(`'${displayName(n)}' 와(과) 하위 폴더 ${sub.size}개를 모두 삭제할까요?`)) return;
    sub.add(id);
    state.nodes = state.nodes.filter((x) => !sub.has(x.id));
    state.links = state.links.filter((l) => !sub.has(l.from) && !sub.has(l.to));
    selected = null;
    render();
    renderPanel();
    save();
  }

  function addLink(from, to) {
    if (from === to) return;
    if (state.links.some((l) => (l.from === from && l.to === to) || (l.from === to && l.to === from))) {
      toast('이미 선으로 연결된 폴더예요.');
      return;
    }
    const l = { id: uid('l'), from, to, label: '' };
    state.links.push(l);
    select({ type: 'link', id: l.id });
    save();
    toast('선으로 연결했어요. 오른쪽 패널에서 연결 설명을 적을 수 있어요.');
  }

  function deleteLink(id) {
    state.links = state.links.filter((l) => l.id !== id);
    if (selected && selected.type === 'link' && selected.id === id) selected = null;
    renderEdges();
    renderPanel();
    save();
  }

  function select(s, focusName = false) {
    selected = s;
    applySelectionClass();
    renderEdges();
    renderPanel();
    if (focusName) {
      const input = $('#f-name');
      if (input && window.matchMedia('(hover: hover)').matches) { input.focus(); input.select(); }
    }
  }

  // 트리 구조에 맞춰 자동 정렬
  function layoutAll(roots = state.nodes.filter((n) => !n.parentId), startX = 0, startY = 0) {
    const GAP_X = 70, GAP_Y = 18, ROOT_GAP = 50;
    const visiting = new Set();
    const place = (n, x, y0) => {
      visiting.add(n.id);
      const b = box(n.id);
      n.x = x;
      const kids = childrenOf(n.id).filter((k) => !visiting.has(k.id));
      if (!kids.length) { n.y = y0; return b.h; }
      let cy = y0;
      for (const k of kids) cy += place(k, x + b.w + GAP_X, cy) + GAP_Y;
      const total = cy - GAP_Y - y0;
      if (total >= b.h) {
        n.y = Math.round(y0 + (total - b.h) / 2);
        return total;
      }
      n.y = y0;
      return b.h;
    };
    let y = startY;
    for (const r of roots) y += place(r, startX, y) + ROOT_GAP;
    for (const n of state.nodes) {
      const el = blockEls.get(n.id);
      if (el) { el.style.left = n.x + 'px'; el.style.top = n.y + 'px'; }
    }
    renderEdges();
    save();
  }

  // ================= 속성 패널 =================
  function renderPanel() {
    panelBody.innerHTML = '';
    if (selected && selected.type === 'node' && byId(selected.id)) return renderNodePanel(byId(selected.id));
    if (selected && selected.type === 'link' && linkById(selected.id)) return renderLinkPanel(linkById(selected.id));
    selected = null;
    renderGuide();
  }

  function el(tag, attrs = {}, ...children) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === 'class') e.className = v;
      else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
      else if (k === 'text') e.textContent = v;
      else e.setAttribute(k, v);
    }
    for (const c of children) if (c != null) e.append(c);
    return e;
  }

  function renderNodePanel(n) {
    const pathEl = el('div', { class: 'path', text: pathOf(n) });
    const refreshPath = () => { pathEl.textContent = pathOf(n); };

    const nameIn = el('input', { class: 'input', id: 'f-name', type: 'text', placeholder: '예: 2026_계약서', maxlength: '120' });
    nameIn.value = n.name;
    nameIn.addEventListener('input', () => { n.name = nameIn.value; updateBlock(n.id); refreshPath(); save(); });

    const ownerIn = el('input', { class: 'input', id: 'f-owner', type: 'text', placeholder: '예: 김OO / 인프라팀', maxlength: '120' });
    ownerIn.value = n.owner;
    ownerIn.addEventListener('input', () => { n.owner = ownerIn.value; updateBlock(n.id); save(); });

    // 색상
    const sw = el('div', { class: 'swatches' });
    for (const c of COLORS) {
      sw.append(el('button', {
        class: 'swatch' + (n.color.toLowerCase() === c ? ' on' : ''),
        type: 'button',
        style: `background:${c}`,
        title: c,
        'aria-label': '색상 ' + c,
        onclick: () => { n.color = c; updateBlock(n.id); renderPanel(); save(); },
      }));
    }
    const custom = el('input', { class: 'swatch-custom', type: 'color', title: '직접 고르기', 'aria-label': '색상 직접 고르기' });
    custom.value = n.color;
    custom.addEventListener('input', () => { n.color = custom.value; updateBlock(n.id); save(); });
    custom.addEventListener('change', () => renderPanel());
    sw.append(custom);

    // 키:값 속성
    const attrBox = el('div');
    n.attrs.forEach((a, i) => {
      const k = el('input', { class: 'input k-in', type: 'text', placeholder: '키 (예: 권한)', 'aria-label': '속성 키' });
      k.value = a.key;
      k.addEventListener('input', () => { a.key = k.value; updateBlock(n.id); save(); });
      const v = el('input', { class: 'input v-in', type: 'text', placeholder: '값 (예: 읽기 전용)', 'aria-label': '속성 값' });
      v.value = a.value;
      v.addEventListener('input', () => { a.value = v.value; updateBlock(n.id); save(); });
      const del = el('button', {
        class: 'icon-btn', type: 'button', title: '속성 삭제', 'aria-label': '속성 삭제', text: '×',
        onclick: () => { n.attrs.splice(i, 1); updateBlock(n.id); renderPanel(); save(); },
      });
      attrBox.append(el('div', { class: 'attr-row' }, k, v, del));
    });
    const addAttr = el('button', {
      class: 'btn small', type: 'button', text: '＋ 속성 추가',
      onclick: () => {
        n.attrs.push({ key: '', value: '' });
        updateBlock(n.id);
        renderPanel();
        const rows = panelBody.querySelectorAll('.attr-row .k-in');
        rows[rows.length - 1]?.focus();
        save();
      },
    });

    // 연결 관계
    const rel = el('div', { class: 'rel' });
    const parent = n.parentId ? byId(n.parentId) : null;
    if (parent) {
      rel.append(el('div', { class: 'rel-row' },
        el('span', { class: 't' }, el('span', { class: 'muted', text: '상위 ' }), document.createTextNode('📁 ' + displayName(parent))),
        el('button', { class: 'btn small', type: 'button', text: '연결 해제', onclick: () => detach(n.id) })));
    } else {
      rel.append(el('div', { class: 'hint', text: '최상위 폴더예요. 다른 폴더 블럭 위에 끌어다 놓으면 그 폴더의 하위로 붙어요.' }));
    }
    const kids = childrenOf(n.id);
    if (kids.length) {
      rel.append(el('div', { class: 'hint', text: `하위 폴더 ${kids.length}개: ${kids.map(displayName).join(', ')}` }));
    }
    const myLinks = state.links.filter((l) => l.from === n.id || l.to === n.id);
    for (const l of myLinks) {
      const other = byId(l.from === n.id ? l.to : l.from);
      const arrow = l.from === n.id ? '→ ' : '← ';
      rel.append(el('div', { class: 'rel-row' },
        el('span', { class: 't', text: `🔗 ${arrow}${displayName(other)}${l.label.trim() ? ' (' + l.label.trim() + ')' : ''}` }),
        el('button', { class: 'btn small', type: 'button', text: '보기', onclick: () => select({ type: 'link', id: l.id }) })));
    }

    panelBody.append(
      el('h2', {}, el('span', { text: '📁' }), el('span', { text: '폴더 속성' })),
      el('div', { class: 'field' }, el('span', { text: '경로' }), pathEl),
      el('label', { class: 'field' }, el('span', { text: '폴더 이름' }), nameIn),
      el('label', { class: 'field' }, el('span', { text: '담당자' }), ownerIn),
      el('div', { class: 'field' }, el('span', { text: '색상' }), sw),
      el('h3', { text: '추가 속성 (키 : 값)' }),
      attrBox,
      addAttr,
      el('h3', { text: '연결' }),
      rel,
      el('div', { class: 'actions' },
        el('button', { class: 'btn', type: 'button', text: '＋ 하위 폴더', onclick: () => addChild(n.id) }),
        el('button', { class: 'btn danger', type: 'button', text: '폴더 삭제', onclick: () => deleteNode(n.id) })),
    );
  }

  function renderLinkPanel(l) {
    const a = byId(l.from);
    const b = byId(l.to);
    const labelIn = el('input', { class: 'input', type: 'text', placeholder: '예: 백업 대상, 참조, 동기화', maxlength: '80' });
    labelIn.value = l.label;
    labelIn.addEventListener('input', () => { l.label = labelIn.value; renderEdges(); save(); });
    panelBody.append(
      el('h2', {}, el('span', { text: '🔗' }), el('span', { text: '선 연결' })),
      el('div', { class: 'rel' },
        el('div', { class: 'rel-row' }, el('span', { class: 't', text: '📁 ' + displayName(a) }),
          el('button', { class: 'btn small', type: 'button', text: '선택', onclick: () => select({ type: 'node', id: a.id }) })),
        el('div', { class: 'hint', style: 'text-align:center', text: '↓' }),
        el('div', { class: 'rel-row' }, el('span', { class: 't', text: '📁 ' + displayName(b) }),
          el('button', { class: 'btn small', type: 'button', text: '선택', onclick: () => select({ type: 'node', id: b.id }) }))),
      el('label', { class: 'field', style: 'margin-top:12px' }, el('span', { text: '연결 설명' }), labelIn),
      el('div', { class: 'actions' },
        el('button', { class: 'btn', type: 'button', text: '방향 바꾸기', onclick: () => { [l.from, l.to] = [l.to, l.from]; renderEdges(); renderPanel(); save(); } }),
        el('button', { class: 'btn danger', type: 'button', text: '연결 삭제', onclick: () => deleteLink(l.id) })),
    );
  }

  function renderGuide() {
    const g = el('div', { class: 'guide' });
    g.innerHTML = `
      <h2><span>🧩</span><span>사용법</span></h2>
      <ol>
        <li><b>폴더 만들기</b> — 빈 곳을 더블클릭하거나 상단의 <b>＋ 폴더 추가</b>.</li>
        <li><b>하위로 조립</b> — 블럭을 끌어 다른 블럭 <b>위에 놓으면</b> 그 폴더의 하위 폴더로 붙어요. 상위 폴더를 옮기면 하위도 함께 움직여요.</li>
        <li><b>선으로 연결</b> — 블럭 오른쪽의 <b>동그란 손잡이</b>를 끌어 다른 블럭에 놓으면 자유롭게 선으로 이어져요.</li>
        <li><b>속성 적기</b> — 블럭을 클릭하면 이 패널에서 이름, 담당자, 키:값 속성을 적을 수 있어요.</li>
        <li><b>화면 이동</b> — 빈 곳을 끌면 이동, 마우스 휠이나 두 손가락으로 확대·축소.</li>
      </ol>
      <h3>단축키</h3>
      <ul>
        <li><kbd>Tab</kbd> 선택한 폴더에 하위 폴더 추가</li>
        <li><kbd>Delete</kbd> 선택한 폴더/연결 삭제</li>
        <li><kbd>Esc</kbd> 선택 해제</li>
      </ul>
      <h3>선 모양</h3>
      <div class="legend">
        <span><i></i> 상위 → 하위 폴더 (블럭 위에 놓아 조립)</span>
        <span><i class="dash"></i> 자유 연결 (손잡이로 이은 선)</span>
      </div>
      <h3>저장</h3>
      <p class="hint">작업 내용은 이 브라우저에 자동 저장돼요. 다른 기기로 옮기거나 백업하려면 <b>JSON 내보내기</b>를 쓰고, <b>JSON 불러오기</b>로 다시 열 수 있어요.</p>`;
    panelBody.append(g);
  }

  // ================= 포인터(마우스·터치) 조작 =================
  let drag = null;
  const pointers = new Map();
  let pinch = null;

  function blockAt(cx, cy, exclude) {
    for (const e of document.elementsFromPoint(cx, cy)) {
      const b = e.closest && e.closest('.block');
      if (b && blocksLayer.contains(b) && !exclude.has(b.dataset.id)) return b.dataset.id;
    }
    return null;
  }

  function setHighlight(cls, id) {
    for (const [bid, e] of blockEls) e.classList.toggle(cls, bid === id);
  }

  function pinchInfo() {
    const [a, b] = [...pointers.values()];
    return { d: Math.hypot(a.x - b.x, a.y - b.y), cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2 };
  }

  function endDrag(cancelled) {
    if (!drag) return;
    const d = drag;
    drag = null;
    canvas.classList.remove('panning');
    if (d.type === 'node') {
      blockEls.get(d.id)?.classList.remove('dragging');
      setHighlight('drop-target', null);
      if (cancelled) { save(); return; }
      if (!d.moved) select({ type: 'node', id: d.id });
      else if (d.target) attach(d.id, d.target);
      else save();
    } else if (d.type === 'link') {
      tempLink = null;
      setHighlight('link-target', null);
      if (!cancelled && d.target) addLink(d.from, d.target);
      else renderEdges();
    } else if (d.type === 'pan') {
      if (!cancelled && !d.moved) select(null);
      save();
    }
  }

  canvas.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const t = e.target;
    if (t.closest('.b-add') || t.closest('.zoom')) return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (pointers.size === 2) {
      // 두 손가락: 확대/축소로 전환
      if (drag && drag.type === 'node') {
        // 드래그 취소: 원래 위치로
        for (const [sid, o] of drag.orig) {
          const n = byId(sid);
          n.x = o.x; n.y = o.y;
          const be = blockEls.get(sid);
          if (be) { be.style.left = n.x + 'px'; be.style.top = n.y + 'px'; }
        }
        renderEdges();
      }
      endDrag(true);
      for (const pid of pointers.keys()) {
        try { canvas.setPointerCapture(pid); } catch (_) { /* 이미 끝난 포인터 */ }
      }
      const p = pinchInfo();
      pinch = { d: p.d, scale: state.view.scale };
      e.preventDefault();
      return;
    }
    if (pointers.size > 2) {
      try { canvas.setPointerCapture(e.pointerId); } catch (_) { /* 무시 */ }
      return;
    }

    const handle = t.closest('.b-handle');
    const block = t.closest('.block');
    const hit = t.closest('.link-hit');

    if (handle && block) {
      const w = toWorld(e.clientX, e.clientY);
      drag = { type: 'link', from: block.dataset.id, target: null };
      tempLink = { from: block.dataset.id, x: w.x, y: w.y };
    } else if (block) {
      const id = block.dataset.id;
      const sub = descendants(id);
      sub.add(id);
      const orig = new Map();
      for (const sid of sub) { const n = byId(sid); orig.set(sid, { x: n.x, y: n.y }); }
      drag = { type: 'node', id, sub, orig, sx: e.clientX, sy: e.clientY, moved: false, target: null };
    } else if (hit) {
      pointers.delete(e.pointerId);
      select({ type: 'link', id: hit.dataset.link });
      return;
    } else {
      drag = { type: 'pan', sx: e.clientX, sy: e.clientY, vx: state.view.x, vy: state.view.y, moved: false };
      canvas.classList.add('panning');
    }
    try { canvas.setPointerCapture(e.pointerId); } catch (_) { /* 무시 */ }
    e.preventDefault();
    canvas.focus({ preventScroll: true });
  });

  canvas.addEventListener('pointermove', (e) => {
    if (pointers.has(e.pointerId)) pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (pinch && pointers.size >= 2) {
      const p = pinchInfo();
      const target = clamp(pinch.scale * (p.d / Math.max(pinch.d, 1)), MIN_SCALE, MAX_SCALE);
      zoomAt(p.cx, p.cy, target / state.view.scale);
      return;
    }
    if (!drag) return;

    if (drag.type === 'node') {
      const dxs = e.clientX - drag.sx;
      const dys = e.clientY - drag.sy;
      if (!drag.moved && Math.hypot(dxs, dys) < 4) return;
      if (!drag.moved) {
        drag.moved = true;
        blockEls.get(drag.id)?.classList.add('dragging');
      }
      const s = state.view.scale;
      for (const [sid, o] of drag.orig) {
        const n = byId(sid);
        n.x = Math.round(o.x + dxs / s);
        n.y = Math.round(o.y + dys / s);
        const be = blockEls.get(sid);
        if (be) { be.style.left = n.x + 'px'; be.style.top = n.y + 'px'; }
      }
      drag.target = blockAt(e.clientX, e.clientY, drag.sub);
      setHighlight('drop-target', drag.target);
      renderEdges();
    } else if (drag.type === 'link') {
      const w = toWorld(e.clientX, e.clientY);
      tempLink.x = w.x;
      tempLink.y = w.y;
      drag.target = blockAt(e.clientX, e.clientY, new Set([drag.from]));
      setHighlight('link-target', drag.target);
      renderEdges();
    } else if (drag.type === 'pan') {
      const dx = e.clientX - drag.sx;
      const dy = e.clientY - drag.sy;
      if (Math.hypot(dx, dy) > 3) drag.moved = true;
      state.view.x = drag.vx + dx;
      state.view.y = drag.vy + dy;
      applyView();
    }
  });

  function onPointerEnd(e, cancelled) {
    pointers.delete(e.pointerId);
    if (pinch) {
      if (pointers.size < 2) { pinch = null; save(); }
      return;
    }
    endDrag(cancelled);
  }
  canvas.addEventListener('pointerup', (e) => onPointerEnd(e, false));
  canvas.addEventListener('pointercancel', (e) => onPointerEnd(e, true));

  canvas.addEventListener('click', (e) => {
    const add = e.target.closest('.b-add');
    if (add) {
      e.stopPropagation();
      addChild(add.closest('.block').dataset.id);
    }
  });

  canvas.addEventListener('dblclick', (e) => {
    // 포인터 캡처 때문에 e.target이 캔버스로 바뀔 수 있으므로, 실제 좌표 아래 요소로 확인
    const under = document.elementsFromPoint(e.clientX, e.clientY);
    if (under.some((u) => u.closest && (u.closest('.block') || u.closest('.zoom') || u.closest('.link-hit')))) return;
    const w = toWorld(e.clientX, e.clientY);
    addRootAt(w.x, w.y);
  });

  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    const factor = Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015));
    zoomAt(e.clientX, e.clientY, factor);
  }, { passive: false });

  document.addEventListener('keydown', (e) => {
    const active = document.activeElement;
    const tag = active && active.tagName;
    if (['INPUT', 'TEXTAREA', 'SELECT'].includes(tag)) {
      if (e.key === 'Escape') active.blur();
      return;
    }
    // 버튼 등 다른 요소에 포커스가 있으면 키보드 기본 동작(Tab 이동 등)을 그대로 둠
    if (active && active !== document.body && active !== canvas) return;
    if ((e.key === 'Delete' || e.key === 'Backspace') && selected) {
      e.preventDefault();
      if (selected.type === 'node') deleteNode(selected.id);
      else deleteLink(selected.id);
    } else if (e.key === 'Escape') {
      select(null);
    } else if (e.key === 'Tab' && selected && selected.type === 'node') {
      e.preventDefault();
      addChild(selected.id);
    }
  });

  // ================= 템플릿 =================
  const A = (pairs) => pairs.map(([key, value]) => ({ key, value }));
  const TEMPLATES = [
    {
      id: 'project',
      name: '기본 프로젝트',
      tree: {
        name: 'project', owner: 'PM', attrs: A([['권한', '팀 전체 읽기']]),
        children: [
          { name: 'docs', owner: '기획팀', attrs: A([['보존 기간', '영구']]), children: [{ name: '회의록' }, { name: '요구사항' }] },
          { name: 'src', owner: '개발팀', attrs: A([['권한', '개발팀 쓰기']]), children: [{ name: 'components' }, { name: 'utils' }] },
          { name: 'assets', owner: '디자인팀', attrs: A([['형식', 'PNG, SVG']]) },
          { name: 'archive', attrs: A([['권한', '읽기 전용'], ['보존 기간', '3년']]) },
        ],
      },
    },
    {
      id: 'company',
      name: '회사 공유 드라이브',
      tree: {
        name: '공유 드라이브', owner: '총무팀', attrs: A([['관리 주기', '분기별 점검']]),
        children: [
          {
            name: '경영지원', owner: '경영지원팀',
            children: [
              { name: '인사', owner: '인사담당', attrs: A([['보안 등급', '대외비'], ['권한', '인사팀만']]) },
              { name: '재무', owner: '재무담당', attrs: A([['보안 등급', '대외비'], ['보존 기간', '5년']]) },
            ],
          },
          {
            name: '영업', owner: '영업팀',
            children: [
              { name: '고객사', attrs: A([['권한', '영업팀 쓰기']]) },
              { name: '계약서', attrs: A([['보안 등급', '대외비'], ['보존 기간', '10년']]) },
            ],
          },
          { name: '개발', owner: '개발팀', children: [{ name: '설계 문서' }, { name: '릴리스 노트' }] },
          {
            name: '공용', owner: '총무팀', attrs: A([['권한', '전 직원 읽기']]),
            children: [{ name: '양식' }, { name: '공지' }],
          },
        ],
      },
    },
    {
      id: 'personal',
      name: '개인 문서 정리',
      tree: {
        name: '내 문서', owner: '나',
        children: [
          { name: '업무', children: [{ name: '진행 중' }, { name: '완료', attrs: A([['정리', '연말에 보관']]) }] },
          { name: '개인', attrs: A([['백업', '클라우드']]) },
          { name: '사진', attrs: A([['정리 기준', '연도/월']]) },
          { name: '백업', attrs: A([['주기', '매주 일요일']]) },
        ],
      },
    },
    { id: 'empty', name: '빈 캔버스', tree: null },
  ];

  function applyTemplate(tpl) {
    state = emptyState();
    selected = null;
    if (tpl.tree) {
      const build = (t, parentId, color, depth) => {
        const n = addNode({ name: t.name, owner: t.owner || '', attrs: (t.attrs || []).map((a) => ({ ...a })), color, parentId });
        (t.children || []).forEach((c, i) => build(c, n.id, depth === 0 ? COLORS[(i + 1) % COLORS.length] : color, depth + 1));
      };
      build(tpl.tree, null, COLORS[0], 0);
    }
    render();
    renderPanel();
    if (state.nodes.length) layoutAll();
    fit();
    save();
  }

  const tplSelect = $('#tpl-select');
  for (const t of TEMPLATES) tplSelect.append(el('option', { value: t.id, text: t.name }));
  tplSelect.addEventListener('change', () => {
    const tpl = TEMPLATES.find((t) => t.id === tplSelect.value);
    tplSelect.value = '';
    if (!tpl) return;
    if (state.nodes.length && !confirm(`'${tpl.name}' 템플릿을 불러오면 현재 캔버스가 바뀌어요.\n(필요하면 먼저 JSON으로 내보내 두세요.) 계속할까요?`)) return;
    applyTemplate(tpl);
    toast(`'${tpl.name}' 템플릿을 불러왔어요.`);
  });

  // ================= 내보내기 / 불러오기 =================
  function download(blob, filename) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1500);
  }

  function stamp() {
    const d = new Date();
    const p = (x) => String(x).padStart(2, '0');
    return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
  }

  function exportJSON() {
    const data = {
      app: 'directory-policy',
      version: 1,
      exportedAt: new Date().toISOString(),
      nodes: state.nodes.map((n) => ({ ...n, path: pathOf(n) })),
      links: state.links,
      view: state.view,
    };
    download(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }), `directory-policy-${stamp()}.json`);
    toast('JSON 파일로 내보냈어요.');
  }

  function importJSON(file) {
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = parseAnyJSON(String(reader.result));
        if (state.nodes.length && !confirm('불러온 파일로 현재 캔버스를 바꿀까요?')) return;
        if (parsed.kind === 'tree') {
          loadTree(parsed.roots, false);
          toast(`'${file.name}' 을(를) 불러왔어요. (폴더 ${state.nodes.length}개)`);
          return;
        }
        state = parsed.state;
        selected = null;
        render();
        renderPanel();
        fit();
        save();
        toast(`'${file.name}' 을(를) 불러왔어요. (폴더 ${state.nodes.length}개)`);
      } catch (err) {
        alert('불러오기 실패: ' + (err instanceof SyntaxError ? 'JSON 형식이 올바르지 않아요.' : err.message));
      }
    };
    reader.onerror = () => alert('파일을 읽지 못했어요.');
    reader.readAsText(file);
  }

  function roundRectPath(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  function fitText(ctx, text, maxW) {
    if (ctx.measureText(text).width <= maxW) return text;
    let s = text;
    while (s.length && ctx.measureText(s + '…').width > maxW) s = s.slice(0, -1);
    return s + '…';
  }

  function exportPNG() {
    if (!state.nodes.length) { toast('저장할 폴더가 없어요.'); return; }
    const b = bounds();
    const pad = 40;
    const W = b.w + pad * 2;
    const H = b.h + pad * 2;
    // 브라우저 캔버스 한도(한 변 약 16,000px, 넓이 약 2억 6천만 픽셀) 안에서 최대 2배 해상도
    const MAX_SIDE = 12000;
    const MAX_AREA = 100000000;
    const scale = Math.min(2, MAX_SIDE / W, MAX_SIDE / H, Math.sqrt(MAX_AREA / (W * H)));
    const c = document.createElement('canvas');
    c.width = Math.ceil(W * scale);
    c.height = Math.ceil(H * scale);
    const ctx = c.getContext('2d');
    ctx.scale(scale, scale);
    ctx.fillStyle = '#f4f6fa';
    ctx.fillRect(0, 0, W, H);
    ctx.translate(pad - b.minX, pad - b.minY);

    const drawCurve = (cv) => {
      ctx.beginPath();
      ctx.moveTo(cv.sx, cv.sy);
      ctx.bezierCurveTo(cv.c1x, cv.c1y, cv.c2x, cv.c2y, cv.ex, cv.ey);
      ctx.stroke();
    };

    // 트리 선
    ctx.lineWidth = 2.2;
    for (const n of state.nodes) {
      if (!n.parentId || !byId(n.parentId)) continue;
      const p = byId(n.parentId);
      ctx.strokeStyle = p.color;
      ctx.globalAlpha = 0.8;
      drawCurve(curve(box(p.id), box(n.id)));
    }
    ctx.globalAlpha = 1;
    // 자유 연결
    for (const l of state.links) {
      if (!byId(l.from) || !byId(l.to)) continue;
      const cv = curve(box(l.from), box(l.to));
      ctx.strokeStyle = '#8b93a7';
      ctx.setLineDash([7, 5]);
      drawCurve(cv);
      ctx.setLineDash([]);
      const ang = Math.atan2(cv.ey - cv.c2y, cv.ex - cv.c2x);
      ctx.fillStyle = '#8b93a7';
      ctx.beginPath();
      ctx.moveTo(cv.ex, cv.ey);
      ctx.lineTo(cv.ex - 11 * Math.cos(ang - 0.42), cv.ey - 11 * Math.sin(ang - 0.42));
      ctx.lineTo(cv.ex - 11 * Math.cos(ang + 0.42), cv.ey - 11 * Math.sin(ang + 0.42));
      ctx.closePath();
      ctx.fill();
      if (l.label.trim()) {
        const m = bezierPoint(cv, 0.5);
        ctx.font = `12px ${getComputedStyle(document.body).fontFamily}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.lineWidth = 5;
        ctx.lineJoin = 'round';
        ctx.strokeStyle = '#f4f6fa';
        ctx.strokeText(l.label.trim(), m.x, m.y);
        ctx.fillStyle = '#4b5563';
        ctx.fillText(l.label.trim(), m.x, m.y);
        ctx.lineWidth = 2.2;
      }
    }

    // 블럭
    const s = state.view.scale;
    for (const n of state.nodes) {
      const bx = box(n.id);
      const blockEl = blockEls.get(n.id);
      ctx.save();
      ctx.shadowColor = 'rgba(15,23,42,0.10)';
      ctx.shadowBlur = 10;
      ctx.shadowOffsetY = 3;
      roundRectPath(ctx, bx.x, bx.y, bx.w, bx.h, 10);
      ctx.fillStyle = '#ffffff';
      ctx.fill();
      ctx.restore();
      ctx.save();
      roundRectPath(ctx, bx.x, bx.y, bx.w, bx.h, 10);
      ctx.clip();
      ctx.fillStyle = n.color;
      ctx.fillRect(bx.x, bx.y, 6, bx.h);
      ctx.restore();
      roundRectPath(ctx, bx.x + 0.5, bx.y + 0.5, bx.w - 1, bx.h - 1, 10);
      ctx.strokeStyle = '#dfe3ea';
      ctx.lineWidth = 1;
      ctx.stroke();

      // 구분선
      const ul = blockEl.querySelector('.b-attrs');
      const br = blockEl.getBoundingClientRect();
      if (ul && ul.children.length) {
        const ur = ul.getBoundingClientRect();
        const ly = bx.y + (ur.top - br.top) / s;
        ctx.strokeStyle = '#e3e7ee';
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(bx.x + (ur.left - br.left) / s, ly + 0.5);
        ctx.lineTo(bx.x + (ur.right - br.left) / s, ly + 0.5);
        ctx.stroke();
        ctx.setLineDash([]);
      }
      // 글자: 화면에 보이는 위치 그대로 옮겨 그림
      for (const t of blockEl.querySelectorAll('.b-icon, .b-name, .b-owner, .b-attrs .k, .b-attrs .v')) {
        const r = t.getBoundingClientRect();
        const cs = getComputedStyle(t);
        ctx.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
        ctx.fillStyle = cs.color;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        const x = bx.x + (r.left - br.left) / s;
        const y = bx.y + (r.top - br.top + r.height / 2) / s;
        ctx.fillText(fitText(ctx, t.textContent, r.width / s + 1), x, y);
      }
    }

    c.toBlob((blob) => {
      if (!blob) { alert('PNG를 만들지 못했어요.'); return; }
      download(blob, `directory-policy-${stamp()}.png`);
      toast('PNG 이미지로 저장했어요.');
    }, 'image/png');
  }

  // ================= 버튼 연결 =================
  $('#btn-add').addEventListener('click', () => {
    const r = canvas.getBoundingClientRect();
    const sel = selected && selected.type === 'node' ? selected.id : null;
    if (sel) { addChild(sel); return; }
    const w = toWorld(r.left + r.width / 2 + (Math.random() - 0.5) * 80, r.top + r.height / 2 + (Math.random() - 0.5) * 80);
    addRootAt(w.x, w.y);
  });
  $('#btn-layout').addEventListener('click', () => {
    if (!state.nodes.length) return;
    layoutAll();
    fit();
    toast('트리 구조에 맞춰 정렬했어요.');
  });
  $('#btn-export').addEventListener('click', exportJSON);
  $('#btn-import').addEventListener('click', () => $('#file-input').click());
  $('#file-input').addEventListener('change', (e) => {
    const f = e.target.files && e.target.files[0];
    if (f) importJSON(f);
    e.target.value = '';
  });
  $('#btn-png').addEventListener('click', exportPNG);
  $('#btn-clear').addEventListener('click', () => {
    if (state.nodes.length && !confirm('캔버스를 모두 비울까요? (필요하면 먼저 JSON으로 내보내 두세요.)')) return;
    applyTemplate(TEMPLATES.find((t) => t.id === 'empty'));
  });
  $('#zoom-in').addEventListener('click', () => zoomCenter(1.2));
  $('#zoom-out').addEventListener('click', () => zoomCenter(1 / 1.2));
  $('#zoom-reset').addEventListener('click', () => zoomCenter(1 / state.view.scale));
  $('#zoom-fit').addEventListener('click', fit);

  // ================= 폴더 구조 JSON (트리 형식) =================
  const TREE_MAX_NODES = 3000;   // JSON으로 띄울 수 있는 최대 폴더 수
  const SCAN_MAX_NODES = 1500;   // 로컬 분석 결과에 넣을 최대 폴더 수
  const SCAN_MAX_FILES = 300000; // 로컬 분석 시 읽을 최대 파일 수
  const DEFAULT_EXCLUDES = 'node_modules, .git, .svn, .hg, .next, .nuxt, dist, build, out, target, __pycache__, .venv, venv, .idea, .vscode';

  const SAMPLE_TREE = {
    name: 'project',
    owner: 'PM',
    attrs: { '권한': '팀 전체 읽기' },
    children: [
      { name: 'docs', owner: '기획팀', attrs: { '보존 기간': '영구' }, children: [{ name: '회의록' }, { name: '요구사항' }] },
      { name: 'src', owner: '개발팀', attrs: { '권한': '개발팀 쓰기' }, children: [{ name: 'components' }, { name: 'utils' }] },
      { name: 'archive', attrs: { '권한': '읽기 전용', '보존 기간': '3년' } },
    ],
  };

  // attrs: {키: 값} 객체, [{key, value}] 배열, [[키, 값]] 배열 모두 허용
  function treeAttrs(a) {
    if (a == null) return [];
    const str = (v) => (v !== null && typeof v === 'object' ? JSON.stringify(v) : String(v ?? ''));
    if (Array.isArray(a)) {
      return a.map((x) => {
        if (Array.isArray(x)) return { key: str(x[0]), value: str(x[1]) };
        if (x && typeof x === 'object') return { key: str(x.key), value: str(x.value) };
        return null;
      }).filter(Boolean);
    }
    if (typeof a === 'object') return Object.entries(a).map(([k, v]) => ({ key: k, value: str(v) }));
    throw new Error('attrs는 { "키": "값" } 형태의 객체여야 합니다.');
  }

  function parseTree(data) {
    const list = Array.isArray(data) ? data : [data];
    if (!list.length) throw new Error('폴더가 하나도 없어요.');
    let count = 0;
    const conv = (t, depth, where) => {
      if (!t || typeof t !== 'object' || Array.isArray(t)) {
        throw new Error(`${where}: 폴더는 { "name": "..." } 형태의 객체여야 합니다.`);
      }
      if (depth > 64) throw new Error('폴더 깊이가 너무 깊어요. (최대 64단계)');
      if (++count > TREE_MAX_NODES) throw new Error(`폴더가 너무 많아요. (최대 ${TREE_MAX_NODES}개)`);
      const name = String(t.name ?? '');
      const label = name || where;
      const kids = t.children == null ? [] : t.children;
      if (!Array.isArray(kids)) throw new Error(`'${label}'의 children은 배열 [ ] 이어야 합니다.`);
      let attrs;
      try { attrs = treeAttrs(t.attrs); } catch (e) { throw new Error(`'${label}': ${e.message}`); }
      return {
        name,
        owner: String(t.owner ?? ''),
        attrs,
        color: /^#[0-9a-f]{6}$/i.test(t.color) ? t.color : null,
        children: kids.map((c, i) => conv(c, depth + 1, `'${label}'의 ${i + 1}번째 하위 폴더`)),
      };
    };
    return list.map((t, i) => conv(t, 0, `${i + 1}번째 최상위 폴더`));
  }

  // 전체 형식(nodes/links) 또는 폴더 구조(트리) 형식을 구분해서 읽기
  function parseAnyJSON(text) {
    const data = JSON.parse(text);
    if (data && typeof data === 'object' && !Array.isArray(data) && Array.isArray(data.nodes)) {
      return { kind: 'full', state: normalize(data) };
    }
    const tree = data && typeof data === 'object' && !Array.isArray(data) && data.tree !== undefined ? data.tree : data;
    return { kind: 'tree', roots: parseTree(tree) };
  }

  function loadTree(roots, append) {
    let startX = 0;
    let startY = 0;
    if (append && state.nodes.length) {
      const b = bounds();
      startX = b.minX;
      startY = b.maxY + 80;
    } else {
      state = emptyState();
    }
    selected = null;
    const rootOffset = state.nodes.filter((n) => !n.parentId).length;
    const created = [];
    const build = (t, parentId, color, depth) => {
      const n = addNode({ name: t.name, owner: t.owner, attrs: t.attrs.map((a) => ({ ...a })), color: t.color || color, parentId });
      if (!parentId) created.push(n);
      t.children.forEach((c, i) => build(c, n.id, depth === 0 ? COLORS[(i + 1) % COLORS.length] : n.color, depth + 1));
    };
    roots.forEach((r, i) => build(r, null, COLORS[(rootOffset + i) % COLORS.length], 0));
    render();
    renderPanel();
    layoutAll(created, startX, startY);
    fit();
    save();
  }

  // 전체 형식 파일을 현재 캔버스에 덧붙이기 (id를 새로 만들어 충돌 방지)
  function mergeState(next) {
    if (!next.nodes.length) return;
    let dx = 0;
    let dy = 0;
    if (state.nodes.length) {
      const b = bounds();
      const minX = Math.min(...next.nodes.map((n) => n.x));
      const minY = Math.min(...next.nodes.map((n) => n.y));
      dx = b.minX - minX;
      dy = b.maxY + 80 - minY;
    }
    const idMap = new Map(next.nodes.map((n) => [n.id, uid('n')]));
    for (const n of next.nodes) {
      state.nodes.push({ ...n, id: idMap.get(n.id), parentId: n.parentId ? idMap.get(n.parentId) : null, x: n.x + dx, y: n.y + dy });
    }
    for (const l of next.links) state.links.push({ ...l, id: uid('l'), from: idMap.get(l.from), to: idMap.get(l.to) });
    selected = null;
    render();
    renderPanel();
    fit();
    save();
  }

  // 현재 캔버스를 폴더 구조(트리) JSON으로
  function canvasToTree() {
    const visiting = new Set();
    const conv = (n) => {
      visiting.add(n.id);
      const o = { name: n.name };
      if (n.owner.trim()) o.owner = n.owner;
      const attrs = n.attrs.filter((a) => a.key.trim() || a.value.trim());
      if (attrs.length) {
        const keys = attrs.map((a) => a.key);
        o.attrs = new Set(keys).size === keys.length
          ? Object.fromEntries(attrs.map((a) => [a.key, a.value]))
          : attrs.map((a) => ({ key: a.key, value: a.value }));
      }
      o.color = n.color;
      const kids = childrenOf(n.id).filter((k) => !visiting.has(k.id));
      if (kids.length) o.children = kids.map(conv);
      return o;
    };
    const roots = state.nodes.filter((n) => !n.parentId).map(conv);
    return roots.length === 1 ? roots[0] : roots;
  }

  // ---------- 로컬 폴더 분석 ----------
  function formatBytes(b) {
    if (b < 1024) return b + ' B';
    const units = ['KB', 'MB', 'GB', 'TB'];
    let v = b;
    let i = -1;
    do { v /= 1024; i++; } while (v >= 1024 && i < units.length - 1);
    return (v >= 100 ? Math.round(v) : v.toFixed(1)) + ' ' + units[i];
  }

  function topExtensions(files) {
    const m = new Map();
    for (const f of files) {
      const dot = f.name.lastIndexOf('.');
      if (dot <= 0 || dot === f.name.length - 1) continue;
      const ext = f.name.slice(dot + 1).toLowerCase();
      m.set(ext, (m.get(ext) || 0) + 1);
    }
    return [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([e, c]) => `${e} ${c}`).join(', ');
  }

  function readScanOptions() {
    const depth = clamp(parseInt($('#scan-depth').value, 10) || 4, 1, 30);
    $('#scan-depth').value = depth;
    return {
      maxDepth: depth,
      excludes: new Set($('#scan-exclude').value.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean)),
      skipHidden: $('#scan-hidden').checked,
      withStats: $('#scan-stats').checked,
    };
  }

  const makeDir = (name) => ({ name, files: [], dirs: new Map(), excluded: [] });
  const isExcludedDir = (name, opts) => opts.excludes.has(name.toLowerCase()) || (opts.skipHidden && name.startsWith('.'));

  // 폴더 선택 창(File System Access API)으로 고른 폴더 읽기 — 빈 폴더도 포함
  async function scanHandle(handle, opts, onProgress) {
    const root = makeDir(handle.name);
    const st = { files: 0, truncated: false };
    const walk = async (h, node) => {
      for await (const [name, entry] of h.entries()) {
        if (st.files >= SCAN_MAX_FILES) { st.truncated = true; return; }
        if (entry.kind === 'directory') {
          if (isExcludedDir(name, opts)) { node.excluded.push(name); continue; }
          const child = makeDir(name);
          node.dirs.set(name, child);
          await walk(entry, child);
        } else {
          if (opts.skipHidden && name.startsWith('.')) continue;
          let size = 0;
          if (opts.withStats) {
            try { size = (await entry.getFile()).size; } catch (_) { /* 읽을 수 없는 파일은 0으로 */ }
          }
          node.files.push({ name, size });
          if (++st.files % 250 === 0) onProgress(st.files);
        }
      }
    };
    await walk(handle, root);
    return { root, truncated: st.truncated };
  }

  // <input webkitdirectory>로 고른 파일 목록에서 폴더 구조 만들기 — 빈 폴더는 브라우저가 알려주지 않음
  function scanFileList(list, opts) {
    let root = null;
    let n = 0;
    for (const f of list) {
      if (n >= SCAN_MAX_FILES) return { root, truncated: true };
      const parts = (f.webkitRelativePath || f.name).split('/').filter(Boolean);
      if (parts.length < 2) continue;
      if (!root) root = makeDir(parts[0]);
      let node = root;
      let skip = false;
      for (let i = 1; i < parts.length - 1; i++) {
        const name = parts[i];
        if (isExcludedDir(name, opts)) {
          if (!node.excluded.includes(name)) node.excluded.push(name);
          skip = true;
          break;
        }
        let c = node.dirs.get(name);
        if (!c) { c = makeDir(name); node.dirs.set(name, c); }
        node = c;
      }
      if (skip) continue;
      const fname = parts[parts.length - 1];
      if (opts.skipHidden && fname.startsWith('.')) continue;
      node.files.push({ name: fname, size: f.size });
      n++;
    }
    return { root, truncated: false };
  }

  function dirToTree(root, opts) {
    const totals = new Map();
    const total = (d) => {
      if (totals.has(d)) return totals.get(d);
      const r = { files: d.files.length, size: d.files.reduce((s, f) => s + f.size, 0), dirs: d.dirs.size };
      for (const c of d.dirs.values()) {
        const t = total(c);
        r.files += t.files;
        r.size += t.size;
        r.dirs += t.dirs;
      }
      totals.set(d, r);
      return r;
    };
    let count = 0;
    let truncated = false;
    const conv = (d, depth) => {
      count++;
      const o = { name: d.name };
      const attrs = {};
      if (opts.withStats) {
        const t = total(d);
        attrs['파일'] = `${d.files.length}개` + (t.files !== d.files.length ? ` (하위 포함 ${t.files}개)` : '');
        attrs['크기'] = formatBytes(t.size);
        const ext = topExtensions(d.files);
        if (ext) attrs['주요 확장자'] = ext;
      }
      if (d.excluded.length) attrs['제외한 폴더'] = d.excluded.join(', ');
      const kids = [...d.dirs.values()].sort((a, b) => a.name.localeCompare(b.name, 'ko'));
      if (kids.length && depth >= opts.maxDepth) {
        attrs['하위 폴더'] = `${total(d).dirs}개 (깊이 제한으로 생략)`;
      }
      if (Object.keys(attrs).length) o.attrs = attrs;
      if (kids.length && depth < opts.maxDepth) {
        o.children = [];
        for (const k of kids) {
          if (count >= SCAN_MAX_NODES) {
            truncated = true;
            attrs['하위 폴더'] = `일부 생략 (최대 ${SCAN_MAX_NODES}개 도달)`;
            o.attrs = attrs;
            break;
          }
          o.children.push(conv(k, depth + 1));
        }
      }
      return o;
    };
    const tree = conv(root, 0);
    return { tree, count, truncated };
  }

  function setScanStatus(text, isError = false) {
    const s = $('#scan-status');
    s.textContent = text;
    s.classList.toggle('error', isError);
  }

  function finishScan(result, opts) {
    if (!result.root) {
      setScanStatus('읽을 수 있는 파일이 없어요. 이 브라우저는 빈 폴더를 읽지 못해요. (Chrome·Edge에서는 빈 폴더도 읽어요)', true);
      return;
    }
    const { tree, count, truncated } = dirToTree(result.root, opts);
    $('#tree-text').value = JSON.stringify(tree, null, 2);
    $('#tree-error').textContent = '';
    const notes = [];
    if (truncated) notes.push(`폴더가 많아 ${SCAN_MAX_NODES}개까지만 넣었어요`);
    if (result.truncated) notes.push(`파일이 많아 ${SCAN_MAX_FILES.toLocaleString()}개까지만 읽었어요`);
    setScanStatus(`'${result.root.name}' 분석 완료: 폴더 ${count}개${notes.length ? ' · ' + notes.join(' · ') : ''}. 아래 JSON을 확인한 뒤 [캔버스에 띄우기]를 누르세요.`);
  }

  let scanning = false;
  async function pickLocalFolder() {
    if (scanning) return;
    const opts = readScanOptions();
    if (typeof window.showDirectoryPicker !== 'function') {
      $('#dir-input').click();
      return;
    }
    let handle;
    try {
      handle = await window.showDirectoryPicker({ mode: 'read' });
    } catch (e) {
      if (e && e.name === 'AbortError') return; // 사용자가 취소
      // 보안 정책 등으로 막히면 파일 선택 방식으로 대신
      $('#dir-input').click();
      return;
    }
    scanning = true;
    $('#scan-btn').disabled = true;
    setScanStatus('분석 중…');
    try {
      const result = await scanHandle(handle, opts, (n) => setScanStatus(`분석 중… 파일 ${n.toLocaleString()}개`));
      finishScan(result, opts);
    } catch (e) {
      setScanStatus('분석 실패: ' + (e && e.message ? e.message : e), true);
    } finally {
      scanning = false;
      $('#scan-btn').disabled = false;
    }
  }

  // ---------- 창 열기 / 버튼 ----------
  const treeModal = $('#tree-modal');
  $('#scan-exclude').value = DEFAULT_EXCLUDES;

  function openTreeModal() {
    $('#tree-error').textContent = '';
    if (typeof treeModal.showModal === 'function') treeModal.showModal();
    else treeModal.setAttribute('open', '');
  }
  function closeTreeModal() {
    if (typeof treeModal.close === 'function') treeModal.close();
    else treeModal.removeAttribute('open');
  }

  function applyTreeText() {
    const err = $('#tree-error');
    err.textContent = '';
    const text = $('#tree-text').value.trim();
    if (!text) {
      err.textContent = 'JSON을 입력하거나 로컬 폴더를 분석해 주세요.';
      return;
    }
    let parsed;
    try {
      parsed = parseAnyJSON(text);
    } catch (e) {
      err.textContent = e instanceof SyntaxError ? 'JSON 문법 오류: ' + e.message : e.message;
      return;
    }
    const append = $('#tree-append').checked;
    if (!append && state.nodes.length && !confirm('현재 캔버스를 이 폴더 구조로 바꿀까요?\n(기존 내용을 남기려면 [기존 캔버스에 추가]를 체크하세요.)')) return;
    const before = state.nodes.length;
    if (parsed.kind === 'tree') {
      loadTree(parsed.roots, append);
    } else if (append) {
      mergeState(parsed.state);
    } else {
      state = parsed.state;
      selected = null;
      render();
      renderPanel();
      fit();
      save();
    }
    closeTreeModal();
    const added = append ? state.nodes.length - before : state.nodes.length;
    toast(`폴더 ${added}개를 캔버스에 띄웠어요.`);
  }

  async function copyTreeText() {
    const ta = $('#tree-text');
    if (!ta.value) { toast('복사할 JSON이 없어요.'); return; }
    try {
      await navigator.clipboard.writeText(ta.value);
    } catch (_) {
      ta.select();
      document.execCommand('copy');
    }
    toast('JSON을 복사했어요.');
  }

  $('#btn-tree').addEventListener('click', openTreeModal);
  $('#tree-close').addEventListener('click', closeTreeModal);
  $('#tree-cancel').addEventListener('click', closeTreeModal);
  $('#tree-apply').addEventListener('click', applyTreeText);
  $('#scan-btn').addEventListener('click', pickLocalFolder);
  $('#dir-input').addEventListener('change', (e) => {
    const files = e.target.files;
    if (files && files.length) {
      const opts = readScanOptions();
      setScanStatus('분석 중…');
      finishScan(scanFileList(files, opts), opts);
    }
    e.target.value = '';
  });
  $('#tree-sample').addEventListener('click', () => {
    $('#tree-text').value = JSON.stringify(SAMPLE_TREE, null, 2);
    $('#tree-error').textContent = '';
  });
  $('#tree-from-canvas').addEventListener('click', () => {
    if (!state.nodes.length) { toast('캔버스가 비어 있어요.'); return; }
    $('#tree-text').value = JSON.stringify(canvasToTree(), null, 2);
    $('#tree-error').textContent = '';
    toast('현재 캔버스를 폴더 구조 JSON으로 바꿨어요. (자유 선 연결과 위치는 들어가지 않아요)');
  });
  $('#tree-copy').addEventListener('click', copyTreeText);
  $('#tree-save').addEventListener('click', () => {
    const text = $('#tree-text').value.trim();
    if (!text) { toast('저장할 JSON이 없어요.'); return; }
    download(new Blob([text + '\n'], { type: 'application/json' }), `folder-tree-${stamp()}.json`);
  });

  // ================= 시작 =================
  function init() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        state = normalize(JSON.parse(raw));
        render();
        renderPanel();
        setStatus('저장된 작업을 불러왔어요');
        return;
      }
    } catch (_) { /* 손상된 저장 데이터는 무시하고 새로 시작 */ }
    applyTemplate(TEMPLATES[0]);
  }

  init();
})();
