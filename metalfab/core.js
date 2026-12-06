/* CutForge core: geometry, auto-heal, DXF/SVG I/O and the plain-English part parser.
   Pure functions, no DOM. All coordinates are millimetres, Y axis up.

   Entity shapes:
     {t:'line',   id, a:{x,y}, b:{x,y}}
     {t:'circle', id, c:{x,y}, r}
     {t:'arc',    id, c:{x,y}, r, a1, a2}          degrees, counter-clockwise from a1 to a2
     {t:'poly',   id, pts:[{x,y,b}], closed}       b = DXF bulge of the segment that starts at that vertex
*/
(function (root) {
  'use strict';

  const TAU = Math.PI * 2, D2R = Math.PI / 180, R2D = 180 / Math.PI;
  let nextId = 1;
  const P = (x, y) => ({ x, y });
  const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  const ent = (o) => { o.id = nextId++; return o; };
  const reid = (e) => ent({ ...e });

  const mkLine = (a, b) => ent({ t: 'line', a: P(a.x, a.y), b: P(b.x, b.y) });
  const mkCircle = (c, r) => ent({ t: 'circle', c: P(c.x, c.y), r });
  const mkArc = (c, r, a1, a2) => ent({ t: 'arc', c: P(c.x, c.y), r, a1, a2 });
  const mkPoly = (pts, closed) => ent({ t: 'poly', pts: pts.map(p => ({ x: p.x, y: p.y, b: p.b || 0 })), closed: !!closed });

  // ---------------------------------------------------------------- arcs & bulges
  function bulgeArc(p, q, b) {
    const dx = q.x - p.x, dy = q.y - p.y, c = Math.hypot(dx, dy);
    if (c < 1e-12 || Math.abs(b) < 1e-12) return null;
    const sweep = 4 * Math.atan(b);
    const r = c / (2 * Math.sin(Math.abs(sweep) / 2));
    const d = c * (1 - b * b) / (4 * b);
    const cx = (p.x + q.x) / 2 - dy / c * d, cy = (p.y + q.y) / 2 + dx / c * d;
    return { cx, cy, r, a1: Math.atan2(p.y - cy, p.x - cx), sweep };
  }
  const arcSweepDeg = (e) => { let s = ((e.a2 - e.a1) % 360 + 360) % 360; return s < 1e-9 ? 360 : s; };
  const arcStart = (e) => P(e.c.x + e.r * Math.cos(e.a1 * D2R), e.c.y + e.r * Math.sin(e.a1 * D2R));
  const arcEnd = (e) => P(e.c.x + e.r * Math.cos(e.a2 * D2R), e.c.y + e.r * Math.sin(e.a2 * D2R));

  function pushArc(out, cx, cy, r, a0, sweep, withEnd) {
    const n = Math.max(4, Math.min(720, Math.ceil(Math.abs(sweep) / TAU * Math.max(48, Math.sqrt(r) * 14))));
    for (let i = 0; i <= n; i++) {
      if (i === n && !withEnd) break;
      const a = a0 + sweep * i / n;
      out.push(P(cx + r * Math.cos(a), cy + r * Math.sin(a)));
    }
  }

  // ---------------------------------------------------------------- tessellation (cached per object)
  const tcache = new WeakMap();
  function tess(e) {
    let t = tcache.get(e);
    if (t) return t;
    const pts = [];
    let closed = false;
    if (e.t === 'line') { pts.push(e.a, e.b); }
    else if (e.t === 'circle') { pushArc(pts, e.c.x, e.c.y, e.r, 0, TAU, false); closed = true; }
    else if (e.t === 'arc') { pushArc(pts, e.c.x, e.c.y, e.r, e.a1 * D2R, arcSweepDeg(e) * D2R, true); }
    else if (e.t === 'poly') {
      const v = e.pts, n = v.length, segs = e.closed ? n : n - 1;
      for (let i = 0; i < segs; i++) {
        const p = v[i], q = v[(i + 1) % n];
        const A = bulgeArc(p, q, p.b);
        if (!A) pts.push(P(p.x, p.y)); else pushArc(pts, A.cx, A.cy, A.r, A.a1, A.sweep, false);
      }
      if (!e.closed && n) pts.push(P(v[n - 1].x, v[n - 1].y));
      closed = e.closed;
    }
    let minx = Infinity, miny = Infinity, maxx = -Infinity, maxy = -Infinity;
    const add = p => { if (p.x < minx) minx = p.x; if (p.x > maxx) maxx = p.x; if (p.y < miny) miny = p.y; if (p.y > maxy) maxy = p.y; };
    pts.forEach(add);
    // exact extremes of arcs (tessellation can miss the 0/90/180/270 degree points)
    const arcExt = (cx, cy, r, a0, sw) => {
      for (let k = -4; k <= 8; k++) {
        const a = k * Math.PI / 2;
        const rel = sw >= 0 ? a - a0 : a0 - a;
        const span = Math.abs(sw);
        const m = ((rel % TAU) + TAU) % TAU;
        if (m <= span + 1e-12) add(P(cx + r * Math.cos(a), cy + r * Math.sin(a)));
      }
    };
    if (e.t === 'circle') arcExt(e.c.x, e.c.y, e.r, 0, TAU);
    else if (e.t === 'arc') arcExt(e.c.x, e.c.y, e.r, e.a1 * D2R, arcSweepDeg(e) * D2R);
    else if (e.t === 'poly') {
      const v = e.pts, n = v.length, segs = e.closed ? n : n - 1;
      for (let i = 0; i < segs; i++) { const A = bulgeArc(v[i], v[(i + 1) % n], v[i].b); if (A) arcExt(A.cx, A.cy, A.r, A.a1, A.sweep); }
    }
    t = { pts, closed, bb: { minx, miny, maxx, maxy } };
    tcache.set(e, t);
    return t;
  }

  function bbox(ents) {
    let minx = Infinity, miny = Infinity, maxx = -Infinity, maxy = -Infinity;
    for (const e of ents) {
      const b = tess(e).bb;
      minx = Math.min(minx, b.minx); miny = Math.min(miny, b.miny); maxx = Math.max(maxx, b.maxx); maxy = Math.max(maxy, b.maxy);
    }
    if (!isFinite(minx)) return null;
    return { minx, miny, maxx, maxy, w: maxx - minx, h: maxy - miny, cx: (minx + maxx) / 2, cy: (miny + maxy) / 2 };
  }

  function polyArea(pts) {
    let a = 0;
    for (let i = 0, n = pts.length; i < n; i++) { const p = pts[i], q = pts[(i + 1) % n]; a += p.x * q.y - q.x * p.y; }
    return a / 2;
  }
  function pointInPoly(pt, pts) {
    let inside = false;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const a = pts[i], b = pts[j];
      if ((a.y > pt.y) !== (b.y > pt.y) && pt.x < (b.x - a.x) * (pt.y - a.y) / (b.y - a.y) + a.x) inside = !inside;
    }
    return inside;
  }
  function segDist(p, a, b) {
    const dx = b.x - a.x, dy = b.y - a.y, L = dx * dx + dy * dy;
    let t = L ? ((p.x - a.x) * dx + (p.y - a.y) * dy) / L : 0;
    t = Math.max(0, Math.min(1, t));
    return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy);
  }
  function distToEnt(p, e) {
    const t = tess(e), pts = t.pts;
    let d = Infinity;
    for (let i = 0; i < pts.length - 1; i++) d = Math.min(d, segDist(p, pts[i], pts[i + 1]));
    if (t.closed && pts.length > 1) d = Math.min(d, segDist(p, pts[pts.length - 1], pts[0]));
    return d;
  }
  function isClosedEnt(e) { return e.t === 'circle' || (e.t === 'poly' && e.closed); }

  // ---------------------------------------------------------------- transforms (return new objects, keep id)
  function xformEnt(e, f, sgn, s) {
    switch (e.t) {
      case 'line': return { ...e, a: f(e.a), b: f(e.b) };
      case 'circle': return { ...e, c: f(e.c), r: e.r * s };
      case 'arc': {
        const c = f(e.c), p1 = f(arcStart(e)), p2 = f(arcEnd(e));
        let a1 = Math.atan2(p1.y - c.y, p1.x - c.x) * R2D, a2 = Math.atan2(p2.y - c.y, p2.x - c.x) * R2D;
        if (sgn < 0) [a1, a2] = [a2, a1];
        if (Math.abs(arcSweepDeg(e) - 360) < 1e-9) a2 = a1 + 360;
        return { ...e, c, r: e.r * s, a1, a2 };
      }
      case 'poly': return { ...e, pts: e.pts.map(p => { const q = f(p); return { x: q.x, y: q.y, b: p.b * sgn }; }) };
    }
    return e;
  }
  const translate = (ents, dx, dy) => ents.map(e => xformEnt(e, p => P(p.x + dx, p.y + dy), 1, 1));
  function rotate(ents, deg, cx, cy) {
    const a = deg * D2R, c = Math.cos(a), s = Math.sin(a);
    return ents.map(e => xformEnt(e, p => P(cx + (p.x - cx) * c - (p.y - cy) * s, cy + (p.x - cx) * s + (p.y - cy) * c), 1, 1));
  }
  const scale = (ents, k, cx, cy) => ents.map(e => xformEnt(e, p => P(cx + (p.x - cx) * k, cy + (p.y - cy) * k), 1, Math.abs(k)));
  function mirror(ents, axis, cx, cy) { // axis 'x' = left/right mirror, 'y' = upside-down flip
    return ents.map(e => xformEnt(e, axis === 'x' ? p => P(2 * cx - p.x, p.y) : p => P(p.x, 2 * cy - p.y), -1, 1));
  }

  /* CAD-style stretch: everything on the far side of the centre line moves, so hole sizes and corner radii are kept.
     Returns null if an arc straddles the centre line (stretch would distort it); the caller then scales instead. */
  function stretch(ents, dw, dh, bb) {
    const mx = bb.cx, my = bb.cy, E = 1e-7;
    const straddles = (cx, cy, r, axisX) => axisX ? (cx - r < mx - E && cx + r > mx + E) : (cy - r < my - E && cy + r > my + E);
    for (const e of ents) {
      const chk = (cx, cy, r) => (dw && straddles(cx, cy, r, true)) || (dh && straddles(cx, cy, r, false));
      if ((e.t === 'circle' || e.t === 'arc') && chk(e.c.x, e.c.y, e.r)) return null;
      if (e.t === 'poly') {
        const n = e.pts.length, segs = e.closed ? n : n - 1;
        for (let i = 0; i < segs; i++) {
          const A = bulgeArc(e.pts[i], e.pts[(i + 1) % n], e.pts[i].b);
          if (A && chk(A.cx, A.cy, A.r)) return null;
        }
      }
    }
    const f = p => P(p.x + (p.x > mx + E ? dw : 0), p.y + (p.y > my + E ? dh : 0));
    const fc = p => P(p.x + (p.x > mx + E ? dw : p.x > mx - E ? dw / 2 : 0), p.y + (p.y > my + E ? dh : p.y > my - E ? dh / 2 : 0));
    return ents.map(e => e.t === 'circle' || e.t === 'arc' ? xformEnt(e, fc, 1, 1) : xformEnt(e, f, 1, 1));
  }

  // ---------------------------------------------------------------- corners
  function cornerOp(e, r, mode) { // mode 'round' | 'chamfer'
    if (e.t !== 'poly' || r <= 0) return { e, n: 0 };
    const v = e.pts, n = v.length;
    if (n < 3) return { e, n: 0 };
    const out = [];
    let count = 0;
    for (let i = 0; i < n; i++) {
      const cur = v[i];
      const hasPrev = e.closed || i > 0, hasNext = e.closed || i < n - 1;
      const prev = v[(i - 1 + n) % n], next = v[(i + 1) % n];
      if (!hasPrev || !hasNext || Math.abs(prev.b) > 1e-9 || Math.abs(cur.b) > 1e-9) { out.push({ ...cur }); continue; }
      const l1 = dist(cur, prev), l2 = dist(cur, next);
      if (l1 < 1e-9 || l2 < 1e-9) { out.push({ ...cur }); continue; }
      const u1 = P((prev.x - cur.x) / l1, (prev.y - cur.y) / l1), u2 = P((next.x - cur.x) / l2, (next.y - cur.y) / l2);
      const th = Math.acos(Math.max(-1, Math.min(1, u1.x * u2.x + u1.y * u2.y)));
      if (th > Math.PI - 1e-4 || th < 1e-4) { out.push({ ...cur }); continue; }
      const turn = (cur.x - prev.x) * (next.y - cur.y) - (cur.y - prev.y) * (next.x - cur.x);
      let t = mode === 'round' ? r / Math.tan(th / 2) : r;
      const lim = Math.min(l1, l2) * 0.5 - 1e-6;
      if (t > lim) t = Math.max(0, lim);
      if (t <= 1e-6) { out.push({ ...cur }); continue; }
      const p1 = P(cur.x + u1.x * t, cur.y + u1.y * t), p2 = P(cur.x + u2.x * t, cur.y + u2.y * t);
      const bul = mode === 'round' ? Math.sign(turn) * Math.tan((Math.PI - th) / 4) : 0;
      out.push({ x: p1.x, y: p1.y, b: bul }, { x: p2.x, y: p2.y, b: 0 });
      count++;
    }
    return { e: { ...e, pts: out }, n: count };
  }

  // ---------------------------------------------------------------- shape generators (bbox min at origin unless noted)
  function rectPoly(x, y, w, h) { return mkPoly([P(x, y), P(x + w, y), P(x + w, y + h), P(x, y + h)], true); }
  function slotPoly(cx, cy, L, W, vertical) {
    const r = W / 2, s = Math.max(0, L / 2 - r);
    if (s < 1e-9) return mkCircle(P(cx, cy), r);
    let pts = [{ x: cx - s, y: cy - r, b: 0 }, { x: cx + s, y: cy - r, b: 1 }, { x: cx + s, y: cy + r, b: 0 }, { x: cx - s, y: cy + r, b: 1 }];
    const e = mkPoly(pts, true);
    return vertical ? rotate([e], 90, cx, cy)[0] : e;
  }
  function regPoly(cx, cy, R, n, rotDeg) {
    const a0 = (rotDeg != null ? rotDeg * D2R : -Math.PI / 2 + Math.PI / n), pts = [];
    for (let i = 0; i < n; i++) { const a = a0 + i * TAU / n; pts.push(P(cx + R * Math.cos(a), cy + R * Math.sin(a))); }
    return mkPoly(pts, true);
  }
  function starPoly(cx, cy, R, n, ratio) {
    const pts = [];
    for (let i = 0; i < 2 * n; i++) { const a = Math.PI / 2 + i * Math.PI / n, rr = i % 2 ? R * ratio : R; pts.push(P(cx + rr * Math.cos(a), cy + rr * Math.sin(a))); }
    return mkPoly(pts, true);
  }
  function gearPoly(cx, cy, D, N) {
    const m = D / (N + 2), ro = D / 2, rr = Math.max(ro - 2.25 * m, ro * 0.3), p = TAU / N, pts = [];
    for (let i = 0; i < N; i++) {
      const a = i * p;
      for (const [f, r] of [[0, rr], [0.18, ro], [0.42, ro], [0.6, rr]]) pts.push(P(cx + r * Math.cos(a + f * p), cy + r * Math.sin(a + f * p)));
    }
    return mkPoly(pts, true);
  }
  function heartPoly(cx, cy, W) {
    const pts = [], k = W / 34;
    for (let i = 0; i < 160; i++) {
      const t = i / 160 * TAU;
      pts.push(P(cx + k * 16 * Math.pow(Math.sin(t), 3), cy + k * (13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t))));
    }
    return mkPoly(pts, true);
  }
  const lBracket = (A, B, T) => mkPoly([P(0, 0), P(A, 0), P(A, T), P(T, T), P(T, B), P(0, B)], true);
  function crossPoly(S, T) {
    const a = (S - T) / 2, b = (S + T) / 2;
    return mkPoly([P(a, 0), P(b, 0), P(b, a), P(S, a), P(S, b), P(b, b), P(b, S), P(a, S), P(a, b), P(0, b), P(0, a), P(a, a)], true);
  }

  function placeAtOrigin(ents) {
    const bb = bbox(ents);
    return bb ? translate(ents, -bb.minx, -bb.miny) : ents;
  }

  // ---------------------------------------------------------------- open-end detection
  function endpoints(e) {
    if (e.t === 'line') return [e.a, e.b];
    if (e.t === 'arc') return Math.abs(arcSweepDeg(e) - 360) < 1e-9 ? [] : [arcStart(e), arcEnd(e)];
    if (e.t === 'poly' && !e.closed && e.pts.length) return [e.pts[0], e.pts[e.pts.length - 1]];
    return [];
  }
  function openEnds(ents, tol) {
    tol = tol || 0.01;
    const pts = [];
    for (const e of ents) for (const p of endpoints(e)) pts.push(p);
    const grid = new Map(), key = (i, j) => i + ',' + j;
    pts.forEach((p, i) => { const k = key(Math.floor(p.x / tol), Math.floor(p.y / tol)); (grid.get(k) || grid.set(k, []).get(k)).push(i); });
    const out = [];
    pts.forEach((p, i) => {
      const gi = Math.floor(p.x / tol), gj = Math.floor(p.y / tol);
      let matched = false;
      for (let a = -1; a <= 1 && !matched; a++) for (let b = -1; b <= 1 && !matched; b++) {
        const l = grid.get(key(gi + a, gj + b));
        if (l) for (const j of l) if (j !== i && dist(p, pts[j]) <= tol) { matched = true; break; }
      }
      if (!matched) out.push(p);
    });
    return out;
  }

  // ---------------------------------------------------------------- AUTO-HEAL
  function heal(ents, o) {
    o = Object.assign({ snap: 0.05, gap: 0.5, min: 0.2, dup: true, overlap: true, join: true, close: true, tiny: true, simplify: true }, o || {});
    const snap = Math.max(1e-6, o.snap), rep = { zero: 0, dupCircles: 0, dupSegs: 0, overlaps: 0, snapped: 0, joined: 0, closed: 0, bridged: 0, tiny: 0, simplified: 0, open: 0, contours: 0, inSegs: 0 };
    const circles = [];
    let segs = [];
    const addSeg = (a, b, bulge) => segs.push({ a: P(a.x, a.y), b: P(b.x, b.y), bulge: bulge || 0 });
    for (const e of ents) {
      if (e.t === 'circle') circles.push({ c: P(e.c.x, e.c.y), r: e.r });
      else if (e.t === 'line') addSeg(e.a, e.b, 0);
      else if (e.t === 'arc') {
        const sw = arcSweepDeg(e);
        if (sw > 359.999) circles.push({ c: P(e.c.x, e.c.y), r: e.r });
        else if (sw > 180) { // split big arcs so bulge stays well-conditioned
          const mid = mkArc(e.c, e.r, e.a1, e.a1 + sw / 2);
          addSeg(arcStart(e), arcEnd(mid), Math.tan(sw / 2 * D2R / 4));
          addSeg(arcEnd(mid), arcEnd(e), Math.tan(sw / 2 * D2R / 4));
        } else addSeg(arcStart(e), arcEnd(e), Math.tan(sw * D2R / 4));
      } else if (e.t === 'poly') {
        const v = e.pts, n = v.length, ns = e.closed ? n : n - 1;
        for (let i = 0; i < ns; i++) addSeg(v[i], v[(i + 1) % n], v[i].b);
      }
    }
    rep.inSegs = segs.length + circles.length;

    // 1. zero-length segments
    segs = segs.filter(s => { if (dist(s.a, s.b) < snap * 0.5) { rep.zero++; return false; } return true; });

    // 2. merge collinear overlapping straight lines
    if (o.overlap) {
      let changed = true, guard = 0;
      while (changed && guard++ < 20) {
        changed = false;
        const lines = segs.filter(s => Math.abs(s.bulge) < 1e-9);
        const dead = new Set();
        for (let i = 0; i < lines.length; i++) {
          const A = lines[i];
          if (dead.has(A)) continue;
          const L = dist(A.a, A.b);
          if (L < 1e-9) continue;
          const ux = (A.b.x - A.a.x) / L, uy = (A.b.y - A.a.y) / L;
          for (let j = i + 1; j < lines.length; j++) {
            const B = lines[j];
            if (dead.has(B)) continue;
            const off = p => Math.abs((p.x - A.a.x) * uy - (p.y - A.a.y) * ux);
            if (off(B.a) > snap || off(B.b) > snap) continue;
            const t = p => (p.x - A.a.x) * ux + (p.y - A.a.y) * uy;
            let a0 = 0, a1 = L, b0 = t(B.a), b1 = t(B.b);
            if (b0 > b1) [b0, b1] = [b1, b0];
            if (b0 > a1 - snap || b1 < a0 + snap) continue; // they only touch or are apart; joining handles that
            const lo = Math.min(a0, b0), hi = Math.max(a1, b1);
            A.a = P(A.a.x + ux * lo, A.a.y + uy * lo); A.b = P(A.a.x + ux * (hi - lo), A.a.y + uy * (hi - lo));
            dead.add(B); rep.overlaps++; changed = true;
            break;
          }
          if (changed) break;
        }
        if (dead.size) segs = segs.filter(s => !dead.has(s));
      }
    }

    // 3. snap nearby endpoints (union-find over a hash grid)
    const pts = [];
    segs.forEach(s => { pts.push(s.a, s.b); });
    const par = pts.map((_, i) => i);
    const find = i => { while (par[i] !== i) { par[i] = par[par[i]]; i = par[i]; } return i; };
    const grid = new Map(), cell = snap, key = (i, j) => i + ',' + j;
    pts.forEach((p, i) => {
      const gi = Math.floor(p.x / cell), gj = Math.floor(p.y / cell);
      for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) {
        const l = grid.get(key(gi + a, gj + b));
        if (l) for (const j of l) if (dist(p, pts[j]) <= snap) { const ri = find(i), rj = find(j); if (ri !== rj) par[ri] = rj; }
      }
      const k = key(gi, gj);
      (grid.get(k) || grid.set(k, []).get(k)).push(i);
    });
    const groups = new Map();
    pts.forEach((p, i) => { const r = find(i); (groups.get(r) || groups.set(r, []).get(r)).push(i); });
    const nodeOf = new Array(pts.length), nodes = [];
    for (const [, idx] of groups) {
      let sx = 0, sy = 0;
      idx.forEach(i => { sx += pts[i].x; sy += pts[i].y; });
      const c = P(sx / idx.length, sy / idx.length);
      idx.forEach(i => { if (dist(pts[i], c) > 1e-9) rep.snapped++; nodeOf[i] = nodes.length; });
      nodes.push(c);
    }
    segs.forEach((s, k) => { s.na = nodeOf[2 * k]; s.nb = nodeOf[2 * k + 1]; });
    segs = segs.filter(s => { if (s.na === s.nb) { rep.zero++; return false; } return true; });

    // 4. duplicates
    if (o.dup) {
      const seen = new Set();
      segs = segs.filter(s => {
        const fwd = s.na < s.nb, k = (fwd ? s.na + '-' + s.nb : s.nb + '-' + s.na) + ':' + (fwd ? s.bulge : -s.bulge).toFixed(4);
        if (seen.has(k)) { rep.dupSegs++; return false; }
        seen.add(k); return true;
      });
      const kept = [];
      for (const c of circles) {
        if (kept.some(k => dist(k.c, c.c) <= snap && Math.abs(k.r - c.r) <= snap)) { rep.dupCircles++; continue; }
        kept.push(c);
      }
      circles.length = 0; circles.push(...kept);
    }

    // 5. chain segments into paths
    let chains = [];
    if (o.join) {
      const adj = nodes.map(() => []);
      segs.forEach((s, i) => { adj[s.na].push(i); adj[s.nb].push(i); });
      const used = new Array(segs.length).fill(false);
      const freeDeg = n => adj[n].reduce((k, i) => k + (used[i] ? 0 : 1), 0);
      const walk = (start, first) => {
        const out = [{ x: nodes[start].x, y: nodes[start].y, b: 0 }];
        let cur = start, closed = false, si = first;
        for (;;) {
          if (si == null) si = adj[cur].find(i => !used[i]);
          if (si == null) break;
          used[si] = true;
          const s = segs[si], fwd = s.na === cur, nxt = fwd ? s.nb : s.na;
          out[out.length - 1].b = fwd ? s.bulge : -s.bulge;
          cur = nxt; si = null;
          if (cur === start) { closed = true; break; }
          out.push({ x: nodes[cur].x, y: nodes[cur].y, b: 0 });
        }
        return { pts: out, closed };
      };
      for (let n = 0; n < nodes.length; n++) while (freeDeg(n) === 1) chains.push(walk(n));
      for (let i = 0; i < segs.length; i++) if (!used[i]) chains.push(walk(segs[i].na, i));
      rep.joined = Math.max(0, segs.length - chains.length);
    } else {
      chains = segs.map(s => ({ pts: [{ x: nodes[s.na].x, y: nodes[s.na].y, b: s.bulge }, { x: nodes[s.nb].x, y: nodes[s.nb].y, b: 0 }], closed: false }));
    }

    // 6. close / bridge small gaps between open path ends
    const reverse = ch => {
      const v = ch.pts, n = v.length, out = [];
      for (let j = 0; j < n; j++) out.push({ x: v[n - 1 - j].x, y: v[n - 1 - j].y, b: j < n - 1 ? -v[n - 2 - j].b : 0 });
      ch.pts = out;
    };
    const plen = ch => { let L = 0; for (let i = 0; i < ch.pts.length - 1; i++) L += dist(ch.pts[i], ch.pts[i + 1]); return L; };
    if (o.close && o.gap > 0) {
      for (let guard = 0; guard < 10000; guard++) {
        const open = chains.filter(c => !c.closed);
        let best = null;
        for (let i = 0; i < open.length; i++) {
          const A = open[i], As = A.pts[0], Ae = A.pts[A.pts.length - 1];
          const self = dist(As, Ae);
          if (self <= o.gap && plen(A) > 3 * Math.max(self, snap) && A.pts.length >= 3 && (!best || self < best.d)) best = { d: self, A, B: A };
          for (let j = i + 1; j < open.length; j++) {
            const B = open[j], Bs = B.pts[0], Be = B.pts[B.pts.length - 1];
            for (const [d, ra, rb] of [[dist(Ae, Bs), 0, 0], [dist(Ae, Be), 0, 1], [dist(As, Bs), 1, 0], [dist(As, Be), 1, 1]])
              if (d <= o.gap && (!best || d < best.d)) best = { d, A, B, ra, rb };
          }
        }
        if (!best) break;
        if (best.A === best.B) {
          const v = best.A.pts, s = v[0], e = v[v.length - 1], m = P((s.x + e.x) / 2, (s.y + e.y) / 2);
          v[0].x = m.x; v[0].y = m.y; v.pop(); best.A.closed = true; rep.closed++;
        } else {
          const { A, B } = best;
          if (best.ra) reverse(A);
          if (best.rb) reverse(B);
          const e = A.pts[A.pts.length - 1], s = B.pts[0], m = P((s.x + e.x) / 2, (s.y + e.y) / 2);
          e.x = m.x; e.y = m.y; e.b = s.b;
          A.pts.push(...B.pts.slice(1));
          chains.splice(chains.indexOf(B), 1);
          rep.bridged++;
          const v = A.pts;
          if (v.length >= 3 && dist(v[0], v[v.length - 1]) < 1e-9) { v.pop(); A.closed = true; }
        }
      }
    }

    // 7. merge straight runs (collinear vertices)
    if (o.simplify) {
      for (const ch of chains) {
        let changed = true;
        while (changed) {
          changed = false;
          const v = ch.pts, n = v.length;
          if (n < (ch.closed ? 4 : 3)) break;
          for (let i = 0; i < n; i++) {
            if (!ch.closed && (i === 0 || i === n - 1)) continue;
            const p = v[(i - 1 + n) % n], c = v[i], q = v[(i + 1) % n];
            if (Math.abs(p.b) > 1e-9 || Math.abs(c.b) > 1e-9) continue;
            const L = dist(p, q);
            if (L < 1e-9) continue;
            const off = Math.abs((c.x - p.x) * (q.y - p.y) - (c.y - p.y) * (q.x - p.x)) / L;
            const tt = ((c.x - p.x) * (q.x - p.x) + (c.y - p.y) * (q.y - p.y)) / (L * L);
            if (off < Math.min(1e-4, snap) && tt > 0 && tt < 1) { v.splice(i, 1); rep.simplified++; changed = true; break; }
          }
        }
      }
    }

    // 8. specks
    let outCircles = circles;
    if (o.tiny && o.min > 0) {
      chains = chains.filter(ch => {
        const t = tess(mkPoly(ch.pts, ch.closed)).bb;
        const size = Math.max(t.maxx - t.minx, t.maxy - t.miny);
        if ((ch.closed && size < o.min) || (!ch.closed && plen(ch) < o.min)) { rep.tiny++; return false; }
        return true;
      });
      outCircles = circles.filter(c => { if (2 * c.r < o.min) { rep.tiny++; return false; } return true; });
    }

    const out = outCircles.map(c => mkCircle(c.c, c.r));
    for (const ch of chains) {
      if (ch.closed) rep.contours++; else rep.open++;
      if (!ch.closed) ch.pts[ch.pts.length - 1].b = 0;
      out.push(mkPoly(ch.pts, ch.closed));
    }
    rep.contours += outCircles.length;
    return { ents: out, report: rep };
  }

  // ---------------------------------------------------------------- DXF EXPORT (AutoCAD R12, mm)
  const fnum = v => { const s = (Math.abs(v) < 5e-10 ? 0 : v).toFixed(6); return s.indexOf('.') >= 0 ? s.replace(/0+$/, '').replace(/\.$/, '.0') : s; };
  function toDXF(ents, opts) {
    opts = opts || {};
    const L = [], w = (c, v) => { L.push(String(c).padStart(3, ' '), String(v)); };
    const bb = bbox(ents) || { minx: 0, miny: 0, maxx: 0, maxy: 0 };
    const layer = opts.layer || '0';
    w(0, 'SECTION'); w(2, 'HEADER');
    w(9, '$ACADVER'); w(1, 'AC1009');
    w(9, '$INSBASE'); w(10, '0.0'); w(20, '0.0'); w(30, '0.0');
    w(9, '$EXTMIN'); w(10, fnum(bb.minx)); w(20, fnum(bb.miny)); w(30, '0.0');
    w(9, '$EXTMAX'); w(10, fnum(bb.maxx)); w(20, fnum(bb.maxy)); w(30, '0.0');
    w(9, '$MEASUREMENT'); w(70, 1);
    w(9, '$INSUNITS'); w(70, 4);
    w(0, 'ENDSEC');
    w(0, 'SECTION'); w(2, 'TABLES');
    w(0, 'TABLE'); w(2, 'LTYPE'); w(70, 1);
    w(0, 'LTYPE'); w(2, 'CONTINUOUS'); w(70, 0); w(3, 'Solid line'); w(72, 65); w(73, 0); w(40, '0.0');
    w(0, 'ENDTAB');
    w(0, 'TABLE'); w(2, 'LAYER'); w(70, 1);
    w(0, 'LAYER'); w(2, layer); w(70, 0); w(62, 7); w(6, 'CONTINUOUS');
    w(0, 'ENDTAB');
    w(0, 'ENDSEC');
    w(0, 'SECTION'); w(2, 'ENTITIES');
    const line = (a, b) => { w(0, 'LINE'); w(8, layer); w(10, fnum(a.x)); w(20, fnum(a.y)); w(30, '0.0'); w(11, fnum(b.x)); w(21, fnum(b.y)); w(31, '0.0'); };
    const arc = (cx, cy, r, a1, a2) => {
      const n = d => ((d % 360) + 360) % 360;
      w(0, 'ARC'); w(8, layer); w(10, fnum(cx)); w(20, fnum(cy)); w(30, '0.0'); w(40, fnum(r)); w(50, fnum(n(a1))); w(51, fnum(n(a2)));
    };
    for (const e of ents) {
      if (e.t === 'line') line(e.a, e.b);
      else if (e.t === 'circle') { w(0, 'CIRCLE'); w(8, layer); w(10, fnum(e.c.x)); w(20, fnum(e.c.y)); w(30, '0.0'); w(40, fnum(e.r)); }
      else if (e.t === 'arc') {
        if (Math.abs(arcSweepDeg(e) - 360) < 1e-9) { w(0, 'CIRCLE'); w(8, layer); w(10, fnum(e.c.x)); w(20, fnum(e.c.y)); w(30, '0.0'); w(40, fnum(e.r)); }
        else arc(e.c.x, e.c.y, e.r, e.a1, e.a2);
      } else if (e.t === 'poly') {
        const v = e.pts, n = v.length;
        if (n < 2) continue;
        if (opts.explode) {
          const ns = e.closed ? n : n - 1;
          for (let i = 0; i < ns; i++) {
            const p = v[i], q = v[(i + 1) % n], A = bulgeArc(p, q, p.b);
            if (!A) { if (dist(p, q) > 1e-9) line(p, q); continue; }
            const s = A.a1 * R2D, e2 = (A.a1 + A.sweep) * R2D;
            if (A.sweep > 0) arc(A.cx, A.cy, A.r, s, e2); else arc(A.cx, A.cy, A.r, e2, s);
          }
        } else {
          w(0, 'POLYLINE'); w(8, layer); w(66, 1); w(10, '0.0'); w(20, '0.0'); w(30, '0.0'); w(70, e.closed ? 1 : 0);
          v.forEach((p, i) => {
            w(0, 'VERTEX'); w(8, layer); w(10, fnum(p.x)); w(20, fnum(p.y)); w(30, '0.0');
            const b = (!e.closed && i === n - 1) ? 0 : p.b;
            if (Math.abs(b) > 1e-12) w(42, fnum(b));
          });
          w(0, 'SEQEND'); w(8, layer);
        }
      }
    }
    w(0, 'ENDSEC'); w(0, 'EOF');
    return L.join('\r\n') + '\r\n';
  }

  // ---------------------------------------------------------------- SVG EXPORT (mm)
  function toSVG(ents) {
    const bb = bbox(ents) || { minx: 0, miny: 0, maxx: 1, maxy: 1, w: 1, h: 1 };
    const pad = 1, W = bb.w + 2 * pad, H = bb.h + 2 * pad;
    const X = x => fnum(x - bb.minx + pad), Y = y => fnum(bb.maxy - y + pad);
    const parts = [];
    for (const e of ents) {
      if (e.t === 'circle') { parts.push(`<circle cx="${X(e.c.x)}" cy="${Y(e.c.y)}" r="${fnum(e.r)}"/>`); continue; }
      let d = '';
      if (e.t === 'line') d = `M${X(e.a.x)} ${Y(e.a.y)}L${X(e.b.x)} ${Y(e.b.y)}`;
      else if (e.t === 'arc') {
        const s = arcStart(e), en = arcEnd(e), sw = arcSweepDeg(e);
        if (sw >= 359.999) { parts.push(`<circle cx="${X(e.c.x)}" cy="${Y(e.c.y)}" r="${fnum(e.r)}"/>`); continue; }
        d = `M${X(s.x)} ${Y(s.y)}A${fnum(e.r)} ${fnum(e.r)} 0 ${sw > 180 ? 1 : 0} 0 ${X(en.x)} ${Y(en.y)}`;
      } else if (e.t === 'poly') {
        const v = e.pts, n = v.length, ns = e.closed ? n : n - 1;
        d = `M${X(v[0].x)} ${Y(v[0].y)}`;
        for (let i = 0; i < ns; i++) {
          const p = v[i], q = v[(i + 1) % n], A = bulgeArc(p, q, p.b);
          if (!A) d += `L${X(q.x)} ${Y(q.y)}`;
          else d += `A${fnum(A.r)} ${fnum(A.r)} 0 ${Math.abs(A.sweep) > Math.PI ? 1 : 0} ${A.sweep > 0 ? 0 : 1} ${X(q.x)} ${Y(q.y)}`;
        }
        if (e.closed) d += 'Z';
      }
      parts.push(`<path d="${d}"/>`);
    }
    return `<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg" width="${fnum(W)}mm" height="${fnum(H)}mm" viewBox="0 0 ${fnum(W)} ${fnum(H)}">\n<g fill="none" stroke="#ff0000" stroke-width="0.1">\n${parts.join('\n')}\n</g>\n</svg>\n`;
  }

  // ---------------------------------------------------------------- DXF IMPORT
  function parseDXF(text) {
    const raw = text.split(/\r\n|\r|\n/), pairs = [];
    for (let i = 0; i + 1 < raw.length; i += 2) {
      const c = parseInt(raw[i].trim(), 10);
      if (isNaN(c)) { i--; continue; }
      pairs.push([c, raw[i + 1].trim()]);
    }
    let units = 0, section = null;
    const recs = [], blocks = {};
    let curBlock = null;
    for (let i = 0; i < pairs.length; i++) {
      const [c, v] = pairs[i];
      if (c === 0 && v === 'SECTION') { section = pairs[i + 1] && pairs[i + 1][1]; continue; }
      if (c === 0 && v === 'ENDSEC') { section = null; continue; }
      if (section === 'HEADER' && c === 9 && v === '$INSUNITS') { units = parseInt(pairs[i + 1][1], 10) || 0; continue; }
      if (section !== 'ENTITIES' && section !== 'BLOCKS') continue;
      if (c === 0) {
        const r = { type: v, codes: [] };
        if (section === 'BLOCKS') {
          if (v === 'BLOCK') { curBlock = { rec: r, ents: [] }; continue; }
          if (v === 'ENDBLK') { if (curBlock) { const nm = curBlock.rec.codes.find(p => p[0] === 2); if (nm) blocks[nm[1]] = curBlock; } curBlock = null; continue; }
          if (curBlock) curBlock.ents.push(r);
        } else recs.push(r);
        r.codes = [];
        // gather codes up to next 0
        let j = i + 1;
        while (j < pairs.length && pairs[j][0] !== 0) { r.codes.push(pairs[j]); j++; }
        i = j - 1;
        if (curBlock && v === 'BLOCK') curBlock.rec = r;
      } else if (curBlock && curBlock.rec) curBlock.rec.codes.push(pairs[i]);
    }
    // BLOCK records: gather their own codes (name, base point)
    for (let i = 0; i < pairs.length; i++) {
      if (pairs[i][0] === 0 && pairs[i][1] === 'BLOCK') {
        let name = null, bx = 0, by = 0, j = i + 1;
        while (j < pairs.length && pairs[j][0] !== 0) { const [c, v] = pairs[j]; if (c === 2) name = v; if (c === 10) bx = +v; if (c === 20) by = +v; j++; }
        if (name && blocks[name]) { blocks[name].base = P(bx, by); }
      }
    }
    const warnings = new Set();
    const convert = (list, depth) => {
      const out = [];
      for (let k = 0; k < list.length; k++) {
        const r = list[k], g = c => { const p = r.codes.find(q => q[0] === c); return p ? +p[1] : undefined; };
        const gs = c => { const p = r.codes.find(q => q[0] === c); return p ? p[1] : undefined; };
        const ex = g(230) < 0;
        let made = [];
        switch (r.type) {
          case 'LINE': made = [mkLine(P(g(10) || 0, g(20) || 0), P(g(11) || 0, g(21) || 0))]; break;
          case 'CIRCLE': made = [mkCircle(P(g(10) || 0, g(20) || 0), g(40) || 0)]; break;
          case 'ARC': made = [mkArc(P(g(10) || 0, g(20) || 0), g(40) || 0, g(50) || 0, g(51) || 0)]; break;
          case 'LWPOLYLINE': {
            const pts = [];
            for (const [c, v] of r.codes) {
              if (c === 10) pts.push({ x: +v, y: 0, b: 0 });
              else if (c === 20 && pts.length) pts[pts.length - 1].y = +v;
              else if (c === 42 && pts.length) pts[pts.length - 1].b = +v;
            }
            if (pts.length > 1) made = [mkPoly(pts, (g(70) || 0) & 1)];
            break;
          }
          case 'POLYLINE': {
            const flags = g(70) || 0, pts = [];
            let j = k + 1;
            while (j < list.length && list[j].type === 'VERTEX') {
              const vr = list[j], vg = c => { const p = vr.codes.find(q => q[0] === c); return p ? +p[1] : undefined; };
              if (!((vg(70) || 0) & 16)) pts.push({ x: vg(10) || 0, y: vg(20) || 0, b: vg(42) || 0 });
              j++;
            }
            if (j < list.length && list[j].type === 'SEQEND') j++;
            k = j - 1;
            if (flags & (16 | 64)) { warnings.add('3D mesh polylines were skipped'); break; }
            if (pts.length > 1) made = [mkPoly(pts, flags & 1)];
            break;
          }
          case 'ELLIPSE': {
            const c = P(g(10) || 0, g(20) || 0), m = P(g(11) || 0, g(21) || 0), ratio = g(40) || 1;
            let t0 = g(41) || 0, t1 = g(42); if (t1 === undefined) t1 = TAU;
            if (t1 <= t0) t1 += TAU;
            const full = Math.abs(t1 - t0 - TAU) < 1e-6, n = Math.max(24, Math.ceil((t1 - t0) / TAU * 144)), pts = [];
            const nx = -m.y * ratio, ny = m.x * ratio;
            for (let i = 0; i <= n; i++) {
              if (full && i === n) break;
              const t = t0 + (t1 - t0) * i / n;
              pts.push(P(c.x + m.x * Math.cos(t) + nx * Math.sin(t), c.y + m.y * Math.cos(t) + ny * Math.sin(t)));
            }
            made = [mkPoly(pts, full)];
            if (ex) { made = mirror(made, 'x', 0, 0); }
            out.push(...made); continue;
          }
          case 'SPLINE': {
            const deg = g(71) || 3, knots = [], ctrl = [], fit = [], wts = [];
            for (const [c, v] of r.codes) {
              if (c === 40) knots.push(+v); else if (c === 41) wts.push(+v);
              else if (c === 10) ctrl.push({ x: +v, y: 0 }); else if (c === 20 && ctrl.length) ctrl[ctrl.length - 1].y = +v;
              else if (c === 11) fit.push({ x: +v, y: 0 }); else if (c === 21 && fit.length) fit[fit.length - 1].y = +v;
            }
            let pts = [];
            if (ctrl.length > deg && knots.length === ctrl.length + deg + 1) pts = bspline(deg, knots, ctrl, wts.length === ctrl.length ? wts : null, Math.max(32, ctrl.length * 12));
            else if (fit.length > 2) pts = catmull(fit, 12);
            else if (fit.length > 1) pts = fit;
            else if (ctrl.length > 1) pts = ctrl;
            if (pts.length > 1) {
              const closed = ((g(70) || 0) & 1) || dist(pts[0], pts[pts.length - 1]) < 1e-6;
              if (closed && dist(pts[0], pts[pts.length - 1]) < 1e-6) pts = pts.slice(0, -1);
              made = [mkPoly(pts, closed)];
            }
            out.push(...made); continue;
          }
          case 'INSERT': {
            const blk = blocks[gs(2)];
            if (!blk || depth > 6) { warnings.add('Some block references could not be expanded'); break; }
            const sx = g(41) === undefined ? 1 : g(41), sy = g(42) === undefined ? 1 : g(42), rot = g(50) || 0;
            if (Math.abs(Math.abs(sx) - Math.abs(sy)) > 1e-9) warnings.add('Non-uniform block scaling approximated');
            const base = blk.base || P(0, 0), ins = P(g(10) || 0, g(20) || 0);
            const ca = Math.cos(rot * D2R), sa = Math.sin(rot * D2R);
            const f = p => { const x = (p.x - base.x) * sx, y = (p.y - base.y) * sy; return P(ins.x + x * ca - y * sa, ins.y + x * sa + y * ca); };
            made = convert(blk.ents, depth + 1).map(e => xformEnt(e, f, Math.sign(sx * sy) || 1, Math.abs(sx)));
            out.push(...made); continue;
          }
          case 'VERTEX': case 'SEQEND': case 'ATTRIB': case 'ATTDEF': break;
          case 'TEXT': case 'MTEXT': warnings.add('Text was skipped (convert text to outlines before exporting)'); break;
          case 'HATCH': case 'SOLID': case 'POINT': case 'DIMENSION': case 'VIEWPORT': break;
          default: warnings.add(r.type + ' entities were skipped');
        }
        if (ex && made.length) made = mirror(made, 'x', 0, 0);
        out.push(...made);
      }
      return out;
    };
    let ents = convert(recs, 0);
    const f = { 1: 25.4, 2: 304.8, 4: 1, 5: 10, 6: 1000, 8: 0.0000254, 9: 0.0254, 10: 914.4 }[units] || 1;
    if (f !== 1) ents = scale(ents, f, 0, 0);
    return { ents, units, warnings: [...warnings] };
  }
  function catmull(F, k) { // smooth curve through fit points
    const out = [], n = F.length, g = i => F[Math.max(0, Math.min(n - 1, i))];
    for (let i = 0; i < n - 1; i++) {
      const p0 = g(i - 1), p1 = g(i), p2 = g(i + 1), p3 = g(i + 2);
      for (let j = 0; j < k; j++) {
        const t = j / k, t2 = t * t, t3 = t2 * t;
        const f = (a, b, c, d) => 0.5 * (2 * b + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t2 + (-a + 3 * b - 3 * c + d) * t3);
        out.push(P(f(p0.x, p1.x, p2.x, p3.x), f(p0.y, p1.y, p2.y, p3.y)));
      }
    }
    out.push(P(F[n - 1].x, F[n - 1].y));
    return out;
  }
  function bspline(deg, U, C, W, n) {
    const out = [], lo = U[deg], hi = U[C.length];
    for (let s = 0; s <= n; s++) {
      const t = lo + (hi - lo) * s / n;
      let k = deg;
      while (k < C.length - 1 && t >= U[k + 1]) k++;
      const d = [];
      for (let j = 0; j <= deg; j++) { const c = C[j + k - deg], w = W ? W[j + k - deg] : 1; d.push([c.x * w, c.y * w, w]); }
      for (let r = 1; r <= deg; r++) for (let j = deg; j >= r; j--) {
        const den = U[j + 1 + k - r] - U[j + k - deg], al = den ? (t - U[j + k - deg]) / den : 0;
        for (let q = 0; q < 3; q++) d[j][q] = (1 - al) * d[j - 1][q] + al * d[j][q];
      }
      out.push(P(d[deg][0] / d[deg][2], d[deg][1] / d[deg][2]));
    }
    return out;
  }

  // ================================================================ PLAIN-ENGLISH PARSER
  const UNIT = { mm: 1, cm: 10, in: 25.4, '"': 25.4, ft: 304.8, feet: 304.8, foot: 304.8 };
  const WORDS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, sixteen: 16, twenty: 20, dozen: 12, single: 1, pair: 2, both: 2, half: 0.5 };
  const CLEAR = { M2: 2.4, M2_5: 2.9, M3: 3.4, M4: 4.5, M5: 5.5, M6: 6.6, M8: 9, M10: 11, M12: 13.5, M14: 15.5, M16: 17.5, M20: 22 };
  const N = '(-?\\d*\\.?\\d+)(mm)?';
  const nstr = v => String(+(+v).toFixed(4));
  const NUMRE = new RegExp(N, 'g');

  function normalize(s) {
    s = ' ' + s.toLowerCase() + ' ';
    s = s.replace(/[×✕]/g, ' x ').replace(/[“”″]/g, '"').replace(/[’‘]/g, "'").replace(/[ø⌀∅]/g, ' dia ').replace(/°/g, ' deg ');
    s = s.replace(/millimet(?:er|re)s?/g, 'mm').replace(/centimet(?:er|re)s?/g, 'cm').replace(/\binch(?:es)?\b/g, 'in').replace(/\bdegrees?\b/g, 'deg');
    s = s.replace(/\b(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|sixteen|twenty|dozen|single|pair of|both)\b/g, m => WORDS[m.replace(' of', '')]);
    s = s.replace(/(\d+)[ -](\d+)\/(\d+)/g, (m, a, b, c) => String(+a + b / c));
    s = s.replace(/(\d+)\/(\d+)/g, (m, a, b) => String(+(a / b).toFixed(6)));
    s = s.replace(/(\d)\s*x\s*(\d)/g, '$1 x $2');
    s = s.replace(/(\d)(x)(?=\s)/g, '$1 x'); // "4x 6mm"
    const unitAfter = '(mm|cm|in(?=\\s*(?:$|[^a-z]|x\\b|by\\b|wide|tall|high|long|dia|diameter|hole|circle|square|from|apart|radius|od\\b|id\\b|thick|deep|plate|rect|across|bolt|spacing|spaced|round|slot|bore|spacing|inset|margin|bcd|pcd|leg|arm|corner))|"|ft\\b|feet\\b|foot\\b)';
    const notCount = '(?!\\s*(?:dia\\w*\\s*)?(?:[a-z]+\\s+){0,2}?(?:holes?|bores?|cutouts?))';
    for (let k = 0; k < 2; k++) s = s.replace(new RegExp('(?<![\\d.])(\\d*\\.?\\d+)\\s*x\\s*(\\d*\\.?\\d+)\\s*' + unitAfter + notCount, 'g'), '$1$3 x $2$3');
    s = s.replace(new RegExp('(\\d*\\.?\\d+)\\s*(?:by)\\s*(\\d*\\.?\\d+)\\s*' + unitAfter, 'g'), '$1$3 x $2$3');
    s = s.replace(/(\d*\.?\d+)\s*by\s*(\d*\.?\d+)/g, '$1 x $2');
    s = s.replace(new RegExp('(\\d*\\.?\\d+)\\s*' + unitAfter, 'g'), (m, n, u) => nstr(n * UNIT[u]) + 'mm');
    return s.replace(/\s+/g, ' ');
  }

  const KEYWORD = /\b(plate|rect\w*|square|circle|circular|disc|disk|round|ring|washer|flange|spacer|gear|sprocket|star|heart|bracket|cross|plus|triangle|hex\w*|pent\w*|oct\w*|polygon|sided|gon|holes?|bores?|slots?|cutouts?|windows?|corners?|text|sign|tag|box|panel|sheet|blank|bar|strip|m\d+)\b/;
  function splitClauses(s) {
    s = s.replace(/\b(wide|long|tall|high)\s+and\s+/g, '$1 ');
    s = s.replace(/\b(at|to|move|shift|\()\s*(-?\d*\.?\d+(?:mm)?)\s*,\s*(-?\d*\.?\d+)/g, '$1 $2 § $3');
    const parts = s.split(/;|\n|\.(?=\s|$)|\bthen\b|\bplus\b|\bwith\b|\balso\b|,|\band\b(?=\s*(?:a\b|an\b|-?\d|add|cut|put|make|round|chamfer|holes?|slots?|m\d))/)
      .map(x => x.replace(/ § /g, ', ').trim()).filter(Boolean);
    const out = [];
    for (const p of parts) {
      if (out.length && !KEYWORD.test(p)) out[out.length - 1] += ' ' + p; else out.push(p);
    }
    return out;
  }

  function parseDesc(text, ctx) {
    ctx = ctx || {};
    const defF = ctx.unit === 'in' ? 25.4 : 1;
    const log = [];
    const len = (v, mm) => parseFloat(v) * (mm ? 1 : defF);
    const s = normalize(text);
    const clauses = splitClauses(s);
    const created = [];
    let base = null; // {kind, bb, ents, center, round}
    let pendingCorner = null;
    const existingBB = ctx.existing && ctx.existing.length ? bbox(ctx.existing) : null;
    const refBB = () => base ? base.bb : (ctx.selectionBB || existingBB || null);
    const fmt = v => ctx.fmt ? ctx.fmt(v) : nstr(v) + ' mm';

    for (let clause of clauses) {
      let w = ' ' + clause + ' ';
      let cornerR = null;
      const take = re => { const m = w.match(re); if (m) w = w.replace(m[0], ' '); return m; };
      const firstLen = () => { const m = w.match(new RegExp('(?:^|[^\\w.])' + N + '(?![\\d.]*\\s*(?:x\\b|holes?|slots?|sides|teeth|tooth|points?|arms?|deg|times|rows?|cols?|columns?))')); return m ? len(m[1], m[2]) : null; };

      if (/\b(text|letters?|words?|engrave|font)\b/.test(w)) { log.push(['warn', 'Text isn’t supported yet — convert lettering to outlines in another app, then open the DXF here.']); continue; }

      // ---- corner modifier
      if (/corner/.test(w) && !/\b(holes?|slots?|bores?|cutouts?)\b/.test(w) && !/(plate|rect|square|box|panel|sheet|sign|tag|bracket)/.test(w)) {
        const mode = /chamfer|bevel/.test(w) ? 'chamfer' : 'round';
        const r = firstLen();
        pendingCorner = { mode, r: r != null ? r : (mode === 'round' ? 5 : 3) };
        if (base && base.poly) applyCorner();
        else if (!base) log.push(['warn', 'Corner rounding needs a plate first — select a shape and use “round corners ' + pendingCorner.r + '”.']);
        continue;
      }

      // ---- features (holes, slots, cutouts) relative to base
      const isHole = /\b(holes?|bores?|drill(?:ed|ing)?|m\d+(?:\.\d)?\b)/.test(w) && !/\b(plate|rectangle|ring|washer|flange|disc|disk)\b.*\d/.test(w.replace(/\b(holes?|bores?).*/, ''));
      const isSlot = /\bslots?\b/.test(w);
      const cutShape = /\b(cutouts?|cut-?outs?|windows?|openings?|cut out)\b/.test(w) || (base && /\b(hex(?:agon)?|square|star|triangle|octagon|pentagon|heart)\b.*\b(hole|cutout)/.test(w));
      if (isHole || isSlot || cutShape) { feature(); continue; }

      // ---- base shapes
      if (!baseShape()) log.push(['err', 'Didn’t understand: “' + clause.trim() + '”']);

      // ---------------------------------------------------------- helpers (closures over w)
      function applyCorner() {
        const { mode, r } = pendingCorner;
        const res = cornerOp(base.poly, r, mode);
        const i = created.indexOf(base.poly);
        created[i] = res.e; base.poly = res.e;
        if (res.n) log.push(['ok', (mode === 'round' ? 'Rounded ' : 'Chamfered ') + res.n + ' corners, ' + (mode === 'round' ? 'R' : '') + fmt(r)]);
        pendingCorner = null;
      }

      function placeBase(list, label, kind) {
        let ents = placeAtOrigin(list);
        if (existingBB && !ctx.replace) ents = translate(ents, existingBB.maxx + 10, existingBB.miny);
        created.push(...ents);
        const poly = ents.find(e => e.t === 'poly') || null;
        base = { kind, ents, bb: bbox(ents), poly: kind === 'circle' || kind === 'ring' ? null : poly };
        log.push(['ok', label]);
        if (pendingCorner && base.poly) applyCorner();
        if (/\b(rounded|radiused)\b/.test(w) && base.poly && !pendingCorner) { pendingCorner = { mode: 'round', r: cornerR != null ? cornerR : 5 }; applyCorner(); }
        else if (/\bchamfered\b/.test(w) && base.poly) { pendingCorner = { mode: 'chamfer', r: cornerR != null ? cornerR : 3 }; applyCorner(); }
      }

      function baseShape() {
        // optional inline corner radius e.g. "r5" / "5mm radius corners"
        const cr = take(new RegExp('\\br\\s?' + N + '\\b|' + N + '\\s*(?:corner\\s*)?radius\\s*corners?'));
        if (cr) cornerR = cr[1] != null ? len(cr[1], cr[2]) : len(cr[3], cr[4]);
        const dims = () => {
          const m = take(new RegExp(N + '\\s*x\\s*' + N + '(?:\\s*x\\s*' + N + ')?'));
          if (m) return [len(m[1], m[2]), len(m[3], m[4]), m[5] != null ? len(m[5], m[6]) : null];
          const wd = take(new RegExp(N + '\\s*(?:wide|width|w\\b)|width\\s*(?:of\\s*)?' + N));
          const ht = take(new RegExp(N + '\\s*(?:tall|high|height|long|length|h\\b)|(?:height|length)\\s*(?:of\\s*)?' + N));
          const W = wd ? len(wd[1] || wd[3], wd[1] ? wd[2] : wd[4]) : null, H = ht ? len(ht[1] || ht[3], ht[1] ? ht[2] : ht[4]) : null;
          return [W, H, null];
        };
        const diameter = () => {
          let m = take(new RegExp(N + '\\s*(?:dia(?:meter)?|d\\b)|(?:dia(?:meter)?)\\s*(?:of\\s*)?' + N));
          if (m) return m[1] != null ? len(m[1], m[2]) : len(m[3], m[4]);
          m = take(new RegExp(N + '\\s*radius|radius\\s*(?:of\\s*)?' + N));
          if (m) return 2 * (m[1] != null ? len(m[1], m[2]) : len(m[3], m[4]));
          return null;
        };
        const count = re => { const m = w.match(re); return m ? parseInt(m[1], 10) : null; };

        if (/\b(ring|washer|donut|doughnut|annulus|flange|spacer|bushing)\b/.test(w)) {
          let od = take(new RegExp(N + '\\s*(?:od|outer|outside)\\b|\\b(?:od|outer diameter|outside diameter)\\s*(?:of\\s*)?' + N));
          let id = take(new RegExp(N + '\\s*(?:id|inner|inside|bore)\\b|\\b(?:id|inner diameter|inside diameter|bore)\\s*(?:of\\s*)?' + N));
          let OD = od ? (od[1] != null ? len(od[1], od[2]) : len(od[3], od[4])) : null;
          let ID = id ? (id[1] != null ? len(id[1], id[2]) : len(id[3], id[4])) : null;
          if (OD == null) OD = diameter() || firstLen();
          if (OD == null) { OD = 50; }
          const isFlange = /flange/.test(w);
          if (ID == null && !isFlange) ID = OD / 2;
          const ents = [mkCircle(P(OD / 2, OD / 2), OD / 2)];
          if (ID) ents.push(mkCircle(P(OD / 2, OD / 2), ID / 2));
          placeBase(ents, (isFlange ? 'Flange' : 'Ring') + ' Ø' + fmt(OD) + (ID ? ', bore Ø' + fmt(ID) : ''), 'ring');
          return true;
        }
        if (/\bgear|sprocket|cog\b/.test(w)) {
          const T = count(/(\d+)\s*(?:teeth|tooth|t\b)/) || 20;
          w = w.replace(/(\d+)\s*(?:teeth|tooth|t\b)/, ' ');
          const D = diameter() || firstLen() || 60;
          placeBase([gearPoly(0, 0, D, T)], 'Gear, ' + T + ' teeth, Ø' + fmt(D), 'circle');
          return true;
        }
        if (/\bstar\b/.test(w)) {
          const n = count(/(\d+)\s*[- ]?(?:points?|pointed|arms?)/) || 5;
          w = w.replace(/(\d+)\s*[- ]?(?:points?|pointed|arms?)/, ' ');
          const D = diameter() || firstLen() || 80;
          placeBase([starPoly(0, 0, D / 2, n, n <= 5 ? 0.42 : 0.55)], n + '-point star, Ø' + fmt(D), 'circle');
          return true;
        }
        if (/\bheart\b/.test(w)) {
          const [W] = dims(); const D = W || diameter() || firstLen() || 60;
          placeBase([heartPoly(0, 0, D)], 'Heart, ' + fmt(D) + ' wide', 'shape');
          return true;
        }
        if (/\b(l[- ]?(?:bracket|shape|shaped|angle)|angle bracket|corner bracket|bracket)\b/.test(w)) {
          const t = take(new RegExp(N + '\\s*(?:wide|thick|leg|legs|width|arms?)\\b|(?:legs?|arms?|width|thick(?:ness)?)\\s*(?:of\\s*)?' + N));
          let [A, B, C] = dims();
          A = A || firstLen() || 80; B = B || A;
          const T = C || (t ? (t[1] != null ? len(t[1], t[2]) : len(t[3], t[4])) : Math.round(Math.min(A, B) * 0.3));
          placeBase([lBracket(A, B, T)], 'L bracket ' + fmt(A) + ' × ' + fmt(B) + ', legs ' + fmt(T), 'shape');
          return true;
        }
        if (/\b(cross|plus)\b/.test(w)) {
          const t = take(new RegExp(N + '\\s*(?:wide|thick|arms?|width)\\b|(?:arms?|width)\\s*(?:of\\s*)?' + N));
          const S = firstLen() || 60, T = t ? (t[1] != null ? len(t[1], t[2]) : len(t[3], t[4])) : S / 3;
          placeBase([crossPoly(S, T)], 'Cross ' + fmt(S) + ', arms ' + fmt(T), 'shape');
          return true;
        }
        const polyNames = { triangle: 3, pentagon: 5, hexagon: 6, hex: 6, heptagon: 7, octagon: 8, nonagon: 9, decagon: 10, dodecagon: 12 };
        let sides = null;
        const pn = w.match(/\b(triangle|pentagon|hexagon|hex|heptagon|octagon|nonagon|decagon|dodecagon)\b/);
        if (pn) sides = polyNames[pn[1]];
        const ns = w.match(/(\d+)\s*-?\s*(?:sided|sides|gon)\b/);
        if (ns && /polygon|sided|gon|sides/.test(w)) { sides = parseInt(ns[1], 10); w = w.replace(ns[0], ' '); }
        if (sides && sides >= 3) {
          if (sides === 3 && /\bright\b/.test(w)) {
            let [A, B] = dims(); A = A || firstLen() || 60; B = B || A;
            placeBase([mkPoly([P(0, 0), P(A, 0), P(0, B)], true)], 'Right triangle ' + fmt(A) + ' × ' + fmt(B), 'shape');
            return true;
          }
          const af = take(new RegExp(N + '\\s*(?:across flats|af\\b|a/f)|across flats\\s*(?:of\\s*)?' + N));
          const side = take(new RegExp(N + '\\s*(?:sides?|edges?)\\b|(?:sides?|edges?)\\s*(?:of\\s*)?' + N));
          let R, label;
          if (af) { const F = af[1] != null ? len(af[1], af[2]) : len(af[3], af[4]); R = F / (2 * Math.cos(Math.PI / sides)); label = fmt(F) + ' across flats'; }
          else if (side && (side[2] || side[4] || defF !== 1 || /\./.test(side[1] || side[3] || ''))) { const S = side[1] != null ? len(side[1], side[2]) : len(side[3], side[4]); R = S / (2 * Math.sin(Math.PI / sides)); label = fmt(S) + ' sides'; }
          else {
            let D = diameter(), explicit = D != null;
            if (D == null) { const ac = take(new RegExp(N + '\\s*across corners|across corners\\s*(?:of\\s*)?' + N)); if (ac) { D = ac[1] != null ? len(ac[1], ac[2]) : len(ac[3], ac[4]); explicit = true; } }
            if (D == null) D = firstLen();
            if (sides === 3 && D && !explicit) { R = D / Math.sqrt(3); label = fmt(D) + ' sides'; }
            else { R = (D || 60) / 2; label = fmt(2 * R) + ' across corners'; }
          }
          const nm = { 3: 'Triangle', 5: 'Pentagon', 6: 'Hexagon', 8: 'Octagon' }[sides] || sides + '-sided polygon';
          placeBase([regPoly(0, 0, R, sides)], nm + ', ' + label, 'shape');
          return true;
        }
        if (/\b(circle|circular|disc|disk|round|roundel|coaster|medallion)\b/.test(w) && !/\b(rounded)\b/.test(w)) {
          const D = diameter() || firstLen() || 50;
          placeBase([mkCircle(P(D / 2, D / 2), D / 2)], 'Disc Ø' + fmt(D), 'circle');
          return true;
        }
        if (/\b(rect(?:angle|angular)?|square|plate|box|panel|sheet|base|blank|sign|tag|bar|strip|flat|shim|gusset|part|piece)\b/.test(w) || new RegExp(N + '\\s*x\\s*' + N).test(w)) {
          let [W, H] = dims();
          const sq = /\bsquare\b/.test(w);
          if (W == null && H == null) { const f = firstLen(); W = f; H = sq ? f : null; }
          if (W == null) W = H != null ? H : 100;
          if (H == null) H = sq ? W : (/\b(plate|square)\b/.test(w) && !/\b(wide|width)\b/.test(clause) ? W : W / 2);
          placeBase([rectPoly(0, 0, W, H)], (sq ? 'Square ' : 'Plate ') + fmt(W) + ' × ' + fmt(H), 'rect');
          return true;
        }
        return false;
      }

      function feature() {
        const B = refBB();
        const center = B ? P(B.cx, B.cy) : P(0, 0);
        // --- placement keys first so their numbers don't get mistaken for sizes
        let at = take(new RegExp('\\bat\\s*\\(?\\s*' + N + '\\s*,\\s*' + N + '\\s*\\)?'));
        const bcd = take(new RegExp('(?:on\\s*(?:a\\s*)?)?' + N + '\\s*(?:dia(?:meter)?\\s*)?(?:bolt circle|bolt pattern|bcd|pcd|pitch circle|circle)|(?:bolt circle|bcd|pcd|pitch circle)\\s*(?:of\\s*|dia(?:meter)?\\s*)?' + N));
        const grid = take(/(\d+)\s*x\s*(\d+)\s*(?:grid|array|pattern|matrix)|(?:grid|array|pattern|matrix)\s*(?:of\s*)?(\d+)\s*x\s*(\d+)/);
        const inset = take(new RegExp(N + '\\s*(?:in\\s*)?from\\s*(?:the\\s*|each\\s*|all\\s*)?(?:edges?|corners?|sides?|borders?|ends?|outside)|(?:inset|margin)\\s*(?:of\\s*|by\\s*)?' + N + '|' + N + '\\s*(?:inset|margin)'));
        const spacing = take(new RegExp(N + '\\s*(?:apart|spacing|on cent(?:er|re)s?|o\\.?c\\.?\\b|pitch)|(?:spaced|spacing|pitch)\\s*(?:of\\s*|at\\s*)?' + N));
        const corners = /\bcorners?\b/.test(w);
        const atCenter = /\b(cent(?:er|re)d?|middle)\b/.test(w);
        const edge = (w.match(/\b(top|bottom|left|right)\b/) || [])[1];
        const vertical = /\bvertical(?:ly)?\b/.test(w) || (edge === 'left' || edge === 'right');
        const around = /\b(around|circular pattern|radial|evenly around)\b/.test(w);
        const ends = /\b(each end|both ends|ends)\b/.test(w);

        // --- count & size
        let cnt = null, size = null, sizeW = null;
        const metric = take(/\bm(\d+(?:\.\d)?)\b(?:\s*clearance)?/);
        if (metric) { const key = 'M' + metric[1].replace('.', '_'); size = CLEAR[key] || parseFloat(metric[1]) * 1.1; }
        let m = take(new RegExp('(?<![\\d.])(\\d+)(?![\\d.]|mm)(?:\\s*x\\s*|\\s+)' + N + '\\s*(?:dia(?:meter)?\\s*)?(?:[a-z]+\\s+){0,2}?(?=holes?|bores?|slots?|hex|square|star|cutouts?)'));
        if (m && !m[3] && !/\./.test(m[2]) && /slot/.test(w)) m = null;
        if (m) { cnt = parseInt(m[1], 10); size = size || len(m[2], m[3]); }
        if (cnt == null) { const c = take(/(?:^|\s)(\d+)(?![\d.]|mm)\s*(?:x\s*)?(?:[a-z]+\s+){0,2}?(?=holes?|bores?|slots?|cutouts?|hex|squares?|stars?)/); if (c) cnt = parseInt(c[1], 10); }
        if (isSlot) {
          const d = take(new RegExp(N + '\\s*x\\s*' + N));
          if (d) { size = len(d[1], d[2]); sizeW = len(d[3], d[4]); }
          else {
            const l = take(new RegExp(N + '\\s*(?:long|length)|(?:long|length)\\s*(?:of\\s*)?' + N));
            const wd = take(new RegExp(N + '\\s*(?:wide|width)|(?:wide|width)\\s*(?:of\\s*)?' + N));
            if (l) size = l[1] != null ? len(l[1], l[2]) : len(l[3], l[4]);
            if (wd) sizeW = wd[1] != null ? len(wd[1], wd[2]) : len(wd[3], wd[4]);
          }
        }
        if (size == null) {
          const d = take(new RegExp(N + '\\s*(?:dia(?:meter)?|d\\b)|(?:dia(?:meter)?)\\s*(?:of\\s*)?' + N));
          if (d) size = d[1] != null ? len(d[1], d[2]) : len(d[3], d[4]);
          else { const r = take(new RegExp(N + '\\s*radius|radius\\s*(?:of\\s*)?' + N)); if (r) size = 2 * (r[1] != null ? len(r[1], r[2]) : len(r[3], r[4])); }
        }
        if (size == null) size = firstLen();
        const plural = /\b(holes|bores|slots|cutouts|squares|hexes|hexagons|stars)\b/.test(w);
        if (cnt == null) cnt = plural ? (corners ? 4 : grid ? null : around || bcd ? 6 : 2) : 1;
        if (corners && cnt == null) cnt = 4;

        // --- shape generator
        let shapeName = 'hole', gen;
        if (isSlot) {
          const L = size || 20, W2 = sizeW || Math.max(3, L / 3);
          shapeName = 'slot ' + fmt(L) + ' × ' + fmt(W2);
          gen = (c, ang) => { const e = slotPoly(c.x, c.y, L, W2, vertical); return ang ? rotate([e], ang, c.x, c.y)[0] : e; };
          size = Math.max(L, W2);
        } else if (/\bhex(?:agon(?:al)?)?\b/.test(w)) {
          const D = size || 10; shapeName = 'hex cutout ' + fmt(D) + ' AF';
          gen = c => regPoly(c.x, c.y, D / (2 * Math.cos(Math.PI / 6)), 6, 0);
        } else if (/\bsquare\b/.test(w)) {
          const D = size || 10; shapeName = 'square cutout ' + fmt(D);
          gen = c => rectPoly(c.x - D / 2, c.y - D / 2, D, D);
        } else if (/\bstar\b/.test(w)) {
          const D = size || 20; shapeName = 'star cutout ' + fmt(D);
          gen = c => starPoly(c.x, c.y, D / 2, 5, 0.42);
        } else if (/\btriangle\b/.test(w)) {
          const D = size || 20; shapeName = 'triangle cutout ' + fmt(D);
          gen = c => regPoly(c.x, c.y, D / Math.sqrt(3), 3);
        } else if (/\bheart\b/.test(w)) {
          const D = size || 20; shapeName = 'heart cutout ' + fmt(D);
          gen = c => { const e = heartPoly(c.x, c.y, D); const bb = tess(e).bb; return translate([e], 0, c.y - (bb.miny + bb.maxy) / 2)[0]; };
        } else {
          let D = size;
          if (D == null) D = B ? Math.max(3, Math.round(Math.min(B.w, B.h) * 0.06)) : 6;
          size = D; shapeName = 'hole Ø' + fmt(D);
          gen = c => mkCircle(c, D / 2);
        }

        // --- positions
        const sz = size || 6;
        const ins = inset ? (inset[1] != null ? len(inset[1], inset[2]) : inset[3] != null ? len(inset[3], inset[4]) : len(inset[5], inset[6]))
          : Math.round(sz / 2 + Math.max(sz, 5));
        let pos = [], where = '';
        const circBase = base && base.kind !== 'rect' && !corners;
        if (at) {
          const o = base ? P(base.bb.minx, base.bb.miny) : P(0, 0);
          const p0 = P(o.x + len(at[1], at[2]), o.y + len(at[3], at[4]));
          const sp = spacing ? (spacing[1] != null ? len(spacing[1], spacing[2]) : len(spacing[3], spacing[4])) : sz * 2.5;
          for (let i = 0; i < (cnt || 1); i++) pos.push(vertical ? P(p0.x, p0.y + i * sp) : P(p0.x + i * sp, p0.y));
          where = 'at ' + nstr(len(at[1], at[2])) + ', ' + nstr(len(at[3], at[4]));
        } else if (bcd || around || (circBase && (cnt || 0) > 1 && !grid && !edge)) {
          let D = bcd ? (bcd[1] != null ? len(bcd[1], bcd[2]) : len(bcd[3], bcd[4])) : null;
          if (D == null) {
            if (base && base.kind === 'ring') { const cs = base.ents.filter(e => e.t === 'circle').map(e => e.r); D = cs.length > 1 ? Math.max(...cs) + Math.min(...cs) : Math.max(...cs) * 1.3; }
            else D = B ? Math.min(B.w, B.h) - 2 * ins : 50;
          }
          const n = cnt || 6, a0 = /offset|staggered|45/.test(w) ? 180 / n : 90;
          for (let i = 0; i < n; i++) { const a = (a0 + i * 360 / n) * D2R; pos.push(P(center.x + D / 2 * Math.cos(a), center.y + D / 2 * Math.sin(a))); }
          where = 'on a Ø' + fmt(D) + ' bolt circle';
          gen.radial = true;
        } else if (grid) {
          const r = parseInt(grid[1] || grid[3], 10), c = parseInt(grid[2] || grid[4], 10);
          const sp = spacing ? (spacing[1] != null ? len(spacing[1], spacing[2]) : len(spacing[3], spacing[4])) : null;
          const spanX = B ? B.w - 2 * ins : (c - 1) * sz * 3, spanY = B ? B.h - 2 * ins : (r - 1) * sz * 3;
          const sx = sp || (c > 1 ? spanX / (c - 1) : 0), sy = sp || (r > 1 ? spanY / (r - 1) : 0);
          for (let i = 0; i < r; i++) for (let j = 0; j < c; j++) pos.push(P(center.x + (j - (c - 1) / 2) * sx, center.y + (i - (r - 1) / 2) * sy));
          cnt = r * c; where = 'in a ' + r + ' × ' + c + ' grid';
        } else if (B && (corners || (cnt === 4 && !edge && !spacing && !/\b(row|line|along|evenly)\b/.test(w)))) {
          const k = [P(B.minx + ins, B.miny + ins), P(B.maxx - ins, B.miny + ins), P(B.maxx - ins, B.maxy - ins), P(B.minx + ins, B.maxy - ins)];
          pos = k.slice(0, Math.min(cnt || 4, 4)); where = 'in the corners, ' + fmt(ins) + ' in';
        } else if ((cnt || 1) === 1) {
          if (edge && B) {
            pos = [{ top: P(B.cx, B.maxy - ins), bottom: P(B.cx, B.miny + ins), left: P(B.minx + ins, B.cy), right: P(B.maxx - ins, B.cy) }[edge]];
            where = 'near the ' + edge + ' edge';
          } else { pos = [center]; where = atCenter || !B ? 'at center' : 'at center'; }
        } else {
          const n = cnt;
          const horiz = !vertical && !(B && B.h > B.w * 1.2 && !edge);
          const sp = spacing ? (spacing[1] != null ? len(spacing[1], spacing[2]) : len(spacing[3], spacing[4])) : null;
          let line0 = horiz ? center.y : center.x;
          if (edge && B) line0 = { top: B.maxy - ins, bottom: B.miny + ins, left: B.minx + ins, right: B.maxx - ins }[edge];
          const lo = B ? (horiz ? B.minx : B.miny) + ins : -(n - 1) * sz * 1.5, hi = B ? (horiz ? B.maxx : B.maxy) - ins : (n - 1) * sz * 1.5;
          const step = sp || (n > 1 ? (hi - lo) / (n - 1) : 0), start = sp ? (lo + hi) / 2 - step * (n - 1) / 2 : lo;
          for (let i = 0; i < n; i++) { const t = start + i * step; pos.push(horiz ? P(t, line0) : P(line0, t)); }
          where = (ends && n === 2 ? 'at each end' : 'in a row') + (edge ? ' along the ' + edge + ' edge' : '') + (sp ? ', ' + fmt(sp) + ' apart' : '');
        }
        const made = pos.map(p => gen(p, gen.radial && isSlot ? Math.atan2(p.y - center.y, p.x - center.x) * R2D : 0));
        created.push(...made);
        if (B) {
          const out = pos.filter(p => p.x < B.minx || p.x > B.maxx || p.y < B.miny || p.y > B.maxy).length;
          if (out) log.push(['warn', out + ' of the ' + made.length + ' features land outside the part — check sizes/positions.']);
        }
        log.push(['ok', made.length + ' × ' + shapeName + ' ' + where]);
      }
    }
    return { ents: created, log, base };
  }

  // ---------------------------------------------------------------- edit commands on a selection
  function parseEdit(text, ctx) {
    const defF = ctx.unit === 'in' ? 25.4 : 1;
    const len = (v, mm) => parseFloat(v) * (mm ? 1 : defF);
    const s = normalize(text).trim();
    const num = re => { const m = s.match(re); return m ? m : null; };
    const L = m => len(m[1], m[2]);
    const lenAfter = re => { const m = s.match(new RegExp(re.source + '\\s*(?:to\\s*|by\\s*|of\\s*)?' + N)); return m ? len(m[1], m[2]) : null; };

    if (/^(undo)\b/.test(s)) return { op: 'undo' };
    if (/^(redo)\b/.test(s)) return { op: 'redo' };
    if (/^(clear|new|start over|reset|erase all|delete all|delete everything|remove everything)\b/.test(s) && !/\bholes?\b/.test(s)) return { op: 'clear' };
    if (/^(auto[- ]?)?(heal|fix|repair|clean ?up)\b/.test(s)) return { op: 'heal' };
    if (/^(fit|zoom)\b/.test(s)) return { op: 'fit' };
    const target = /\b(holes?|circles?)\b/.test(s) ? 'circles' : /\bslots?\b/.test(s) ? 'slots' : /\b(everything|all|whole|design)\b/.test(s) ? 'all' : /\b(outline|outer|outside|plate|border)\b/.test(s) ? 'outer' : 'sel';
    if (/^(select|pick|grab|highlight)\b/.test(s)) return { op: 'select', target: target === 'sel' ? 'all' : target };
    if (/^(delete|remove|erase|cut away|get rid)\b/.test(s)) return { op: 'delete', target };
    if (/^(deselect|unselect|select none)\b/.test(s)) return { op: 'deselect' };
    if (/^(rotate|turn|spin)\b/.test(s)) {
      const m = num(/(-?\d*\.?\d+)\s*(?:deg)?/);
      let a = m ? parseFloat(m[1]) : 90;
      if (/\b(clockwise|cw|right)\b/.test(s) && !/counter|anti|ccw/.test(s)) a = -a;
      return { op: 'rotate', deg: a, target };
    }
    if (/^(mirror|flip)\b/.test(s)) return { op: 'mirror', axis: /\b(vertical(?:ly)?|upside|up|down|top|bottom|over)\b/.test(s) ? 'y' : 'x', target };
    if (/^(move|shift|nudge|slide|offset|translate)\b/.test(s)) {
      const to = s.match(new RegExp('\\bto\\s*\\(?\\s*' + N + '\\s*,\\s*' + N));
      if (to) return { op: 'moveTo', x: len(to[1], to[2]), y: len(to[3], to[4]), target };
      const xy = s.match(new RegExp(N + '\\s*,\\s*' + N));
      if (xy) return { op: 'move', dx: len(xy[1], xy[2]), dy: len(xy[3], xy[4]), target };
      let dx = 0, dy = 0;
      const re = new RegExp('\\b(left|right|up|down)\\s*(?:by\\s*)?' + N + '|' + N + '\\s*(?:to the\\s*)?(left|right|up|down)', 'g');
      let m;
      while ((m = re.exec(s))) {
        const dir = m[1] || m[6], v = m[1] ? len(m[2], m[3]) : len(m[4], m[5]);
        if (dir === 'left') dx -= v; if (dir === 'right') dx += v; if (dir === 'up') dy += v; if (dir === 'down') dy -= v;
      }
      if (dx || dy) return { op: 'move', dx, dy, target };
      return { op: 'error', msg: 'Say how far, e.g. “move 10, 5” or “move left 20”.' };
    }
    if (/^(duplicate|copy|clone|array|repeat)\b/.test(s)) {
      const n = (s.match(/(\d+)\s*(?:times|copies|x\b|more)/) || [])[1];
      const sp = lenAfter(/(?:apart|spacing|spaced|every|offset)/) || (s.match(new RegExp(N + '\\s*(?:apart|spacing|pitch)')) ? len(...s.match(new RegExp(N + '\\s*(?:apart|spacing|pitch)')).slice(1, 3)) : null);
      const dir = (s.match(/\b(left|right|up|down)\b/) || [])[1] || 'right';
      return { op: 'copy', n: n ? parseInt(n, 10) : 1, spacing: sp, dir, target };
    }
    if (/^(round|fillet|radius)\b/.test(s) || /\bround(?:ed)? corners?\b/.test(s)) { const m = s.match(new RegExp(N)); return { op: 'corner', mode: 'round', r: m ? L(m) : 5, target }; }
    if (/^(chamfer|bevel)\b/.test(s) || /\bchamfer/.test(s)) { const m = s.match(new RegExp(N)); return { op: 'corner', mode: 'chamfer', r: m ? L(m) : 3, target }; }
    if (/^(scale|grow|shrink|enlarge|resize|double|halve|make|set|change)\b/.test(s) || /\b(bigger|smaller|larger|wider|taller|narrower|shorter)\b/.test(s)) {
      const pct = s.match(/(\d*\.?\d+)\s*%/);
      if (pct) return { op: 'scale', k: parseFloat(pct[1]) / 100, target };
      if (/\bdouble\b|twice/.test(s)) return { op: 'scale', k: 2, target };
      if (/\bhalve|\bhalf\b|0\.5\s*x/.test(s)) return { op: 'scale', k: 0.5, target };
      const fac = s.match(/(?:\bx\s*|\bby a factor of\s*|times\s*)(\d*\.?\d+)\b(?!mm)|(\d*\.?\d+)\s*(?:x|times)\b(?!\s*\d)/);
      if (/^scale\b/.test(s) && !fac) { const m = s.match(/(\d*\.?\d+)(mm)?/); if (m && !m[2]) return { op: 'scale', k: parseFloat(m[1]), target }; }
      if (fac) return { op: 'scale', k: parseFloat(fac[1] || fac[2]), target };
      const wd = s.match(new RegExp(N + '\\s*(?:wide|width|w\\b)|(?:width|wide)\\s*(?:to\\s*|of\\s*|=\\s*)?' + N));
      const ht = s.match(new RegExp(N + '\\s*(?:tall|high|height|long|length|h\\b)|(?:height|tall|length|long)\\s*(?:to\\s*|of\\s*|=\\s*)?' + N));
      const dm = s.match(new RegExp(N + '\\s*(?:dia(?:meter)?)|(?:dia(?:meter)?)\\s*(?:to\\s*|of\\s*|=\\s*)?' + N));
      if (wd || ht) return { op: 'size', w: wd ? (wd[1] != null ? len(wd[1], wd[2]) : len(wd[3], wd[4])) : null, h: ht ? (ht[1] != null ? len(ht[1], ht[2]) : len(ht[3], ht[4])) : null, target };
      if (dm) return { op: 'diameter', d: dm[1] != null ? len(dm[1], dm[2]) : len(dm[3], dm[4]), target };
      const m = s.match(new RegExp(N));
      if (m && (target === 'circles' || target === 'slots' || /\b(it|them|this|these)\b/.test(s))) return { op: target === 'circles' ? 'diameter' : 'fitSize', d: L(m), size: L(m), target };
      if (m) return { op: 'fitSize', size: L(m), target };
      if (/\b(bigger|larger|grow|enlarge)\b/.test(s)) return { op: 'scale', k: 1.1, target };
      if (/\b(smaller|shrink)\b/.test(s)) return { op: 'scale', k: 0.9, target };
      if (/\b(wider)\b/.test(s)) return { op: 'grow', dw: 10, dh: 0, target };
      if (/\b(narrower)\b/.test(s)) return { op: 'grow', dw: -10, dh: 0, target };
      if (/\b(taller|longer)\b/.test(s)) return { op: 'grow', dw: 0, dh: 10, target };
      if (/\b(shorter)\b/.test(s)) return { op: 'grow', dw: 0, dh: -10, target };
    }
    return null;
  }
  // True when the text reads as an instruction to change existing geometry rather than describe a new part.
  function looksLikeEdit(text) {
    const s = normalize(text).trim();
    if (/^(make|create|draw|add|cut|put|design|generate|give me|i need|i want|build)\s+(?:me\s+)?(?:a|an|\d|some|one)\b/.test(s)) return false;
    if (/^(add|cut|put|drill|punch)\b/.test(s)) return false;
    return !!parseEdit(text, {});
  }

  const API = {
    TAU, D2R, R2D, P, dist, tess, bbox, bulgeArc, arcSweepDeg, arcStart, arcEnd, polyArea, pointInPoly, segDist, distToEnt, isClosedEnt,
    mkLine, mkCircle, mkArc, mkPoly, reid, xformEnt, translate, rotate, scale, mirror, stretch, cornerOp,
    rectPoly, slotPoly, regPoly, starPoly, gearPoly, heartPoly, endpoints, openEnds, heal, toDXF, toSVG, parseDXF,
    normalize, splitClauses, parseDesc, parseEdit, looksLikeEdit, fnum,
    setNextId: n => { nextId = Math.max(nextId, n); }, getNextId: () => nextId
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
  root.CF = API;
})(typeof window !== 'undefined' ? window : globalThis);
