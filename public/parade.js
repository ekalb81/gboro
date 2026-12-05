// The Downtown Greensboro Holiday Parade on the model (public/parade.json).
//
// In the parade's season (its "decorate" dates) garlands hang along the route, post to post on both kerbs, with red
// bows and bulbs that light after dark. On parade day the reviewing stage stands at the corner the map gives, people
// line the kerbs from shortly before the start, traffic keeps off the route, and from the start time the parade
// itself walks the route at a parade's pace: a police car, the banner, the grand marshals, then bands, floats,
// dancers and a fire truck, and Santa's sleigh last, timed to reach the end of the route as the parade ends.
// Where each unit is depends only on the clock, so every visitor sees the same parade.
//
// ?parade=now shows the parade as it would be twenty minutes in, whatever the date; ?parade=start from its start,
// ?parade=75 from 75 minutes in (Santa comes up Church Street toward the end).
//
// The pure parts (dates, route, schedule) are exported for the tests; makeParade() needs the model's helpers.

const NYF = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const parts = (d) => Object.fromEntries(NYF.formatToParts(d).map((p) => [p.type, p.value]));
export const etDay = (d) => { const p = parts(d); return `${p.year}-${p.month}-${p.day}`; };
// The moment that is hh:mm in Greensboro on the given day.
export function etAt(day, hhmm) {
  const [y, m, d] = day.split('-').map(Number), [h, mi] = hhmm.split(':').map(Number);
  const guess = Date.UTC(y, m - 1, d, h, mi), p = parts(new Date(guess));
  const off = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute) - guess;
  return new Date(guess - off);
}

// The parade whose season holds this day (its own date always counts), or null.
export function pickParade(cfg, day) {
  for (const p of cfg?.parades || []) {
    const [a, b] = p.decorate || [p.date, p.date];
    if ((day >= a && day <= b) || day === p.date) return p;
  }
  return null;
}

export const toGrid = (MAP, [lat, lon]) => { const G = MAP.GEO; return [(lon - G.west) * G.mPerDegLon / MAP.M, (G.north - lat) * G.mPerDegLat / MAP.M]; };

// The route in grid units: from the start, each leg follows its named streets (the traffic centre lines) by the
// shortest way to its end point. null if a street is missing from the map.
export function buildRoute(MAP, route) {
  const pairs = (a) => { const r = []; for (let i = 0; i < a.length; i += 2) r.push([a[i], a[i + 1]]); return r; };
  let from = toGrid(MAP, route.start);
  const out = [];
  for (const leg of route.legs) {
    const lines = MAP.TR.filter((t) => leg.along.includes(t.n)).map((t) => pairs(t.p));
    if (!lines.length) return null;
    const path = shortest(lines, from, toGrid(MAP, leg.to));
    if (!path) return null;
    if (out.length) path.shift();
    out.push(...path);
    from = out[out.length - 1];
  }
  return chain(out);
}
function chain(p) {
  const cum = [0];
  for (let i = 1; i < p.length; i++) cum.push(cum[i - 1] + Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]));
  return { p, cum, L: cum[cum.length - 1] };
}
function shortest(lines, a, b) {
  const key = (q) => q[0].toFixed(2) + ',' + q[1].toFixed(2), V = new Map(), E = new Map();
  const v = (q) => { const k = key(q); if (!V.has(k)) { V.set(k, q); E.set(k, []); } return k; };
  const link = (p, q) => { const i = v(p), j = v(q), d = Math.hypot(p[0] - q[0], p[1] - q[1]); E.get(i).push([j, d]); E.get(j).push([i, d]); };
  const segs = [];
  for (const l of lines) for (let i = 0; i < l.length - 1; i++) { link(l[i], l[i + 1]); segs.push([l[i], l[i + 1]]); }
  const snap = (q) => { let best = null;
    for (const [p, r] of segs) { const dx = r[0] - p[0], dy = r[1] - p[1], L2 = dx * dx + dy * dy || 1e-9, t = Math.max(0, Math.min(1, ((q[0] - p[0]) * dx + (q[1] - p[1]) * dy) / L2)), s = [p[0] + dx * t, p[1] + dy * t], d = Math.hypot(s[0] - q[0], s[1] - q[1]);
      if (!best || d < best.d) best = { d, s, p, r }; }
    if (!best || best.d > 3) return null; link(best.p, best.s); link(best.s, best.r); return v(best.s); };
  const A = snap(a), B = snap(b);
  if (!A || !B) return null;
  const dist = new Map([[A, 0]]), prev = new Map(), done = new Set();
  for (;;) {
    let u = null, du = Infinity;
    for (const [k, d] of dist) if (!done.has(k) && d < du) { u = k; du = d; }
    if (u == null) return null;
    if (u === B) break;
    done.add(u);
    for (const [w, d] of E.get(u)) if (du + d < (dist.get(w) ?? Infinity)) { dist.set(w, du + d); prev.set(w, u); }
  }
  const path = [];
  for (let k = B; k != null; k = prev.get(k)) path.unshift(V.get(k));
  return path;
}
export function along(ch, d) {
  d = Math.max(0, Math.min(ch.L - 1e-6, d)); let i = 1;
  while (i < ch.cum.length - 1 && ch.cum[i] < d) i++;
  const a = ch.p[i - 1], b = ch.p[i], seg = ch.cum[i] - ch.cum[i - 1] || 1, t = (d - ch.cum[i - 1]) / seg;
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, (b[0] - a[0]) / seg, (b[1] - a[1]) / seg];
}
// distance (grid units) from a point to the route
export function offRoute(ch, x, y) {
  let best = Infinity;
  for (let i = 0; i < ch.p.length - 1; i++) { const p = ch.p[i], r = ch.p[i + 1], dx = r[0] - p[0], dy = r[1] - p[1], L2 = dx * dx + dy * dy || 1e-9, t = Math.max(0, Math.min(1, ((x - p[0]) * dx + (y - p[1]) * dy) / L2));
    best = Math.min(best, Math.hypot(p[0] + dx * t - x, p[1] + dy * t - y)); }
  return best;
}

