// SCOUT の店一覧の並べ替え（2026-12-17）: sortShops を画面のファイルから取り出して確かめる
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const html = fs.readFileSync(path.join(__dirname, '..', 'saleslog-internal.html'), 'utf8').replace(/\r\n/g, '\n');
const src = html.match(/function sortShops\([\s\S]*?\n}\n/)[0];
const sortShops = new Function('distMeters', src + 'return sortShops;')((a, b, c, d) => Math.hypot(a - c, b - d));

const S = (id, lastVisit, lastReaction, lat) => ({ id, lastVisit, lastReaction, lat: lat === undefined ? null : lat, lng: lat === undefined ? null : 0 });
const shops = [S('a', '2026-09-03', 'B', 3), S('b', '', '', 1), S('c', '2026-12-10', 'A'), S('d', '2026-10-01', 'A', 2), S('e', '2026-11-01', '', 0)];
const ids = (mode, gps) => sortShops(shops, mode, gps).map((s) => s.id).join('');

test('訪問が新しい順: 未訪問は後ろ', () => assert.equal(ids('recent'), 'cedab'));
test('訪問が古い順: 未訪問は後ろ', () => assert.equal(ids('oldest'), 'adecb'));
test('反応がいい順: 同じ反応は新しい訪問が先・反応なしは後ろ', () => assert.equal(ids('react'), 'cdaeb'));
test('近い順: 場所の無い店は後ろ', () => assert.equal(ids('near', { lat: 0, lng: 0 }), 'ebdac'));
test('近い順: 現在地が無い間は届いた順のまま', () => assert.equal(ids('near', null), 'abcde'));
test('元の一覧は書き換えない', () => { ids('recent'); assert.equal(shops.map((s) => s.id).join(''), 'abcde'); });
