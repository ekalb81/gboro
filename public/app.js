// GSO Village: the downtown scale model plus the paper beside it.
// Loads the live data (digest items, council, weather, roads, restaurants and bars), turns it into a scene for
// the model (model.js), and writes the words into the almanac strip and the paper. Crime is written by crime.js,
// into the paper only.
//
// Previews without waiting for real data: ?weather=rain|snow|storm|fog|cloudy|clear, ?council=tonight|session,
// ?roads=demo, ?time=dawn|day|dusk|night.

import { startModel } from './model.js';
import { makePlacer, toGrid, inModel, norm } from './place.js';
import { loadCivic, councilState, councilLine } from './civic.js';
import { GUESS, etNow, isOpen, openLine } from './hours.js';
import { activity, clockOf, outside, parseClock } from './activity.js';

const TZ = 'America/New_York';
const Q = new URLSearchParams(location.search);
const $ = (id) => document.getElementById(id);
function el(tag, props = {}, ...kids) { const n = Object.assign(document.createElement(tag), props); n.append(...kids.filter((k) => k != null && k !== false)); return n; }
const SVG = 'http://www.w3.org/2000/svg';
/** One of the icons from the sprite in index.html. */
function icon(name) {
  const svg = document.createElementNS(SVG, 'svg'); svg.setAttribute('class', 'ico'); svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS(SVG, 'use'); use.setAttribute('href', `#i-${name}`); svg.append(use); return svg;
}
/** A coloured square with an icon, at the left of each line in the paper. */
const tile = (name, bg, pinned = false) => el('span', { className: 'tile', style: `background:${bg}` }, icon(name), pinned ? el('span', { className: 'pin', title: 'On the model' }, icon('pin')) : null);
const ext = (href, text) => el('a', { href, target: '_blank', rel: 'noopener noreferrer', textContent: text, onclick: (e) => e.stopPropagation() });

async function loadJSON(url, fallback = null) {
  try { const r = await fetch(url, { cache: 'no-cache' }); if (!r.ok) throw new Error(r.status); return await r.json(); } catch { return fallback; }
}

