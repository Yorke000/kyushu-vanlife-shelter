#!/usr/bin/env node
/* =========================================================================
 * データ生成スクリプト
 *   node scripts/build-data.mjs            … 全部作り直す
 *   node scripts/build-data.mjs shelters   … 避難場所だけ
 *   node scripts/build-data.mjs michinoeki … 道の駅だけ
 *   node scripts/build-data.mjs areas      … 気象庁の区域表だけ
 *
 * 出典
 *   避難場所 : 国土地理院「指定緊急避難場所データ」(地理院タイル skhb01/02/03/07)
 *   道の駅   : OpenStreetMap contributors (ODbL) / Overpass API
 *   区域表   : 気象庁 bosai/common/const/area.json
 * ====================================================================== */
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'data');
const UA = 'shelter-map-prototype/0.2';

const PREFS = {
  '40': '福岡県', '41': '佐賀県', '42': '長崎県', '43': '熊本県',
  '44': '大分県', '45': '宮崎県', '46': '鹿児島県'
};
const PREF_BY_NAME = Object.fromEntries(Object.entries(PREFS).map(([c, n]) => [n, c]));

/* 災害種別フラグ（アプリ側 app.js の HZ と一致させること） */
const FLAG = { disaster1: 1, disaster2: 2, disaster3: 4, disaster7: 8, disaster4: 16, disaster5: 32 };
/* 台風に関係する種別のタイルだけ取る: 洪水 / 土砂 / 高潮 / 内水氾濫 */
const LAYERS = ['skhb01', 'skhb02', 'skhb03', 'skhb07'];
/* 九州7県（対馬〜与論）を覆う z10 タイル範囲 */
const Z = 10, X0 = 876, X1 = 888, Y0 = 406, Y1 = 433;

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function fetchRetry(url, opt = {}, tries = 4) {
  let lastErr;
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(url, { ...opt, headers: { 'User-Agent': UA, ...(opt.headers || {}) }, signal: AbortSignal.timeout(opt.timeout || 30000) });
      if (res.status === 404) return null;
      if (res.ok) return res;
      lastErr = new Error(`HTTP ${res.status} ${url}`);
    } catch (e) { lastErr = e; }
    await sleep(800 * 2 ** i);
  }
  throw lastErr;
}

async function pool(items, n, fn) {
  let i = 0, done = 0;
  const workers = Array.from({ length: n }, async () => {
    while (i < items.length) {
      const it = items[i++];
      await fn(it);
      if (++done % 200 === 0) console.log(`  … ${done}/${items.length}`);
    }
  });
  await Promise.all(workers);
}

