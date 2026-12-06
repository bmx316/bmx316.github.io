/* CutForge UI: canvas, tap / lasso selection, drawing tools, describe box, edit + heal panels. */
(function () {
  'use strict';
  const C = window.CF, P = C.P;
  const $ = (id) => document.getElementById(id);
  const canvas = $('canvas'), ctx = canvas.getContext('2d'), stage = $('stage');
  const STORE = 'cutforge.v1';

  const S = {
    ents: [], sel: new Set(), tool: 'select', multi: false, unit: 'mm', snap: true,
    view: { scale: 3, ox: 80, oy: 400 }, undo: [], redo: [],
    action: null, hover: null, cursor: P(0, 0), polyPts: null, openEnds: [],
  };
  const DPR = () => window.devicePixelRatio || 1;

  // ---------------------------------------------------------------- units & formatting
  const U = () => (S.unit === 'in' ? 25.4 : 1);
  const toDisp = (mm) => +(mm / U()).toFixed(S.unit === 'in' ? 4 : 3);
  const fromDisp = (v) => parseFloat(v) * U();
  const fmt = (mm) => (S.unit === 'in' ? toDisp(mm) + '"' : toDisp(mm) + ' mm');

  // ---------------------------------------------------------------- view transforms
  const w2s = (p) => P(S.view.ox + p.x * S.view.scale, S.view.oy - p.y * S.view.scale);
  const s2w = (p) => P((p.x - S.view.ox) / S.view.scale, (S.view.oy - p.y) / S.view.scale);
  function evPt(ev) { const r = canvas.getBoundingClientRect(); return P(ev.clientX - r.left, ev.clientY - r.top); }

  function fit(ents) {
    ents = ents || S.ents;
    const r = canvas.getBoundingClientRect();
    const bb = C.bbox(ents);
    const narrow = r.width < 600;
    const padL = narrow ? 20 : 80, padT = narrow ? 95 : 40, padB = 50, padR = 30;
    if (!bb) { S.view.scale = Math.max(1, Math.min(r.width, r.height) / 200); S.view.ox = padL + 20; S.view.oy = r.height - padB - 20; render(); return; }
    const w = Math.max(bb.w, 1), h = Math.max(bb.h, 1);
    const sc = Math.min((r.width - padL - padR) / w, (r.height - padT - padB) / h);
    S.view.scale = Math.max(0.01, Math.min(sc, 400));
    const cx = padL + (r.width - padL - padR) / 2, cy = padT + (r.height - padT - padB) / 2;
    S.view.ox = cx - bb.cx * S.view.scale;
    S.view.oy = cy + bb.cy * S.view.scale;
    render();
  }

  function resize() {
    const r = stage.getBoundingClientRect(), d = DPR();
    canvas.width = Math.round(r.width * d); canvas.height = Math.round(r.height * d);
    render();
  }

  // ---------------------------------------------------------------- state changes
  function snapshot() { return { ents: S.ents.slice(), sel: [...S.sel] }; }
  function commit(ents, sel, opts) {
    S.undo.push(opts && opts.from ? opts.from : snapshot());
    if (S.undo.length > 200) S.undo.shift();
    S.redo.length = 0;
    S.ents = ents;
    S.sel = new Set(sel || []);
    changed();
  }
  function undo() { if (!S.undo.length) return toast('Nothing to undo'); S.redo.push(snapshot()); const s = S.undo.pop(); S.ents = s.ents; S.sel = new Set(s.sel); changed(); }
  function redo() { if (!S.redo.length) return toast('Nothing to redo'); S.undo.push(snapshot()); const s = S.redo.pop(); S.ents = s.ents; S.sel = new Set(s.sel); changed(); }
  function changed() { save(); refreshPanels(); render(); }
  function setSel(ids) { S.sel = new Set(ids); refreshPanels(); render(); }
  const selEnts = () => S.ents.filter((e) => S.sel.has(e.id));

  function save() {
    try { localStorage.setItem(STORE, JSON.stringify({ v: 1, ents: S.ents, unit: S.unit, snap: S.snap })); } catch (e) { /* storage full or blocked */ }
  }
  function load() {
    try {
      const d = JSON.parse(localStorage.getItem(STORE) || 'null');
      if (d && Array.isArray(d.ents)) { S.ents = d.ents.map(C.reid); S.unit = d.unit || 'mm'; S.snap = d.snap !== false; return true; }
    } catch (e) { /* corrupted: start fresh */ }
    return false;
  }

  // ---------------------------------------------------------------- rendering
  function gridStep() {
    const steps = [0.1, 0.25, 0.5, 1, 2, 5, 10, 25, 50, 100, 250, 500, 1000];
    const inSteps = [0.0625, 0.125, 0.25, 0.5, 1, 2, 6, 12, 24].map((v) => v * 25.4);
    const list = S.unit === 'in' ? inSteps : steps;
    for (const s of list) if (s * S.view.scale >= 9) return s;
    return list[list.length - 1];
  }

  function tracePath(e) {
    const t = C.tess(e), pts = t.pts;
    if (!pts.length) return;
    const a = w2s(pts[0]);
    ctx.moveTo(a.x, a.y);
    for (let i = 1; i < pts.length; i++) { const p = w2s(pts[i]); ctx.lineTo(p.x, p.y); }
    if (t.closed) ctx.closePath();
  }

  function render() {
    const d = DPR(), W = canvas.width / d, H = canvas.height / d;
    ctx.setTransform(d, 0, 0, d, 0, 0);
    ctx.fillStyle = '#0a0e14'; ctx.fillRect(0, 0, W, H);

    // grid
    const st = gridStep(), major = st * (S.unit === 'in' ? (st < 25.4 ? 25.4 / st : 6) : 10);
    const tl = s2w(P(0, 0)), br = s2w(P(W, H));
    const drawGrid = (step, color) => {
      ctx.beginPath(); ctx.strokeStyle = color; ctx.lineWidth = 1;
      for (let x = Math.floor(tl.x / step) * step; x <= br.x; x += step) { const sx = Math.round(w2s(P(x, 0)).x) + 0.5; ctx.moveTo(sx, 0); ctx.lineTo(sx, H); }
      for (let y = Math.floor(br.y / step) * step; y <= tl.y; y += step) { const sy = Math.round(w2s(P(0, y)).y) + 0.5; ctx.moveTo(0, sy); ctx.lineTo(W, sy); }
      ctx.stroke();
    };
    if ((br.x - tl.x) / st < 400) drawGrid(st, '#121a26');
    if ((br.x - tl.x) / major < 400) drawGrid(major, '#1a2535');
    const o = w2s(P(0, 0));
    ctx.beginPath(); ctx.strokeStyle = '#2b3a52'; ctx.lineWidth = 1.5;
    ctx.moveTo(o.x, 0); ctx.lineTo(o.x, H); ctx.moveTo(0, o.y); ctx.lineTo(W, o.y); ctx.stroke();

    // material fill (even-odd so holes read as holes)
    const closed = S.ents.filter(C.isClosedEnt);
    if (closed.length) {
      ctx.beginPath(); closed.forEach(tracePath);
      ctx.fillStyle = 'rgba(56,189,248,0.07)'; ctx.fill('evenodd');
    }
    // entities
    const lw = 1.6;
    ctx.lineJoin = 'round'; ctx.lineCap = 'round';
    ctx.beginPath(); ctx.strokeStyle = '#7dd3fc'; ctx.lineWidth = lw;
    S.ents.forEach((e) => { if (!S.sel.has(e.id) && e.id !== S.hover) tracePath(e); });
    ctx.stroke();
    if (S.hover != null && !S.sel.has(S.hover)) {
      const h = S.ents.find((e) => e.id === S.hover);
      if (h) { ctx.beginPath(); ctx.strokeStyle = '#e0f2fe'; ctx.lineWidth = 2.6; tracePath(h); ctx.stroke(); }
    }
    const sel = selEnts();
    if (sel.length) {
      ctx.beginPath(); sel.filter(C.isClosedEnt).forEach(tracePath); ctx.fillStyle = 'rgba(251,146,60,0.14)'; ctx.fill('evenodd');
      ctx.beginPath(); ctx.strokeStyle = '#fb923c'; ctx.lineWidth = 2.4; sel.forEach(tracePath); ctx.stroke();
      const bb = C.bbox(sel);
      if (bb) drawDims(bb);
    }
    // open ends
    S.openEnds.forEach((p) => {
      const s = w2s(p);
      ctx.beginPath(); ctx.arc(s.x, s.y, 5, 0, Math.PI * 2); ctx.fillStyle = 'rgba(248,113,113,.25)'; ctx.fill();
      ctx.lineWidth = 1.5; ctx.strokeStyle = '#f87171'; ctx.stroke();
    });

    // in-progress actions
    const A = S.action;
    if (A && A.type === 'lasso' && A.pts.length > 1) {
      ctx.beginPath(); A.pts.forEach((p, i) => { const s = w2s(p); i ? ctx.lineTo(s.x, s.y) : ctx.moveTo(s.x, s.y); }); ctx.closePath();
      ctx.fillStyle = 'rgba(251,146,60,0.08)'; ctx.fill();
      ctx.setLineDash([6, 5]); ctx.strokeStyle = '#fb923c'; ctx.lineWidth = 1.5; ctx.stroke(); ctx.setLineDash([]);
    }
    if (A && A.type === 'draw' && A.b) { const pv = previewShape(A); if (pv) { ctx.beginPath(); tracePath(pv); ctx.strokeStyle = '#fde68a'; ctx.lineWidth = 1.8; ctx.stroke(); drawDims(C.bbox([pv]), true); } }
    if (S.polyPts && S.polyPts.length) {
      const pts = S.polyPts.concat([S.cursorSnap || S.cursor]);
      ctx.beginPath(); pts.forEach((p, i) => { const s = w2s(p); i ? ctx.lineTo(s.x, s.y) : ctx.moveTo(s.x, s.y); });
      ctx.strokeStyle = '#fde68a'; ctx.lineWidth = 1.8; ctx.stroke();
      const f = w2s(S.polyPts[0]); ctx.beginPath(); ctx.arc(f.x, f.y, 7, 0, Math.PI * 2); ctx.strokeStyle = '#fde68a'; ctx.stroke();
    }
    if (S.snapMark) { const s = w2s(S.snapMark); ctx.beginPath(); ctx.rect(s.x - 5, s.y - 5, 10, 10); ctx.strokeStyle = '#facc15'; ctx.lineWidth = 1.5; ctx.stroke(); }
  }

  function drawDims(bb, live) {
    const a = w2s(P(bb.minx, bb.maxy)), b = w2s(P(bb.maxx, bb.miny));
    ctx.setLineDash([4, 4]); ctx.strokeStyle = live ? 'rgba(253,230,138,.5)' : 'rgba(251,146,60,.55)'; ctx.lineWidth = 1;
    ctx.strokeRect(a.x - 6, a.y - 6, b.x - a.x + 12, b.y - a.y + 12); ctx.setLineDash([]);
    ctx.font = '600 12px system-ui, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'bottom';
    const label = (txt, x, y) => { const w = ctx.measureText(txt).width + 10; ctx.fillStyle = 'rgba(13,17,23,.85)'; ctx.fillRect(x - w / 2, y - 17, w, 17); ctx.fillStyle = live ? '#fde68a' : '#fdba74'; ctx.fillText(txt, x, y - 2); };
    label(fmt(bb.w), (a.x + b.x) / 2, a.y - 8);
    ctx.save(); ctx.translate(b.x + 12, (a.y + b.y) / 2); ctx.rotate(-Math.PI / 2); label(fmt(bb.h), 0, 6); ctx.restore();
  }

  // ---------------------------------------------------------------- picking
  function pickAt(sp, touch) {
    const p = s2w(sp), tol = (touch ? 16 : 9) / S.view.scale;
    let best = null, bd = Infinity;
    for (const e of S.ents) {
      const bb = C.tess(e).bb;
      if (p.x < bb.minx - tol || p.x > bb.maxx + tol || p.y < bb.miny - tol || p.y > bb.maxy + tol) continue;
      const d = C.distToEnt(p, e);
      if (d < tol && d < bd) { bd = d; best = e; }
    }
    if (best) return best;
    // tap inside a closed shape: pick the smallest one that contains the point
    let inner = null, area = Infinity;
    for (const e of S.ents) {
      if (!C.isClosedEnt(e)) continue;
      const t = C.tess(e), bb = t.bb;
      if (p.x < bb.minx || p.x > bb.maxx || p.y < bb.miny || p.y > bb.maxy) continue;
      if (C.pointInPoly(p, t.pts)) { const a = Math.abs(C.polyArea(t.pts)); if (a < area) { area = a; inner = e; } }
    }
    return inner;
  }

  function lassoSelect(poly) {
    const inside = [], touching = [];
    const lb = { minx: Infinity, miny: Infinity, maxx: -Infinity, maxy: -Infinity };
    poly.forEach((p) => { lb.minx = Math.min(lb.minx, p.x); lb.maxx = Math.max(lb.maxx, p.x); lb.miny = Math.min(lb.miny, p.y); lb.maxy = Math.max(lb.maxy, p.y); });
    for (const e of S.ents) {
      const t = C.tess(e), bb = t.bb;
      if (bb.maxx < lb.minx || bb.minx > lb.maxx || bb.maxy < lb.miny || bb.miny > lb.maxy) continue;
      let all = true, any = false;
      for (const p of t.pts) { if (C.pointInPoly(p, poly)) any = true; else all = false; }
      if (all) inside.push(e.id); else if (any) touching.push(e.id);
    }
    return inside.length ? inside : touching;
  }

  // ---------------------------------------------------------------- snapping
  function snapPoint(sp, touch) {
    const p = s2w(sp);
    S.snapMark = null;
    if (!S.snap) return p;
    const tol = (touch ? 16 : 10) / S.view.scale;
    let best = null, bd = tol;
    const cand = [];
    for (const e of S.ents) {
      C.endpoints(e).forEach((q) => cand.push(q));
      if (e.t === 'circle' || e.t === 'arc') cand.push(e.c);
      if (e.t === 'poly') e.pts.forEach((q) => cand.push(q));
    }
    if (S.polyPts) cand.push(...S.polyPts);
    for (const q of cand) { const d = C.dist(p, q); if (d < bd) { bd = d; best = q; } }
    if (best) { S.snapMark = P(best.x, best.y); return P(best.x, best.y); }
    const g = gridStep();
    return P(Math.round(p.x / g) * g, Math.round(p.y / g) * g);
  }

  function previewShape(A) {
    const a = A.a, b = A.b;
    if (A.tool === 'line') return C.dist(a, b) > 1e-6 ? { t: 'line', id: -1, a, b } : null;
    if (A.tool === 'rect') { const w = Math.abs(b.x - a.x), h = Math.abs(b.y - a.y); return w > 1e-6 && h > 1e-6 ? { t: 'poly', id: -1, closed: true, pts: [P(Math.min(a.x, b.x), Math.min(a.y, b.y)), P(Math.max(a.x, b.x), Math.min(a.y, b.y)), P(Math.max(a.x, b.x), Math.max(a.y, b.y)), P(Math.min(a.x, b.x), Math.max(a.y, b.y))].map((p) => ({ ...p, b: 0 })) } : null; }
    if (A.tool === 'circle') { const r = C.dist(a, b); return r > 1e-6 ? { t: 'circle', id: -1, c: a, r } : null; }
    return null;
  }

  // ---------------------------------------------------------------- pointer handling
  const pointers = new Map();
  let pinch = null;

  canvas.addEventListener('pointerdown', (ev) => {
    canvas.setPointerCapture(ev.pointerId);
    const sp = evPt(ev), touch = ev.pointerType !== 'mouse';
    pointers.set(ev.pointerId, sp);
    if (pointers.size === 2) {
      // second finger: abandon single-finger action and pinch instead
      if (S.action && S.action.type === 'move' && S.action.moved) { S.ents = S.action.orig; }
      S.action = null;
      const [p1, p2] = [...pointers.values()];
      pinch = { d: Math.hypot(p1.x - p2.x, p1.y - p2.y), mid: P((p1.x + p2.x) / 2, (p1.y + p2.y) / 2), scale: S.view.scale, world: s2w(P((p1.x + p2.x) / 2, (p1.y + p2.y) / 2)) };
      render();
      return;
    }
    if (pointers.size > 2) return;
    const tool = ev.button === 1 || S.spaceDown ? 'pan' : S.tool;
    const add = S.multi || ev.shiftKey || ev.metaKey || ev.ctrlKey;
    if (tool === 'pan') { S.action = { type: 'pan', start: sp, ox: S.view.ox, oy: S.view.oy }; return; }
    if (tool === 'select') {
      const hit = pickAt(sp, touch);
      if (hit) {
        const was = S.sel.has(hit.id);
        if (!was) setSel(add ? [...S.sel, hit.id] : [hit.id]);
        S.action = { type: 'move', start: sp, orig: S.ents, from: snapshot(), hitId: hit.id, was, add, moved: false };
      } else S.action = { type: 'pan', start: sp, ox: S.view.ox, oy: S.view.oy, tapClear: !add };
      return;
    }
    if (tool === 'lasso') { S.action = { type: 'lasso', pts: [s2w(sp)], add }; return; }
    if (tool === 'line' || tool === 'rect' || tool === 'circle') { S.action = { type: 'draw', tool, a: snapPoint(sp, touch), b: null }; return; }
    if (tool === 'poly') { S.action = { type: 'polytap', start: sp, touch }; }
  });

  canvas.addEventListener('pointermove', (ev) => {
    const sp = evPt(ev), touch = ev.pointerType !== 'mouse';
    S.cursor = s2w(sp);
    $('stCursor').textContent = toDisp(S.cursor.x) + ', ' + toDisp(S.cursor.y) + (S.unit === 'in' ? ' in' : ' mm');
    if (pointers.has(ev.pointerId)) pointers.set(ev.pointerId, sp);
    if (pinch && pointers.size === 2) {
      const [p1, p2] = [...pointers.values()];
      const d = Math.hypot(p1.x - p2.x, p1.y - p2.y), mid = P((p1.x + p2.x) / 2, (p1.y + p2.y) / 2);
      S.view.scale = Math.max(0.01, Math.min(2000, pinch.scale * d / pinch.d));
      S.view.ox = mid.x - pinch.world.x * S.view.scale;
      S.view.oy = mid.y + pinch.world.y * S.view.scale;
      render();
      return;
    }
    const A = S.action;
    if (!A) {
      if (ev.pointerType === 'mouse') {
        if (S.tool === 'select') { const h = pickAt(sp, false); const id = h ? h.id : null; if (id !== S.hover) { S.hover = id; render(); } }
        if (S.tool === 'poly' && S.polyPts) { S.cursorSnap = snapPoint(sp, false); render(); }
        else if (['line', 'rect', 'circle', 'poly'].includes(S.tool)) { snapPoint(sp, false); render(); }
      }
      return;
    }
    if (A.type === 'pan') {
      if (Math.hypot(sp.x - A.start.x, sp.y - A.start.y) > 4) A.moved = true;
      S.view.ox = A.ox + sp.x - A.start.x; S.view.oy = A.oy + sp.y - A.start.y; render();
    } else if (A.type === 'move') {
      if (!A.moved && Math.hypot(sp.x - A.start.x, sp.y - A.start.y) < (touch ? 8 : 4)) return;
      A.moved = true;
      let dx = (sp.x - A.start.x) / S.view.scale, dy = -(sp.y - A.start.y) / S.view.scale;
      if (S.snap) { const g = gridStep(); dx = Math.round(dx / g) * g; dy = Math.round(dy / g) * g; }
      const ids = S.sel;
      S.ents = A.orig.map((e) => (ids.has(e.id) ? C.translate([e], dx, dy)[0] : e));
      A.dx = dx; A.dy = dy;
      hint('Moving ' + fmt(dx) + ', ' + fmt(dy));
      render();
    } else if (A.type === 'lasso') {
      const p = s2w(sp), last = A.pts[A.pts.length - 1];
      if (C.dist(p, last) * S.view.scale > 3) { A.pts.push(p); render(); }
    } else if (A.type === 'draw') {
      A.b = snapPoint(sp, touch); render();
    } else if (A.type === 'polytap') {
      S.cursorSnap = snapPoint(sp, touch); render();
    }
  });

  function endPointer(ev) {
    pointers.delete(ev.pointerId);
    if (pinch) { if (pointers.size < 2) { pinch = null; S.action = null; } return; }
    const A = S.action; S.action = null;
    if (!A) return;
    const sp = evPt(ev), touch = ev.pointerType !== 'mouse';
    if (A.type === 'pan') { if (!A.moved && A.tapClear && S.sel.size) setSel([]); }
    else if (A.type === 'move') {
      if (A.moved && (A.dx || A.dy)) { commit(S.ents, [...S.sel], { from: A.from }); toast('Moved ' + fmt(A.dx) + ', ' + fmt(A.dy)); }
      else { S.ents = A.orig; if (!A.moved && A.was && A.add) { const s = new Set(S.sel); s.delete(A.hitId); setSel([...s]); } else if (!A.moved && A.was && !A.add && S.sel.size > 1) setSel([A.hitId]); else render(); }
      hintForTool();
      if (S.sel.size) showTab('edit');
    } else if (A.type === 'lasso') {
      if (A.pts.length < 3) { render(); return; }
      const ids = lassoSelect(A.pts);
      setSel(A.add ? [...new Set([...S.sel, ...ids])] : ids);
      toast(ids.length ? ids.length + ' shape' + (ids.length > 1 ? 's' : '') + ' selected' : 'Nothing inside the lasso');
      if (ids.length) showTab('edit');
    } else if (A.type === 'draw') {
      const pv = A.b && previewShape(A);
      if (pv) {
        let e = pv.t === 'line' ? C.mkLine(pv.a, pv.b) : pv.t === 'circle' ? C.mkCircle(pv.c, pv.r) : C.mkPoly(pv.pts, true);
        commit(S.ents.concat([e]), [e.id]);
        toast(pv.t === 'circle' ? 'Circle Ø' + fmt(pv.r * 2) : pv.t === 'line' ? 'Line ' + fmt(C.dist(pv.a, pv.b)) : 'Rectangle ' + fmt(C.bbox([e]).w) + ' × ' + fmt(C.bbox([e]).h));
      } else render();
    } else if (A.type === 'polytap') {
      if (Math.hypot(sp.x - A.start.x, sp.y - A.start.y) > 12) return;
      const p = snapPoint(sp, touch);
      if (!S.polyPts) S.polyPts = [];
      if (S.polyPts.length >= 3 && C.dist(w2s(p), w2s(S.polyPts[0])) < (touch ? 18 : 10)) { finishPoly(true); return; }
      S.polyPts.push(p);
      $('btnFinishPoly').hidden = S.polyPts.length < 2;
      render();
    }
  }
  canvas.addEventListener('pointerup', endPointer);
  canvas.addEventListener('pointercancel', (ev) => { pointers.delete(ev.pointerId); if (S.action && S.action.type === 'move') S.ents = S.action.orig; S.action = null; pinch = null; render(); });
  canvas.addEventListener('pointerleave', () => { if (S.hover != null) { S.hover = null; render(); } });
  canvas.addEventListener('dblclick', () => { if (S.tool === 'poly' && S.polyPts && S.polyPts.length >= 2) finishPoly(false); });
  canvas.addEventListener('wheel', (ev) => {
    ev.preventDefault();
    const sp = evPt(ev), wp = s2w(sp);
    const k = Math.exp(-ev.deltaY * (ev.ctrlKey ? 0.01 : 0.0015));
    S.view.scale = Math.max(0.01, Math.min(2000, S.view.scale * k));
    S.view.ox = sp.x - wp.x * S.view.scale; S.view.oy = sp.y + wp.y * S.view.scale;
    render();
  }, { passive: false });

  function finishPoly(close) {
    const pts = S.polyPts || [];
    S.polyPts = null; S.cursorSnap = null; $('btnFinishPoly').hidden = true;
    if (pts.length < 2) { render(); return; }
    const e = pts.length === 2 && !close ? C.mkLine(pts[0], pts[1]) : C.mkPoly(pts, close && pts.length >= 3);
    commit(S.ents.concat([e]), [e.id]);
    toast(close ? 'Closed shape added' : 'Open path added — close it or run Auto-Heal before cutting');
  }

  // ---------------------------------------------------------------- tools & hints
  const HINTS = {
    select: 'Tap a line, or tap inside a shape, to select it · drag to move · pinch / scroll to zoom',
    lasso: 'Draw a loop around the area you want to change',
    pan: 'Drag to pan · pinch / scroll to zoom',
    line: 'Drag to draw a line', rect: 'Drag corner to corner', circle: 'Drag out from the centre',
    poly: 'Tap to add points · tap the first point to close · Finish for an open path',
  };
  let hintTimer;
  function hint(t) {
    const h = $('hint'); h.textContent = t || ''; h.classList.remove('fade');
    clearTimeout(hintTimer);
    if (window.innerWidth <= 820) hintTimer = setTimeout(() => h.classList.add('fade'), 3500);
  }
  function hintForTool() { hint(HINTS[S.tool]); }
  function setTool(t) {
    if (S.polyPts && t !== 'poly') finishPoly(false);
    S.tool = t;
    document.querySelectorAll('.tool[data-tool]').forEach((b) => b.classList.toggle('active', b.dataset.tool === t));
    canvas.style.cursor = t === 'pan' ? 'grab' : t === 'select' ? 'default' : 'crosshair';
    hintForTool(); S.snapMark = null; render();
  }
  document.querySelectorAll('.tool[data-tool]').forEach((b) => b.addEventListener('click', () => setTool(b.dataset.tool)));
  $('btnMulti').addEventListener('click', () => { S.multi = !S.multi; $('btnMulti').classList.toggle('on', S.multi); toast(S.multi ? 'Multi-select on: taps add to the selection' : 'Multi-select off'); });
  $('btnFit').addEventListener('click', () => fit(S.sel.size ? selEnts() : S.ents));
  $('btnFinishPoly').addEventListener('click', () => finishPoly(false));

  // ---------------------------------------------------------------- tabs, toasts, logs
  function showTab(name) {
    document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.dataset.tab === name));
    document.querySelectorAll('.tabpane').forEach((p) => p.classList.toggle('active', p.dataset.pane === name));
  }
  document.querySelectorAll('.tab').forEach((t) => t.addEventListener('click', () => showTab(t.dataset.tab)));
  let toastTimer;
  function toast(msg) { const t = $('toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), 2600); }
  function showLog(el, lines) {
    el.innerHTML = '';
    lines.forEach(([cls, txt]) => { const d = document.createElement('div'); d.className = cls; d.textContent = txt; el.appendChild(d); });
  }

  // ---------------------------------------------------------------- panels
  function refreshPanels() {
    S.openEnds = C.openEnds(S.ents, Math.max(1e-4, +$('hSnap').value || 0.05));
    const n = S.ents.length, sel = selEnts();
    $('stCount').textContent = n + ' shape' + (n === 1 ? '' : 's');
    const oe = S.openEnds.length;
    const st = $('stOpen');
    st.textContent = oe ? '⚠ ' + oe + ' open end' + (oe > 1 ? 's' : '') + ' — heal' : n ? '✓ all closed' : '';
    st.className = oe ? 'bad' : 'ok';
    $('openBadge').hidden = !oe; $('openBadge').textContent = oe;
    $('selBadge').hidden = !sel.length; $('selBadge').textContent = sel.length;
    $('stSel').textContent = sel.length ? sel.length + ' selected' : '';
    $('healScope').textContent = sel.length ? '(' + sel.length + ' selected)' : 'whole design';
    $('btnUndo').disabled = !S.undo.length; $('btnRedo').disabled = !S.redo.length;

    // edit panel
    $('editEmpty').hidden = !!sel.length; $('editBody').hidden = !sel.length;
    if (sel.length) {
      const bb = C.bbox(sel);
      const kinds = {};
      sel.forEach((e) => { const k = e.t === 'circle' ? 'circle' : e.t === 'poly' ? (e.closed ? 'closed shape' : 'open path') : e.t; kinds[k] = (kinds[k] || 0) + 1; });
      $('selSummary').textContent = Object.entries(kinds).map(([k, v]) => v + ' ' + k + (v > 1 ? (k.endsWith('h') ? 'es' : 's') : '')).join(', ');
      const setv = (id, v) => { const el = $(id); if (document.activeElement !== el) el.value = toDisp(v); };
      setv('pX', bb.minx); setv('pY', bb.miny); setv('pW', bb.w); setv('pH', bb.h);
      const circles = sel.filter((e) => e.t === 'circle');
      $('circleProps').hidden = !circles.length;
      if (circles.length) {
        const same = circles.every((c) => Math.abs(c.r - circles[0].r) < 1e-9);
        if (document.activeElement !== $('pD')) $('pD').value = same ? toDisp(circles[0].r * 2) : '';
        $('circleNote').textContent = circles.length > 1 ? 'applies to ' + circles.length + ' circles' : '';
      }
    }
    // heal diagnostics
    const issues = [];
    const loose = S.ents.filter((e) => e.t === 'line' || e.t === 'arc').length;
    const openPaths = S.ents.filter((e) => e.t === 'poly' && !e.closed).length;
    if (!n) issues.push(['', 'No geometry yet.']);
    else {
      if (oe) issues.push(['bad', oe + ' open end' + (oe > 1 ? 's' : '') + ' (red dots) — the laser can’t cut a clean part from an open outline.']);
      if (loose) issues.push(['', loose + ' loose line/arc piece' + (loose > 1 ? 's' : '') + ' can be joined into contours.']);
      if (openPaths) issues.push(['', openPaths + ' open path' + (openPaths > 1 ? 's' : '') + '.']);
      if (!oe && !loose && !openPaths) issues.push(['good', '✓ Every outline is closed — ready to cut.']);
    }
    const box = $('issues'); box.innerHTML = '';
    issues.forEach(([c, t]) => { const d = document.createElement('div'); d.className = c; d.textContent = t; box.appendChild(d); });
  }

  // ---------------------------------------------------------------- operations on selection
  function targetsFor(kind) {
    const pool = S.sel.size ? selEnts() : S.ents;
    if (kind === 'circles') { const c = pool.filter((e) => e.t === 'circle'); return c.length ? c : S.ents.filter((e) => e.t === 'circle'); }
    if (kind === 'slots') {
      const isSlot = (e) => e.t === 'poly' && e.closed && e.pts.length === 4 && e.pts.filter((p) => Math.abs(Math.abs(p.b) - 1) < 1e-6).length === 2;
      const c = pool.filter(isSlot); return c.length ? c : S.ents.filter(isSlot);
    }
    if (kind === 'outer') {
      let best = null, area = -1;
      S.ents.filter(C.isClosedEnt).forEach((e) => { const bb = C.tess(e).bb, a = (bb.maxx - bb.minx) * (bb.maxy - bb.miny); if (a > area) { area = a; best = e; } });
      return best ? [best] : [];
    }
    if (kind === 'all') return S.ents.slice();
    return pool.slice();
  }
  function replaceEnts(targets, newOnes, selectNew) {
    const ids = new Set(targets.map((e) => e.id));
    const map = new Map(newOnes.map((e) => [e.id, e]));
    let out = [];
    for (const e of S.ents) { if (ids.has(e.id)) { if (map.has(e.id)) { out.push(map.get(e.id)); map.delete(e.id); } } else out.push(e); }
    out = out.concat([...map.values()]);
    commit(out, selectNew ? newOnes.map((e) => e.id) : [...S.sel].filter((id) => out.some((e) => e.id === id)));
  }
  function withTargets(kind, fn, label) {
    const t = targetsFor(kind);
    if (!t.length) { toast('Nothing to apply that to'); return false; }
    const bb = C.bbox(t);
    const res = fn(t, bb);
    if (!res) return false;
    replaceEnts(t, res, true);
    if (label) toast(label);
    return true;
  }
  const opRotate = (deg, kind) => withTargets(kind, (t, bb) => C.rotate(t, deg, bb.cx, bb.cy), 'Rotated ' + deg + '°');
  const opMirror = (axis, kind) => withTargets(kind, (t, bb) => C.mirror(t, axis, bb.cx, bb.cy), axis === 'x' ? 'Mirrored' : 'Flipped');
  const opMove = (dx, dy, kind) => withTargets(kind, (t) => C.translate(t, dx, dy), 'Moved ' + fmt(dx) + ', ' + fmt(dy));
  const opScale = (k, kind) => withTargets(kind, (t, bb) => C.scale(t, k, bb.cx, bb.cy), 'Scaled ' + Math.round(k * 1000) / 10 + '%');
  function opSize(newW, newH, kind, lock, keep) {
    return withTargets(kind, (t, bb) => {
      let dw = newW != null ? newW - bb.w : 0, dh = newH != null ? newH - bb.h : 0;
      if (lock) { const k = newW != null ? newW / bb.w : newH / bb.h; if (!isFinite(k) || k <= 0) return null; dw = bb.w * (k - 1); dh = bb.h * (k - 1);
        if (!keep) return C.translate(C.scale(t, k, bb.minx, bb.miny), 0, 0); }
      if ((newW != null && newW <= 0) || (newH != null && newH <= 0)) return null;
      const r = C.stretch(t, dw, dh, bb);
      if (r) return r;
      toast('Curves cross the middle, so it was scaled evenly instead');
      const k = newW != null && bb.w ? newW / bb.w : newH / bb.h;
      return C.scale(t, k, bb.minx, bb.miny);
    }, 'Resized');
  }
  function opDiameter(d, kind) {
    const t = targetsFor(kind).filter((e) => e.t === 'circle');
    if (!t.length) { toast('No circles selected'); return false; }
    replaceEnts(t, t.map((e) => ({ ...e, r: d / 2 })), true);
    toast(t.length + ' circle' + (t.length > 1 ? 's' : '') + ' → Ø' + fmt(d));
    return true;
  }
  function opDelete(kind) {
    const t = targetsFor(kind);
    if (!t.length) { toast('Select something first'); return false; }
    const ids = new Set(t.map((e) => e.id));
    commit(S.ents.filter((e) => !ids.has(e.id)), []);
    toast('Deleted ' + t.length);
    return true;
  }
  function opCopy(n, spacing, dir, kind) {
    const t = targetsFor(kind);
    if (!t.length) { toast('Select something to copy'); return false; }
    const bb = C.bbox(t);
    const horiz = dir === 'left' || dir === 'right', sgn = dir === 'left' || dir === 'down' ? -1 : 1;
    const step = spacing != null ? spacing + (horiz ? bb.w : bb.h) * 0 : (horiz ? bb.w : bb.h) + 5;
    // "N apart" is centre-to-centre when the copies are small (holes), gap-free otherwise
    const pitch = spacing != null ? (spacing < (horiz ? bb.w : bb.h) ? (horiz ? bb.w : bb.h) + spacing : spacing) : step;
    const made = [];
    for (let i = 1; i <= n; i++) made.push(...C.translate(t, horiz ? sgn * pitch * i : 0, horiz ? 0 : sgn * pitch * i).map(C.reid));
    commit(S.ents.concat(made), made.map((e) => e.id));
    toast(n + ' cop' + (n > 1 ? 'ies' : 'y') + ' made');
    return true;
  }
  function opCorners(mode, r, kind) {
    let t = targetsFor(kind);
    if (!t.length) { toast('Select a shape first'); return false; }
    // loose lines must be joined first
    if (t.some((e) => e.t === 'line' || e.t === 'arc')) { const h = C.heal(t, healOpts()); replaceEnts(t, h.ents, true); t = selEnts(); }
    let count = 0;
    const out = t.map((e) => { const res = C.cornerOp(e, r, mode); count += res.n; return res.e; });
    if (!count) { toast('No sharp corners found to ' + (mode === 'round' ? 'round' : 'chamfer')); return false; }
    replaceEnts(t, out, true);
    toast((mode === 'round' ? 'Rounded ' : 'Chamfered ') + count + ' corner' + (count > 1 ? 's' : '') + ' · ' + fmt(r));
    return true;
  }
  function healOpts() {
    return {
      snap: +$('hSnap').value || 0.05, gap: +$('hGap').value || 0, min: +$('hMin').value || 0,
      dup: $('hDup').checked, overlap: $('hOverlap').checked, join: $('hJoin').checked, close: $('hClose').checked, tiny: $('hTiny').checked, simplify: $('hSimplify').checked,
    };
  }
  function runHeal() {
    const t = S.sel.size ? selEnts() : S.ents.slice();
    if (!t.length) { toast('Nothing to heal'); return; }
    const before = C.openEnds(S.ents, healOpts().snap).length;
    const { ents, report: r } = C.heal(t, healOpts());
    replaceEnts(t, ents, S.sel.size > 0);
    const after = S.openEnds.length;
    const lines = [];
    const add = (n, txt, cls) => { if (n) lines.push([cls || 'ok', txt.replace('#', n)]); };
    add(r.zero, 'Removed # zero-length segment' + (r.zero > 1 ? 's' : ''));
    add(r.dupSegs + r.dupCircles, 'Removed # duplicate' + (r.dupSegs + r.dupCircles > 1 ? 's' : ''));
    add(r.overlaps, 'Merged # overlapping line' + (r.overlaps > 1 ? 's' : ''));
    add(r.snapped, 'Snapped # near-miss endpoint' + (r.snapped > 1 ? 's' : ''));
    add(r.joined, 'Joined # pieces into continuous paths');
    add(r.closed + r.bridged, 'Closed # gap' + (r.closed + r.bridged > 1 ? 's' : ''));
    add(r.simplified, 'Merged # straight run' + (r.simplified > 1 ? 's' : ''));
    add(r.tiny, 'Removed # speck' + (r.tiny > 1 ? 's' : ''));
    lines.push(['ok', r.contours + ' closed contour' + (r.contours === 1 ? '' : 's') + ' ready to cut']);
    if (r.open) lines.push(['warn', r.open + ' path' + (r.open > 1 ? 's are' : ' is') + ' still open (gap bigger than ' + fmt(healOpts().gap) + '). Raise “Close gaps up to” or fix by hand.']);
    if (lines.length === 1 && !r.open) lines.unshift(['ok', 'Geometry was already clean.']);
    showLog($('healLog'), lines);
    toast(after ? 'Healed — ' + after + ' open end' + (after > 1 ? 's' : '') + ' left' : before ? 'Healed — all outlines closed' : 'Healed');
  }

  // ---------------------------------------------------------------- describe box
  function runDescribe() {
    const text = $('prompt').value.trim();
    if (!text) { toast('Type a description first'); return; }
    if (S.ents.length && C.looksLikeEdit(text) && !$('replaceChk').checked) {
      const parts = C.normalize(text).split(/;|\bthen\b|\band\b|\n|,(?=\s*[a-z])/).map((x) => x.trim()).filter(Boolean);
      const log = [];
      for (const part of parts) {
        const cmd = C.parseEdit(part, { unit: S.unit });
        if (!cmd) { log.push(['err', 'Didn’t understand: “' + part + '”']); continue; }
        const ok = applyEdit(cmd);
        log.push([ok === false ? 'warn' : 'ok', describeCmd(cmd) + (ok === false ? ' — nothing changed' : '')]);
      }
      showLog($('log'), log);
      return;
    }
    const replace = $('replaceChk').checked || !S.ents.length;
    const res = C.parseDesc(text, { unit: S.unit, existing: replace ? [] : S.ents, replace, selectionBB: S.sel.size ? C.bbox(selEnts()) : null, fmt });
    showLog($('log'), res.log.length ? res.log : [['err', 'Nothing recognised — try one of the examples below.']]);
    if (!res.ents.length) return;
    commit(replace ? res.ents : S.ents.concat(res.ents), res.ents.map((e) => e.id));
    fit(replace ? S.ents : null);
    $('replaceChk').checked = false;
  }
  function describeCmd(c) {
    switch (c.op) {
      case 'rotate': return 'Rotate ' + c.deg + '°';
      case 'move': return 'Move ' + fmt(c.dx) + ', ' + fmt(c.dy);
      case 'moveTo': return 'Move to ' + fmt(c.x) + ', ' + fmt(c.y);
      case 'scale': return 'Scale ' + Math.round(c.k * 1000) / 10 + '%';
      case 'size': return 'Resize to ' + (c.w != null ? fmt(c.w) + ' wide ' : '') + (c.h != null ? fmt(c.h) + ' tall' : '');
      case 'diameter': return 'Set Ø' + fmt(c.d);
      case 'fitSize': return 'Resize to ' + fmt(c.size);
      case 'grow': return 'Resize';
      case 'mirror': return c.axis === 'x' ? 'Mirror' : 'Flip';
      case 'copy': return c.n + ' cop' + (c.n > 1 ? 'ies' : 'y');
      case 'corner': return (c.mode === 'round' ? 'Round' : 'Chamfer') + ' corners ' + fmt(c.r);
      case 'delete': return 'Delete';
      case 'select': return 'Select ' + c.target;
      case 'error': return c.msg;
      default: return c.op[0].toUpperCase() + c.op.slice(1);
    }
  }
  function applyEdit(c) {
    const k = c.target || 'sel';
    switch (c.op) {
      case 'undo': undo(); return true;
      case 'redo': redo(); return true;
      case 'clear': commit([], []); return true;
      case 'fit': fit(); return true;
      case 'heal': runHeal(); return true;
      case 'deselect': setSel([]); return true;
      case 'select': { const t = targetsFor(c.target); S.sel = new Set(); setSel(t.map((e) => e.id)); return t.length > 0; }
      case 'delete': return opDelete(k);
      case 'rotate': return opRotate(c.deg, k);
      case 'mirror': return opMirror(c.axis, k);
      case 'move': return opMove(c.dx, c.dy, k);
      case 'moveTo': { const t = targetsFor(k); const bb = C.bbox(t); return bb ? opMove(c.x - bb.minx, c.y - bb.miny, k) : false; }
      case 'scale': return opScale(c.k, k);
      case 'size': return opSize(c.w, c.h, k, false, true);
      case 'grow': { const bb = C.bbox(targetsFor(k)); return bb ? opSize(c.dw ? bb.w + c.dw : null, c.dh ? bb.h + c.dh : null, k, false, true) : false; }
      case 'diameter': return opDiameter(c.d, k === 'sel' && !selEnts().some((e) => e.t === 'circle') ? 'circles' : k);
      case 'fitSize': {
        const t = targetsFor(k);
        if (t.length && t.every((e) => e.t === 'circle')) return opDiameter(c.size, k);
        const bb = C.bbox(t); return bb ? opScale(c.size / Math.max(bb.w, bb.h), k) : false;
      }
      case 'copy': return opCopy(c.n, c.spacing, c.dir, k);
      case 'corner': return opCorners(c.mode, c.r, k);
      case 'error': toast(c.msg); return false;
    }
    return false;
  }

  const EXAMPLES = [
    'Plate 150 x 100 with 10mm rounded corners and 4 x 8mm holes 12mm from corners',
    'Flange 120mm OD, 50mm center hole, 6 x 9mm holes on a 95mm bolt circle',
    'Gear 24 teeth 80mm with 8mm bore',
    'Sign plate 300 x 120, 6mm corners, 4 x 5mm holes 8mm from edges',
    'Hexagon 60 across flats with M10 hole at center',
    'Plate 200 x 80 with 2 slots 30 x 8 and a 3 x 6 grid of 5mm holes',
    'L bracket 80 x 60, 20mm legs, chamfered corners 3',
    'Star 5 points 100mm with a 6mm hole in the center',
    'Washer 2" OD 1" ID',
  ];
  const exBox = $('examples');
  EXAMPLES.forEach((t) => { const b = document.createElement('button'); b.textContent = t; b.addEventListener('click', () => { $('prompt').value = t; $('replaceChk').checked = true; setSel([]); runDescribe(); }); exBox.appendChild(b); });
  $('btnDescribe').addEventListener('click', runDescribe);
  $('prompt').addEventListener('keydown', (ev) => { if (ev.key === 'Enter' && (ev.metaKey || ev.ctrlKey || !ev.shiftKey)) { ev.preventDefault(); runDescribe(); } });

  // ---------------------------------------------------------------- edit panel wiring
  const lock = () => $('lockChk').checked, keep = () => $('stretchChk').checked;
  $('pX').addEventListener('change', () => { const bb = C.bbox(selEnts()); if (bb) opMove(fromDisp($('pX').value) - bb.minx, 0, 'sel'); });
  $('pY').addEventListener('change', () => { const bb = C.bbox(selEnts()); if (bb) opMove(0, fromDisp($('pY').value) - bb.miny, 'sel'); });
  $('pW').addEventListener('change', () => { const v = fromDisp($('pW').value); if (v > 0) opSize(v, null, 'sel', lock(), keep()); });
  $('pH').addEventListener('change', () => { const v = fromDisp($('pH').value); if (v > 0) opSize(null, v, 'sel', lock(), keep()); });
  $('pD').addEventListener('change', () => { const v = fromDisp($('pD').value); if (v > 0) opDiameter(v, 'sel'); });
  $('aRotL').addEventListener('click', () => opRotate(90, 'sel'));
  $('aRotR').addEventListener('click', () => opRotate(-90, 'sel'));
  $('aRot').addEventListener('click', () => opRotate(-(+$('rotDeg').value || 0), 'sel'));
  $('aMirH').addEventListener('click', () => opMirror('x', 'sel'));
  $('aMirV').addEventListener('click', () => opMirror('y', 'sel'));
  $('aDup').addEventListener('click', () => opCopy(1, null, 'right', 'sel'));
  $('aDel').addEventListener('click', () => opDelete('sel'));
  $('aRound').addEventListener('click', () => opCorners('round', fromDisp($('cornerR').value) || 0, 'sel'));
  $('aChamfer').addEventListener('click', () => opCorners('chamfer', fromDisp($('cornerR').value) || 0, 'sel'));
  document.querySelectorAll('[data-nudge]').forEach((b) => b.addEventListener('click', () => {
    const [x, y] = b.dataset.nudge.split(',').map(Number), d = fromDisp($('nudge').value) || 0;
    opMove(x * d, y * d, 'sel');
  }));

  // ---------------------------------------------------------------- heal + files
  $('btnHeal').addEventListener('click', runHeal);
  $('stOpen').addEventListener('click', () => { if (S.openEnds.length) showTab('heal'); });
  ['hSnap'].forEach((id) => $(id).addEventListener('change', () => { refreshPanels(); render(); }));

  // Inside the Claude artifact viewer, files go through its downloads capability (which doesn't allow .dxf,
  // so a DXF is delivered inside a .zip). On a normal web host, a plain browser download is used.
  let dlNS = null;
  if (window.claude && typeof window.claude.use === 'function') window.claude.use('downloads').then((n) => { dlNS = n; }).catch(() => {});
  const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
  function zipOne(name, text) { // single stored (uncompressed) file
    const enc = new TextEncoder(), data = enc.encode(text), fn = enc.encode(name);
    let crc = 0xffffffff; for (const b of data) crc = CRC[(crc ^ b) & 255] ^ (crc >>> 8); crc = (crc ^ 0xffffffff) >>> 0;
    const head = (sig, central) => {
      const h = new DataView(new ArrayBuffer(central ? 46 : 30)); let o = 0;
      const u32 = (v) => { h.setUint32(o, v, true); o += 4; }, u16 = (v) => { h.setUint16(o, v, true); o += 2; };
      u32(sig); if (central) u16(20); u16(20); u16(0x0800); u16(0); u16(0); u16(0x21); u32(crc); u32(data.length); u32(data.length); u16(fn.length); u16(0);
      if (central) { u16(0); u16(0); u16(0); u32(0); u32(0); }
      return new Uint8Array(h.buffer);
    };
    const local = head(0x04034b50, false), cen = head(0x02014b50, true);
    const end = new DataView(new ArrayBuffer(22)), cdOff = local.length + fn.length + data.length, cdLen = cen.length + fn.length;
    end.setUint32(0, 0x06054b50, true); end.setUint16(8, 1, true); end.setUint16(10, 1, true); end.setUint32(12, cdLen, true); end.setUint32(16, cdOff, true);
    return new Blob([local, fn, data, cen, fn, new Uint8Array(end.buffer)]);
  }
  async function download(name, text, type) {
    if (dlNS) {
      const isDxf = /\.dxf$/i.test(name);
      try {
        await dlNS.save(isDxf ? { filename: name.replace(/\.dxf$/i, '') + '.zip', data: zipOne(name, text) } : { filename: name, data: text });
        if (isDxf) toast('Saved — unzip it to get ' + name);
      } catch (e) {
        toast(e && e.code === 'declined' ? 'Download cancelled' : 'Couldn’t save here' + (e && e.message ? ': ' + e.message : ''));
      }
      return;
    }
    const blob = new Blob([text], { type });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  }
  const baseName = () => ($('fileName').value.trim() || 'metalfab-part').replace(/[\\/:*?"<>|]+/g, '-');
  function exportDXF() {
    if (!S.ents.length) { toast('Nothing to export yet'); return; }
    download(baseName() + '.dxf', C.toDXF(S.ents, { explode: $('dxfStyle').value === 'explode' }), 'application/dxf');
    toast(S.openEnds.length ? 'Exported — note: ' + S.openEnds.length + ' open ends (try Auto-Heal)' : 'DXF exported (mm)');
  }
  $('btnExport').addEventListener('click', exportDXF);
  $('btnExport2').addEventListener('click', exportDXF);
  $('btnSvg').addEventListener('click', () => { if (!S.ents.length) return toast('Nothing to export yet'); download(baseName() + '.svg', C.toSVG(S.ents), 'image/svg+xml'); });
  $('btnSave').addEventListener('click', () => download(baseName() + '.cutforge.json', JSON.stringify({ app: 'cutforge', v: 1, ents: S.ents }), 'application/json'));
  $('btnNew').addEventListener('click', () => { if (!S.ents.length) return; commit([], []); $('log').innerHTML = ''; $('healLog').innerHTML = ''; fit(); toast('New design — Undo brings the old one back'); });
  $('btnOpen').addEventListener('click', () => $('fileInput').click());
  $('fileInput').addEventListener('change', async (ev) => {
    const f = ev.target.files[0]; ev.target.value = '';
    if (!f) return;
    const text = await f.text();
    try {
      let ents, msg = [];
      if (/\.json$/i.test(f.name)) {
        const d = JSON.parse(text);
        if (!d || !Array.isArray(d.ents)) throw new Error('Not a CutForge project');
        ents = d.ents.map(C.reid);
      } else {
        const r = C.parseDXF(text);
        ents = r.ents; msg = r.warnings;
        const bb = C.bbox(ents);
        if (r.units === 0 && bb && Math.max(bb.w, bb.h) < 40) msg.push('No units in file and it’s tiny — if it was drawn in inches, type “scale 25.4”.');
      }
      if (!ents.length) { toast('No usable geometry found in that file'); return; }
      $('fileName').value = f.name.replace(/\.(dxf|json)$/i, '').replace(/\.cutforge$/, '');
      commit(ents, []);
      fit();
      const oe = S.openEnds.length;
      showLog($('healLog'), [['ok', 'Opened ' + f.name + ' — ' + ents.length + ' shapes']].concat(msg.map((m) => ['warn', m])).concat(oe ? [['warn', oe + ' open ends found — press Auto-Heal.']] : []));
      showTab(oe || msg.length ? 'heal' : 'edit');
      toast('Opened ' + f.name);
    } catch (e) { toast('Could not read that file: ' + e.message); }
  });
  $('btnUndo').addEventListener('click', undo);
  $('btnRedo').addEventListener('click', redo);
  $('unitSel').addEventListener('change', () => { S.unit = $('unitSel').value; save(); refreshPanels(); render(); });
  $('snapChk').addEventListener('change', () => { S.snap = $('snapChk').checked; save(); });

  // ---------------------------------------------------------------- keyboard
  window.addEventListener('keydown', (ev) => {
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName);
    if (ev.key === ' ' && !typing) { S.spaceDown = true; ev.preventDefault(); }
    if (typing) return;
    const mod = ev.ctrlKey || ev.metaKey;
    if (mod && ev.key.toLowerCase() === 'z') { ev.preventDefault(); ev.shiftKey ? redo() : undo(); return; }
    if (mod && ev.key.toLowerCase() === 'y') { ev.preventDefault(); redo(); return; }
    if (mod && ev.key.toLowerCase() === 'a') { ev.preventDefault(); setSel(S.ents.map((e) => e.id)); return; }
    if (mod && ev.key.toLowerCase() === 'd') { ev.preventDefault(); opCopy(1, null, 'right', 'sel'); return; }
    if (mod) return;
    if ((ev.key === 'Delete' || ev.key === 'Backspace') && S.sel.size) { ev.preventDefault(); opDelete('sel'); return; }
    if (ev.key === 'Escape') { if (S.polyPts) { S.polyPts = null; $('btnFinishPoly').hidden = true; render(); } else setSel([]); return; }
    if (ev.key === 'Enter' && S.polyPts) { finishPoly(false); return; }
    const arrows = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] };
    if (arrows[ev.key] && S.sel.size) { ev.preventDefault(); const d = (fromDisp($('nudge').value) || 1) * (ev.shiftKey ? 10 : 1); opMove(arrows[ev.key][0] * d, arrows[ev.key][1] * d, 'sel'); return; }
    const keys = { v: 'select', l: 'lasso', h: 'pan', r: 'rect', c: 'circle', p: 'poly' };
    if (keys[ev.key]) setTool(keys[ev.key]);
    if (ev.key === 'f') fit(S.sel.size ? selEnts() : S.ents);
  });
  window.addEventListener('keyup', (ev) => { if (ev.key === ' ') S.spaceDown = false; });

  // ---------------------------------------------------------------- boot
  const hadSaved = load();
  $('unitSel').value = S.unit; $('snapChk').checked = S.snap;
  new ResizeObserver(resize).observe(stage);
  resize();
  refreshPanels();
  hintForTool();
  if (hadSaved && S.ents.length) fit();
  else { $('prompt').value = EXAMPLES[0]; runDescribe(); $('prompt').value = ''; S.undo = []; S.sel = new Set(); refreshPanels(); render(); }
  window.__cutforge = S; // handy for debugging in the console
})();