// ---------- time ----------
const etDate = new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format;
function dayOf(it) {
  if (!it.start || it.allDay) return it.start || null;
  const time = Date.parse(it.start);
  return Number.isFinite(time) ? etDate(time) : 'Invalid Date';
}
function isOver(it, now, today) {
  if (it.end) return new Date(it.end).getTime() < now;
  if (!it.start) return false;
  if (it.allDay) return it.start < today;
  return new Date(it.start).getTime() + 3 * 3600e3 < now;
}
const allDayLabel = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric' }).format;
const timedLabel = new Intl.DateTimeFormat('en-US', { timeZone: TZ, weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format;
function fmtWhen(it) {
  if (!it.start) return null;
  const time = Date.parse(it.allDay ? it.start + 'T12:00:00Z' : it.start);
  if (!Number.isFinite(time)) return 'Invalid Date';
  return it.allDay ? allDayLabel(time) : timedLabel(time).replace(':00', '');
}
const hhmm = (iso) => new Date(iso).toLocaleTimeString('en-US', { timeZone: TZ, hour: 'numeric', minute: '2-digit' }).replace(':00', '');

// ---------- state ----------
let model, placer, mapInfo;
let items = [], digests = 0, generatedAt = null, council = { lit: false };
let itemContent, itemVersion = 0;
let weather = null, roads = { events: [] }, eats = null, places = [];
let picked = null; // building the paper is showing

// ---------- weather ----------
function previewWeather(kind) {
  const base = { text: `Preview: ${kind}`, tempF: 58, windMph: 10, sky: 'cloudy', precip: 'none', intensity: 'moderate', fog: false, alerts: [] };
  if (['rain', 'snow', 'storm'].includes(kind)) base.precip = kind;
  if (kind === 'storm') { base.intensity = 'heavy'; base.windMph = 25; base.alerts = [{ event: 'Severe Thunderstorm Warning', headline: 'Preview alert', severity: 'Severe' }]; }
  if (kind === 'snow') base.tempF = 29;
  if (kind === 'fog') base.fog = true;
  if (kind === 'partly' || kind === 'clear') base.sky = kind;
  return base;
}
const ALERT_ICON = [[/freeze|frost|winter|ice|snow|cold|chill|sleet/i, 'snow'], [/thunder|tornado|storm/i, 'storm'], [/flood|rain/i, 'rain'], [/fog/i, 'fog'], [/wind/i, 'wind'], [/heat/i, 'therm']];
const alertIcon = (ev) => (ALERT_ICON.find(([re]) => re.test(ev)) || [null, 'alert'])[1];
// NWS headlines end "... until November 14 at 8:00AM EST by NWS Raleigh NC"; the chip only needs "until Sat 8 AM".
const untilShort = (iso) => new Date(iso).toLocaleString('en-US', { timeZone: TZ, weekday: 'short', hour: 'numeric', minute: '2-digit' }).replace(':00', '');
function renderAlerts() {
  const live = (weather?.alerts || []).filter((a) => !a.ends || new Date(a.ends).getTime() > Date.now());
  const box = $('alert');
  box.hidden = !live.length;
  box.replaceChildren(...live.flatMap((a) => {
    const level = /warning/i.test(a.event) ? (/severe|extreme/i.test(a.severity || '') || /tornado|severe/i.test(a.event) ? 'severe' : 'warn') : '';
    const more = el('div', { className: 'chip-more', textContent: a.headline || a.event });
    const chip = el('button', { className: `chip ${level}`.trim(), title: a.headline || a.event, ariaExpanded: 'false', onclick: () => chip.setAttribute('aria-expanded', chip.getAttribute('aria-expanded') === 'true' ? 'false' : 'true') },
      el('span', { className: 'badge' }, icon(alertIcon(a.event))), a.event, a.ends ? el('span', { className: 'until', textContent: `until ${untilShort(a.ends)}` }) : null);
    chip.setAttribute('aria-expanded', 'false');
    return [chip, more];
  }));
}

// ---------- roads ----------
const ROAD_KIND = { crash: 'Crash', closed: 'Closed', event: 'Closed for an event', work: 'Roadwork' };
const DEMO_ROADS = [
  { id: 'd1', kind: 'closed', full: true, road: 'E Market St', lat: 36.07215, lon: -79.78830, text: 'Demo: E Market St closed at Davie St for utility work.' },
  { id: 'd2', kind: 'work', full: false, road: 'S Elm St', lat: 36.06940, lon: -79.79080, text: 'Demo: S Elm St, one lane closed for paving.' },
  { id: 'd3', kind: 'crash', full: false, road: 'W Friendly Ave', lat: 36.07470, lon: -79.79310, text: 'Demo: crash on W Friendly Ave, one lane blocked.' },
  { id: 'd4', kind: 'work', full: false, road: 'McConnell Rd', lat: 36.0600, lon: -79.7268, text: 'Demo: outside downtown, so the paper only.' },
].map((e) => ({ ...e, upcoming: false, start: null, end: null }));

function liveRoads(now = Date.now()) {
  return (roads.events || [])
    .filter((e) => !e.end || new Date(e.end).getTime() > now)
    .map((e) => (e.upcoming && e.start && new Date(e.start).getTime() <= now ? { ...e, upcoming: false } : e))
    .map((e) => {
      if (e.lat == null || e.lon == null) return { ...e, onModel: false };
      const [gx, gy] = toGrid(mapInfo, e.lat, e.lon);
      return { ...e, gx, gy, onModel: inModel(mapInfo, gx, gy) };
    });
}

// ---------- places (restaurants and bars) ----------
const BARS = new Set(['bar', 'nightclub', 'brewery']);
const KIND_LABEL = { bar: 'Bar', nightclub: 'Nightclub', brewery: 'Brewery', cafe: 'Cafe', restaurant: 'Restaurant', takeout: 'Takeout' };
function placeOnModel() {
  places = [];
  for (const p of eats?.places || []) {
    if (p.lat == null) continue;
    const [gx, gy] = toGrid(mapInfo, p.lat, p.lon);
    if (!inModel(mapInfo, gx, gy)) continue;
    const b = model.buildingAt(gx, gy, 1.6);
    places.push({ ...p, gx, gy, bid: b ? b.id : null, guessed: !p.hours, week: p.hours || GUESS[p.kind] || GUESS.restaurant });
  }
}

// ---------- items on the model ----------
// Each live item gets a spot (and usually a building) on the model, or stays in the paper only.
let spots = new Map(); // item id -> { gx, gy, bid }
function placeItems() {
  spots = new Map();
  for (const it of items) {
    const s = placer.place(it);
    if (!s) continue;
    const b = s.buildingId != null ? model.building(s.buildingId) : model.buildingAt(s.gx, s.gy, 1.6);
    spots.set(it.id, { gx: s.gx, gy: s.gy, bid: b ? b.id : null });
  }
}
const isDowntown = (it) => spots.has(it.id) || it.district === 'downtown' || it.district === 'south-elm';
// Where each area of town lies, for the signposts at the model's edge (hub points from scripts/eats-lib.mjs).
const AREAS = [
  ['college-hill', 36.07100, -79.80041], ['uncg', 36.06750, -79.80900], ['westside', 36.08600, -79.83360], ['north', 36.09539, -79.81632],
  ['coliseum', 36.05930, -79.82500], ['ncat', 36.07710, -79.77260], ['southeast', 36.06300, -79.76500],
];
const SIGN_NAME = { 'college-hill': 'College Hill', uncg: 'UNCG', westside: 'Friendly', north: 'Battleground', coliseum: 'Coliseum', ncat: 'NC A&T', southeast: 'Southeast' };
const FOOD_POPUP = /food truck|pop-?up|popup|tasting|cookout|food fest/i;
const shortTitle = (t) => (t.length > 38 ? t.slice(0, 37).trimEnd() + '…' : t);

// How busy downtown is (public/activity.js): an estimate from the clock, the weather and what is on.
// ?clock=sat-21:30 (or fri-17:15, sun-10:30, holiday-12:00 ...) previews another time of the week.
const CLOCKQ = parseClock(new URLSearchParams(location.search).get('clock'));
const MOST_OUTSIDE = 70; // people drawn at places and events, however much is going on
let volumes; // NCDOT count stations on the model, once loaded

function buildScene() {
  const time = Date.now(), today = etDate(time);
  const clock = CLOCKQ || clockOf();
  const now = CLOCKQ ? { day: clock.day, min: clock.min } : etNow();
  const wxKind = weather ? (weather.precip === 'storm' ? 'storm' : weather.precip === 'rain' ? 'rain' : weather.precip === 'snow' ? 'snow' : 'clear') : 'clear';
  const scene = {
    wx: wxKind, intensity: weather?.intensity, cloudy: weather?.sky === 'cloudy', fog: !!weather?.fog, windMph: weather?.windMph || 0, windGustMph: weather?.windGustMph || 0, windFromDeg: weather?.windFromDeg ?? null, tempF: weather?.tempF ?? null,
    council: { lit: council.lit, inSession: council.inSession },
    lit: new Map(), strings: new Set(), crowds: [], trucks: [], bubbles: [], focus: [],
    roads: liveRoads(time).filter((e) => e.onModel && !e.upcoming).map((e) => ({ gx: e.gx, gy: e.gy, kind: e.kind, full: !!e.full })),
  };
  // Open restaurants and bars light their storefronts and have people out front at their busy hours.
  const openB = new Set(), shutB = new Set();
  const wxNow = { wx: wxKind, intensity: weather?.intensity, tempF: weather?.tempF ?? null };
  const draws = []; // places that fill the parking around them: { gx, gy, r (model units), occ (share of stalls) }
  let eventsOn = 0;
  for (const p of places) {
    if (p.bid == null) continue;
    if (isOpen(p.week, now)) {
      openB.add(p.bid);
      // a few of its customers are outside: more at its busy hours, fewer in rain or cold
      const n = outside(p.kind, clock, wxNow, p.id.length * 7 + p.gx);
      if (n > 0) scene.crowds.push({ id: p.bid, n });
      if (n > 0) draws.push({ gx: p.gx, gy: p.gy, r: 7, occ: Math.min(0.85, 0.35 + 0.15 * n) });
    } else shutB.add(p.bid);
  }
  for (const id of openB) scene.lit.set(id, 0.9);
  for (const id of shutB) if (!openB.has(id)) scene.lit.set(id, 0.04);
  // Today's items at a place on the model: string lights and a crowd while they're on, a chatter bubble all day.
  for (const it of items) {
    const s = spots.get(it.id);
    if (!s || dayOf(it) !== today || isOver(it, time, today)) continue;
    const on = it.allDay || Date.parse(it.start) - 3600e3 <= time;
    if (it.kind === 'council') continue; // City Hall has its own lights and flag
    if (it.accountType !== 'individual') scene.bubbles.push({ id: s.bid, gx: s.gx, gy: s.gy, text: shortTitle(it.title) });
    if (s.bid != null) scene.focus.push(s.bid);
    if (!on || it.category !== 'event') continue;
    if (FOOD_POPUP.test(it.title) && (s.bid == null || !model.building(s.bid)?.name)) { scene.trucks.push({ gx: s.gx, gy: s.gy }); continue; }
    eventsOn++;
    draws.push({ gx: s.gx, gy: s.gy, r: 16, occ: 0.9 });
    if (s.bid != null) { scene.lit.set(s.bid, 1); scene.strings.add(s.bid); scene.crowds.push({ id: s.bid, n: 8, event: true }); }
    else scene.crowds.push({ gx: s.gx, gy: s.gy, n: 6, event: true });
  }
  scene.focus = [...new Set(scene.focus)].slice(0, 6);
  scene.signs = AREAS.map(([id, lat, lon]) => ({ id, lat, lon, name: SIGN_NAME[id], n: items.filter((it) => it.district === id && !isDowntown(it) && !isOver(it, time, today)).length }));
  scene.bubbles = scene.bubbles.slice(0, 12);
  // Never more people at places than the model can draw smoothly: events keep theirs, the rest thin out evenly.
  const total = scene.crowds.reduce((a, c) => a + c.n, 0);
  if (total > MOST_OUTSIDE) {
    const fixed = scene.crowds.filter((c) => c.event).reduce((a, c) => a + c.n, 0);
    const k = Math.max(0, MOST_OUTSIDE - fixed) / Math.max(1, total - fixed);
    scene.crowds = scene.crowds.map((c) => (c.event ? c : { ...c, n: Math.round(c.n * k) })).filter((c) => c.n > 0);
  }
  if (council.inSession) eventsOn++;
  scene.act = { ...activity(clock, wxNow, eventsOn), draws };
  if (volumes) scene.volumes = volumes;
  return scene;
}

function refreshScene() {
  if (!model) return;
  model.update(buildScene());
  renderAlmanac();
}

// ---------- almanac strip ----------
function skyIcon(night) {
  if (!weather) return night ? 'moon' : 'sun';
  if (weather.precip === 'storm') return 'storm';
  if (weather.precip === 'rain') return 'rain';
  if (weather.precip === 'snow') return 'snow';
  if (weather.fog) return 'fog';
  if (weather.sky === 'cloudy') return 'cloud';
  return night ? 'moon' : 'sun';
}
function renderAlmanac() {
  const now = new Date();
  const st = model.sunTimes();
  const night = st.rise && st.set ? now < st.rise || now > st.set : false;
  const ic = skyIcon(night);
  const wet = ['rain', 'storm', 'snow', 'fog', 'cloud'].includes(ic);
  const temp = weather?.tempF != null ? `${Math.round(weather.tempF)}°` : null;
  const cond = [(weather?.text || '').toLowerCase() || null, weather?.windMph ? `wind ${weather.windMph} mph` : null].filter(Boolean).join(', ');
  $('almanac').replaceChildren(
    el('span', { className: `sky${night && !wet ? ' night' : wet ? ' wet' : ''}` }, icon(ic)),
    el('div', {},
      el('div', { className: 'when' }, model.fmtTime(now), el('small', { textContent: model.ampm(now) })),
      el('div', { className: 'day', textContent: now.toLocaleDateString('en-US', { timeZone: TZ, weekday: 'long', month: 'short', day: 'numeric' }) })),
    temp || cond ? el('div', { className: 'wx' }, temp ? el('b', { textContent: temp }) : null, cond ? el('div', { className: 'cond', textContent: cond }) : null,
      el('div', { className: 'sun' }, el('span', {}, icon('rise'), st.rise ? model.fmtTime(st.rise) : '?'), el('span', {}, icon('set'), st.set ? model.fmtTime(st.set) : '?'))) : null);
}

// ---------- the paper ----------
const KINDS = [
  [/jazz|blues|band|concert|live music|\blive\b|dj\b|bluegrass|karaoke|\bjam\b|symphony|orchestra|choir|hip.?hop|rap|singer|music|showcase/i, 'music', '#d9822b'],
  [/comedy|open mic|poetry|slam|stand.?up|improv/i, 'mic', '#7a4fb0'],
  [/book|reading|author|library|signing/i, 'book', '#3f7f8f'],
  [/movie|film|screening|cinema/i, 'film', '#4a68b0'],
  [/gallery|art\b|arts\b|craft|museum|exhibit|paint/i, 'art', '#c2477a'],
  [/market|vendor|pop.?up shop|bazaar|fair\b/i, 'basket', '#5a9a3c'],
  [/run\b|5k|walk\b|yoga|fitness|ride\b|cycle/i, 'run', '#2e8f6a'],
  [/beer|brew|wine|cocktail|tasting|happy hour/i, 'beer', '#c99a00'],
  [/taco|food|brunch|dinner|lunch|breakfast|truck|bbq|cook|eat/i, 'food', '#b8452f'],
  [/trivia|game|bingo|party|dance|drag|salsa/i, 'star', '#d14a8b'],
];
function kindOf(it) {
  if (it.kind === 'council') return ['hall', '#4a68b0'];
  if (it.category === 'news') return ['news', '#5b4c3e'];
  const k = KINDS.find(([re]) => re.test(it.title));
  return k ? [k[1], k[2]] : ['cal', '#8a5a2b'];
}
const showOnModel = (bid) => model.highlight(bid != null ? model.building(bid) : picked);
function readerNode(tag, key, props, ...kids) {
  const node = el(tag, props, ...kids);
  node.dataset.readerKey = key;
  return node;
}
function itemLi(it, past = false) {
  const civic = it.platform === 'City of Greensboro';
  const when = fmtWhen(it);
  const s = spots.get(it.id);
  const [ic, bg] = kindOf(it);
  const li = readerNode('li', `item:${it.id}`, { className: ['it', past ? 'past' : '', s ? 'go' : ''].join(' ').trim() },
    tile(ic, bg, !!s),
    el('div', { className: 'body' },
      el('div', { className: 't', textContent: it.title }),
      el('div', { className: 'm', textContent: [past ? 'Earlier' : null, when, it.venue].filter(Boolean).join(' · ') }),
      el('div', { className: 'm' },
        civic ? `${it.scheduled === 'usual' ? 'Usual schedule, check the city site' : it.recording ? 'Recording on the City’s YouTube' : it.account || 'City of Greensboro'} ` : `${it.platform} · ${it.account || 'a local post'} `,
        /^https:\/\//.test(it.url) ? ext(it.url, civic ? (/youtube\.com/.test(it.url) ? 'Watch ↗' : 'Details ↗') : 'View post ↗') : null)));
  if (s && s.bid != null) { li.onclick = () => showBuilding(model.building(s.bid), true); li.onmouseenter = () => showOnModel(s.bid); li.onmouseleave = () => showOnModel(null); }
  else if (s) li.onclick = () => model.lookAt({ cx: s.gx, cy: s.gy, hpx: 0 });
  return li;
}
const byStart = (a, b) => (a.start || '9999').localeCompare(b.start || '9999');

// Downtown items under day headings; the far future folds away so the paper stays short.
function dayGroup(d, today) {
  if (!d) return 'Any day';
  const diff = Math.round((Date.parse(d) - Date.parse(today)) / 86400e3);
  if (diff <= 0) return 'Today';
  if (diff === 1) return 'Tomorrow';
  if (diff < 7) return new Date(d + 'T12:00:00Z').toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'long' });
  return 'Later on';
}
function renderDowntown(ended, today) {
  const list = items.filter((it) => isDowntown(it) && it.kind !== 'council');
  const live = list.filter((it) => !ended.has(it)), past = list.filter((it) => ended.has(it));
  const box = $('downtown');
  box.replaceChildren();
  if (!live.length) box.append(el('div', { className: 'sub', textContent: 'Nothing posted for downtown right now.' }));
  const groups = new Map();
  for (const it of live) { const g = dayGroup(dayOf(it), today); if (!groups.has(g)) groups.set(g, []); groups.get(g).push(it); }
  let shown = 0;
  for (const [g, its] of groups) {
    const ul = el('ul', {}, ...its.map((it) => itemLi(it)));
    const key = g === 'Later on' ? 'later' : `day:${dayOf(its[0])}`;
    if (g === 'Later on' || shown > 24) box.append(readerNode('details', key, {}, el('summary', { textContent: `${g} (${its.length})` }), ul));
    else box.append(readerNode('div', key, { className: 'day-h', textContent: g }), ul);
    shown += its.length;
  }
  if (past.length) box.append(readerNode('details', 'earlier', {}, el('summary', { textContent: `Earlier (${past.length})` }), el('ul', {}, ...past.map((it) => itemLi(it, true)))));
}

function renderAround(ended) {
  const names = Object.fromEntries((mapInfo.districts || []).map((d) => [d.id, d.name]));
  names.board = 'All over town'; names.away = 'Out of town';
  const order = ['college-hill', 'uncg', 'westside', 'north', 'coliseum', 'ncat', 'southeast', 'board', 'away'];
  const box = $('aroundList');
  box.replaceChildren(el('div', { className: 'sub', textContent: 'The model covers downtown and the neighbourhood just north of it. Everything else, by area; the signposts at the edge of the model point to each one.' }));
  const rest = items.filter((it) => !isDowntown(it));
  const groups = [...new Set([...order, ...rest.map((it) => it.district)])];
  for (const g of groups) {
    const list = rest.filter((it) => it.district === g);
    const live = list.filter((it) => !ended.has(it));
    if (!list.length) continue;
    const ul = el('ul', {}, ...live.map((it) => itemLi(it)));
    const past = list.filter((it) => ended.has(it));
    if (past.length) ul.append(el('li', {}, readerNode('details', 'earlier', {}, el('summary', { textContent: `Earlier (${past.length})` }), el('ul', {}, ...past.map((it) => itemLi(it, true))))));
    const d = el('details', { className: 'area', id: `area-${g}` }, el('summary', {}, `${names[g] || g} `, el('span', { className: 'n', textContent: `· ${live.length} coming up` })), ul);
    box.append(d);
  }
}

function renderCityHall(meetings, line) {
  const box = $('cityhall');
  box.replaceChildren(
    el('div', { textContent: line ? `${line}. The Melvin Municipal Office Building is lit.` : 'No council meeting today. The Melvin Municipal Office Building lights up on meeting nights.' }),
    meetings.length ? el('ul', {}, ...meetings.map((it) => itemLi(it))) : null);
  const city = model.building('city');
  if (city) box.firstChild.append(' ', readerNode('a', 'show-city', { href: '#', textContent: 'Show me', onclick: (e) => { e.preventDefault(); showBuilding(city, true); } }));
}

function renderRoads(list) {
  list.sort((a, b) => (b.onModel - a.onModel) || (a.upcoming - b.upcoming));
  const ul = $('roads');
  ul.replaceChildren(...list.map((e) => {
    const when = [e.start && e.upcoming ? `from ${fmtWhen({ start: e.start })}` : null, e.end ? `until ${fmtWhen({ start: e.end })}` : null].filter(Boolean).join(' ');
    const li = readerNode('li', `road:${e.id}`, { className: `it${e.onModel ? ' go' : ''}` },
      tile(e.kind === 'crash' ? 'alert' : 'cone', e.kind === 'crash' ? '#c0321f' : e.kind === 'work' ? '#e0662a' : '#b8452f', e.onModel && !e.upcoming),
      el('div', { className: 'body' },
        el('div', { className: 't' }, e.road || 'Road', e.upcoming ? ' (coming up)' : ''),
        el('div', { className: 'm', textContent: e.text }),
        el('div', { className: 'm', textContent: [ROAD_KIND[e.kind], when].filter(Boolean).join(' · ') })));
    if (e.upcoming) li.style.opacity = 0.7;
    if (e.onModel) li.onclick = () => model.lookAt({ cx: e.gx, cy: e.gy, hpx: 0 });
    return li;
  }));
  if (!list.length) ul.append(el('li', { className: 'm', textContent: 'No closures or crashes reported in Greensboro right now.' }));
}

function placeLi(p, hours) {
  const [ic, bg] = BARS.has(p.kind) ? ['beer', '#c99a00'] : p.kind === 'cafe' ? ['coffee', '#8a5a2b'] : ['food', '#b8452f'];
  const li = readerNode('li', `place:${p.id}`, { className: `it${p.bid != null ? ' go' : ''}` },
    tile(ic, bg, p.bid != null),
    el('div', { className: 'body' },
      el('div', { className: 't', textContent: p.name }),
      el('div', { className: 'm', textContent: [KIND_LABEL[p.kind], p.address].filter(Boolean).join(' · ') }),
      el('div', { className: 'm', textContent: p.guessed ? `${hours} (hours not listed, so a guess)` : hours })));
  if (p.bid != null) { li.onclick = () => showBuilding(model.building(p.bid), true); li.onmouseenter = () => showOnModel(p.bid); li.onmouseleave = () => showOnModel(null); }
  return li;
}
function renderEats(open, hours) {
  const box = $('eats');
  if (!eats) { box.replaceChildren(el('div', { className: 'sub', textContent: 'No restaurants and bars yet.' })); return; }
  const bars = open.filter((p) => BARS.has(p.kind));
  box.replaceChildren(
    el('div', { className: 'stat' }, tile('beer', '#c99a00'), el('div', { textContent: `${open.length} of ${places.length} local places downtown are open now, ${bars.length} of them bars. Open ones have their storefronts lit, with people out front at their busy hours.` })),
    readerNode('details', 'open-now', {}, el('summary', { textContent: 'Open now' }), el('ul', {}, ...open.sort((a, b) => a.name.localeCompare(b.name)).map((p) => placeLi(p, hours.get(p))))));
}

const KIND = { house: 'House', detached: 'House', residential: 'House', apartments: 'Apartments', garage: 'Garage', garages: 'Garages',
  shed: 'Shed', roof: 'Shelter', carport: 'Carport', church: 'Church', parking: 'Parking deck', retail: 'Shop', office: 'Offices',
  commercial: 'Commercial building', industrial: 'Industrial building', warehouse: 'Warehouse', grandstand: 'Grandstand', bridge: 'Bridge' };
/** The card at the top of the paper for a building on the model. */
function showBuilding(b, look = false) {
  picked = b;
  model.highlight(b);
  if (b && look) model.lookAt(b);
  renderPaper();
  if (!b) return;
  if (matchMedia('(max-width:900px)').matches) $('card').scrollIntoView({ behavior: 'smooth', block: 'start' });
  else $('paper').scrollTo({ top: 0, behavior: 'smooth' });
}

function renderBuilding(b, here, ps, hours, ended) {
  const box = $('card');
  if (!b) { box.replaceChildren(); return; }
  // every building gets its real name, else who is inside, else its street address; one nobody has on record is
  // called what it is (see tools/model/names.py), never given a made-up name
  const name = b.name || b.label || ps[0]?.name || b.ad || KIND[b.t] || (b.am === 'parking' ? 'Parking deck' : 'Building');
  // who else is inside, from the model's own data, without repeating the title or the places listed below
  const shown = new Set([name, ...ps.map((p) => p.name)].map(norm));
  const inside = (b.tn || []).filter((t) => !shown.has(norm(t)));
  const where = b.ad && b.ad !== name ? b.ad : '';
  const card = readerNode('div', `building:${b.id}`, { className: 'card' },
    el('button', { title: 'Close', ariaLabel: 'Close', onclick: () => showBuilding(null) }, icon('close')),
    el('div', { className: 't', textContent: name }),
    where ? el('div', { className: 'sub', textContent: where }) : null,
    inside.length ? el('div', { className: 'sub', textContent: `Inside: ${inside.join(', ')}` }) : null,
    !here.length && !ps.length ? el('div', { className: 'sub', textContent: 'Nothing posted here right now.' }) : null,
    ps.length ? el('ul', {}, ...ps.map((p) => placeLi(p, hours.get(p)))) : null,
    here.length ? el('ul', {}, ...here.map((it) => itemLi(it, ended.has(it)))) : null);
  box.replaceChildren(card);
}

function readerRef(paper, node) {
  const row = node?.closest('[data-reader-key], [id]');
  if (!row || !paper.contains(row)) return () => null;
  if (row.id) return () => $(row.id);
  const rootId = row.parentElement.closest('[id]').id;
  const selector = `[data-reader-key="${CSS.escape(row.dataset.readerKey)}"]`;
  return () => row.isConnected ? row : $(rootId)?.querySelector(selector);
}

function updatePaper(updates) {
  const paper = $('paper');
  const scroller = matchMedia('(max-width:900px)').matches ? document.scrollingElement : paper;
  const top = scroller.scrollTop;
  const rect = paper.getBoundingClientRect();
  // Keep the same row in view if new content moves it down the page.
  const anchor = top > 0 ? document.elementFromPoint(rect.left + 40, Math.max(0, rect.top) + 4)?.closest('[data-reader-key], [id]') : null;
  const anchorY = anchor?.getBoundingClientRect().top;
  const findAnchor = readerRef(paper, anchor);
  const focused = document.activeElement;
  const findFocus = readerRef(paper, focused);
  const disclosures = [...paper.querySelectorAll('details[open]')].map((d) => readerRef(paper, d));

  for (const update of updates) update();
  for (const find of disclosures) {
    const details = find();
    if (details?.matches('details') && !details.open) details.open = true;
  }
  if (focused && !focused.isConnected) {
    const row = findFocus();
    const focus = row?.matches(focused.tagName) ? row : row?.querySelector(focused.tagName);
    focus?.focus({ preventScroll: true });
  }
  const nextAnchor = findAnchor();
  scroller.scrollTop = nextAnchor?.offsetHeight && nextAnchor !== paper
    ? scroller.scrollTop + nextAnchor.getBoundingClientRect().top - anchorY : top;
}

const paperKeys = new Map();
function renderPaper() {
  const now = Date.now(), today = etDate(now);
  const ended = new Set(items.filter((it) => isOver(it, now, today)));
  // An item can move to Earlier even when the feed is unchanged.
  const itemState = `${itemVersion}:${items.map((it) => ended.has(it) ? '1' : '0').join('')}`;
  const updates = [];
  const queue = (id, key, render) => {
    if (paperKeys.get(id) === key) return;
    updates.push(() => { render(); paperKeys.set(id, key); });
  };
  const setText = (id, text) => queue(id, text, () => { $(id).textContent = text; });

  const when = generatedAt ? hhmm(generatedAt) : null;
  const live = items.length - ended.size;
  setText('status', `${live} things coming up${digests ? `, from ${digests} digest${digests === 1 ? '' : 's'}` : ''}${when ? `. Updated ${when}.` : '.'}`);
  queue('downtown', `${today}:${itemState}`, () => renderDowntown(ended, today));
  queue('aroundList', itemState, () => renderAround(ended));

  const meetings = items.filter((it) => it.kind === 'council' && !ended.has(it)).slice(0, 3);
  const line = councilLine(council);
  queue('cityhall', JSON.stringify([line, meetings]), () => renderCityHall(meetings, line));
  const events = liveRoads(now);
  queue('roads', JSON.stringify(events), () => renderRoads(events));
  const checked = roads.generatedAt ? hhmm(roads.generatedAt) : '';
  setText('roadsSource', roads.source === 'demo' ? 'Demo closures, not live.' : `From NCDOT DriveNC${checked ? `, checked ${checked}` : ''}. Downtown ones are on the model as barrels, cones or a stopped car.`);

  const clock = etNow();
  const open = places.filter((p) => isOpen(p.week, clock));
  const ps = picked ? places.filter((p) => p.bid === picked.id) : [];
  const hours = new Map([...new Set([...open, ...ps])].map((p) => [p, openLine(p, clock)]));
  queue('eats', JSON.stringify(open.map((p) => [p.id, hours.get(p)])), () => renderEats(open, hours));
  const here = picked ? items.filter((it) => spots.get(it.id)?.bid === picked.id).sort((a, b) => ended.has(a) - ended.has(b)) : [];
  queue('card', JSON.stringify([picked?.id, here.map((it) => [it, ended.has(it)]), ps.map((p) => hours.get(p))]), () => renderBuilding(picked, here, ps, hours, ended));

  if (updates.length) updatePaper(updates);
}

// ---------- refresh loops ----------
async function refreshItems() {
  const [data, civic] = await Promise.all([loadJSON('data/items.json', { items: [], digests: 0, generatedAt: null }), loadCivic()]);
  const next = [...(data.items || []), ...(civic.items || [])];
  const content = JSON.stringify(next);
  const changed = itemContent !== content;
  if (changed) {
    items = next.sort(byStart);
    itemContent = content;
    itemVersion++;
  }
  digests = data.digests || 0;
  generatedAt = data.generatedAt || civic.generatedAt;
  council = councilState(items);
  return changed;
}
async function refreshWeather() {
  weather = Q.get('weather') ? previewWeather(Q.get('weather')) : await loadJSON('data/weather.json', null);
  // ?wind=18-30@230 previews a wind: 18 mph gusting 30, from 230 degrees (south-west)
  const wq = /^(\d+)(?:-(\d+))?@(\d+)$/.exec(Q.get('wind') || '');
  if (wq) weather = { ...(weather || previewWeather('clear')), windMph: +wq[1], windGustMph: +(wq[2] || wq[1]), windFromDeg: +wq[3] };
  renderAlerts();
}
async function refreshRoads() {
  roads = Q.get('roads') === 'demo' ? { events: DEMO_ROADS, source: 'demo', generatedAt: new Date().toISOString() } : await loadJSON('data/roads.json', { events: [] });
}

// ---------- boot ----------
const geometry = Promise.all([loadJSON('model/downtown.json'), loadJSON('data/map.json', { districts: [] }), loadJSON('data/eats.json', null), loadJSON('model/trees.json', null), loadJSON('model/house.json', null), loadJSON('model/details.json', null), loadJSON('model/roofs.json', null), loadJSON('model/yards.json', null), loadJSON('parade.json', null)]);
const readings = Promise.all([refreshItems(), refreshWeather(), refreshRoads()]);
const [map, info, eatsData, trees, home, details, roofs, yards, parade] = await geometry;
mapInfo = { ...map, districts: info.districts };
eats = eatsData;
placer = makePlacer(map, eats?.places || []);
model = startModel({
  canvas: $('village'),
  map,
  trees,
  home,
  roofs,
  yards,
  details,
  parade,
  onPick: (b) => {
    if (b && (b.special === 'home' || b.special === 'homeshed')) { location.href = 'house.html'; return; } // the close-up of the house up the street
    if (b && b.sign) {
      const d = $(`area-${b.sign}`);
      if (d) { d.open = true; d.classList.remove('flash'); void d.offsetWidth; d.classList.add('flash'); }
      (d || $('around')).scrollIntoView({ behavior: 'smooth', block: 'start' });
      return;
    }
    showBuilding(b);
  },
  onHover: (b) => { $('village').style.cursor = b ? 'pointer' : 'grab'; },
  onView: () => syncTools(),
});
// ---------- controls on the model ----------
function syncTools() { $('zin').disabled = !model.canZoom(1); $('zout').disabled = !model.canZoom(-1); }
$('zin').onclick = () => { model.zoomIn(); syncTools(); };
$('zout').onclick = () => { model.zoomOut(); syncTools(); };
$('home').onclick = () => model.home();
$('tohouse').onclick = () => model.lookHome();
// The name tags stay how the visitor left them; ?labels in the address turns them on for a shared link.
function setLabels(on, keep) { $('labels').setAttribute('aria-pressed', on); model.setLabels(on); if (keep) try { localStorage.setItem('gso-labels', on ? '1' : '0'); } catch { /* private window */ } }
$('labels').onclick = (e) => setLabels(e.currentTarget.getAttribute('aria-pressed') !== 'true', true);
{ let on = new URLSearchParams(location.search).has('labels'); try { on = on || localStorage.getItem('gso-labels') === '1'; } catch { /* private window */ } if (on) setLabels(true); }
$('fold').onclick = (e) => { const on = $('app').classList.toggle('folded'); e.currentTarget.setAttribute('aria-pressed', on); e.currentTarget.title = on ? 'Bring the paper back' : 'Fold the paper away'; };
new ResizeObserver(syncTools).observe($('village'));
// the hint goes once someone has had a look around, or after a while
if (matchMedia('(pointer:coarse)').matches) $('hint').textContent = 'Drag to look around · pinch to zoom · tap a building';
const dropHint = () => $('hint').classList.add('gone');
$('village').addEventListener('pointerdown', dropHint, { once: true });
setTimeout(dropHint, 12e3);
placeOnModel();
await readings;
placeItems();
// Average daily traffic at NCDOT's count stations (scripts/fetch-traffic-volumes.mjs). Without the file the model
// uses a figure typical of each street's class.
loadJSON('data/traffic-volumes.json').then((v) => {
  if (!v?.stations?.length) return;
  volumes = v.stations.map((s) => { const [gx, gy] = toGrid(mapInfo, s.lat, s.lon); return { gx, gy, aadt: s.aadt }; }).filter((s) => inModel(mapInfo, s.gx, s.gy));
  refreshScene();
});
refreshScene();
renderPaper();

setInterval(async () => { if (await refreshItems()) placeItems(); refreshScene(); renderPaper(); }, 60e3);
setInterval(async () => { await refreshWeather(); refreshScene(); }, 5 * 60e3);
setInterval(async () => { await refreshRoads(); refreshScene(); renderPaper(); }, 5 * 60e3);
setInterval(() => { council = councilState(items); refreshScene(); renderAlerts(); }, 30e3); // opening hours and council state turn over by the clock