/* ------------------------------------------------------------------ */
async function buildShelters() {
  console.log('[shelters] 地理院タイルを取得');
  const jobs = [];
  for (const layer of LAYERS)
    for (let x = X0; x <= X1; x++)
      for (let y = Y0; y <= Y1; y++) jobs.push({ layer, x, y });

  const sites = new Map();
  let tiles = 0, skippedPref = 0;
  const otherPrefs = new Map();

  await pool(jobs, 6, async ({ layer, x, y }) => {
    const res = await fetchRetry(`https://cyberjapandata.gsi.go.jp/xyz/${layer}/${Z}/${x}/${y}.geojson`);
    if (!res) return;
    let gj;
    try { gj = await res.json(); } catch { return; }
    tiles++;
    for (const f of gj.features || []) {
      const p = f.properties || {};
      const [lng, lat] = f.geometry?.coordinates || [];
      if (typeof lat !== 'number' || typeof lng !== 'number') continue;
      const addr = String(p.address || '').trim();
      const prefName = Object.keys(PREF_BY_NAME).find(n => addr.startsWith(n));
      if (!prefName) {
        skippedPref++;
        const k = addr.slice(0, 3);
        otherPrefs.set(k, (otherPrefs.get(k) || 0) + 1);
        continue;
      }
      let flags = 0;
      for (const [k, bit] of Object.entries(FLAG)) if (p[k]) flags |= bit;
      const name = String(p.name || '').trim();
      if (!name) continue;
      const key = `${name}|${lat.toFixed(5)}|${lng.toFixed(5)}`;
      const prev = sites.get(key);
      if (prev) { prev.flags |= flags; continue; }
      sites.set(key, {
        pref: PREF_BY_NAME[prefName],
        lat: +lat.toFixed(6), lng: +lng.toFixed(6),
        name, addr: addr.slice(prefName.length),
        flags, remarks: String(p.remarks || '').trim().slice(0, 80)
      });
    }
  });

  const byPref = {};
  for (const s of sites.values()) (byPref[s.pref] ||= []).push(s);
  const counts = {};
  for (const [code, list] of Object.entries(byPref)) {
    list.sort((a, b) => a.lat - b.lat || a.lng - b.lng);
    // コンパクトな配列形式: [lat, lng, name, addr, flags, remarks]
    const rows = list.map(s => s.remarks
      ? [s.lat, s.lng, s.name, s.addr, s.flags, s.remarks]
      : [s.lat, s.lng, s.name, s.addr, s.flags]);
    await writeFile(join(OUT, `shelters-${code}.json`), JSON.stringify(rows));
    counts[code] = rows.length;
  }
  console.log(`[shelters] タイル ${tiles} 枚 / ${sites.size} 件`, counts);
  console.log(`[shelters] 九州7県以外として除外: ${skippedPref} 件`, [...otherPrefs].sort((a, b) => b[1] - a[1]).slice(0, 8));
  return counts;
}

/* ------------------------------------------------------------------ */
const OVERPASS = ['https://overpass-api.de/api/interpreter'];

async function overpass(query) {
  let lastErr;
  for (let round = 0; round < 3; round++) {
    for (const ep of OVERPASS) {
      try {
        const res = await fetch(ep, {
          method: 'POST',
          headers: { 'User-Agent': UA, 'Content-Type': 'application/x-www-form-urlencoded' },
          body: 'data=' + encodeURIComponent(query),
          signal: AbortSignal.timeout(120000)
        });
        if (res.ok) {
          const text = await res.text();
          if (text.trimStart().startsWith('{')) return JSON.parse(text);
          lastErr = new Error('non-JSON response from ' + ep);
        } else lastErr = new Error(`HTTP ${res.status} from ${ep}`);
      } catch (e) { lastErr = e; }
      console.log('  overpass retry:', String(lastErr.message || lastErr).slice(0, 80));
      await sleep(4000 * (round + 1));
    }
  }
  throw lastErr;
}

