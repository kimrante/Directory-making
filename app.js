(() => {
  'use strict';

  // ================= 기본 설정 =================
  const STORAGE_KEY = 'directory-policy:v1';
  const COLORS = ['#4f7cff', '#22a06b', '#e5a50a', '#e5484d', '#8e4ec6', '#0ea5b7', '#f76b15', '#6b7280'];
  const NODE_W = 160; // 블럭 너비 (작게 해서 한 화면에 많이 보이도록)
  const MIN_SCALE = 0.02; // 대형 구조도 한 화면에 볼 수 있도록 (많이 축소하면 축소 보기로 그림)
  const MAX_SCALE = 2.5;

  const $ = (s) => document.querySelector(s);
  const canvas = $('#canvas');
  const world = $('#world');
  const edgesSvg = $('#edges');
  const blocksLayer = $('#blocks');
  const panelBody = $('#panel-body');

  let state = emptyState();
  let selected = null; // { type: 'node', id } | { type: 'multi', ids: Set } | { type: 'link', id }
  const blockEls = new Map();
  const MOVE_KIDS_KEY = 'directory-policy:move-with-children';
  let moveWithChildren = localStorage.getItem(MOVE_KIDS_KEY) !== '0';

  function emptyState() {
    return { version: 1, nodes: [], links: [], view: { x: 80, y: 80, scale: 1, depth: 1, open: [], closed: [], fold: 2 } };
  }

  const uid = (p) => p + Math.random().toString(36).slice(2, 8) + Date.now().toString(36).slice(-4);
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  // 폴더가 많아도 빠르도록 id·하위 폴더 색인을 만들어 둠.
  // 폴더 목록이 바뀌거나(배열 교체·추가) 상하위 관계가 바뀌면(touchStructure) 다시 만든다.
  let idxNodes = null;
  let idxLen = -1;
  let idxVer = -1;
  let structVer = 0;
  let nodeIndex = new Map();
  let kidsIndex = new Map();
  const touchStructure = () => { structVer++; };
  function ensureIndex() {
    if (idxNodes === state.nodes && idxLen === state.nodes.length && idxVer === structVer) return;
    nodeIndex = new Map();
    kidsIndex = new Map();
    for (const n of state.nodes) {
      nodeIndex.set(n.id, n);
      if (n.parentId) {
        let arr = kidsIndex.get(n.parentId);
        if (!arr) kidsIndex.set(n.parentId, (arr = []));
        arr.push(n);
      }
    }
    idxNodes = state.nodes;
    idxLen = state.nodes.length;
    idxVer = structVer;
  }
  const byId = (id) => { ensureIndex(); return nodeIndex.get(id); };
  const linkById = (id) => state.links.find((l) => l.id === id);
  const childrenOf = (id) => { ensureIndex(); return kidsIndex.get(id) || []; };
  const displayName = (n) => (n && n.name.trim()) || '(이름 없음)';

  // 선택한 폴더 id 모음 (선 연결을 골랐거나 아무것도 안 골랐으면 빈 모음)
  const NO_IDS = new Set();
  function selIds() {
    if (!selected) return NO_IDS;
    if (selected.type === 'node') return new Set([selected.id]);
    if (selected.type === 'multi') return selected.ids;
    return NO_IDS;
  }
  const isSel = (id) => !!selected &&
    ((selected.type === 'node' && selected.id === id) || (selected.type === 'multi' && selected.ids.has(id)));

  // ---------- 표시 깊이 (루트에서 N단계까지만 보이고 나머지는 접기) ----------
  // state.view.depth: 0이면 모두 펼침, N이면 루트(1단계)부터 N단계까지 (기본 1: 모두 접힘).
  // state.view.open: 깊이와 상관없이 하위 폴더를 펼쳐 둔 폴더 id
  // state.view.closed: 깊이와 상관없이 하위 폴더를 접어 둔 폴더 id (더블클릭)
  let visCache = null;
  function visInfo() {
    ensureIndex();
    const depth = curDepth();
    const open = state.view.open || [];
    const closed = state.view.closed || [];
    const key = `${depth}|${open.join(',')}|${closed.join(',')}|${idxVer}|${idxLen}`;
    if (visCache && visCache.key === key && visCache.nodes === state.nodes) return visCache;
    const hidden = new Set();
    const folded = new Map(); // 접힌 폴더 id → 숨은 하위 폴더 수
    const opened = new Set();  // 깊이보다 깊지만 펼쳐 둔 폴더
    const level = new Map();
    if (depth || closed.length) {
      const openSet = new Set(open);
      const closedSet = new Set(closed);
      const queue = state.nodes.filter((n) => !n.parentId || !nodeIndex.has(n.parentId)).map((n) => [n, 1]);
      for (const [n] of queue) level.set(n.id, 1);
      for (let i = 0; i < queue.length; i++) {
        const [n, lv] = queue[i];
        const kids = childrenOf(n.id);
        if (!kids.length) continue;
        const beyond = depth && lv >= depth;
        const showKids = !closedSet.has(n.id) && (!beyond || openSet.has(n.id));
        if (showKids && beyond) opened.add(n.id);
        for (const k of kids) {
          if (level.has(k.id)) continue;
          level.set(k.id, lv + 1);
          if (showKids) queue.push([k, lv + 1]);
        }
        if (!showKids) {
          const sub = withDescendants([n.id]);
          sub.delete(n.id);
          for (const id of sub) hidden.add(id);
          folded.set(n.id, sub.size);
        }
      }
    }
    visCache = { key, nodes: state.nodes, hidden, folded, opened, level };
    return visCache;
  }
  const curDepth = () => (Number.isInteger(state.view.depth) ? state.view.depth : 1);
  const isHidden = (id) => visInfo().hidden.has(id);
  const visibleNodes = () => { const h = visInfo().hidden; return h.size ? state.nodes.filter((n) => !h.has(n.id)) : state.nodes; };

  // 폴더들과 그 하위 폴더 전부
  function withDescendants(ids) {
    const out = new Set(ids);
    const stack = [...out];
    while (stack.length) {
      const cur = stack.pop();
      for (const ch of childrenOf(cur)) if (!out.has(ch.id)) { out.add(ch.id); stack.push(ch.id); }
    }
    return out;
  }
  // 모음 안에서 상위 폴더가 함께 선택되지 않은 폴더만 (가장 위쪽 폴더들)
  function topLevel(ids) {
    const set = ids instanceof Set ? ids : new Set(ids);
    const out = [];
    for (const id of set) {
      let n = byId(id);
      if (!n) continue;
      const seen = new Set([id]);
      let top = true;
      while (n.parentId && !seen.has(n.parentId)) {
        if (set.has(n.parentId)) { top = false; break; }
        seen.add(n.parentId);
        n = byId(n.parentId);
        if (!n) break;
      }
      if (top) out.push(id);
    }
    return out;
  }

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
  let saveWarned = false;
  function save() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
        setStatus('브라우저에 자동 저장됨');
        saveWarned = false;
      } catch (e) {
        setStatus('자동 저장 실패');
        if (!saveWarned) {
          saveWarned = true;
          toast('작업이 커서 브라우저 자동 저장 용량을 넘었어요. 💾 JSON 내보내기로 저장해 주세요.');
        }
      }
    }, 300);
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
        color: typeof n.color === 'string' && /^#[0-9a-f]{6}$/i.test(n.color) ? n.color : COLORS[0],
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
        // 기본은 모두 접힘(루트만). 예전 저장본(fold 없음)도 접힌 상태로 시작
        depth: v.fold === 2 && Number.isInteger(+v.depth) && +v.depth >= 0 ? Math.min(+v.depth, 99) : 1,
        fold: 2,
        open: Array.isArray(v.open) ? v.open.filter((id) => typeof id === 'string' && map.has(id)) : [],
        closed: Array.isArray(v.closed) ? v.closed.filter((id) => typeof id === 'string' && map.has(id)) : [],
      },
    };
  }

  // ================= 그리기 =================
  // 블럭 높이는 보이는 속성 줄 수로만 정해짐(글자는 줄바꿈하지 않음).
  // 줄 수마다 숨겨 둔 측정용 블럭으로 한 번만 재서 기억해 두므로, 화면에 없는 블럭도 크기를 앎.
  let probeEl = null;
  function probe() {
    if (!probeEl) {
      probeEl = document.createElement('div');
      probeEl.className = 'block probe';
      probeEl.setAttribute('aria-hidden', 'true');
    }
    if (!probeEl.isConnected) blocksLayer.appendChild(probeEl);
    return probeEl;
  }
  const heightCache = new Map(); // 보이는 속성 줄 수 → 블럭 높이
  const attrRows = (n) => n.attrs.reduce((c, a) => c + (a.key.trim() || a.value.trim() ? 1 : 0), 0);
  function blockHeight(n) {
    // 높이는 보이는 속성 줄 수와 담당자 유무로만 정해짐
    const k = attrRows(n) * 2 + (n.owner.trim() ? 1 : 0);
    let h = heightCache.get(k);
    if (h == null) {
      const p = probe();
      fillBlock(p, n);
      h = p.offsetHeight;
      heightCache.set(k, h);
    }
    return h;
  }

  // ---------- 보이는 것만 그리기 ----------
  // 화면(과 여유분)에 들어오는 블럭과 선만 실제로 만들고, 많이 축소하면 가벼운 그림(축소 보기)으로 그림.
  const OVERVIEW_SCALE = 0.45;    // 이보다 작게 축소하면 축소 보기
  const OVERVIEW_MIN_NODES = 300; // 폴더가 이만큼 이상일 때만 축소 보기 사용
  const CULL_MARGIN = 240;        // 화면 밖으로 이만큼(px)까지는 미리 그려 둠
  let viewW = canvas.clientWidth;
  let viewH = canvas.clientHeight;
  const isOverview = () => state.view.scale < OVERVIEW_SCALE && state.nodes.length >= OVERVIEW_MIN_NODES;
  function viewRect(margin = CULL_MARGIN) {
    const v = state.view;
    return {
      x1: (-margin - v.x) / v.scale,
      y1: (-margin - v.y) / v.scale,
      x2: (viewW + margin - v.x) / v.scale,
      y2: (viewH + margin - v.y) / v.scale,
    };
  }
  const boxIn = (b, r) => b.x < r.x2 && b.x + b.w > r.x1 && b.y < r.y2 && b.y + b.h > r.y1;
  const pairIn = (a, b, r) =>
    Math.min(a.x, b.x) < r.x2 && Math.max(a.x + a.w, b.x + b.w) > r.x1 &&
    Math.min(a.y, b.y) < r.y2 && Math.max(a.y + a.h, b.y + b.h) > r.y1;

  function mount(n, parent) {
    const el = document.createElement('div');
    el.className = 'block';
    el.dataset.id = n.id;
    fillBlock(el, n);
    if (isSel(n.id)) el.classList.add('selected');
    parent.appendChild(el);
    blockEls.set(n.id, el);
  }
  function unmount(id) {
    const el = blockEls.get(id);
    if (!el) return;
    el.remove();
    blockEls.delete(id);
    selEls.delete(el);
    for (const k of Object.keys(highlighted)) if (highlighted[k] === id) highlighted[k] = null;
  }

  let refreshPending = false;
  function scheduleRefresh() {
    if (refreshPending) return;
    refreshPending = true;
    requestAnimationFrame(refresh);
  }
  const dragLayerActive = () => !!(drag && drag.type === 'node' && drag.g);
  function refresh() {
    refreshPending = false;
    // 블럭을 끄는 중이면 선·블럭을 다시 만들지 않음 (놓을 때 stopDragLayer가 refresh 함)
    if (dragLayerActive()) return;
    const ov = isOverview();
    canvas.classList.toggle('overview', ov);
    const keep = new Set();
    if (!ov) {
      const r = viewRect();
      for (const n of visibleNodes()) if (boxIn(box(n.id), r)) keep.add(n.id);
    }
    for (const id of [...blockEls.keys()]) if (!keep.has(id)) unmount(id);
    const frag = document.createDocumentFragment();
    for (const id of keep) if (!blockEls.has(id)) mount(byId(id), frag);
    blocksLayer.appendChild(frag);
    applySelectionClass();
    renderEdges();
    drawOverview();
    drawMinimap();
  }

  function render() {
    for (const id of [...blockEls.keys()]) unmount(id);
    blocksLayer.innerHTML = '';
    selEls = new Set();
    canvas.classList.toggle('many', state.nodes.length > 800);
    depthSelect.value = String(curDepth());
    applyView();
    refresh();
    $('#empty-hint').classList.toggle('show', state.nodes.length === 0);
  }

  // ---------- 축소 보기 ----------
  const overviewCanvas = $('#overview');
  function drawOverview() {
    const c = overviewCanvas;
    if (!isOverview()) {
      if (c.width) { c.width = 0; c.height = 0; }
      return;
    }
    const dpr = window.devicePixelRatio || 1;
    const cw = Math.round(viewW * dpr);
    const ch = Math.round(viewH * dpr);
    if (c.width !== cw || c.height !== ch) { c.width = cw; c.height = ch; }
    const ctx = c.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, viewW, viewH);
    const v = state.view;
    ctx.translate(v.x, v.y);
    ctx.scale(v.scale, v.scale);
    const r = viewRect(20);
    const px = 1 / v.scale; // 화면 1px

    // 선
    ctx.lineWidth = 1.5 * px;
    ctx.globalAlpha = 0.7;
    const hid = visInfo().hidden;
    for (const n of state.nodes) {
      if (!n.parentId || hid.has(n.id)) continue;
      const p = byId(n.parentId);
      if (!p) continue;
      const a = box(p.id);
      const b = box(n.id);
      if (!pairIn(a, b, r)) continue;
      const cv = curve(a, b);
      ctx.strokeStyle = p.color;
      ctx.beginPath();
      ctx.moveTo(cv.sx, cv.sy);
      ctx.bezierCurveTo(cv.c1x, cv.c1y, cv.c2x, cv.c2y, cv.ex, cv.ey);
      ctx.stroke();
    }
    ctx.strokeStyle = '#8b93a7';
    ctx.setLineDash([5 * px, 4 * px]);
    for (const l of state.links) {
      if (!byId(l.from) || !byId(l.to) || hid.has(l.from) || hid.has(l.to)) continue;
      const a = box(l.from);
      const b = box(l.to);
      if (!pairIn(a, b, r)) continue;
      const cv = curve(a, b);
      ctx.beginPath();
      ctx.moveTo(cv.sx, cv.sy);
      ctx.bezierCurveTo(cv.c1x, cv.c1y, cv.c2x, cv.c2y, cv.ex, cv.ey);
      ctx.stroke();
    }
    ctx.setLineDash([]);
    ctx.globalAlpha = 1;

    // 블럭
    const showText = v.scale * 13 >= 6; // 글자가 화면에서 6px 이상일 때만
    ctx.font = `700 13px ${getComputedStyle(document.body).fontFamily}`;
    ctx.textBaseline = 'middle';
    ctx.lineWidth = px;
    for (const n of state.nodes) {
      if (hid.has(n.id)) continue;
      const b = box(n.id);
      if (!boxIn(b, r)) continue;
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(b.x, b.y, b.w, b.h);
      ctx.strokeStyle = '#d5dae3';
      ctx.strokeRect(b.x, b.y, b.w, b.h);
      ctx.fillStyle = n.color;
      ctx.fillRect(b.x, b.y, 6, b.h);
      if (showText) {
        const name = displayName(n);
        ctx.fillStyle = '#1f2937';
        ctx.fillText(name.length > 14 ? name.slice(0, 13) + '…' : name, b.x + 14, b.y + 15);
      }
    }
    // 선택 표시
    ctx.lineWidth = 3 * px;
    for (const id of selIds()) {
      const n = byId(id);
      if (!n) continue;
      const b = box(id);
      if (!boxIn(b, r)) continue;
      ctx.strokeStyle = n.color;
      ctx.strokeRect(b.x - 4 * px, b.y - 4 * px, b.w + 8 * px, b.h + 8 * px);
    }
  }

  // ---------- 미니맵 (왼쪽 위) ----------
  const minimap = $('#minimap');
  let mmMap = null; // 미니맵 좌표 = 세계 좌표 * k + (ox, oy)
  function drawMinimap() {
    const show = state.nodes.length > 0;
    minimap.classList.toggle('show', show);
    if (!show) { mmMap = null; return; }
    const w = minimap.clientWidth;
    const h = minimap.clientHeight;
    if (!w || !h) return;
    const dpr = window.devicePixelRatio || 1;
    const cw = Math.round(w * dpr);
    const ch = Math.round(h * dpr);
    if (minimap.width !== cw || minimap.height !== ch) { minimap.width = cw; minimap.height = ch; }
    const ctx = minimap.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const b = bounds();
    const vr = viewRect(0);
    // 축척은 폴더 범위(+여백)로만 정함: 화면을 옮겨도 미니맵이 흔들리지 않아 같은 곳을 누르면 같은 곳으로 감
    const m = Math.max(b.w, b.h) * 0.08 + 40;
    const x1 = b.minX - m;
    const y1 = b.minY - m;
    const x2 = b.maxX + m;
    const y2 = b.maxY + m;
    const pad = 6;
    const k = Math.min((w - pad * 2) / Math.max(x2 - x1, 1), (h - pad * 2) / Math.max(y2 - y1, 1));
    const ox = (w - (x2 - x1) * k) / 2 - x1 * k;
    const oy = (h - (y2 - y1) * k) / 2 - y1 * k;
    mmMap = { k, ox, oy };
    const sel = selIds();
    for (const n of visibleNodes()) {
      ctx.fillStyle = sel.has(n.id) ? '#1f2937' : n.color;
      ctx.fillRect(n.x * k + ox, n.y * k + oy, Math.max(1.5, NODE_W * k), Math.max(1.5, blockHeight(n) * k));
    }
    const rx = vr.x1 * k + ox;
    const ry = vr.y1 * k + oy;
    const rw = (vr.x2 - vr.x1) * k;
    const rh = (vr.y2 - vr.y1) * k;
    ctx.fillStyle = 'rgba(79, 124, 255, .12)';
    ctx.fillRect(rx, ry, rw, rh);
    ctx.strokeStyle = '#4f7cff';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(rx, ry, rw, rh);
  }
  // 미니맵의 한 점이 화면 가운데 오도록 이동
  function minimapJump(e) {
    if (!mmMap) return;
    const r = minimap.getBoundingClientRect();
    const wx = (e.clientX - r.left - mmMap.ox) / mmMap.k;
    const wy = (e.clientY - r.top - mmMap.oy) / mmMap.k;
    const v = state.view;
    v.x = viewW / 2 - wx * v.scale;
    v.y = viewH / 2 - wy * v.scale;
    applyView();
  }
  let mmDrag = false;
  minimap.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' && (e.button !== 0 || spaceDown)) return; // 화면 이동은 캔버스가 처리
    e.stopPropagation();
    e.preventDefault();
    if (drag) return;
    mmDrag = true;
    try { minimap.setPointerCapture(e.pointerId); } catch (_) { /* 무시 */ }
    minimapJump(e);
  });
  minimap.addEventListener('pointermove', (e) => { if (mmDrag) minimapJump(e); });
  const mmEnd = (e) => { e.stopPropagation(); if (mmDrag) { mmDrag = false; save(); } };
  minimap.addEventListener('pointerup', mmEnd);
  minimap.addEventListener('pointercancel', mmEnd);

  // 축소 보기에서 클릭한 곳의 폴더
  function nodeAt(wx, wy) {
    for (let i = state.nodes.length - 1; i >= 0; i--) {
      const n = state.nodes[i];
      if (isHidden(n.id)) continue;
      const b = box(n.id);
      if (wx >= b.x && wx <= b.x + b.w && wy >= b.y && wy <= b.y + b.h) return n;
    }
    return null;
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
    // 하위 폴더 개수 (누르면 접기·펼치기)
    const kidsN = childrenOf(n.id).length;
    if (kidsN) {
      const foldN = visInfo().folded.get(n.id);
      const fb = document.createElement('button');
      fb.type = 'button';
      fb.className = 'b-fold' + (foldN ? '' : ' open');
      fb.textContent = `${foldN ? '▸' : '▾'} ${kidsN.toLocaleString('ko-KR')}`;
      fb.title = foldN
        ? `하위 폴더 ${kidsN.toLocaleString('ko-KR')}개 (접힌 폴더 전체 ${foldN.toLocaleString('ko-KR')}개) · 눌러서 펼치기`
        : `하위 폴더 ${kidsN.toLocaleString('ko-KR')}개 · 눌러서 접기`;
      el.querySelector('.b-head').appendChild(fb);
    }
    // 담당자가 없으면 줄을 생략
    const owner = el.querySelector('.b-owner');
    if (n.owner.trim()) owner.textContent = '👤 ' + n.owner.trim();
    else owner.remove();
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
    drawOverview();
  }

  let selEls = new Set();
  function applySelectionClass() {
    const next = new Set();
    const ids = selIds();
    if (ids.size > blockEls.size) {
      for (const [id, e] of blockEls) if (ids.has(id)) next.add(e);
    } else {
      for (const id of ids) { const e = blockEls.get(id); if (e) next.add(e); }
    }
    for (const e of selEls) if (!next.has(e)) e.classList.remove('selected');
    for (const e of next) e.classList.add('selected');
    selEls = next;
  }

  function box(id) {
    const n = byId(id);
    return { x: n.x, y: n.y, w: NODE_W, h: blockHeight(n) };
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
  const treeEdgeEls = new Map(); // 하위 폴더 id → 상위와 잇는 선
  const linkEdgeEls = new Map(); // 연결 id → { path, hit, label }
  let tempEdgeEl = null;

  function renderEdges() {
    if (dragLayerActive()) return; // 끄는 중에는 놓은 뒤 다시 그림
    let h =
      '<defs>' +
      '<marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0L10,5L0,10z" fill="#8b93a7"/></marker>' +
      '<marker id="arrow-sel" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M0,0L10,5L0,10z" fill="#4f7cff"/></marker>' +
      '</defs>';
    const ov = isOverview();
    const r = viewRect();
    // 상하위(트리) 연결 — 화면에 보이는 것만 (축소 보기에서는 캔버스에 그림)
    const hid = visInfo().hidden;
    for (const n of state.nodes) {
      if (ov || !n.parentId || hid.has(n.id)) continue;
      const p = byId(n.parentId);
      if (!p) continue;
      const a = box(p.id);
      const b = box(n.id);
      if (!pairIn(a, b, r)) continue;
      h += `<path class="edge tree" data-c="${esc(n.id)}" stroke="${esc(p.color)}" d="${pathD(curve(a, b))}"/>`;
    }
    // 자유 선 연결
    for (const l of state.links) {
      if (ov || !byId(l.from) || !byId(l.to) || hid.has(l.from) || hid.has(l.to)) continue;
      const a = box(l.from);
      const b = box(l.to);
      if (!pairIn(a, b, r)) continue;
      const c = curve(a, b);
      const d = pathD(c);
      const sel = selected && selected.type === 'link' && selected.id === l.id;
      h += `<path class="edge link${sel ? ' sel' : ''}" data-l="${esc(l.id)}" marker-end="url(#${sel ? 'arrow-sel' : 'arrow'})" d="${d}"/>`;
      h += `<path class="link-hit" data-link="${esc(l.id)}" d="${d}"/>`;
      if (l.label.trim()) {
        const m = bezierPoint(c, 0.5);
        h += `<text class="link-label" data-lt="${esc(l.id)}" x="${m.x}" y="${m.y}">${esc(l.label.trim())}</text>`;
      }
    }
    if (tempLink) {
      const a = box(tempLink.from);
      const c = curve(a, { x: tempLink.x, y: tempLink.y, w: 0, h: 0 });
      h += `<path class="edge temp" d="${pathD(c)}"/>`;
    }
    edgesSvg.innerHTML = h;
    treeEdgeEls.clear();
    linkEdgeEls.clear();
    for (const p of edgesSvg.querySelectorAll('path.tree')) treeEdgeEls.set(p.dataset.c, p);
    for (const p of edgesSvg.querySelectorAll('path.link')) linkEdgeEls.set(p.dataset.l, { path: p, hit: null, label: null });
    for (const p of edgesSvg.querySelectorAll('path.link-hit')) { const e = linkEdgeEls.get(p.dataset.link); if (e) e.hit = p; }
    for (const t of edgesSvg.querySelectorAll('text.link-label')) { const e = linkEdgeEls.get(t.dataset.lt); if (e) e.label = t; }
    tempEdgeEl = edgesSvg.querySelector('path.temp');
  }

  // 옮긴 폴더들(ids)에 닿은 선만 다시 계산 (드래그 중 매 프레임 전체를 다시 그리지 않도록)
  function updateEdgesFor(ids) {
    for (const id of ids) {
      const n = byId(id);
      if (n && n.parentId) {
        const p = treeEdgeEls.get(id);
        if (p && byId(n.parentId)) p.setAttribute('d', pathD(curve(box(n.parentId), box(id))));
      }
      for (const k of childrenOf(id)) {
        if (ids.has(k.id)) continue;
        const p = treeEdgeEls.get(k.id);
        if (p) p.setAttribute('d', pathD(curve(box(id), box(k.id))));
      }
    }
    for (const l of state.links) {
      if (ids.has(l.from) || ids.has(l.to)) updateLinkEl(l);
    }
  }

  function updateLinkEl(l) {
    const e = linkEdgeEls.get(l.id);
    if (!e || !byId(l.from) || !byId(l.to)) return;
    const c = curve(box(l.from), box(l.to));
    const d = pathD(c);
    e.path.setAttribute('d', d);
    if (e.hit) e.hit.setAttribute('d', d);
    if (e.label) {
      const m = bezierPoint(c, 0.5);
      e.label.setAttribute('x', m.x);
      e.label.setAttribute('y', m.y);
    }
  }

  // ---------- 드래그 레이어 ----------
  // 끄는 폴더 묶음(블럭과 안쪽 선)을 별도 레이어로 옮겨 레이어 하나만 움직임.
  // 하위 폴더가 수천 개여도 매 프레임 블럭마다 위치를 바꾸지 않아 빠름.
  const dragLayer = document.createElement('div');
  dragLayer.className = 'drag-layer';
  world.appendChild(dragLayer);

  function startDragLayer(d) {
    const g = document.createElementNS('http://www.w3.org/2000/svg', 'g');
    edgesSvg.appendChild(g);
    // 묶음 안쪽 선은 레이어와 함께 옮기고, 묶음 경계에 걸친 선(boundary)은 끄는 동안 다시 계산
    d.boundary = [];
    for (const sid of d.sub) {
      const el = blockEls.get(sid);
      if (el) dragLayer.appendChild(el);
      const n = byId(sid);
      if (n && n.parentId) {
        if (d.sub.has(n.parentId)) {
          const p = treeEdgeEls.get(sid);
          if (p) g.appendChild(p);
        } else {
          d.boundary.push(sid);
        }
      }
      for (const k of childrenOf(sid)) if (!d.sub.has(k.id)) d.boundary.push(k.id);
    }
    d.crossLinks = [];
    for (const l of state.links) {
      const a = d.sub.has(l.from);
      const b = d.sub.has(l.to);
      if (a && b) {
        const e = linkEdgeEls.get(l.id);
        if (e) for (const x of [e.path, e.hit, e.label]) if (x) g.appendChild(x);
      } else if (a || b) {
        d.crossLinks.push(l);
      }
    }
    d.g = g;
  }

  function moveDragLayer(d, dx, dy) {
    dragLayer.style.transform = `translate(${dx}px, ${dy}px)`;
    d.g.setAttribute('transform', `translate(${dx},${dy})`);
    // 묶음 바깥과 이어진 선만 다시 계산
    for (const cid of d.boundary) {
      const p = treeEdgeEls.get(cid);
      if (!p) continue;
      const c = byId(cid);
      if (c && c.parentId && byId(c.parentId)) p.setAttribute('d', pathD(curve(box(c.parentId), box(cid))));
    }
    for (const l of d.crossLinks) updateLinkEl(l);
  }

  // 끄는 중 화면 안으로 들어온 (처음엔 화면 밖이라 그려지지 않았던) 하위 폴더를 레이어에 추가.
  // 레이어 전체가 이동량만큼 옮겨져 있으므로 원래 위치에 붙이면 됨.
  let dragSyncPending = false;
  function scheduleDragSync() {
    if (dragSyncPending) return;
    dragSyncPending = true;
    requestAnimationFrame(() => {
      dragSyncPending = false;
      if (dragLayerActive()) syncDragLayer(drag);
    });
  }
  function syncDragLayer(d) {
    if (isOverview()) return;
    const r = viewRect();
    const origBox = (id) => {
      const o = d.orig.get(id);
      return { x: o.x, y: o.y, w: NODE_W, h: blockHeight(byId(id)) };
    };
    for (const sid of d.sub) {
      const n = byId(sid);
      if (!n) continue;
      if (!blockEls.has(sid) && !isHidden(sid) && boxIn(box(sid), r)) {
        mount(n, dragLayer);
        const el = blockEls.get(sid);
        el.style.left = d.orig.get(sid).x + 'px';
        el.style.top = d.orig.get(sid).y + 'px';
      }
      // 묶음 안쪽 선 (상위도 묶음 안에 있을 때)
      if (n.parentId && d.sub.has(n.parentId) && !treeEdgeEls.has(sid) && blockEls.has(sid)) {
        const p = byId(n.parentId);
        const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        path.setAttribute('class', 'edge tree');
        path.setAttribute('stroke', p.color);
        path.setAttribute('d', pathD(curve(origBox(p.id), origBox(sid))));
        d.g.appendChild(path);
        treeEdgeEls.set(sid, path);
      }
    }
    // 묶음 바깥과 이어진 자유 연결 중 아직 안 그려진 것
    for (const l of d.crossLinks) {
      if (linkEdgeEls.has(l.id) || !byId(l.from) || !byId(l.to)) continue;
      if (!pairIn(box(l.from), box(l.to), r)) continue;
      const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      path.setAttribute('class', 'edge link');
      path.setAttribute('marker-end', 'url(#arrow)');
      edgesSvg.appendChild(path);
      linkEdgeEls.set(l.id, { path, hit: null, label: null });
      updateLinkEl(l);
    }
  }

  function stopDragLayer(d) {
    if (!d.g) return;
    dragLayer.style.transform = '';
    for (const sid of d.sub) {
      const el = blockEls.get(sid);
      const n = byId(sid);
      if (el && n) {
        el.style.left = n.x + 'px';
        el.style.top = n.y + 'px';
        blocksLayer.appendChild(el);
      }
    }
    d.g = null;
    refresh();
  }
  // stopDragLayer 안의 refresh가 끄는 중으로 판단하지 않도록, drag를 비운 뒤 호출해야 함

  function updateTempEdge() {
    if (!tempLink || !tempEdgeEl || !byId(tempLink.from)) { renderEdges(); return; }
    const c = curve(box(tempLink.from), { x: tempLink.x, y: tempLink.y, w: 0, h: 0 });
    tempEdgeEl.setAttribute('d', pathD(c));
  }

  // 선택한 선 표시만 바꿈
  function setLinkSelected(id, on) {
    const e = id && linkEdgeEls.get(id);
    if (!e) return;
    e.path.classList.toggle('sel', on);
    e.path.setAttribute('marker-end', `url(#${on ? 'arrow-sel' : 'arrow'})`);
  }

  // ================= 화면 이동 / 확대 =================
  function applyView() {
    const v = state.view;
    world.style.transform = `translate(${v.x}px, ${v.y}px) scale(${v.scale})`;
    canvas.style.backgroundSize = `${24 * v.scale}px ${24 * v.scale}px`;
    canvas.style.backgroundPosition = `${v.x}px ${v.y}px`;
    $('#zoom-reset').textContent = Math.round(v.scale * 100) + '%';
    scheduleRefresh();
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
    for (const n of visibleNodes()) {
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

  // ================= 표시 깊이 / 펼치기 =================
  function applyVisibility() {
    // 숨은 폴더는 선택에서 뺌
    const sel = selIds();
    if (sel.size && [...sel].some((id) => isHidden(id))) selectNodes([...sel].filter((id) => !isHidden(id)));
    render();
    renderPanel();
    save();
  }
  function setDepth(depth, quiet) {
    state.view.depth = depth;
    state.view.open = [];
    state.view.closed = [];
    depthSelect.value = String(depth);
    applyVisibility();
    relayoutTrees(state.nodes.filter((n) => !n.parentId).map((n) => n.id));
    if (!quiet) {
      const f = visInfo().folded;
      let total = 0;
      for (const c of f.values()) total += c;
      toast(depth ? `${depth}단계까지 보여요.${total ? ` 하위 폴더 ${total.toLocaleString('ko-KR')}개를 접었어요.` : ''}` : '모든 폴더를 펼쳤어요.');
    }
  }
  // 폴더 하나의 하위를 접거나 펼침 (▸ 표시를 누르거나 블럭을 더블클릭)
  function toggleOpen(id) {
    if (!childrenOf(id).length) { toast('하위 폴더가 없어요.'); return; }
    const vi = visInfo();
    const open = new Set(state.view.open || []);
    const closed = new Set(state.view.closed || []);
    if (vi.folded.has(id)) {
      expandOne(id, open, closed);
    } else if (open.has(id)) {
      // 깊이보다 깊은데 펼쳐 둔 폴더: 이 아래에서 펼쳐 둔 것까지 함께 정리
      for (const d of withDescendants([id])) open.delete(d);
    } else {
      closed.add(id);
    }
    state.view.open = [...open];
    state.view.closed = [...closed];
    applyVisibility();
    const r = rootOf(id);
    if (r) relayoutTrees([r.id]);
  }
  // 접거나 펼친 뒤 그 트리를 다시 정렬해 겹치지 않게 함 (최상위 폴더 위치는 그대로)
  function rootOf(id) {
    let n = byId(id);
    const seen = new Set();
    while (n && n.parentId && byId(n.parentId) && !seen.has(n.id)) { seen.add(n.id); n = byId(n.parentId); }
    return n;
  }
  function relayoutTrees(rootIds) {
    for (const rid of new Set(rootIds)) {
      const r = byId(rid);
      if (!r) continue;
      const ox = r.x;
      const oy = r.y;
      layoutAll([r], ox, oy);
      const dy = oy - r.y;
      if (dy) for (const id of withDescendants([rid])) { const n = byId(id); n.y = Math.round(n.y + dy); }
    }
    render();
    save();
  }

  // 한 계층만 펼침: 이 폴더의 바로 아래 폴더들은 접힌 채로 보임
  function expandOne(id, open, closed) {
    closed.delete(id);
    open.add(id);
    for (const k of childrenOf(id)) {
      if (!childrenOf(k.id).length) continue;
      open.delete(k.id);
      closed.add(k.id);
    }
  }
  // 새로 만들거나 옮긴 폴더가 접혀 숨으면 보이도록 위에서부터 한 계층씩 펼침
  function reveal(id) {
    if (!isHidden(id)) return false;
    const chain = [];
    let n = byId(id);
    const seen = new Set();
    while (n && n.parentId && !seen.has(n.id)) {
      seen.add(n.id);
      chain.unshift(n.parentId);
      n = byId(n.parentId);
    }
    for (const pid of chain) {
      if (!visInfo().folded.has(pid)) continue;
      const open = new Set(state.view.open || []);
      const closed = new Set(state.view.closed || []);
      expandOne(pid, open, closed);
      state.view.open = [...open];
      state.view.closed = [...closed];
    }
    return true;
  }

  // ================= 되돌리기 / 다시 하기 =================
  // 바꾸기 직전의 폴더·연결을 문자열로 보관 (화면 위치·확대는 제외)
  const HISTORY_MAX = 100;
  const HISTORY_CHARS = 60 * 1024 * 1024;
  const undoStack = [];
  const redoStack = [];
  const snapshot = () => JSON.stringify({ nodes: state.nodes, links: state.links });
  function trimHistory(stack) {
    let total = stack.reduce((a, x) => a + x.length, 0);
    while (stack.length > 1 && (stack.length > HISTORY_MAX || total > HISTORY_CHARS)) total -= stack.shift().length;
  }
  function checkpoint() {
    let snap;
    try {
      snap = snapshot();
    } catch (_) {
      return; // 너무 커서 보관하지 못하면 이번 단계는 되돌릴 수 없음
    }
    pushUndo(snap);
  }
  function pushUndo(snap) {
    undoStack.push(snap);
    redoStack.length = 0;
    trimHistory(undoStack);
    updateUndoButtons();
  }
  function restoreSnapshot(text) {
    const d = JSON.parse(text);
    state.nodes = d.nodes;
    state.links = d.links;
    touchStructure();
    tempLink = null;
    // 남아 있는 것만 계속 선택
    if (selected && selected.type === 'link' && !linkById(selected.id)) selected = null;
    else if (selected && selected.type !== 'link') {
      const ids = new Set([...selIds()].filter((id) => byId(id)));
      selected = ids.size > 1 ? { type: 'multi', ids } : ids.size ? { type: 'node', id: [...ids][0] } : null;
    }
    render();
    renderPanel();
    save();
  }
  function undo() {
    if (drag || !undoStack.length) return;
    redoStack.push(snapshot());
    trimHistory(redoStack);
    restoreSnapshot(undoStack.pop());
    updateUndoButtons();
    toast('되돌렸어요.');
  }
  function redo() {
    if (drag || !redoStack.length) return;
    undoStack.push(snapshot());
    trimHistory(undoStack);
    restoreSnapshot(redoStack.pop());
    updateUndoButtons();
    toast('다시 실행했어요.');
  }
  function updateUndoButtons() {
    $('#btn-undo').disabled = !undoStack.length;
    $('#btn-redo').disabled = !redoStack.length;
  }
  // 입력창 하나를 고치는 동안(포커스가 머무는 동안)은 한 단계로 묶음
  function editCheckpoint(input) {
    let done = false;
    input.addEventListener('focus', () => { done = false; });
    return () => { if (!done) { done = true; checkpoint(); } };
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
    const x = parent.x + pb.w + 44;
    if (!kids.length) return { x, y: parent.y };
    let bottom = -Infinity;
    for (const k of kids) {
      const kb = box(k.id);
      bottom = Math.max(bottom, kb.y + kb.h);
    }
    return { x, y: bottom + 10 };
  }

  function addRootAt(x, y) {
    checkpoint();
    const n = addNode({ x: x - NODE_W / 2, y: y - 30 });
    render();
    select({ type: 'node', id: n.id }, true);
    save();
  }

  function addChild(pid) {
    const p = byId(pid);
    if (!p) return;
    checkpoint();
    const pos = nextChildPos(p);
    const n = addNode({ parentId: pid, color: p.color, x: pos.x, y: pos.y });
    touchStructure();
    reveal(n.id);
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

  // 폴더 하나만 옮김 (하위 폴더는 제자리)
  function moveOne(id, dx, dy) {
    const n = byId(id);
    n.x = Math.round(n.x + dx);
    n.y = Math.round(n.y + dy);
    const el = blockEls.get(id);
    if (el) { el.style.left = n.x + 'px'; el.style.top = n.y + 'px'; }
  }
  // '하위 폴더 함께 이동' 설정에 따라 옮김
  const moveByOption = (id, dx, dy) => (moveWithChildren ? moveSubtree(id, dx, dy) : moveOne(id, dx, dy));

  // 끌어 놓은 폴더들(group)을 targetId 폴더의 하위로 붙임. 되돌리기 지점은 끌기 시작할 때 만듦
  function attachMany(group, targetId) {
    const t = byId(targetId);
    if (!t) { save(); return; }
    const roots = topLevel(group).filter((id) => id !== targetId);
    const done = [];
    let blocked = 0;
    for (const id of roots) {
      const n = byId(id);
      if (!n) continue;
      if (descendants(id).has(targetId)) { blocked++; continue; }
      if (n.parentId === targetId) continue; // 이미 하위 폴더: 놓은 위치를 그대로 유지
      n.parentId = targetId;
      touchStructure();
      const pos = nextChildPos(t, id);
      moveByOption(id, pos.x - n.x, pos.y - n.y);
      done.push(n);
    }
    const hiddenNow = done.filter((n) => isHidden(n.id)).length;
    if (hiddenNow) render(); else refresh();
    renderPanel();
    save();
    if (hiddenNow) toast(`'${displayName(t)}' 아래로 붙였어요. 표시 깊이 때문에 접혀 있어요. (▸ 표시를 눌러 펼치기)`);
    else if (done.length === 1) toast(`'${displayName(done[0])}' → '${displayName(t)}' 의 하위 폴더로 붙였어요.`);
    else if (done.length > 1) toast(`폴더 ${done.length.toLocaleString('ko-KR')}개를 '${displayName(t)}' 의 하위 폴더로 붙였어요.`);
    else if (blocked) toast('자기 하위 폴더 안으로는 넣을 수 없어요.');
  }

  function detach(id) {
    const n = byId(id);
    if (!n || !n.parentId) return;
    checkpoint();
    n.parentId = null;
    touchStructure();
    moveByOption(id, 30, 30);
    refresh();
    renderPanel();
    save();
    toast('상위 연결을 해제했어요.');
  }

  // 폴더들을 하위 폴더까지 모두 삭제
  function deleteNodes(ids) {
    const list = [...ids].filter((id) => byId(id));
    if (!list.length) return;
    const all = withDescendants(list);
    const extra = all.size - list.length;
    const f = (x) => x.toLocaleString('ko-KR');
    let msg = null;
    if (list.length === 1 && extra) msg = `'${displayName(byId(list[0]))}' 와(과) 하위 폴더 ${f(extra)}개를 모두 삭제할까요?`;
    else if (list.length > 1) msg = `선택한 폴더 ${f(list.length)}개${extra ? `와 그 하위 폴더 ${f(extra)}개` : ''}를 삭제할까요?`;
    if (msg && !confirm(msg)) return;
    checkpoint();
    state.nodes = state.nodes.filter((x) => !all.has(x.id));
    state.links = state.links.filter((l) => !all.has(l.from) && !all.has(l.to));
    selected = null;
    render();
    renderPanel();
    save();
    if (all.size > 1) toast(`폴더 ${f(all.size)}개를 삭제했어요. (Ctrl+Z로 되돌리기)`);
  }
  const deleteNode = (id) => deleteNodes([id]);

  // 폴더들을 복제. '하위 폴더 함께 이동'이 켜져 있으면 하위 폴더와 안쪽 선 연결까지 복제
  function duplicateNodes(ids) {
    const base = [...ids].filter((id) => byId(id));
    if (!base.length) return;
    const set = moveWithChildren ? withDescendants(base) : new Set(base);
    if (state.nodes.length + set.size > CANVAS_MAX_NODES) {
      toast(`복제하면 폴더가 ${CANVAS_MAX_NODES.toLocaleString('ko-KR')}개를 넘어서 복제할 수 없어요.`);
      return;
    }
    checkpoint();
    const baseSet = new Set(base);
    const map = new Map();
    const order = state.nodes.filter((n) => set.has(n.id));
    for (const n of order) map.set(n.id, uid('n'));
    for (const n of order) {
      state.nodes.push({
        ...n,
        id: map.get(n.id),
        name: baseSet.has(n.id) ? `${n.name} 복사본`.slice(0, 120) : n.name,
        attrs: n.attrs.map((a) => ({ ...a })),
        x: n.x + 40,
        y: n.y + 40,
        parentId: n.parentId && map.has(n.parentId) ? map.get(n.parentId) : n.parentId,
      });
    }
    for (const l of state.links.slice()) {
      if (map.has(l.from) && map.has(l.to)) state.links.push({ ...l, id: uid('l'), from: map.get(l.from), to: map.get(l.to) });
    }
    touchStructure();
    render();
    selectNodes(new Set(base.map((id) => map.get(id))));
    save();
    toast(`폴더 ${order.length.toLocaleString('ko-KR')}개를 복제했어요.`);
  }

  function addLink(from, to) {
    if (from === to) return;
    if (state.links.some((l) => (l.from === from && l.to === to) || (l.from === to && l.to === from))) {
      toast('이미 선으로 연결된 폴더예요.');
      return;
    }
    checkpoint();
    const l = { id: uid('l'), from, to, label: '' };
    state.links.push(l);
    selected = null;
    tempLink = null;
    renderEdges(); // 새 선과 임시 선 정리를 그린 뒤 선택
    select({ type: 'link', id: l.id });
    save();
    toast('선으로 연결했어요. 오른쪽 패널에서 연결 설명을 적을 수 있어요.');
  }

  function deleteLink(id) {
    if (!linkById(id)) return;
    checkpoint();
    state.links = state.links.filter((l) => l.id !== id);
    if (selected && selected.type === 'link' && selected.id === id) selected = null;
    renderEdges();
    renderPanel();
    save();
  }

  // 여러 폴더 선택 (하나면 한 폴더 선택으로)
  function selectNodes(ids) {
    const list = [...ids].filter((id) => byId(id));
    if (!list.length) select(null);
    else if (list.length === 1) select({ type: 'node', id: list[0] });
    else select({ type: 'multi', ids: new Set(list) });
  }
  function toggleSelect(id) {
    const ids = new Set(selIds());
    if (ids.has(id)) ids.delete(id); else ids.add(id);
    selectNodes(ids);
  }

  function select(s, focusName = false) {
    const prevLink = selected && selected.type === 'link' ? selected.id : null;
    selected = s;
    const nextLink = selected && selected.type === 'link' ? selected.id : null;
    applySelectionClass();
    if (prevLink !== nextLink) {
      setLinkSelected(prevLink, false);
      setLinkSelected(nextLink, true);
    }
    drawOverview();
    drawMinimap();
    renderPanel();
    if (focusName) {
      const input = $('#f-name');
      if (input && window.matchMedia('(hover: hover)').matches) { input.focus(); input.select(); }
    }
  }

  // 트리 구조에 맞춰 자동 정렬
  function layoutAll(roots = state.nodes.filter((n) => !n.parentId), startX = 0, startY = 0) {
    const GAP_X = 44, GAP_Y = 10, ROOT_GAP = 30;
    const visiting = new Set();
    const vi = visInfo();
    const foldedBefore = new Map();
    for (const id of vi.folded.keys()) { const f = byId(id); foldedBefore.set(id, { x: f.x, y: f.y }); }
    const place = (n, x, y0) => {
      visiting.add(n.id);
      const b = box(n.id);
      n.x = x;
      const kids = childrenOf(n.id).filter((k) => !visiting.has(k.id) && !vi.hidden.has(k.id));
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
    // 접힌 폴더의 숨은 하위 폴더는 상위가 옮겨진 만큼 함께 옮김 (펼쳤을 때 모양 유지)
    for (const [id, o] of foldedBefore) {
      const f = byId(id);
      const dx = f.x - o.x;
      const dy = f.y - o.y;
      if (!dx && !dy) continue;
      for (const d of withDescendants([id])) {
        if (d === id) continue;
        const dn = byId(d);
        dn.x = Math.round(dn.x + dx);
        dn.y = Math.round(dn.y + dy);
      }
    }
    for (const n of state.nodes) {
      const el = blockEls.get(n.id);
      if (el) { el.style.left = n.x + 'px'; el.style.top = n.y + 'px'; }
    }
    refresh();
    save();
  }

  // ================= 속성 패널 =================
  function renderPanel() {
    panelBody.innerHTML = '';
    if (selected && selected.type === 'node' && byId(selected.id)) return renderNodePanel(byId(selected.id));
    if (selected && selected.type === 'link' && linkById(selected.id)) return renderLinkPanel(linkById(selected.id));
    if (selected && selected.type === 'multi') {
      const ids = [...selected.ids].filter((id) => byId(id));
      if (ids.length > 1) { selected.ids = new Set(ids); return renderMultiPanel(ids); }
      if (ids.length === 1) { selected = { type: 'node', id: ids[0] }; return renderNodePanel(byId(ids[0])); }
    }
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
    const cpName = editCheckpoint(nameIn);
    nameIn.addEventListener('input', () => { cpName(); n.name = nameIn.value; updateBlock(n.id); refreshPath(); save(); });

    const ownerIn = el('input', { class: 'input', id: 'f-owner', type: 'text', placeholder: '예: 김OO / 인프라팀', maxlength: '120' });
    ownerIn.value = n.owner;
    const cpOwner = editCheckpoint(ownerIn);
    ownerIn.addEventListener('input', () => { cpOwner(); n.owner = ownerIn.value; updateBlock(n.id); save(); });

    // 색상
    const sw = el('div', { class: 'swatches' });
    for (const c of COLORS) {
      sw.append(el('button', {
        class: 'swatch' + (n.color.toLowerCase() === c ? ' on' : ''),
        type: 'button',
        style: `background:${c}`,
        title: c,
        'aria-label': '색상 ' + c,
        onclick: () => { if (n.color === c) return; checkpoint(); n.color = c; updateBlock(n.id); renderPanel(); save(); },
      }));
    }
    const custom = el('input', { class: 'swatch-custom', type: 'color', title: '직접 고르기', 'aria-label': '색상 직접 고르기' });
    custom.value = n.color;
    const cpColor = editCheckpoint(custom);
    custom.addEventListener('input', () => { cpColor(); n.color = custom.value; updateBlock(n.id); save(); });
    custom.addEventListener('change', () => renderPanel());
    sw.append(custom);

    // 키:값 속성
    const attrBox = el('div');
    n.attrs.forEach((a, i) => {
      const k = el('input', { class: 'input k-in', type: 'text', placeholder: '키 (예: 권한)', 'aria-label': '속성 키' });
      k.value = a.key;
      const cpK = editCheckpoint(k);
      k.addEventListener('input', () => { cpK(); a.key = k.value; updateBlock(n.id); save(); });
      const v = el('input', { class: 'input v-in', type: 'text', placeholder: '값 (예: 읽기 전용)', 'aria-label': '속성 값' });
      v.value = a.value;
      const cpV = editCheckpoint(v);
      v.addEventListener('input', () => { cpV(); a.value = v.value; updateBlock(n.id); save(); });
      const del = el('button', {
        class: 'icon-btn', type: 'button', title: '속성 삭제', 'aria-label': '속성 삭제', text: '×',
        onclick: () => { checkpoint(); n.attrs.splice(i, 1); updateBlock(n.id); renderPanel(); save(); },
      });
      attrBox.append(el('div', { class: 'attr-row' }, k, v, del));
    });
    const addAttr = el('button', {
      class: 'btn small', type: 'button', text: '＋ 속성 추가',
      onclick: () => {
        checkpoint();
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
        el('button', { class: 'btn', type: 'button', text: '⧉ 복제', title: '복제 (Ctrl+D)', onclick: () => duplicateNodes([n.id]) }),
        kids.length ? el('button', {
          class: 'btn', type: 'button', text: visInfo().folded.has(n.id) ? '▸ 하위 펼치기' : '▾ 하위 접기', title: '블럭을 더블클릭해도 돼요',
          onclick: () => toggleOpen(n.id),
        }) : null,
        kids.length ? el('button', {
          class: 'btn', type: 'button', text: '하위 폴더까지 선택', title: '이 폴더와 하위 폴더를 모두 선택 (이름 일괄 변경 등)',
          onclick: () => selectNodes(withDescendants([n.id])),
        }) : null,
        el('button', { class: 'btn danger', type: 'button', text: '폴더 삭제', onclick: () => deleteNode(n.id) })),
    );
  }

  // 여러 폴더를 골랐을 때: 일괄 복제·삭제·이름 바꾸기
  function renderMultiPanel(ids) {
    const f = (x) => x.toLocaleString('ko-KR');
    const names = ids.slice(0, 8).map((id) => displayName(byId(id))).join(', ') + (ids.length > 8 ? ` 외 ${f(ids.length - 8)}개` : '');

    const mode = el('select', { class: 'input', id: 'rn-mode', 'aria-label': '이름 바꾸는 방법' },
      el('option', { value: 'prefix', text: '앞에 붙이기 (접두어)' }),
      el('option', { value: 'suffix', text: '뒤에 붙이기 (접미어)' }),
      el('option', { value: 'replace', text: '찾아 바꾸기' }),
      el('option', { value: 'pattern', text: '새 이름으로 (번호 매기기)' }));
    const textA = el('input', { class: 'input', id: 'rn-a', type: 'text', maxlength: '120' });
    const labelA = el('span');
    const textB = el('input', { class: 'input', id: 'rn-b', type: 'text', maxlength: '120', placeholder: '바꿀 글자 (비우면 지움)' });
    const fieldB = el('label', { class: 'field' }, el('span', { text: '바꿀 글자' }), textB);
    const start = el('input', { class: 'input', id: 'rn-start', type: 'number', value: '1', min: '0', inputmode: 'numeric' });
    const fieldStart = el('label', { class: 'field' }, el('span', { text: '시작 번호' }), start);
    const withKids = el('input', { type: 'checkbox', id: 'rn-kids' });
    const preview = el('ul', { class: 'rn-preview', 'aria-live': 'polite' });
    const err = el('p', { class: 'tree-error' });

    const targets = () => {
      const set = withKids.checked ? withDescendants(ids) : new Set(ids);
      // 번호는 화면에서 위→아래, 왼쪽→오른쪽 순서로
      return state.nodes.filter((n) => set.has(n.id)).sort((a, b) => a.y - b.y || a.x - b.x);
    };
    const newName = (n, i) => {
      const a = textA.value;
      switch (mode.value) {
        case 'prefix': return a + n.name;
        case 'suffix': return n.name + a;
        case 'replace': return a ? n.name.split(a).join(textB.value) : n.name;
        default: {
          const s0 = parseInt(start.value, 10);
          const num = (Number.isFinite(s0) ? s0 : 1) + i;
          return a.replace(/\{n(?::(\d{1,2}))?\}/g, (_, w) => String(num).padStart(w ? +w : 0, '0')).split('{name}').join(n.name);
        }
      }
    };
    const update = () => {
      const m = mode.value;
      labelA.textContent = { prefix: '앞에 붙일 글자', suffix: '뒤에 붙일 글자', replace: '찾을 글자', pattern: '새 이름' }[m];
      textA.placeholder = { prefix: '예: 2026_', suffix: '예: _백업', replace: '예: 임시', pattern: '예: 프로젝트_{n:2} 또는 {name}_{n}' }[m];
      fieldB.hidden = m !== 'replace';
      fieldStart.hidden = m !== 'pattern';
      err.textContent = '';
      preview.innerHTML = '';
      const list = targets();
      let changed = 0;
      list.forEach((n, i) => {
        const nn = newName(n, i).slice(0, 120);
        if (nn !== n.name) changed++;
        if (i < 6) preview.append(el('li', {}, el('span', { class: 'old', text: displayName(n) }), document.createTextNode(' → '), el('b', { text: nn.trim() || '(이름 없음)' })));
      });
      if (list.length > 6) preview.append(el('li', { class: 'muted', text: `… 외 ${f(list.length - 6)}개` }));
      apply.textContent = `이름 바꾸기 (${f(changed)}개)`;
      apply.disabled = !changed;
    };
    const apply = el('button', {
      class: 'btn primary', type: 'button',
      onclick: () => {
        if (!textA.value && mode.value !== 'replace') { err.textContent = '글자를 입력해 주세요.'; return; }
        if (!textA.value) { err.textContent = '찾을 글자를 입력해 주세요.'; return; }
        const list = targets();
        const next = list.map((n, i) => newName(n, i).slice(0, 120));
        const changed = list.filter((n, i) => next[i] !== n.name).length;
        if (!changed) return;
        checkpoint();
        list.forEach((n, i) => {
          if (next[i] === n.name) return;
          n.name = next[i];
          const be = blockEls.get(n.id);
          if (be) fillBlock(be, n);
        });
        applySelectionClass();
        drawOverview();
        save();
        renderPanel();
        toast(`폴더 ${f(changed)}개의 이름을 바꿨어요.`);
      },
    });
    for (const x of [mode, withKids]) x.addEventListener('change', update);
    for (const x of [textA, textB, start]) x.addEventListener('input', update);

    panelBody.append(
      el('h2', {}, el('span', { text: '🗂️' }), el('span', { text: `폴더 ${f(ids.length)}개 선택` })),
      el('p', { class: 'hint', text: names }),
      el('div', { class: 'actions' },
        el('button', { class: 'btn', type: 'button', text: '⧉ 복제', title: '복제 (Ctrl+D)', onclick: () => duplicateNodes(ids) }),
        el('button', { class: 'btn danger', type: 'button', text: '삭제', title: '삭제 (Delete)', onclick: () => deleteNodes(ids) }),
        el('button', { class: 'btn', type: 'button', text: '선택 해제', onclick: () => select(null) })),
      el('p', { class: 'hint', text: '선택한 블럭 하나를 끌면 함께 움직이고, 다른 블럭 위에 놓으면 모두 그 하위 폴더로 붙어요. Shift/Ctrl+클릭으로 선택을 더하거나 뺄 수 있어요.' }),
      el('h3', { text: '이름 일괄 변경' }),
      el('label', { class: 'field' }, el('span', { text: '방법' }), mode),
      el('label', { class: 'field' }, labelA, textA),
      fieldB,
      fieldStart,
      el('label', { class: 'check' }, withKids, document.createTextNode(' 하위 폴더 이름도 함께 바꾸기')),
      el('p', { class: 'hint', text: '새 이름에서 {n}은 번호, {n:2}는 두 자리 번호(01, 02…), {name}은 원래 이름이에요.' }),
      preview,
      err,
      el('div', { class: 'actions' }, apply),
    );
    update();
  }

  function renderLinkPanel(l) {
    const a = byId(l.from);
    const b = byId(l.to);
    const labelIn = el('input', { class: 'input', type: 'text', placeholder: '예: 백업 대상, 참조, 동기화', maxlength: '80' });
    labelIn.value = l.label;
    const cpLabel = editCheckpoint(labelIn);
    labelIn.addEventListener('input', () => { cpLabel(); l.label = labelIn.value; renderEdges(); save(); });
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
        el('button', { class: 'btn', type: 'button', text: '방향 바꾸기', onclick: () => { checkpoint(); [l.from, l.to] = [l.to, l.from]; renderEdges(); renderPanel(); save(); } }),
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
        <li><b>여러 개 선택</b> — 빈 곳을 <b>왼쪽 버튼으로 끌면</b> 사각형 안의 폴더가 선택돼요. <kbd>Shift</kbd>/<kbd>Ctrl</kbd>+클릭으로 더하거나 빼고, 선택한 블럭을 끌면 함께 움직여요. 터치 기기는 아래 <b>⬚ 선택</b> 모드를 켜고 끌거나 눌러요.</li>
        <li><b>화면 이동</b> — <b>오른쪽 버튼</b>(또는 휠 버튼, <kbd>Space</kbd>+끌기)으로 끌면 블럭 위에서도 이동. 터치는 한 손가락으로 끌기. 휠이나 두 손가락으로 확대·축소, 왼쪽 위 미니맵을 눌러 바로 이동.</li>
        <li><b>접기·펼치기</b> — 처음에는 모든 폴더가 접혀 있어요. 블럭을 <b>더블클릭</b>하거나 <b>▸ 숫자</b>를 누르면 바로 아래 한 계층만 열려요. 상단 <b>표시 깊이</b>로 루트에서 몇 단계까지 펼칠지 고를 수 있어요.</li>
        <li><b>하위 폴더 함께 이동</b> — 상단 설정을 끄면 선택한 블럭만 움직여요. (상하위 관계는 그대로)</li>
      </ol>
      <h3>단축키</h3>
      <ul>
        <li><kbd>Ctrl</kbd>+<kbd>Z</kbd> 되돌리기 · <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>Z</kbd> (<kbd>Ctrl</kbd>+<kbd>Y</kbd>) 다시 하기</li>
        <li><kbd>Ctrl</kbd>+<kbd>A</kbd> 모두 선택 · <kbd>Ctrl</kbd>+<kbd>D</kbd> 선택한 폴더 복제</li>
        <li><kbd>Tab</kbd> 선택한 폴더에 하위 폴더 추가</li>
        <li><kbd>Delete</kbd> 선택한 폴더/연결 삭제</li>
        <li><kbd>Esc</kbd> 선택 해제</li>
      </ul>
      <p class="hint">Mac에서는 <kbd>Ctrl</kbd> 대신 <kbd>⌘</kbd>를 써요.</p>
      <h3>선 모양</h3>
      <div class="legend">
        <span><i></i> 상위 → 하위 폴더 (블럭 위에 놓아 조립)</span>
        <span><i class="dash"></i> 자유 연결 (손잡이로 이은 선)</span>
      </div>
      <p class="hint">이 패널은 왼쪽 경계를 끌어 넓히거나 좁힐 수 있어요. (더블클릭하면 기본 크기)</p>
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

  const highlighted = {}; // 강조 종류 → 블럭 id
  function setHighlight(cls, id) {
    const prev = highlighted[cls] || null;
    if (prev === id) return;
    if (prev) blockEls.get(prev)?.classList.remove(cls);
    if (id) blockEls.get(id)?.classList.add(cls);
    highlighted[cls] = id;
  }

  function pinchInfo() {
    const [a, b] = [...pointers.values()];
    return { d: Math.hypot(a.x - b.x, a.y - b.y), cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2 };
  }

  const marqueeEl = $('#marquee');
  function drawMarquee(d) {
    const r = canvas.getBoundingClientRect();
    const x = Math.min(d.sx, d.ex) - r.left;
    const y = Math.min(d.sy, d.ey) - r.top;
    marqueeEl.style.cssText = `display:block;left:${x}px;top:${y}px;width:${Math.abs(d.ex - d.sx)}px;height:${Math.abs(d.ey - d.sy)}px`;
  }

  function endDrag(cancelled) {
    if (!drag) return;
    const d = drag;
    drag = null;
    canvas.classList.remove('panning');
    if (d.type === 'node') {
      blockEls.get(d.id)?.classList.remove('dragging');
      stopDragLayer(d);
      setHighlight('drop-target', null);
      document.body.classList.remove('node-dragging');
      if (cancelled) {
        // 취소: 원래 자리로 되돌림 (되돌리기 기록은 건드리지 않음)
        for (const [sid, o] of d.orig) {
          const n = byId(sid);
          if (!n) continue;
          n.x = o.x; n.y = o.y;
          const be = blockEls.get(sid);
          if (be) { be.style.left = n.x + 'px'; be.style.top = n.y + 'px'; }
        }
        refresh();
        save();
        return;
      }
      if (d.moved && d.snap) pushUndo(d.snap); // 옮기기 전 상태를 되돌리기 지점으로 확정
      if (!d.moved) select({ type: 'node', id: d.id });
      else if (d.target) attachMany(d.group, d.target);
      else save();
    } else if (d.type === 'marquee') {
      marqueeEl.style.display = 'none';
      if (cancelled) return;
      if (!d.moved) {
        // 클릭만 함: 축소 보기에서는 그 자리 폴더를, 아니면 선택 해제
        const w = toWorld(d.sx, d.sy);
        const hitNode = isOverview() ? nodeAt(w.x, w.y) : null;
        if (d.add) { if (hitNode) toggleSelect(hitNode.id); else if (d.touch) select(null); }
        else select(hitNode ? { type: 'node', id: hitNode.id } : null);
        return;
      }
      const a = toWorld(d.sx, d.sy);
      const b = toWorld(d.ex, d.ey);
      const r = { x1: Math.min(a.x, b.x), y1: Math.min(a.y, b.y), x2: Math.max(a.x, b.x), y2: Math.max(a.y, b.y) };
      const ids = d.add ? new Set(selIds()) : new Set();
      for (const n of visibleNodes()) if (boxIn(box(n.id), r)) ids.add(n.id);
      selectNodes(ids);
    } else if (d.type === 'link') {
      tempLink = null;
      setHighlight('link-target', null);
      if (!cancelled && d.target) addLink(d.from, d.target);
      else renderEdges();
    } else if (d.type === 'pan') {
      if (!cancelled && !d.moved && !d.quiet) {
        let hitNode = null;
        if (isOverview()) {
          const w = toWorld(d.sx, d.sy);
          hitNode = nodeAt(w.x, w.y);
        }
        select(hitNode ? { type: 'node', id: hitNode.id } : null);
      }
      save();
    }
  }

  // 끄는 폴더 묶음: 선택한 폴더들(group)과, 설정이 켜져 있으면 그 하위 폴더까지
  function startNodeDrag(id, group, e) {
    const sub = moveWithChildren ? withDescendants(group) : new Set(group);
    const orig = new Map();
    for (const sid of sub) { const n = byId(sid); orig.set(sid, { x: n.x, y: n.y }); }
    return { type: 'node', id, group, sub, orig, sx: e.clientX, sy: e.clientY, moved: false, target: null };
  }

  let spaceDown = false;
  let touchSelect = false; // 터치 기기의 선택 모드
  const touchSelectBtn = $('#touch-select');
  touchSelectBtn.addEventListener('click', () => {
    touchSelect = !touchSelect;
    touchSelectBtn.setAttribute('aria-pressed', String(touchSelect));
    toast(touchSelect ? '선택 모드: 빈 곳을 끌면 여러 폴더를 고르고, 블럭을 누르면 선택에 더하거나 빼요.' : '선택 모드를 껐어요.');
  });
  canvas.addEventListener('pointerdown', (e) => {
    const t = e.target;
    const isMouse = e.pointerType === 'mouse';
    // 오른쪽·가운데 버튼(또는 Space+왼쪽 버튼)으로 끌면 블럭·미니맵 위에서도 화면 이동
    const panBtn = isMouse && (e.button === 2 || e.button === 1 || (e.button === 0 && spaceDown));
    if (t.closest('.zoom') || (!panBtn && t.closest('.minimap'))) return;
    if (isMouse && e.button !== 0 && !panBtn) return;
    if (panBtn) {
      e.preventDefault();
      if (drag || pinch) return;
      drag = { type: 'pan', sx: e.clientX, sy: e.clientY, vx: state.view.x, vy: state.view.y, moved: false, quiet: true };
      canvas.classList.add('panning');
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      try { canvas.setPointerCapture(e.pointerId); } catch (_) { /* 무시 */ }
      canvas.focus({ preventScroll: true });
      return;
    }
    if (t.closest('.b-add') || t.closest('.b-fold')) return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (pointers.size === 2) {
      // 두 손가락: 확대/축소로 전환
      endDrag(true); // 끌던 폴더는 원래 위치로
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
      if (e.shiftKey || e.ctrlKey || e.metaKey || (touchSelect && !isMouse)) {
        // Shift/Ctrl/⌘+클릭(터치는 선택 모드에서 누르기): 선택에 더하거나 빼기
        pointers.delete(e.pointerId);
        e.preventDefault();
        canvas.focus({ preventScroll: true });
        toggleSelect(id);
        return;
      }
      const group = selected && selected.type === 'multi' && selected.ids.has(id) ? [...selected.ids].filter((x) => byId(x)) : [id];
      drag = startNodeDrag(id, group, e);
    } else if (hit) {
      pointers.delete(e.pointerId);
      select({ type: 'link', id: hit.dataset.link });
      return;
    } else if (isMouse || touchSelect) {
      // 마우스(또는 터치 선택 모드)로 빈 곳을 끌면 사각형으로 여러 폴더 선택 (Shift/Ctrl·터치는 기존 선택에 더함)
      drag = { type: 'marquee', sx: e.clientX, sy: e.clientY, ex: e.clientX, ey: e.clientY, moved: false, add: e.shiftKey || e.ctrlKey || e.metaKey || !isMouse, touch: !isMouse };
    } else {
      // 터치·펜은 한 손가락으로 끌면 화면 이동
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
        // 옮기기 전 상태를 보관해 두었다가 놓을 때 되돌리기 지점으로 확정
        try { drag.snap = snapshot(); } catch (_) { drag.snap = null; }
        document.body.classList.add('node-dragging');
        blockEls.get(drag.id)?.classList.add('dragging');
      }
      if (!drag.g) startDragLayer(drag);
      const s = state.view.scale;
      const dx = dxs / s;
      const dy = dys / s;
      for (const [sid, o] of drag.orig) {
        const n = byId(sid);
        if (!n) continue;
        n.x = Math.round(o.x + dx);
        n.y = Math.round(o.y + dy);
      }
      const ro = drag.orig.get(drag.id);
      const rn = byId(drag.id);
      if (!rn) { endDrag(true); return; }
      moveDragLayer(drag, rn.x - ro.x, rn.y - ro.y);
      scheduleDragSync();
      drag.target = blockAt(e.clientX, e.clientY, drag.sub);
      setHighlight('drop-target', drag.target);
    } else if (drag.type === 'link') {
      const w = toWorld(e.clientX, e.clientY);
      tempLink.x = w.x;
      tempLink.y = w.y;
      drag.target = blockAt(e.clientX, e.clientY, new Set([drag.from]));
      setHighlight('link-target', drag.target);
      updateTempEdge();
    } else if (drag.type === 'marquee') {
      drag.ex = e.clientX;
      drag.ey = e.clientY;
      if (!drag.moved && Math.hypot(drag.ex - drag.sx, drag.ey - drag.sy) < 4) return;
      drag.moved = true;
      drawMarquee(drag);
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
    if (!pointers.delete(e.pointerId)) return; // 캔버스가 시작하지 않은 포인터(미니맵 등)
    if (pinch) {
      if (pointers.size < 2) { pinch = null; save(); }
      return;
    }
    endDrag(cancelled);
  }
  canvas.addEventListener('pointerup', (e) => onPointerEnd(e, false));
  canvas.addEventListener('pointercancel', (e) => onPointerEnd(e, true));

  canvas.addEventListener('click', (e) => {
    const fold = e.target.closest('.b-fold');
    if (fold) {
      e.stopPropagation();
      toggleOpen(fold.closest('.block').dataset.id);
      return;
    }
    const add = e.target.closest('.b-add');
    if (add) {
      e.stopPropagation();
      addChild(add.closest('.block').dataset.id);
    }
  });

  canvas.addEventListener('dblclick', (e) => {
    // 포인터 캡처 때문에 e.target이 캔버스로 바뀔 수 있으므로, 실제 좌표 아래 요소로 확인
    const under = document.elementsFromPoint(e.clientX, e.clientY);
    // 블럭 더블클릭: 하위 폴더 접기/펼치기 (버튼·손잡이 위는 제외)
    const top = under.find((u) => u.closest && u.closest('.block'));
    if (top && !top.closest('.b-add, .b-handle, .b-fold') && blocksLayer.contains(top.closest('.block'))) {
      toggleOpen(top.closest('.block').dataset.id);
      return;
    }
    if (under.some((u) => u.closest && (u.closest('.block') || u.closest('.zoom') || u.closest('.link-hit') || u.closest('.minimap')))) return;
    if (isOverview()) {
      // 축소 보기: 더블클릭한 곳을 100%로 확대
      zoomAt(e.clientX, e.clientY, 1 / state.view.scale);
      return;
    }
    const w = toWorld(e.clientX, e.clientY);
    addRootAt(w.x, w.y);
  });

  // 캔버스는 화면 이동을 직접 계산하므로, 포커스 이동 등으로 브라우저가 스크롤하면 되돌림
  canvas.addEventListener('scroll', () => { if (canvas.scrollLeft || canvas.scrollTop) { canvas.scrollLeft = 0; canvas.scrollTop = 0; } });

  // 오른쪽 버튼은 화면 이동에 쓰므로 메뉴를 띄우지 않음
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());

  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    if (drag && drag.type === 'node') return; // 끄는 중에는 확대·축소하지 않음
    const factor = Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015));
    zoomAt(e.clientX, e.clientY, factor);
  }, { passive: false });

  document.addEventListener('keydown', (e) => {
    const active = document.activeElement;
    // 글자를 입력하는 칸에서는 키를 그대로 둠 (체크박스·선택 상자는 단축키 사용 가능)
    const typing = active && (active.isContentEditable || active.tagName === 'TEXTAREA' ||
      (active.tagName === 'INPUT' && !['checkbox', 'radio', 'button', 'submit', 'reset', 'range', 'color', 'file'].includes(active.type)));
    if (typing) {
      if (e.key === 'Escape') active.blur();
      return;
    }
    if (treeModal.open) return;
    const onCanvas = active === document.body || active === canvas;
    if (e.key === ' ' && onCanvas) {
      // Space를 누른 채 끌면 화면 이동
      e.preventDefault();
      if (!e.repeat) { spaceDown = true; canvas.classList.add('space-pan'); }
      return;
    }
    const mod = e.ctrlKey || e.metaKey;
    if (mod && !e.altKey) {
      const k = e.key.toLowerCase();
      if (drag && ['z', 'y', 'd', 'a'].includes(k)) { e.preventDefault(); return; }
      if (k === 'z' && !e.shiftKey) { e.preventDefault(); undo(); return; }
      if ((k === 'z' && e.shiftKey) || k === 'y') { e.preventDefault(); redo(); return; }
      if (k === 'd') { e.preventDefault(); if (selIds().size) duplicateNodes(selIds()); return; }
      if (k === 'a') { e.preventDefault(); selectNodes(visibleNodes().map((n) => n.id)); return; }
    }
    // 버튼 등 다른 요소에 포커스가 있으면 키보드 기본 동작(Tab 이동 등)을 그대로 둠
    if (active && active !== document.body && active !== canvas) return;
    if (drag && e.key !== 'Escape') {
      // 끄는 중에는 삭제·추가하지 않음
      if (e.key === 'Tab' || e.key === 'Delete' || e.key === 'Backspace') e.preventDefault();
      return;
    }
    if ((e.key === 'Delete' || e.key === 'Backspace') && selected) {
      e.preventDefault();
      if (selected.type === 'link') deleteLink(selected.id);
      else deleteNodes(selIds());
    } else if (e.key === 'Escape') {
      select(null);
    } else if (e.key === 'Tab' && selected && selected.type === 'node') {
      e.preventDefault();
      addChild(selected.id);
    }
  });

  const endSpace = () => { spaceDown = false; canvas.classList.remove('space-pan'); };
  document.addEventListener('keyup', (e) => { if (e.key === ' ') endSpace(); });
  window.addEventListener('blur', endSpace);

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
    if (state.nodes.length) checkpoint(); // 빈 캔버스를 바꿀 때는 되돌릴 것이 없음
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
        if (parsed.kind !== 'tree' && parsed.state.nodes.length > CANVAS_MAX_NODES) {
          alert(`이 파일은 폴더가 ${fmt(parsed.state.nodes.length)}개라 불러올 수 없어요. (캔버스 최대 ${fmt(CANVAS_MAX_NODES)}개)`);
          return;
        }
        if (state.nodes.length && !confirm('불러온 파일로 현재 캔버스를 바꿀까요?')) return;
        if (parsed.kind === 'tree') {
          const roots = prepareTreeForCanvas(parsed.roots, CANVAS_MAX_NODES);
          if (!roots) return;
          checkpoint();
          loadTree(roots, false);
          toast(`'${file.name}' 을(를) 불러왔어요. (폴더 ${state.nodes.length}개)`);
          return;
        }
        checkpoint();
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
    const hid = visInfo().hidden; // 접힌 폴더는 화면처럼 빼고 저장
    for (const n of state.nodes) {
      if (!n.parentId || !byId(n.parentId) || hid.has(n.id)) continue;
      const p = byId(n.parentId);
      ctx.strokeStyle = p.color;
      ctx.globalAlpha = 0.8;
      drawCurve(curve(box(p.id), box(n.id)));
    }
    ctx.globalAlpha = 1;
    // 자유 연결
    for (const l of state.links) {
      if (!byId(l.from) || !byId(l.to) || hid.has(l.from) || hid.has(l.to)) continue;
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
      if (hid.has(n.id)) continue;
      const bx = box(n.id);
      let blockEl = blockEls.get(n.id);
      if (!blockEl) {
        // 화면 밖이라 그려지지 않은 블럭은 측정용 블럭에 내용을 채워 글자 위치를 잼
        blockEl = probe();
        fillBlock(blockEl, n);
      }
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
      for (const t of blockEl.querySelectorAll('.b-icon, .b-name, .b-fold, .b-owner, .b-attrs .k, .b-attrs .v')) {
        const r = t.getBoundingClientRect();
        const cs = getComputedStyle(t);
        ctx.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
        ctx.fillStyle = cs.color;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        const x = bx.x + (r.left - br.left) / s;
        const y = bx.y + (r.top - br.top + r.height / 2) / s;
        if (t.classList.contains('b-fold')) {
          // 하위 개수 배지: 배경·테두리도 그림
          const w = r.width / s;
          const h = r.height / s;
          roundRectPath(ctx, x, y - h / 2, w, h, h / 2);
          ctx.fillStyle = cs.backgroundColor;
          ctx.fill();
          ctx.strokeStyle = cs.borderTopColor;
          ctx.lineWidth = 1;
          ctx.stroke();
          ctx.fillStyle = cs.color;
          ctx.textAlign = 'center';
          ctx.fillText(t.textContent, x + w / 2, y + 0.5);
          continue;
        }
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
    checkpoint();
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
  const depthSelect = $('#depth-select');
  for (let i = 10; i >= 1; i--) {
    depthSelect.firstElementChild.after(el('option', { value: String(i), text: i === 1 ? '🔽 1단계 (모두 접기)' : `🔽 ${i}단계까지 펼치기` }));
  }
  depthSelect.append(depthSelect.firstElementChild); // '모두 펼치기'는 맨 아래로
  depthSelect.addEventListener('change', () => {
    setDepth(parseInt(depthSelect.value, 10) || 0);
    depthSelect.blur();
  });
  $('#btn-undo').addEventListener('click', undo);
  $('#btn-redo').addEventListener('click', redo);
  const moveKidsBox = $('#opt-move-kids');
  moveKidsBox.checked = moveWithChildren;
  moveKidsBox.addEventListener('change', () => {
    moveWithChildren = moveKidsBox.checked;
    try { localStorage.setItem(MOVE_KIDS_KEY, moveWithChildren ? '1' : '0'); } catch (_) { /* 저장 실패는 무시 */ }
    toast(moveWithChildren ? '폴더를 옮기면 하위 폴더도 함께 움직여요.' : '선택한 폴더만 움직여요. (하위 폴더는 제자리, 상하위 관계는 유지)');
  });
  $('#zoom-in').addEventListener('click', () => zoomCenter(1.2));
  $('#zoom-out').addEventListener('click', () => zoomCenter(1 / 1.2));
  $('#zoom-reset').addEventListener('click', () => zoomCenter(1 / state.view.scale));
  $('#zoom-fit').addEventListener('click', fit);

  // ================= 폴더 구조 JSON (트리 형식) =================
  const CANVAS_MAX_NODES = 10000;     // 캔버스에 한 번에 띄울 수 있는 최대 폴더 수
  const TREE_MAX_NODES = 500000;      // JSON으로 읽거나 분석 결과에 담을 수 있는 최대 폴더 수
  const TREE_MAX_DEPTH = 256;         // JSON 폴더 깊이 한도
  const PREVIEW_MAX_CHARS = 2000000;  // 이보다 긴 JSON은 입력창에 다 보여 주지 않음
  const SCAN_CONCURRENCY = 16;        // 동시에 읽는 폴더 수
  const SIZE_BATCH = 32;              // 한 번에 크기를 읽는 파일 수
  // .으로 시작하는 폴더(.git, .vscode 등)도 모두 분석함. 빼고 싶으면 제외 목록에 적기
  const DEFAULT_EXCLUDES = 'node_modules, dist, build, out, target, __pycache__, venv';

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

  const nextFrame = () => new Promise((r) => setTimeout(r, 0));
  const fmt = (n) => n.toLocaleString('ko-KR');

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
      if (depth > TREE_MAX_DEPTH) throw new Error(`폴더 깊이가 너무 깊어요. (최대 ${TREE_MAX_DEPTH}단계)`);
      if (++count > TREE_MAX_NODES) throw new Error(`폴더가 너무 많아요. (최대 ${fmt(TREE_MAX_NODES)}개)`);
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
        color: typeof t.color === 'string' && /^#[0-9a-f]{6}$/i.test(t.color) ? t.color : null,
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

  // 폴더가 limit개를 넘으면 위쪽 폴더부터 하위 폴더 묶음 단위로 limit개까지 채우고,
  // 다 못 넣은 폴더는 접어서 '하위 폴더: N개 (화면 표시 한도로 생략)'으로 표시
  function limitTree(roots, limit) {
    const subtreeSize = (t) => {
      let c = 0;
      const st = [t];
      while (st.length) {
        const x = st.pop();
        c++;
        for (const k of x.children) st.push(k);
      }
      return c;
    };
    let total = 0;
    for (const r of roots) total += subtreeSize(r);
    if (total <= limit) return { roots, total, shown: total };

    if (roots.length >= limit) {
      // 최상위 폴더만으로도 넘치면 앞에서부터 limit개만
      const cut = roots.slice(0, limit).map((r) => (r.children.length
        ? { ...r, attrs: [...r.attrs, { key: '하위 폴더', value: `${fmt(subtreeSize(r) - 1)}개 (화면 표시 한도로 생략)` }], children: [] }
        : r));
      return { roots: cut, total, shown: cut.length };
    }
    // 너비 우선으로 훑으며, 하위 폴더 묶음이 남은 자리에 통째로 들어가면 펼침
    const expand = new Set();
    let shown = roots.length;
    const queue = [...roots];
    for (let qi = 0; qi < queue.length && shown < limit; qi++) {
      const t = queue[qi];
      const k = t.children.length;
      if (k && shown + k <= limit) {
        expand.add(t);
        shown += k;
        for (const c of t.children) queue.push(c);
      }
    }
    // 남은 자리는 너무 커서 못 펼친 묶음을 앞에서부터 일부만 펼쳐 채움
    const partial = new Map();
    for (let qi = 0; qi < queue.length && shown < limit; qi++) {
      const t = queue[qi];
      if (expand.has(t) || !t.children.length) continue;
      const n = Math.min(t.children.length, limit - shown);
      partial.set(t, n);
      shown += n;
    }
    const build = (t) => {
      if (expand.has(t)) return { ...t, children: t.children.map(build) };
      if (partial.has(t)) {
        const n = partial.get(t);
        const rest = t.children.slice(n).reduce((a, c) => a + subtreeSize(c), 0);
        return {
          ...t,
          attrs: [...t.attrs, { key: '하위 폴더', value: `${fmt(rest)}개 더 있음 (화면 표시 한도로 생략)` }],
          children: t.children.slice(0, n).map(build),
        };
      }
      if (!t.children.length) return t;
      return {
        ...t,
        attrs: [...t.attrs, { key: '하위 폴더', value: `${fmt(subtreeSize(t) - 1)}개 (화면 표시 한도로 생략)` }],
        children: [],
      };
    };
    return { roots: roots.map(build), total, shown };
  }

  // 화면 한도를 넘으면 사용자에게 묻고 줄인 트리를 돌려줌 (취소하면 null)
  function prepareTreeForCanvas(roots, room) {
    const lim = limitTree(roots, room);
    if (lim.total <= lim.shown) return lim.roots;
    const ok = confirm(
      `폴더가 ${fmt(lim.total)}개예요. 캔버스에는 ${fmt(room)}개까지 띄울 수 있어서 ` +
      `위쪽 폴더부터 ${fmt(lim.shown)}개를 띄우고, 나머지는 접어서 개수로 표시할게요.\n` +
      '(전체 결과는 [파일로 저장]으로 보관할 수 있어요.) 계속할까요?'
    );
    return ok ? lim.roots : null;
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
    // 깊은 트리에서도 안전하도록 스택으로 만듦
    const stack = roots.map((r, i) => ({ t: r, parentId: null, color: COLORS[(rootOffset + i) % COLORS.length], depth: 0 })).reverse();
    while (stack.length) {
      const { t, parentId, color, depth } = stack.pop();
      const n = addNode({ name: t.name, owner: t.owner, attrs: t.attrs.map((a) => ({ ...a })), color: t.color || color, parentId });
      if (!parentId) created.push(n);
      for (let i = t.children.length - 1; i >= 0; i--) {
        stack.push({ t: t.children[i], parentId: n.id, color: depth === 0 ? COLORS[(i + 1) % COLORS.length] : n.color, depth: depth + 1 });
      }
    }
    touchStructure();
    layoutAll(created, startX, startY); // 위치를 먼저 정한 뒤 화면에 보이는 것만 그림
    fit();
    render();
    renderPanel();
    save();
  }

  // 전체 형식 파일을 현재 캔버스에 덧붙이기 (id를 새로 만들어 충돌 방지)
  function mergeState(next) {
    if (!next.nodes.length) return;
    let dx = 0;
    let dy = 0;
    if (state.nodes.length) {
      const b = bounds();
      let minX = Infinity;
      let minY = Infinity;
      for (const n of next.nodes) { minX = Math.min(minX, n.x); minY = Math.min(minY, n.y); }
      dx = b.minX - minX;
      dy = b.maxY + 80 - minY;
    }
    const idMap = new Map(next.nodes.map((n) => [n.id, uid('n')]));
    for (const n of next.nodes) {
      state.nodes.push({ ...n, id: idMap.get(n.id), parentId: n.parentId ? idMap.get(n.parentId) : null, x: n.x + dx, y: n.y + dy });
    }
    for (const l of next.links) state.links.push({ ...l, id: uid('l'), from: idMap.get(l.from), to: idMap.get(l.to) });
    touchStructure();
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
        o.attrs = new Set(keys).size === keys.length && !keys.some((k) => /^(0|[1-9]\d*)$/.test(k))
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
    const units = ['KB', 'MB', 'GB', 'TB', 'PB'];
    let v = b;
    let i = -1;
    do { v /= 1024; i++; } while (v >= 1024 && i < units.length - 1);
    return (v >= 100 ? Math.round(v) : v.toFixed(1)) + ' ' + units[i];
  }

  function topExtensions(exts) {
    return [...exts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([e, c]) => `${e} ${fmt(c)}`).join(', ');
  }

  function readScanOptions() {
    const raw = $('#scan-depth').value.trim();
    let maxDepth = TREE_MAX_DEPTH; // 비우면 JSON이 허용하는 최대 깊이까지
    if (raw !== '') {
      maxDepth = clamp(parseInt(raw, 10) || 1, 1, TREE_MAX_DEPTH);
      $('#scan-depth').value = maxDepth;
    }
    const withStats = $('#scan-stats').checked;
    return {
      maxDepth,
      excludes: new Set($('#scan-exclude').value.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean)),
      skipHidden: false, // .으로 시작하는 폴더·파일도 포함
      withStats,
      withSize: withStats && $('#scan-size').checked,
    };
  }

  // 폴더마다 파일 목록 대신 개수·크기·확장자 집계만 저장 (대형 폴더에서도 메모리 절약)
  // scanned: 내용을 읽었는지, partial: 읽다가 중지됐는지
  const makeDir = (name) => ({ name, files: 0, size: 0, exts: new Map(), dirs: new Map(), excluded: [], error: false, scanned: false, partial: false, shallow: 0 });
  const CANCELLED = Symbol('cancelled');
  // 작업 하나(p)를 중지 신호와 경쟁시킴. 끝나면 대기자를 지워 오래 걸리는 분석에서도 메모리가 쌓이지 않음
  function raceCancel(job, p) {
    if (job.cancelled) return Promise.resolve(CANCELLED);
    let w;
    const stop = new Promise((res) => { w = res; job.waiters.add(w); });
    return Promise.race([p, stop]).finally(() => job.waiters.delete(w));
  }
  const isExcludedDir = (name, opts) => opts.excludes.has(name.toLowerCase()) || (opts.skipHidden && name.startsWith('.'));
  function addFile(node, name, size) {
    node.files++;
    node.size += size;
    const dot = name.lastIndexOf('.');
    if (dot > 0 && dot < name.length - 1) {
      const ext = name.slice(dot + 1).toLowerCase();
      node.exts.set(ext, (node.exts.get(ext) || 0) + 1);
    }
  }

  // 폴더 선택 창(File System Access API)으로 고른 폴더 읽기 — 빈 폴더도 포함.
  // 여러 폴더를 동시에 읽고, 파일 크기는 묶어서 읽어 대형 프로젝트도 빠르게 처리.
  async function scanHandle(handle, opts, job, onProgress) {
    const root = makeDir(handle.name);
    const queue = [{ h: handle, node: root, depth: 0 }];
    // 통계를 넣지 않으면 최대 깊이보다 깊은 폴더는 읽을 필요가 없음 (하위 폴더 수만 셈)
    const shallowAt = opts.withStats ? Infinity : opts.maxDepth;
    const st = { dirsDone: 0, dirsFound: 1, files: 0, errors: 0 };

    const processDir = async ({ h, node, depth }) => {
      const sized = [];
      let complete = true;
      try {
        // 중지하면 응답 없는 드라이브에서도 바로 빠져나오도록 중지 신호와 경쟁시킴
        const it = h.entries();
        for (;;) {
          const step = await raceCancel(job, it.next());
          if (step === CANCELLED) {
            complete = false;
            if (it.return) it.return().catch(() => {});
            break;
          }
          if (step.done) break;
          const [name, entry] = step.value;
          if (entry.kind === 'directory') {
            if (isExcludedDir(name, opts)) { node.excluded.push(name); continue; }
            if (depth >= shallowAt) { node.shallow++; continue; }
            const child = makeDir(name);
            node.dirs.set(name, child);
            queue.push({ h: entry, node: child, depth: depth + 1 });
            st.dirsFound++;
          } else {
            if (opts.skipHidden && name.startsWith('.')) continue;
            st.files++;
            if (opts.withSize) sized.push(entry);
            else addFile(node, name, 0);
          }
        }
      } catch (_) {
        node.error = true;
        st.errors++;
      }
      let i = 0;
      for (; i < sized.length && !job.cancelled; i += SIZE_BATCH) {
        const batch = sized.slice(i, i + SIZE_BATCH);
        const sizes = await raceCancel(job, Promise.all(batch.map((f) => f.getFile().then((x) => x.size, () => 0))));
        if (sizes === CANCELLED) break;
        batch.forEach((f, k) => addFile(node, f.name, sizes[k]));
      }
      if (i < sized.length) {
        // 중지로 크기를 못 읽은 파일도 개수에는 넣음
        complete = false;
        for (let k = i; k < sized.length; k++) addFile(node, sized[k].name, 0);
      }
      node.scanned = true;
      node.partial = !complete;
      st.dirsDone++;
      onProgress(st);
    };

    await new Promise((resolve) => {
      let active = 0;
      const pump = () => {
        while (!job.cancelled && active < SCAN_CONCURRENCY && queue.length) {
          const item = queue.pop();
          active++;
          processDir(item).catch(() => { item.node.error = true; }).finally(() => { active--; pump(); });
        }
        if (active === 0 && (job.cancelled || !queue.length)) resolve();
      };
      pump();
    });
    return { root, dirs: st.dirsDone, files: st.files, errors: st.errors, cancelled: job.cancelled };
  }

  // <input webkitdirectory>로 고른 파일 목록에서 폴더 구조 만들기 — 빈 폴더는 브라우저가 알려주지 않음.
  // 화면이 멈추지 않도록 나눠서 처리.
  async function scanFileList(list, opts, job, onProgress) {
    let root = null;
    let dirs = 0;
    let files = 0;
    const total = list.length;
    for (let i = 0; i < total; i++) {
      if (job.cancelled) break;
      if (i % 2000 === 0) {
        onProgress(i, total);
        await nextFrame();
      }
      const f = list[i];
      const parts = (f.webkitRelativePath || f.name).split('/').filter(Boolean);
      if (parts.length < 2) continue;
      if (!root) { root = makeDir(parts[0]); root.scanned = true; dirs = 1; }
      let node = root;
      let skip = false;
      for (let j = 1; j < parts.length - 1; j++) {
        const name = parts[j];
        if (isExcludedDir(name, opts)) {
          if (!node.excluded.includes(name)) node.excluded.push(name);
          skip = true;
          break;
        }
        let c = node.dirs.get(name);
        if (!c) { c = makeDir(name); c.scanned = true; node.dirs.set(name, c); dirs++; }
        node = c;
      }
      if (skip) continue;
      const fname = parts[parts.length - 1];
      if (opts.skipHidden && fname.startsWith('.')) continue;
      addFile(node, fname, opts.withSize ? f.size : 0);
      files++;
    }
    onProgress(total, total);
    if (root && job.cancelled) root.partial = true;
    return { root, dirs, files, errors: 0, cancelled: job.cancelled };
  }

  function dirToTree(root, opts) {
    // 하위 포함 합계 (깊은 폴더에서도 안전하도록 반복문으로 계산)
    const totals = new Map();
    const order = [];
    const st = [root];
    while (st.length) {
      const d = st.pop();
      order.push(d);
      for (const c of d.dirs.values()) if (c.scanned) st.push(c);
    }
    const readKids = (d) => [...d.dirs.values()].filter((c) => c.scanned);
    for (let i = order.length - 1; i >= 0; i--) {
      const d = order[i];
      const kidsRead = readKids(d);
      const r = { files: d.files, size: d.size, dirs: kidsRead.length };
      for (const c of kidsRead) {
        const t = totals.get(c);
        r.files += t.files;
        r.size += t.size;
        r.dirs += t.dirs;
      }
      totals.set(d, r);
    }

    let count = 0;
    let truncated = false;
    const conv = (d, depth) => {
      count++;
      const o = { name: d.name };
      const attrs = {};
      const t = totals.get(d);
      if (opts.withStats) {
        attrs['파일'] = `${fmt(d.files)}개` + (t.files !== d.files ? ` (하위 포함 ${fmt(t.files)}개)` : '');
        if (opts.withSize) attrs['크기'] = formatBytes(t.size);
        const ext = topExtensions(d.exts);
        if (ext) attrs['주요 확장자'] = ext;
      }
      if (d.excluded.length) attrs['제외한 폴더'] = d.excluded.join(', ');
      if (d.error) attrs['읽기 오류'] = '일부 항목을 읽지 못했어요';
      if (d.partial) attrs['분석 상태'] = '중지해서 일부만 읽었어요';
      const unread = d.dirs.size - readKids(d).length;
      if (unread) attrs['읽지 않은 하위 폴더'] = `${fmt(unread)}개 (중지됨)`;
      const kids = readKids(d).sort((a, b) => a.name.localeCompare(b.name, 'ko'));
      if (kids.length && depth >= opts.maxDepth) {
        attrs['하위 폴더'] = `${fmt(t.dirs)}개 (깊이 제한으로 생략)`;
      } else if (d.shallow) {
        // 빠른 분석: 깊이 제한 아래는 읽지 않아 바로 아래 개수만 앎
        attrs['하위 폴더'] = `${fmt(d.shallow)}개 이상 (깊이 제한으로 생략)`;
      }
      if (Object.keys(attrs).length) o.attrs = attrs;
      if (kids.length && depth < opts.maxDepth) {
        o.children = [];
        for (const k of kids) {
          if (count >= TREE_MAX_NODES) {
            truncated = true;
            attrs['하위 폴더'] = `일부 생략 (최대 ${fmt(TREE_MAX_NODES)}개 도달)`;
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

  // ---------- 진행률 표시 ----------
  let lastProgressAt = 0;
  function showProgress(on) {
    $('#scan-progress').hidden = !on;
  }
  function setProgress(ratio, text, force = false) {
    const now = performance.now();
    if (!force && now - lastProgressAt < 80) return; // 너무 자주 그리지 않음
    lastProgressAt = now;
    const bar = $('#scan-bar');
    if (ratio == null) {
      bar.classList.add('indeterminate');
      $('#scan-fill').style.width = ''; // 이전 폭이 남지 않도록
      bar.removeAttribute('aria-valuenow');
    } else {
      const pct = Math.round(clamp(ratio, 0, 1) * 100);
      bar.classList.remove('indeterminate');
      $('#scan-fill').style.width = pct + '%';
      bar.setAttribute('aria-valuenow', String(pct));
      text = `${pct}% · ${text}`;
    }
    $('#scan-progress-text').textContent = text;
  }
  const elapsed = (job) => {
    const s = Math.round((performance.now() - job.start) / 1000);
    return s < 60 ? `${s}초` : `${Math.floor(s / 60)}분 ${s % 60}초`;
  };

  function setScanStatus(text, isError = false) {
    const s = $('#scan-status');
    s.textContent = text;
    s.classList.toggle('error', isError);
  }

  // ---------- 결과를 입력창에 ----------
  const treeText = $('#tree-text');
  const TREE_PLACEHOLDER = treeText.placeholder;
  let pendingTree = null; // 입력창에 다 보여 주지 못한 큰 분석 결과

  // 입력창 내용만 바꿈. 보관 중인 큰 분석 결과(pendingTree)는 입력창을 비우면 다시 쓰이도록 남겨 둠
  function setTreeText(text) {
    treeText.value = text;
    $('#tree-error').textContent = '';
  }

  // 분석 결과를 입력창에 넣음. keepTyped면 입력창은 그대로 두고 결과만 보관
  // 들여쓰기 없이 문자열로 만듦 (너무 커서 실패하면 null)
  function compactJSON(v) {
    try { return JSON.stringify(v); } catch (_) { return null; }
  }
  // 작을 때만 보기 좋게 들여쓰기 (들여쓰면 크기가 몇 배로 커져 문자열 한도를 넘을 수 있음)
  function prettyJSON(v, compact) {
    if (compact == null || compact.length > PREVIEW_MAX_CHARS / 2) return compact;
    try { return JSON.stringify(v, null, 2); } catch (_) { return compact; }
  }

  // 분석 결과를 입력창에 넣음. keepTyped면 입력창은 그대로 두고 결과만 보관
  function setTreeOutput(tree, keepTyped) {
    const compact = compactJSON(tree);
    const text = prettyJSON(tree, compact);
    if (text != null && text.length <= PREVIEW_MAX_CHARS && !keepTyped) {
      pendingTree = null;
      treeText.placeholder = TREE_PLACEHOLDER;
      setTreeText(text);
      return;
    }
    pendingTree = tree;
    if (!keepTyped) treeText.value = '';
    const size = compact != null ? formatBytes(compact.length) : '매우 큼';
    treeText.placeholder = keepTyped
      ? `분석 결과(${size})를 따로 보관했어요.\n입력창을 비우면 [캔버스에 띄우기]·[복사]·[파일로 저장]이 분석 결과를 써요.`
      : `분석 결과가 커서(${size}) 입력창에 보여 주지 않아요.\n` +
        '[캔버스에 띄우기]나 [파일로 저장]을 바로 쓸 수 있어요. 여기에 직접 입력하면 분석 결과 대신 입력한 JSON을 써요.';
    $('#tree-error').textContent = '';
  }

  // 입력창에 글이 있으면 그 내용을, 비어 있으면 보관 중인 분석 결과를 씀 (큰 결과는 들여쓰기 없이)
  function currentTreeJSON() {
    const typed = treeText.value.trim();
    if (typed) return typed;
    if (!pendingTree) return '';
    const compact = compactJSON(pendingTree);
    if (compact == null) throw new Error('결과가 너무 커서 JSON 문자열로 만들 수 없어요. 최대 깊이나 제외할 폴더를 정해 다시 분석해 주세요.');
    return prettyJSON(pendingTree, compact);
  }

  function finishScan(result, opts, job) {
    const { tree, count, truncated } = dirToTree(result.root, opts);
    // 분석하는 동안 입력창을 고쳤다면 덮어쓰지 않고 결과만 보관
    const typedDuringScan = treeText.value !== job.textAtStart && treeText.value.trim() !== '';
    setTreeOutput(tree, typedDuringScan);
    const notes = [];
    if (typedDuringScan) notes.push('분석 중에 입력창을 고쳐서 결과는 따로 보관했어요 (입력창을 비우면 분석 결과를 써요)');
    if (result.cancelled) notes.push('중지해서 읽은 곳까지만 담았어요');
    if (truncated) notes.push(`폴더가 너무 많아 ${fmt(TREE_MAX_NODES)}개까지만 담았어요`);
    if (result.errors) notes.push(`읽지 못한 폴더 ${fmt(result.errors)}개`);
    if (count > CANVAS_MAX_NODES) notes.push(`캔버스에는 위쪽 폴더부터 ${fmt(CANVAS_MAX_NODES)}개까지 띄워요`);
    setScanStatus(
      `'${result.root.name}' 분석 ${result.cancelled ? '중지' : '완료'} (${elapsed(job)}): ` +
      `폴더 ${fmt(result.dirs)}개 · 파일 ${fmt(result.files)}개 → JSON 폴더 ${fmt(count)}개` +
      (notes.length ? ` · ${notes.join(' · ')}` : '') +
      '. 아래 JSON을 확인한 뒤 [캔버스에 띄우기]를 누르세요.'
    );
  }

  let scanJob = null;
  async function runScan(scanFn) {
    if (scanJob) return;
    const opts = readScanOptions();
    const job = { cancelled: false, start: performance.now(), ratio: 0 };
    job.waiters = new Set();
    job.cancel = () => {
      job.cancelled = true;
      for (const w of job.waiters) w(CANCELLED);
      job.waiters.clear();
    };
    job.textAtStart = treeText.value;
    scanJob = job;
    $('#scan-btn').disabled = true;
    $('#scan-cancel').disabled = false;
    setScanStatus('');
    showProgress(true);
    setProgress(null, '폴더를 읽는 중…', true);
    try {
      const result = await scanFn(opts, job);
      if (!result.root) {
        setScanStatus(job.cancelled
          ? '분석을 중지했어요.'
          : '읽을 수 있는 파일이 없어요. 이 브라우저는 빈 폴더를 읽지 못해요. (Chrome·Edge에서는 빈 폴더도 읽어요)', !job.cancelled);
        return;
      }
      setProgress(null, `결과를 정리하는 중… (폴더 ${fmt(result.dirs)}개)`, true);
      await nextFrame();
      finishScan(result, opts, job);
    } catch (e) {
      setScanStatus('분석 실패: ' + (e && e.message ? e.message : e), true);
    } finally {
      scanJob = null;
      showProgress(false);
      $('#scan-btn').disabled = false;
    }
  }

  async function pickLocalFolder() {
    if (scanJob) return;
    if (typeof window.showDirectoryPicker !== 'function') {
      $('#dir-input').click();
      return;
    }
    let handle;
    try {
      handle = await window.showDirectoryPicker({ mode: 'read' });
    } catch (e) {
      if (e && e.name === 'AbortError') return; // 사용자가 취소
      // 보안 정책 등으로 막히면 파일 선택 방식으로 대신. 기다린 뒤에는 브라우저가 창 열기를 막을 수 있어 버튼으로 한 번 더 누르게 함
      $('#scan-fallback').hidden = false;
      setScanStatus('이 브라우저에서는 폴더를 바로 열 수 없어요. [다른 방식으로 폴더 선택]을 눌러 주세요. (빈 폴더는 보이지 않을 수 있어요)');
      return;
    }
    runScan((opts, job) => scanHandle(handle, opts, job, (st) => {
      // 찾은 폴더 중 읽은 비율 (새 폴더가 계속 발견되므로 뒤로 가지 않게 최댓값 유지)
      job.ratio = Math.max(job.ratio, Math.min(0.99, st.dirsDone / st.dirsFound));
      setProgress(job.ratio, `폴더 ${fmt(st.dirsDone)} / ${fmt(st.dirsFound)}개 · 파일 ${fmt(st.files)}개 · ${elapsed(job)}`);
    }));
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
    const text = treeText.value.trim();
    let parsed;
    try {
      if (text) parsed = parseAnyJSON(text);
      else if (pendingTree) parsed = { kind: 'tree', roots: parseTree(pendingTree) };
      else {
        err.textContent = 'JSON을 입력하거나 로컬 폴더를 분석해 주세요.';
        return;
      }
    } catch (e) {
      err.textContent = e instanceof SyntaxError ? 'JSON 문법 오류: ' + e.message : e.message;
      return;
    }
    const append = $('#tree-append').checked;
    const room = append ? CANVAS_MAX_NODES - state.nodes.length : CANVAS_MAX_NODES;
    if (room <= 0) {
      err.textContent = `캔버스에 이미 폴더가 ${fmt(state.nodes.length)}개라 더 추가할 수 없어요. (최대 ${fmt(CANVAS_MAX_NODES)}개)`;
      return;
    }
    let roots = null;
    if (parsed.kind === 'tree') {
      roots = prepareTreeForCanvas(parsed.roots, room);
      if (!roots) return;
    } else if (parsed.state.nodes.length > room) {
      err.textContent = `이 파일은 폴더가 ${fmt(parsed.state.nodes.length)}개라 캔버스에 ${fmt(room)}개까지만 띄울 수 있어요.`;
      return;
    }
    if (!append && state.nodes.length && !confirm('현재 캔버스를 이 폴더 구조로 바꿀까요?\n(기존 내용을 남기려면 [기존 캔버스에 추가]를 체크하세요.)')) return;
    const before = state.nodes.length;
    checkpoint();
    if (parsed.kind === 'tree') {
      loadTree(roots, append);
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
    toast(`폴더 ${fmt(added)}개를 캔버스에 띄웠어요.`);
  }

  async function copyTreeText() {
    let text;
    try { text = currentTreeJSON(); } catch (e) { toast(e.message); return; }
    if (!text) { toast('복사할 JSON이 없어요.'); return; }
    try {
      await navigator.clipboard.writeText(text);
      toast('JSON을 복사했어요.');
    } catch (_) {
      if (pendingTree && !treeText.value.trim()) {
        toast('복사하지 못했어요. 결과가 크니 [파일로 저장]을 써 주세요.');
        return;
      }
      treeText.select();
      toast(document.execCommand('copy') ? 'JSON을 복사했어요.' : '복사하지 못했어요. 직접 선택해서 복사해 주세요.');
    }
  }

  $('#btn-tree').addEventListener('click', openTreeModal);
  $('#tree-close').addEventListener('click', closeTreeModal);
  $('#tree-cancel').addEventListener('click', closeTreeModal);
  $('#tree-apply').addEventListener('click', applyTreeText);
  $('#scan-btn').addEventListener('click', pickLocalFolder);
  $('#scan-fallback').addEventListener('click', () => { if (!scanJob) $('#dir-input').click(); });
  $('#scan-cancel').addEventListener('click', () => {
    if (!scanJob) return;
    scanJob.cancel();
    $('#scan-cancel').disabled = true;
    setProgress(null, '중지하는 중…', true);
  });
  $('#scan-stats').addEventListener('change', () => { $('#scan-size').disabled = !$('#scan-stats').checked; });
  $('#dir-input').addEventListener('change', (e) => {
    const files = e.target.files ? Array.from(e.target.files) : [];
    e.target.value = '';
    if (!files.length) return;
    runScan((opts, job) => scanFileList(files, opts, job, (i, total) => {
      setProgress(total ? i / total : 1, `파일 ${fmt(i)} / ${fmt(total)}개 정리 중 · ${elapsed(job)}`, i === total);
    }));
  });
  $('#tree-sample').addEventListener('click', () => setTreeText(JSON.stringify(SAMPLE_TREE, null, 2)));
  $('#tree-from-canvas').addEventListener('click', () => {
    if (!state.nodes.length) { toast('캔버스가 비어 있어요.'); return; }
    setTreeText(JSON.stringify(canvasToTree(), null, 2));
    toast('현재 캔버스를 폴더 구조 JSON으로 바꿨어요. (자유 선 연결과 위치는 들어가지 않아요)');
  });
  $('#tree-copy').addEventListener('click', copyTreeText);
  $('#tree-save').addEventListener('click', () => {
    let text;
    try { text = currentTreeJSON(); } catch (e) { toast(e.message); return; }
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
    undoStack.length = 0; // 첫 예시는 되돌릴 대상이 아님
    updateUndoButtons();
  }

  init();
  if (document.fonts && document.fonts.ready) {
    document.fonts.ready.then(() => {
      heightCache.clear();
      refresh();
    });
  }
  // ---------- 오른쪽 패널 크기 조절 (좁은 화면에서는 아래 패널의 높이) ----------
  const panelEl = $('#panel');
  const resizer = $('#panel-resizer');
  const PANEL_KEY = 'directory-policy:panel-size';
  let panelSize = {};
  try { panelSize = JSON.parse(localStorage.getItem(PANEL_KEY)) || {}; } catch (_) { panelSize = {}; }
  const stacked = () => window.matchMedia('(max-width: 760px)').matches;
  const clampW = (w) => clamp(Math.round(w), 220, Math.max(220, Math.round(window.innerWidth * 0.7)));
  const clampH = (h) => clamp(Math.round(h), 120, Math.max(120, Math.round(window.innerHeight * 0.8)));
  function applyPanelSize() {
    const col = stacked();
    resizer.setAttribute('aria-orientation', col ? 'horizontal' : 'vertical');
    if (col) {
      panelEl.style.width = '';
      panelEl.style.height = panelSize.h ? clampH(panelSize.h) + 'px' : '';
      panelEl.style.maxHeight = panelSize.h ? 'none' : '';
    } else {
      panelEl.style.height = '';
      panelEl.style.maxHeight = '';
      panelEl.style.width = panelSize.w ? clampW(panelSize.w) + 'px' : '';
    }
  }
  function savePanelSize() {
    try { localStorage.setItem(PANEL_KEY, JSON.stringify(panelSize)); } catch (_) { /* 저장 실패는 무시 */ }
  }
  function setPanelSize(v) {
    if (stacked()) panelSize.h = clampH(v); else panelSize.w = clampW(v);
    applyPanelSize();
  }
  let panelDrag = null;
  resizer.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.preventDefault();
    const col = stacked();
    panelDrag = { col, start: col ? e.clientY : e.clientX, size: col ? panelEl.offsetHeight : panelEl.offsetWidth };
    try { resizer.setPointerCapture(e.pointerId); } catch (_) { /* 무시 */ }
    resizer.classList.add('active');
    document.body.classList.add('panel-resizing');
    document.body.classList.toggle('rows', col);
  });
  resizer.addEventListener('pointermove', (e) => {
    if (!panelDrag) return;
    // 손잡이를 왼쪽(위)으로 끌수록 패널이 커짐
    const d = panelDrag.start - (panelDrag.col ? e.clientY : e.clientX);
    setPanelSize(panelDrag.size + d);
  });
  const endPanelDrag = () => {
    if (!panelDrag) return;
    panelDrag = null;
    resizer.classList.remove('active');
    document.body.classList.remove('panel-resizing', 'rows');
    savePanelSize();
  };
  resizer.addEventListener('pointerup', endPanelDrag);
  resizer.addEventListener('pointercancel', endPanelDrag);
  resizer.addEventListener('dblclick', () => {
    // 기본 크기로
    if (stacked()) delete panelSize.h; else delete panelSize.w;
    applyPanelSize();
    savePanelSize();
  });
  resizer.addEventListener('keydown', (e) => {
    const col = stacked();
    const grow = col ? 'ArrowUp' : 'ArrowLeft';
    const shrink = col ? 'ArrowDown' : 'ArrowRight';
    if (e.key !== grow && e.key !== shrink) return;
    e.preventDefault();
    e.stopPropagation();
    const cur = col ? panelEl.offsetHeight : panelEl.offsetWidth;
    setPanelSize(cur + (e.key === grow ? 1 : -1) * (e.shiftKey ? 64 : 16));
    savePanelSize();
  });
  window.addEventListener('resize', applyPanelSize);
  applyPanelSize();

  if (typeof ResizeObserver === 'function') {
    new ResizeObserver(() => {
      viewW = canvas.clientWidth;
      viewH = canvas.clientHeight;
      scheduleRefresh();
    }).observe(canvas);
  }
})();