// ---------- the parade's order and timing ----------
export const SPEED = 0.85, GAP = 22; // metres a second (about 2 mph), metres from one unit to the next
const MIDDLE = ['band', 'float:tree', 'dancers', 'float:gingerbread', 'firetruck', 'band', 'float:presents', 'scouts', 'float:snowman', 'dancers', 'convertible'];
// Units in order, head first: sized so the last (Santa) reaches the end of the route as the parade ends.
export function lineup(routeM, minutes) {
  const n = Math.max(6, Math.floor((minutes * 60 * SPEED - routeM) / GAP) + 1);
  const u = ['police', 'banner', 'marshals'];
  for (let i = 0; u.length < n - 1; i++) u.push(MIDDLE[i % MIDDLE.length]);
  u.push('santa');
  return u;
}
// metres along the route of unit i, t seconds after the start (negative: still waiting to step off)
export const unitAt = (i, t) => t * SPEED - i * GAP;

// ---------- drawing ----------
const LEN = { police: 5, banner: 2, marshals: 5, band: 10, 'float': 11, dancers: 6, firetruck: 8, scouts: 5, convertible: 5, santa: 13 };
const SKIN = ['#f5d0ad', '#e2a87e', '#c3825a', '#9a6040', '#76462e', '#553220'];
const COATS = ['#c8324a', '#2f6fd0', '#2c8a4a', '#ffc24d', '#7a3e8a', '#f3e9d2', '#ef6f3c', '#1f3f5f', '#e06aa0', '#5aa2e6'];
const BANDS = [['#1f3f7a', '#f3e9d2'], ['#7a1f2a', '#ffc24d'], ['#2c4636', '#f3e9d2'], ['#3a2c5a', '#ffc24d']];
const hash = (a, b) => { const s = Math.sin(a * 12.9898 + b * 78.233) * 43758.5453; return s - Math.floor(s); };