async function buildMichinoeki() {
  console.log('[michinoeki] OpenStreetMap から取得');
  // 県ごとの area クエリは重いので、九州を覆う矩形で1回だけ問い合わせる
  // 混雑で失敗しやすいので、保存済みの応答を OVERPASS_JSON=path で渡すこともできる
  const d = process.env.OVERPASS_JSON
    ? JSON.parse(await readFile(process.env.OVERPASS_JSON, 'utf8'))
    : await overpass('[out:json][timeout:90];nwr["name"~"^道の駅"](26.9,128.2,34.8,132.2);out center tags;');

  // 県の割り当て用に、取得済みの避難場所（最寄りの1件の県）を使う
  const ref = [];
  for (const code of Object.keys(PREFS)) {
    try { for (const r of JSON.parse(await readFile(join(OUT, `shelters-${code}.json`), 'utf8'))) ref.push([r[0], r[1], code]); }
    catch { throw new Error('先に shelters を生成してください'); }
  }
  const nearestPref = (lat, lng) => {
    let best = Infinity, code = null;
    const k = Math.cos(lat * Math.PI / 180);
    for (const [a, b, c] of ref) {
      const dy = a - lat, dx = (b - lng) * k, dd = dx * dx + dy * dy;
      if (dd < best) { best = dd; code = c; }
    }
    return { code, km: Math.sqrt(best) * 111.2 };
  };

  const groups = new Map();
  for (const e of d.elements || []) {
    const lat = e.lat ?? e.center?.lat, lng = e.lon ?? e.center?.lon;
    if (typeof lat !== 'number') continue;
    let name = String(e.tags?.name || '');
    if (/営業終了|閉鎖|閉店|跡/.test(name)) continue;
    // 「道の駅 ○○;温泉名」「道の駅○○ 駐車場」「道の駅○○前(バス停)」などを本体名に寄せる
    name = name.split(/[;；:：]/)[0].replace(/[「」『』]/g, '').replace(/[\s　]+/g, ' ').trim()
      .replace(/\s*(第\s*[0-9０-９一二三]+\s*)?(駐車場|公衆トイレ|トイレ|便所|情報館|情報コーナー|物産館|直売所|売店|レストラン|マップ|案内図|案内板|入口|前|[PＰ])$/u, '')
      .replace(/^道の駅\s*/, '').trim();
    if (name.length < 2) continue;
    const key = name.replace(/\s+/g, '');
    const g = groups.get(key) || { name, lat: 0, lng: 0, n: 0, area: false };
    const isArea = e.type !== 'node';           // 面（敷地・建物）を点（バス停など）より優先
    if (isArea && !g.area) { g.lat = 0; g.lng = 0; g.n = 0; g.area = true; }
    if (isArea === g.area) { g.lat += lat; g.lng += lng; g.n++; }
    groups.set(key, g);
  }

  // 表記ゆれ（「阿久根」「あくね」、付属施設名など）を位置でまとめる: 500m以内は同じ駅とみなす
  const cands = [...groups.values()]
    .map(g => ({ ...g, name: g.name.replace(/^[・\s]+/, ''), lat: g.lat / g.n, lng: g.lng / g.n }))
    .filter(g => g.name.length >= 2 && !/^[0-9０-９A-Za-z]+$/.test(g.name))
    .sort((a, b) => (b.area - a.area) || (b.n - a.n) || (b.name.length - a.name.length));
  const merged = [];
  for (const g of cands) {
    const k = Math.cos(g.lat * Math.PI / 180);
    const dup = merged.some(m => Math.hypot(m.lat - g.lat, (m.lng - g.lng) * k) * 111.2 < 0.5);
    if (!dup) merged.push(g);
  }

  const rows = [];
  let dropped = 0;
  for (const g of merged) {
    const { lat, lng } = g;
    // 矩形に入り込む山口・島根・愛媛を除外
    const outside = (lat > 34.0 && lng > 130.75) || (lat > 33.9 && lng > 131.05) || (lat > 33.25 && lng > 131.9);
    const np = nearestPref(lat, lng);
    if (outside || np.km > 30) { dropped++; continue; }
    rows.push([+lat.toFixed(6), +lng.toFixed(6), '道の駅 ' + g.name, np.code]);
  }
  rows.sort((a, b) => a[3].localeCompare(b[3]) || a[0] - b[0]);
  await writeFile(join(OUT, 'michinoeki.json'), JSON.stringify(rows));
  const per = {};
  for (const r of rows) per[PREFS[r[3]]] = (per[PREFS[r[3]]] || 0) + 1;
  console.log(`[michinoeki] ${rows.length} 駅（九州外として除外 ${dropped}）`, per);
  return rows.length;
}

