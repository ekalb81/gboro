import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { etAt, etDay, pickParade, buildRoute, lineup, unitAt, SPEED, GAP, offRoute } from '../public/parade.js';

const cfg = JSON.parse(readFileSync(new URL('../public/parade.json', import.meta.url)));
const map = JSON.parse(readFileSync(new URL('../public/model/downtown.json', import.meta.url)));

test('parade times are Greensboro times', () => {
  assert.equal(etAt('2026-12-05', '11:00').toISOString(), '2026-12-05T16:00:00.000Z');
  assert.equal(etDay(new Date('2026-12-06T04:30:00Z')), '2026-12-05');
});

test('the season picks the parade, outside it nothing', () => {
  assert.equal(pickParade(cfg, '2026-12-05')?.date, '2026-12-05');
  assert.ok(pickParade(cfg, '2026-12-24'));
  assert.equal(pickParade(cfg, '2026-10-01'), null);
});

test('every parade route follows its streets end to end', () => {
  for (const p of cfg.parades) {
    const r = buildRoute(map, p.route);
    assert.ok(r, p.date);
    const m = r.L * map.M;
    assert.ok(m > 1000 && m < 1800, `route is ${m} m`); // Greene, Market and Church: about 1.3 km
    // no jumps: consecutive points are along a street, not across town
    for (let i = 1; i < r.p.length; i++) assert.ok(Math.hypot(r.p[i][0] - r.p[i - 1][0], r.p[i][1] - r.p[i - 1][1]) < 15);
    // it passes the Greene and Market corner (the stage)
    const [lat, lon] = p.stage, G = map.GEO;
    assert.ok(offRoute(r, (lon - G.west) * G.mPerDegLon / map.M, (G.north - lat) * G.mPerDegLat / map.M) < .3);
  }
});

test('Santa is last and finishes as the parade ends', () => {
  const p = cfg.parades[0], r = buildRoute(map, p.route), m = r.L * map.M, mins = 90;
  const u = lineup(m, mins);
  assert.equal(u[0], 'police');
  assert.equal(u.at(-1), 'santa');
  const santaAtEnd = unitAt(u.length - 1, mins * 60);
  assert.ok(santaAtEnd >= m && santaAtEnd < m + GAP, `santa at ${santaAtEnd} of ${m}`);
  assert.ok(SPEED < 1.2);
});