export function makeParade(cfg, MAP, H, { day, now = () => new Date(), preview = null } = {}) {
  const par = preview ? (cfg?.parades || [])[0] : pickParade(cfg, day);
  if (!par) return null;
  const route = buildRoute(MAP, par.route);
  if (!route) return null;
  const M = MAP.M, { P, fr, ed, poly, circ, line, drawPrism, drawCar, person, rect, mix, SH, HI, lampsOn, KERB, BLDG } = H;
  const t0 = etAt(par.date, par.start), t1 = etAt(par.date, par.end);
  const [c0, c1] = (par.close || [par.start, par.end]).map((h) => etAt(par.date, h));
  // a preview runs the parade from a moment chosen on the page's clock instead
  const into = preview === 'start' ? .5 : isFinite(+preview) && preview !== '' ? +preview : 20; // minutes into the parade
  const shift = preview ? t0.getTime() - (Date.now() - into * 60e3) : 0;
  const clock = () => now().getTime() + shift;
  const units = lineup(route.L * M, (t1 - t0) / 60e3);
  const names = new Set(par.route.legs.flatMap((l) => l.along));
  const decorated = preview || (day >= (par.decorate || [par.date])[0] && day <= (par.decorate || [, par.date])[1]);
  const today = preview || day === par.date;

  // garlands: posts every 14 m at the back of each kerb, a swag between neighbours; none across a side street
  const points = [];
  if (decorated) {
    const step = 14 / M, side = (x, y) => { const k = KERB(x, y); return !BLDG(x, y) && (!k || k[0] * M < -0.25); };
    for (const sd of [-1, 1]) {
      let last = null;
      for (let d = step / 2; d < route.L; d += step) {
        const [gx, gy, ux, uy] = along(route, d), k = KERB(gx, gy), off = (k && k[0] > 0 ? k[0] : 7 / M) + 0.9 / M;
        const q = [gx - uy * off * sd, gy + ux * off * sd];
        if (!side(q[0], q[1])) { last = null; continue; }
        // a corner turns the kerb: start a fresh run
        if (last && Math.hypot(q[0] - last[0], q[1] - last[1]) <= step * 1.25) {
          const mid = [(q[0] + last[0]) / 2, (q[1] + last[1]) / 2];
          if (side(mid[0], mid[1])) points.push({ kind: 'swag', a: last, b: q, gx: mid[0], gy: mid[1], seed: points.length });
        }
        last = q;
      }
    }
    if (today && par.stage) {
      const s = toGrid(MAP, par.stage);
      // on the corner's outside, clear of the carriageway and the buildings
      for (const [dx, dy] of [[-1, 1], [-1, -1], [1, 1], [1, -1], [-1.4, 0], [0, 1.4]]) {
        const x = s[0] + dx * 1.6, y = s[1] + dy * 1.6, r = rect(x, y, 1, 0, 6 / M, 3 / M);
        if (r.concat([[x, y]]).every((q) => side(q[0], q[1]))) { points.push({ kind: 'pstage', a: r[0], b: r[2], r, gx: x, gy: y }); break; }
      }
    }
  }

  // people along the kerbs on parade day, a little in from the garland posts
  const watchers = [];
  if (today) {
    const step = 10 / M;
    for (const sd of [-1, 1]) for (let d = step / 2, i = 0; d < route.L; d += step, i++) {
      const [gx, gy, ux, uy] = along(route, d), k = KERB(gx, gy), off = (k && k[0] > 0 ? k[0] : 7 / M) + 1.6 / M, q = [gx - uy * off * sd, gy + ux * off * sd];
      const kq = KERB(q[0], q[1]);
      if (BLDG(q[0], q[1]) || (kq && kq[0] > 0)) continue;
      watchers.push({ gx: q[0], gy: q[1], ux, uy, n: 3 + Math.floor(hash(i, sd) * 3), seed: i * 7 + (sd > 0 ? 3 : 0) });
    }
  }

  const P_ = (o, a, b, z = 0) => P(o.gx + (o.ux * a - o.uy * b) / M, o.gy + (o.uy * a + o.ux * b) / M, z);
  const sortD = (o, list) => list.sort((p, q) => (o.ux * p[0] - o.uy * p[1] + o.uy * p[0] + o.ux * p[1]) - (o.ux * q[0] - o.uy * q[1] + o.uy * q[0] + o.ux * q[1]));
  const bulbs = ['#ffe9a8', '#ff6a5a', '#7ee08a', '#8ac8ff'];

  function drawSwag(c, o) {
    const pa = P(o.a[0], o.a[1]), pb = P(o.b[0], o.b[1]), post = '#2e5a3a', top = 15;
    for (const p of [pa, pb]) { fr(c, Math.round(p[0]), Math.round(p[1] - top), 1, top, post); }
    const n = 18, lit = lampsOn();
    for (let k = 0; k <= n; k++) {
      const t = k / n, x = pa[0] + (pb[0] - pa[0]) * t, y = pa[1] + (pb[1] - pa[1]) * t - top + 1 + Math.sin(t * Math.PI) * 4;
      fr(c, Math.round(x), Math.round(y), 2, 2, k % 3 ? '#2f7a3a' : '#4fa35a');
      if (k % 3 === 1) { const col = bulbs[(k + o.seed) % 4]; if (lit) ed([Math.round(x) + .5, Math.round(y) + 2.5], col); else fr(c, Math.round(x), Math.round(y) + 2, 1, 1, mix(col, SH, .35)); }
    }
    // a red bow on each post
    for (const p of [pa, pb]) { const X = Math.round(p[0]), Y = Math.round(p[1] - top); fr(c, X - 2, Y - 1, 2, 2, '#d42a35'); fr(c, X + 1, Y - 1, 2, 2, '#d42a35'); fr(c, X, Y, 1, 1, '#8f1a24'); fr(c, X - 1, Y + 1, 1, 2, '#d42a35'); fr(c, X + 1, Y + 1, 1, 2, '#d42a35'); }
  }
  function drawStage(c, o) {
    drawPrism(c, o.r, 0, 4, '#c8324a', '#c99a64');
    // the back rail with bunting, and a little roof on two posts
    const [a, b] = o.r, back = [a, b].sort((p, q) => (p[0] + p[1]) - (q[0] + q[1]));
    const p1 = P(back[0][0], back[0][1], 4), p2 = P(back[1][0], back[1][1], 4);
    for (const p of [p1, p2]) fr(c, Math.round(p[0]), Math.round(p[1] - 14), 1, 14, '#f3e9d2');
    for (let k = 0; k < 8; k++) { const t = (k + .5) / 8, x = p1[0] + (p2[0] - p1[0]) * t, y = p1[1] + (p2[1] - p1[1]) * t - 13 + Math.sin(t * Math.PI) * 2;
      poly(c, [[x - 2, y], [x + 2, y], [x, y + 3]], k % 2 ? '#2c8a4a' : '#ffc24d'); }
  }

  // ---------- the units ----------
  const walker = (c, o, a, b, shirt, f, hat, z = 0, skin) => { const [x, y] = P_(o, a, b, z); person(c, x, y, skin || SKIN[Math.floor(hash(a * 3 + o.i, b * 5) * 6)], shirt, f); return [Math.round(x), Math.round(y) - 6]; };
  const step = (o, k) => o.t != null && Math.floor(o.t * 2.4 + k) % 2 === 0;
  function drawUnit(c, o) {
    const [type, theme] = o.u.split(':'), lit = lampsOn();
    if (type === 'police' || type === 'convertible' || type === 'marshals') {
      const col = type === 'police' ? '#f2f2f4' : type === 'marshals' ? '#c8324a' : COATS[o.i % COATS.length];
      drawCar(c, o.gx, o.gy, o.ux, o.uy, 0, col, 0);
      if (type === 'police') { const on = Math.floor(o.t * 3) % 2; const L = P_(o, -.3, -.4, 7), R = P_(o, -.3, .4, 7); ed(L, on ? '#3a6cff' : '#1a2a6a'); ed(R, on ? '#4a2020' : '#ff3a2a'); return; }
      // riders sitting up on the back, waving; the grand marshals hold up their trophy
      for (const [b, k] of [[-.45, 0], [.45, 1]]) { const [x, y] = walker(c, o, -1.2, b, COATS[(o.i + k * 3) % COATS.length], 0, 0, 5);
        const wave = Math.floor(o.t * 2 + k) % 2; fr(c, x + (k ? 2 : -1), y - 1 - wave, 1, 2, SKIN[(o.i + k) % 6]);
        if (type === 'marshals' && k === 0) { fr(c, x - 1, y - 6, 4, 2, '#ffc24d'); fr(c, x, y - 4, 2, 2, '#e0a030'); } }
      return;
    }
    if (type === 'banner') {
      const l = walker(c, o, 0, -2.2, '#c8324a', step(o, 0)), r = walker(c, o, 0, 2.2, '#c8324a', step(o, 1));
      for (const p of [l, r]) fr(c, p[0] + 2, p[1] - 9, 1, 10, '#6a4a30');
      const tl = [l[0] + 2.5, l[1] - 9], tr = [r[0] + 2.5, r[1] - 9];
      poly(c, [tl, tr, [tr[0], tr[1] + 5], [tl[0], tl[1] + 5]], '#c8324a');
      line(c, [tl[0], tl[1] + 1.5], [tr[0], tr[1] + 1.5], '#ffc24d', 1); line(c, [tl[0], tl[1] + 3.5], [tr[0], tr[1] + 3.5], '#f3e9d2', 1);
      return;
    }
    if (type === 'band') {
      const [coat, trim] = BANDS[o.i % BANDS.length], m = [];
      for (let r = 0; r < 4; r++) for (const b of [-1.6, 0, 1.6]) m.push([-r * 2 - 1, b, r]);
      m.push([3.4, 0, -1]);
      for (const [a, b, r] of sortD(o, m)) {
        const [x, y] = walker(c, o, a, b, coat, step(o, r), 0, r < 0 ? 2 : 0);
        fr(c, x, y - 3, 2, 3, coat); fr(c, x, y - 1, 2, 1, trim); fr(c, x + 1, y - 4, 1, 1, '#d42a35'); // shako and plume
        if (r < 0) { fr(c, x + 2, y - 6 + (Math.floor(o.t * 2) % 2) * 2, 1, 5, '#f3e9d2'); continue; } // the drum major's mace
        if (r === 3) fr(c, x - 1, y + 2, 4, 2, '#f3e9d2'); else fr(c, x + 2, y + 1, 2, 1, '#ffc24d'); // drums at the back, brass in front
      }
      return;
    }
    if (type === 'dancers' || type === 'scouts') {
      const m = [];
      for (let r = 0; r < 2; r++) for (const b of [-1.5, 0, 1.5]) m.push([-r * 2, b, r]);
      if (type === 'scouts') m.push([2, 0, -1]);
      for (const [a, b, r] of sortD(o, m)) {
        const shirt = type === 'scouts' ? '#5a6e3a' : (r + Math.round(b)) % 2 ? '#2c8a4a' : '#d42a35';
        const [x, y] = walker(c, o, a, b, shirt, step(o, r + b), 0, type === 'dancers' && step(o, r * 2 + b) ? 1 : 0);
        if (type === 'dancers') { const up = Math.floor(o.t * 3 + a + b) % 2; fr(c, x - 1, y - 1 - up, 1, 1, '#ffc24d'); fr(c, x + 2, y - up, 1, 1, '#f3e9d2'); }
        else { fr(c, x, y - 1, 2, 1, '#c8a050'); if (r < 0) { fr(c, x + 2, y - 8, 1, 10, '#6a4a30'); fr(c, x + 3, y - 8, 4, 3, '#2f6fd0'); fr(c, x + 3, y - 6, 4, 1, '#f3e9d2'); } }
      }
      return;
    }
    if (type === 'firetruck') {
      const r = rect(o.gx, o.gy, o.ux, o.uy, 8 / M, 2.5 / M);
      drawPrism(c, r, 0, 8, '#d22a20', '#e04a3a');
      const a = P_(o, 2.8, 0, 9), b = P_(o, -3.4, 0, 9);
      line(c, [a[0], a[1] - .5], [b[0], b[1] - .5], '#c8ccd4', 1.4); line(c, [a[0], a[1] + 1.5], [b[0], b[1] + 1.5], '#c8ccd4', 1);
      const on = Math.floor(o.t * 3) % 2, f = P_(o, 3.4, 0, 9);
      ed([f[0] - 1, f[1]], on ? '#ff3a2a' : '#7a2020'); ed([f[0] + 1, f[1]], on ? '#7a2020' : '#ff3a2a');
      const w = P_(o, 3.9, 0, 5); fr(c, Math.round(w[0]) - 2, Math.round(w[1]) - 1, 4, 2, '#33405e');
      return;
    }
    if (type === 'float') {
      // the tractor pulling it, then the bed with its skirt, then what rides on top
      drawCar(c, o.gx + o.ux * 4.2 / M, o.gy + o.uy * 4.2 / M, o.ux, o.uy, 0, ['#2c8a4a', '#2f6fd0', '#c8324a', '#ffc24d'][o.i % 4], 1);
      const bed = rect(o.gx - o.ux * 1.2 / M, o.gy - o.uy * 1.2 / M, o.ux, o.uy, 7 / M, 3 / M);
      const skirt = { tree: '#c8324a', gingerbread: '#2c8a4a', presents: '#2f6fd0', snowman: '#5aa2e6' }[theme] || '#c8324a';
      drawPrism(c, bed, 0, 4, skirt, theme === 'snowman' ? '#f5f7fb' : '#f3e9d2');
      // tinsel along the skirt
      const s0 = P_(o, 2.3, 1.5, 3), s1 = P_(o, -4.7, 1.5, 3), s2 = P_(o, -4.7, -1.5, 3);
      for (const [p, q] of [[s0, s1], [s1, s2]]) for (let k = 0; k <= 8; k++) { const t = k / 8; fr(c, Math.round(p[0] + (q[0] - p[0]) * t), Math.round(p[1] + (q[1] - p[1]) * t), 1, 1, k % 2 ? '#ffc24d' : '#f3e9d2'); }
      const [x, y] = P_(o, -1.2, 0, 4), X = Math.round(x), Y = Math.round(y);
      if (theme === 'tree') {
        for (const [w, h] of [[11, 0], [8, 4], [5, 8]]) poly(c, [[X - w / 2, Y - h - 1], [X + w / 2, Y - h - 1], [X, Y - h - 7]], h === 4 ? '#3a9a4a' : '#2f7a3a');
        fr(c, X - 1, Y - 1, 2, 2, '#6a4a30');
        [[-3, -3], [2, -4], [-1, -7], [1, -10], [3, -2], [-2, -11]].forEach(([dx, dy], k) => { const col = bulbs[(k + Math.floor(o.t)) % 4]; if (lit) ed([X + dx + .5, Y + dy + .5], col); else fr(c, X + dx, Y + dy, 1, 1, ['#d42a35', '#ffc24d', '#2f6fd0', '#f3e9d2'][k % 4]); });
        fr(c, X - 1, Y - 17, 3, 1, '#ffd23f'); fr(c, X, Y - 18, 1, 3, '#ffd23f');
      } else if (theme === 'gingerbread') {
        const hs = rect(o.gx - o.ux * 1.2 / M, o.gy - o.uy * 1.2 / M, o.ux, o.uy, 3.6 / M, 2.4 / M);
        drawPrism(c, hs, 4, 7, '#b0703c', '#fff6e4');
        fr(c, X - 1, Y - 4, 2, 3, '#6a3a1e'); fr(c, X - 4, Y - 7, 2, 2, '#ff9ac0'); fr(c, X + 3, Y - 7, 2, 2, '#7ee08a');
        for (let k = -5; k <= 5; k += 2) fr(c, X + k, Y - 11 + Math.abs(k) * .3, 1, 1, k % 4 ? '#d42a35' : '#f3e9d2');
      } else if (theme === 'presents') {
        const gift = (a, b, s, h, col, rib) => { const g = rect(o.gx + (o.ux * a - o.uy * b) / M, o.gy + (o.uy * a + o.ux * b) / M, o.ux, o.uy, s / M, s / M); drawPrism(c, g, 4, h, col, col); const [gx, gy] = P_(o, a, b, 4 + h); fr(c, Math.round(gx) - 1, Math.round(gy) - 1, 3, 1, rib); fr(c, Math.round(gx), Math.round(gy) - 2, 1, 3, rib); };
        gift(-3, .5, 1.8, 5, '#c8324a', '#ffc24d'); gift(.6, -.6, 2, 7, '#2f6fd0', '#f3e9d2'); gift(-1.2, .8, 1.4, 4, '#2c8a4a', '#d42a35');
      } else {
        circ(c, X, Y - 3, 4, '#f5f7fb'); circ(c, X, Y - 9, 3, '#ffffff'); circ(c, X, Y - 13.5, 2.2, '#ffffff');
        fr(c, X - 2, Y - 17, 5, 1, '#2a2430'); fr(c, X - 1, Y - 19, 3, 2, '#2a2430'); fr(c, X + 1, Y - 14, 2, 1, '#ef6f3c');
        fr(c, X - 1, Y - 15, 1, 1, SH); fr(c, X + 1, Y - 15, 1, 1, SH); fr(c, X - 3, Y - 10, 7, 1, '#d42a35');
      }
      // riders waving from the bed
      for (const [a, b, k] of [[1.6, -1, 0], [-4, 1, 1]]) { const [px, py] = walker(c, o, a, b, COATS[(o.i * 3 + k) % COATS.length], 0, 0, 4); fr(c, px + (k ? 2 : -1), py - 1 - (Math.floor(o.t * 2 + k) % 2), 1, 2, SKIN[(o.i + k * 2) % 6]); }
      return;
    }
    if (type === 'santa') {
      // eight reindeer in pairs, Rudolph out in front, then the sleigh
      const deer = [];
      for (let r = 0; r < 4; r++) for (const b of [-.7, .7]) deer.push([2.5 + r * 1.6, b, r]);
      deer.push([9.2, 0, 4]);
      for (const [a, b, r] of sortD(o, deer)) {
        const [x, y] = P_(o, a, b, 0), X = Math.round(x), Y = Math.round(y), hop = Math.floor(o.t * 4 + r) % 2;
        fr(c, X - 2, Y - 5 - hop, 4, 2, '#8a5a3a'); fr(c, X - 2, Y - 3 - hop, 1, 3, '#6a4428'); fr(c, X + 1, Y - 3 - hop, 1, 3, '#6a4428');
        fr(c, X + 2, Y - 7 - hop, 2, 2, '#8a5a3a'); fr(c, X + 2, Y - 9 - hop, 1, 2, '#c9a27a'); fr(c, X + 4, Y - 9 - hop, 1, 2, '#c9a27a');
        if (r === 4) { const glow = lit || Math.floor(o.t * 2) % 2; fr(c, X + 4, Y - 7 - hop, 1, 1, '#ff2a2a'); if (glow) ed([X + 4.5, Y - 6.5 - hop], '#ff3a2a'); }
      }
      const harness = [P_(o, 1.6, 0, 3), P_(o, 9, 0, 4)]; line(c, harness[0], harness[1], '#ffc24d', 1);
      const sl = rect(o.gx - o.ux * .4 / M, o.gy - o.uy * .4 / M, o.ux, o.uy, 4 / M, 2.4 / M);
      drawPrism(c, sl, 1, 5, '#c8202a', '#8f1a24');
      const r0 = P_(o, 2, 1.2, 1), r1 = P_(o, -2.6, 1.2, 1); line(c, r0, r1, '#ffc24d', 1);
      const t0_ = P_(o, 1.6, 1.2, 6), t1_ = P_(o, -2.4, 1.2, 6); line(c, t0_, t1_, '#ffc24d', 1);
      // the sack, then Santa waving
      const [sx, sy] = P_(o, -1.6, .2, 6); circ(c, sx, sy - 3, 3, '#7a5a3a'); fr(c, Math.round(sx) - 1, Math.round(sy) - 7, 2, 2, '#c8324a');
      const [x, y] = P_(o, .4, 0, 6), X = Math.round(x), Y = Math.round(y);
      fr(c, X - 1, Y - 6, 4, 5, '#d42a35'); fr(c, X - 1, Y - 3, 4, 1, '#f3e9d2'); fr(c, X, Y - 9, 2, 2, '#f5d0ad'); fr(c, X, Y - 7, 2, 2, '#ffffff');
      fr(c, X - 1, Y - 10, 3, 1, '#ffffff'); fr(c, X, Y - 11, 2, 1, '#d42a35'); fr(c, X + 2, Y - 12, 1, 1, '#ffffff');
      const wave = Math.floor(o.t * 2) % 2; fr(c, X + 3, Y - 8 - wave, 1, 3, '#d42a35');
    }
  }
  function drawWatchers(c, o) {
    for (let k = 0; k < o.n; k++) {
      const a = (k - (o.n - 1) / 2) * .9, b = (hash(o.seed, k) - .5) * .8, [x, y] = P(o.gx + (o.ux * a - o.uy * b) / M, o.gy + (o.uy * a + o.ux * b) / M);
      const kid = hash(o.seed + k, 2) < .3, cheer = o.cheer && Math.floor(o.t * 3 + k) % 2;
      const coat = COATS[Math.floor(hash(o.seed, k + 9) * COATS.length)], skin = SKIN[Math.floor(hash(o.seed + 3, k) * 6)];
      if (kid) { const X = Math.round(x), Y = Math.round(y) - 4 - (cheer ? 1 : 0); fr(c, X, Y, 2, 2, skin); fr(c, X, Y + 2, 2, 2, coat); fr(c, X, Y - 1, 2, 1, k % 2 ? '#d42a35' : '#2c8a4a'); }
      else { person(c, x, y - (cheer ? 1 : 0), skin, coat, 0); if (cheer) fr(c, Math.round(x) + 2, Math.round(y) - 10, 1, 2, skin); fr(c, Math.round(x), Math.round(y) - 7, 2, 1, k % 3 ? '#d42a35' : '#f3e9d2'); }
    }
  }

  let santa = null;
  return {
    title: par.title, route, names, points, units,
    closed: () => { const t = clock(); return today && t >= c0.getTime() && t <= c1.getTime(); },
    // the route lanes the traffic keeps off, and the side streets that lead onto it
    blocks: (mid, a, b) => offRoute(route, mid[0], mid[1]) < .6 || offRoute(route, a[0], a[1]) < 1.2 || offRoute(route, b[0], b[1]) < 1.2,
    drawPoint(c, o) { if (o.kind === 'swag') drawSwag(c, o); else if (o.kind === 'pstage') drawStage(c, o); },
    // this frame's units and watchers, as dyn things for the model to sort, cut and draw
    add(dyn, vis, far) {
      santa = null;
      if (!today) return;
      const t = (clock() - t0.getTime()) / 1000, T = clock() / 1000;
      if (clock() < c0.getTime() - 15 * 60e3 || clock() > t1.getTime() + 10 * 60e3) return;
      const passing = t > 0 && t < (t1 - t0) / 1000;
      // zoomed far out each person is a pixel or two: every other group is plenty there
      for (let k = 0; k < watchers.length; k += far ? 2 : 1) { const w = watchers[k]; if (vis(w.gx, w.gy)) dyn.push({ kind: 'pcrowd', w, gx: w.gx, gy: w.gy, t: T, cheer: passing }); }
      for (let i = 0; i < units.length; i++) {
        const d = unitAt(i, t) / M;
        if (d < -1) break;
        if (d > route.L) continue;
        const [gx, gy, ux, uy] = along(route, Math.max(0, d)), u = units[i], L = (LEN[u.split(':')[0]] || 6) / M;
        if (!vis(gx, gy)) continue;
        const o = { kind: 'parade', u, i, gx, gy, ux, uy, t: T, r: rect(gx - ux * L * .2, gy - uy * L * .2, ux, uy, L, 3 / M) };
        dyn.push(o);
        if (u === 'santa') santa = o;
      }
    },
    draw(c, o) { if (o.w) drawWatchers(c, { ...o.w, t: o.t, cheer: o.cheer }); else drawUnit(c, o); },
    santa: () => santa,
    // whether a unit puts lights on the lit layer by day (police and fire lights, Rudolph's nose)
    lights: (o) => o.u === 'police' || o.u === 'firetruck' || o.u === 'santa',
  };
}