/* ------------------------------------------------------------------ */
async function buildAreas() {
  console.log('[areas] 気象庁の区域表を取得');
  const res = await fetchRetry('https://www.jma.go.jp/bosai/common/const/area.json');
  const a = await res.json();
  const offices = {}, class10 = {}, class20 = {};
  for (const [code, o] of Object.entries(a.offices)) {
    if (!PREFS[code.slice(0, 2)]) continue;
    offices[code] = { name: o.name, office: o.officeName };
    for (const c10 of o.children || []) class10[c10] = { name: a.class10s[c10]?.name || '', office: code };
  }
  for (const [code, c20] of Object.entries(a.class20s)) {
    const c15 = a.class15s[c20.parent];
    const c10 = c15?.parent;
    if (!c10 || !class10[c10]) continue;
    class20[code] = [c20.name, c10];
  }
  await writeFile(join(OUT, 'areas.json'), JSON.stringify({ offices, class10, class20 }));
  console.log(`[areas] 予報区 ${Object.keys(offices).length} / 一次細分 ${Object.keys(class10).length} / 市町村等 ${Object.keys(class20).length}`);
}

/* ------------------------------------------------------------------ */
/* 指定河川洪水予報の対象河川（気象庁キキクルの地図用データ）。九州分だけ、線を約100mに間引いて持つ */
async function buildRivers() {
  console.log('[rivers] 気象庁の指定河川データを取得');
  const res = await fetchRetry('https://www.jma.go.jp/bosai/jmatile/data/map/none/none/none/surf/designated_river/data.geojson');
  const gj = await res.json();
  const rows = [];
  for (const f of gj.features || []) {
    const g = f.geometry, p = f.properties || {};
    if (!g || !p.riverCode) continue;
    const lines = g.type === 'LineString' ? [g.coordinates] : g.type === 'MultiLineString' ? g.coordinates : [];
    let sx = 0, sy = 0, n = 0;
    for (const l of lines) for (const c of l) { sx += c[0]; sy += c[1]; n++; }
    if (!n) continue;
    const cx = sx / n, cy = sy / n;
    if (!(cx > 128 && cx < 132.1 && cy > 26 && cy < 34.0)) continue;      // 九州・奄美の範囲
    const segs = [];
    for (const l of lines) {
      const out = [];
      for (const c of l) {
        const q = [Math.round(c[1] * 1000) / 1000, Math.round(c[0] * 1000) / 1000];
        const last = out[out.length - 1];
        if (!last || last[0] !== q[0] || last[1] !== q[1]) out.push(q);
      }
      if (out.length > 1) segs.push(out);
    }
    if (segs.length) rows.push([p.riverCode, p.fcstAreaNameJP || '', p.type === 'nation' ? 'n' : 'p', segs]);
  }
  rows.sort((a, b) => a[0].localeCompare(b[0]));
  await writeFile(join(OUT, 'rivers.json'), JSON.stringify(rows));
  console.log(`[rivers] ${rows.length} 河川`);
  return rows.length;
}

/* ------------------------------------------------------------------ */
const what = process.argv[2] || 'all';
await mkdir(OUT, { recursive: true });

let meta = {};
try { meta = JSON.parse(await readFile(join(OUT, 'meta.json'), 'utf8')); } catch {}
const today = new Date().toISOString().slice(0, 10);

if (what === 'all' || what === 'areas') { await buildAreas(); meta.areasBuilt = today; }
if (what === 'all' || what === 'shelters') { meta.shelterCounts = await buildShelters(); meta.sheltersBuilt = today; }
if (what === 'all' || what === 'michinoeki') {
  try { meta.michinoekiCount = await buildMichinoeki(); meta.michinoekiBuilt = today; }
  catch (e) { console.error('[michinoeki] 取得失敗（あとで `node scripts/build-data.mjs michinoeki` を再実行）:', e.message); process.exitCode = 2; }
}
if (what === 'all' || what === 'rivers') {
  try { meta.riverCount = await buildRivers(); meta.riversBuilt = today; }
  catch (e) { console.error('[rivers] 取得失敗（あとで `node scripts/build-data.mjs rivers` を再実行）:', e.message); process.exitCode = 2; }
}
meta.prefs = PREFS;
await writeFile(join(OUT, 'meta.json'), JSON.stringify(meta, null, 1));
console.log('done', meta);
