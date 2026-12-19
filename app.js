'use strict';
/* =========================================================================
 * 九州バンライフ 台風避難ナビ
 *
 *  避難場所 : 国土地理院 指定緊急避難場所データ（data/shelters-*.json に同梱）
 *  道の駅   : OpenStreetMap（data/michinoeki.json に同梱）
 *  地図     : 地理院タイル（淡色地図）＋ ハザードマップポータルの重ね合わせ
 *  気象     : 気象庁 防災情報JSON（警報・注意報 / 天気予報 / 台風 / キキクル / 指定河川の氾濫警報）
 *  風予報   : Open-Meteo（数値予報モデル）
 *  標高・住所: 国土地理院 標高API / 逆ジオコーダ
 * ====================================================================== */

/* ---------------- 定数 ---------------- */
const JMA = 'https://www.jma.go.jp/bosai/';
const PREFS = { '40': '福岡県', '41': '佐賀県', '42': '長崎県', '43': '熊本県', '44': '大分県', '45': '宮崎県', '46': '鹿児島県' };
const OFFICES = {
  '400000': '福岡県', '410000': '佐賀県', '420000': '長崎県', '430000': '熊本県',
  '440000': '大分県', '450000': '宮崎県', '460100': '鹿児島県', '460040': '奄美地方'
};
/* 災害種別フラグ（scripts/build-data.mjs の FLAG と一致） */
const HZ = [
  { id: 'flood', bit: 1, label: '洪水' },
  { id: 'land', bit: 2, label: '土砂' },
  { id: 'tide', bit: 4, label: '高潮' },
  { id: 'inland', bit: 8, label: '内水' }
];
/* 気象庁 警報・注意報コード（令和8年〜の新体系）: [名称, 重さ, 警戒レベル相当か] */
const WCODE = {
  '33': ['大雨特別警報', 5, 1], '43': ['大雨危険警報', 4, 1], '03': ['大雨警報', 3, 1], '10': ['大雨注意報', 2, 1],
  '39': ['土砂災害特別警報', 5, 1], '49': ['土砂災害危険警報', 4, 1], '09': ['土砂災害警報', 3, 1], '29': ['土砂災害注意報', 2, 1],
  '38': ['高潮特別警報', 5, 1], '48': ['高潮危険警報', 4, 1], '08': ['高潮警報', 3, 1], '19': ['高潮注意報', 2, 1],
  '35': ['暴風特別警報', 5, 0], '05': ['暴風警報', 3, 0], '15': ['強風注意報', 2, 0],
  '32': ['暴風雪特別警報', 5, 0], '02': ['暴風雪警報', 3, 0], '13': ['風雪注意報', 2, 0],
  '36': ['大雪特別警報', 5, 0], '06': ['大雪警報', 3, 0], '12': ['大雪注意報', 2, 0],
  '37': ['波浪特別警報', 5, 0], '07': ['波浪警報', 3, 0], '16': ['波浪注意報', 2, 0],
  '14': ['雷注意報', 2, 0], '17': ['融雪注意報', 2, 0], '20': ['濃霧注意報', 2, 0], '21': ['乾燥注意報', 2, 0],
  '22': ['なだれ注意報', 2, 0], '23': ['低温注意報', 2, 0], '24': ['霜注意報', 2, 0], '25': ['着氷注意報', 2, 0], '26': ['着雪注意報', 2, 0]
};
/* 台風時の行動判断に効く種別（乾燥・霜などは診断の色に影響させない） */
const STORM_CODES = new Set(['33', '43', '03', '10', '39', '49', '09', '29', '38', '48', '08', '19', '35', '05', '15', '37', '07', '16']);
const LEVEL_NAME = { 5: '特別警報', 4: '危険警報', 3: '警報', 2: '注意報', 0: '発表なし' };

const HAZARD_TILES = {
  flood: ['https://disaportaldata.gsi.go.jp/raster/01_flood_l2_shinsuishin_data/{z}/{x}/{y}.png'],
  tide: ['https://disaportaldata.gsi.go.jp/raster/03_hightide_l2_shinsuishin_data/{z}/{x}/{y}.png'],
  land: [
    'https://disaportaldata.gsi.go.jp/raster/05_dosekiryukeikaikuiki/{z}/{x}/{y}.png',
    'https://disaportaldata.gsi.go.jp/raster/05_kyukeishakeikaikuiki/{z}/{x}/{y}.png',
    'https://disaportaldata.gsi.go.jp/raster/05_jisuberikeikaikuiki/{z}/{x}/{y}.png'
  ]
};
const LAND_NAMES = ['土石流', '急傾斜地の崩壊', '地すべり'];
/* 浸水深の凡例色（重ねるハザードマップ）: [RGB, 表示, 段階] */
const DEPTH = [
  [[247, 245, 169], '0.5m未満', 1], [[255, 216, 192], '0.5〜3m', 2], [[255, 183, 183], '3〜5m', 3],
  [[255, 145, 145], '5〜10m', 4], [[242, 133, 201], '10〜20m', 5], [[220, 122, 220], '20m以上', 6]
];
/* キキクル（危険度分布）の色 → 警戒レベル相当。白は「色なし」扱い */
const RISK_COLORS = [[[242, 231, 0], 2], [[255, 40, 0], 3], [[170, 0, 170], 4], [[12, 0, 12], 5], [[255, 255, 255], 0]];
const RISK_NAME = { 0: 'なし', 2: '注意（レベル2相当）', 3: '警戒（レベル3相当）', 4: '危険（レベル4相当）', 5: '災害切迫（レベル5相当）' };
const RISK_LINE = { 2: '#e9b100', 3: '#ff2800', 4: '#aa00aa', 5: '#0c000c' };
/* 指定河川の洪水予報（令和8年〜の名称） */
const RIVER_LEVEL = { 2: '氾濫注意報', 3: '氾濫警報', 4: '氾濫危険警報', 5: '氾濫特別警報' };

/* 公式情報へのリンク（2026-12 に到達を確認） */
const PREF_PORTAL = {
  '40': 'https://www.bousai.pref.fukuoka.jp/', '41': 'https://www.pref.saga.lg.jp/bousai/', '42': 'https://www.bousai.pref.nagasaki.jp/',
  '43': 'https://portal.bousai.pref.kumamoto.jp/', '44': 'https://www.pref.oita.jp/site/bosaiportal/', '45': 'https://www.pref.miyazaki.lg.jp/bosai/',
  '46': 'https://www.pref.kagoshima.jp/bosai/index.html'
};
const evacUrl = pref => `https://crisis.yahoo.co.jp/evacuation/${pref}/`;
const ROAD_LINKS = [
  ['道路交通情報（JARTIC）', 'https://www.jartic.or.jp/'], ['高速道路（iHighway）', 'https://ihighway.jp/pcsite/'],
  ['国道の通行規制（国土交通省）', 'https://www.road-info-prvs.mlit.go.jp/roadinfo/pc/']
];
const FERRY_LINKS = [
  ['桜島フェリー（鹿児島⇔桜島）', 'https://www.city.kagoshima.lg.jp/sakurajima-ferry/'], ['九商フェリー（熊本⇔島原）', 'https://www.kyusho-ferry.co.jp/'],
  ['熊本フェリー（熊本⇔島原）', 'https://www.kumamotoferry.co.jp/'], ['有明フェリー（長洲⇔多比良）', 'https://www.ariake-ferry.com/'],
  ['国道九四フェリー（佐賀関⇔三崎）', 'https://www.koku94.jp/'], ['九州商船（長崎・佐世保⇔五島）', 'https://kyusho.co.jp/'],
  ['フェリー屋久島2（鹿児島⇔屋久島）', 'https://ferryyakusima2.com/'], ['マルエーフェリー（鹿児島⇔奄美・沖縄）', 'https://www.aline-ferry.com/'],
  ['マリックスライン（鹿児島⇔奄美・沖縄）', 'https://www.marix-line.co.jp/']
];
const CAT_LABEL = { school: '学校', park: '公園・運動施設', gym: '体育館・ホール', gov: '役所・支所', hall: '公民館・集会所', temple: '寺社', other: 'その他', michi: '道の駅' };
const DEMO = new URLSearchParams(location.search).get('demo') === 'typhoon';

/* ---------------- 状態 ---------------- */
const S = {
  items: [], filtered: [], byId: new Map(), areas: null, meta: null, dataError: null,
  f: { hz: '', vehicle: false, fav: false, pref: '' },
  layers: Object.assign({ flood: false, tide: false, land: false, kland: false, kinund: false, tracks: false, michi: true }, lsGet('kvs.layers.v1', {})),
  favs: lsGet('kvs.fav.v1', {}),
  checks: lsGet('kvs.check.v1', {}),
  origin: null,            // {lat, lng, src:'gps'|'pin'}
  sel: null, listLimit: 30, tab: 'list',
  spot: null, spotSeq: 0,
  wx: { byOffice: {}, at: 0, ok: false, loading: true },
  tcs: [], tcLoaded: false, tracks: null,
  rivers: [], riverByCode: new Map(),                                   // 指定河川（同梱データ）
  risk: { ok: false, loading: true, base: '', at: 0, rivers: null }     // キキクルの最新時刻と、発表中の河川
};
let map, canvasR, markerLayer, selLayer, originLayer, tcLayer, trackLayer, riverLayer;
const tileLayers = {};

/* ---------------- 小物 ---------------- */
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function lsGet(k, d) { try { const v = JSON.parse(localStorage.getItem(k)); return v ?? d; } catch { return d; } }
function lsSet(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* 保存できない環境では黙って続行 */ } }

async function getJSON(url, ms = 12000) {
  const c = new AbortController();
  const t = setTimeout(() => c.abort(), ms);
  try {
    const r = await fetch(url, { signal: c.signal });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return await r.json();
  } finally { clearTimeout(t); }
}

function distKm(a, b, c, d) {
  const R = 6371, rad = Math.PI / 180;
  const dLat = (c - a) * rad, dLng = (d - b) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a * rad) * Math.cos(c * rad) * Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}
function compass(a, b, c, d) {
  const rad = Math.PI / 180, dl = (d - b) * rad;
  const y = Math.sin(dl) * Math.cos(c * rad);
  const x = Math.cos(a * rad) * Math.sin(c * rad) - Math.sin(a * rad) * Math.cos(c * rad) * Math.cos(dl);
  return ['北', '北東', '東', '南東', '南', '南西', '西', '北西'][Math.round(Math.atan2(y, x) / rad / 45 + 8) % 8];
}
const fmtDist = km => km < 1 ? Math.round(km * 100) * 10 + ' m' : km < 10 ? km.toFixed(1) + ' km' : Math.round(km) + ' km';
function fmtTime(v) {
  const d = new Date(v);
  if (isNaN(d)) return '';
  return `${d.getDate()}日${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}
function fmtDayHour(v) { const d = new Date(v); return isNaN(d) ? '' : `${d.getDate()}日${d.getHours()}時`; }

let toastTimer;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg; t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 3000);
}

/* ---------------- 施設の分類と車向きの判定 ---------------- */
function categorize(name) {
  if (/小学校|中学校|高校|高等学校|学校|大学|学園|高専|幼稚園|保育|こども園/.test(name)) return 'school';
  if (/公園|運動場|グラウンド|グランド|球場|競技場|広場|スポーツ|陸上|多目的/.test(name)) return 'park';
  if (/体育館|アリーナ|武道館|ドーム|文化センター|文化会館|市民会館|町民会館|ホール|総合センター|体育センター/.test(name)) return 'gym';
  if (/役場|役所|支所|庁舎|出張所|行政センター/.test(name)) return 'gov';
  if (/公民館|集会所|集会場|集会施設|コミュニティ|センター|会館|分館|交流|研修|自治/.test(name)) return 'hall';
  if (/寺$|寺院|神社|教会/.test(name)) return 'temple';
  return 'other';
}
/* lvl 3: 確度が高い / 2: 駐車しやすい / 1: 名称からの推定 / 0: 情報なし / -1: 自分でNGと記録 */
function vehicleInfo(s) {
  const fav = S.favs[s.key];
  if (fav?.big === 'ok') return { lvl: 3, text: '大型車OK（自分で確認）' };
  if (fav?.big === 'ng') return { lvl: -1, text: '大型車NG（自分で確認）' };
  if (/車中泊/.test(s.remarks)) return { lvl: 3, text: '車中泊避難の指定あり' };
  if (s.kind === 'm') return { lvl: 2, text: '道の駅（24時間駐車場・トイレ）' };
  if (/駐車場|車両/.test(s.remarks)) return { lvl: 2, text: '駐車場に関する備考あり' };
  if (s.cat === 'park' || s.cat === 'gym') return { lvl: 1, text: '駐車場が広い可能性（推定）' };
  return { lvl: 0, text: '' };
}

/* =========================================================================
 * 地図
 * ====================================================================== */
function initMap() {
  map = L.map('map', { zoomControl: true, minZoom: 5, maxZoom: 18 }).setView([32.2, 130.6], 7);
  L.tileLayer('https://cyberjapandata.gsi.go.jp/xyz/pale/{z}/{x}/{y}.png', {
    maxNativeZoom: 18, maxZoom: 18,
    attribution: '<a href="https://maps.gsi.go.jp/development/ichiran.html" target="_blank" rel="noopener">国土地理院</a>'
  }).addTo(map);

  const hzOpt = { opacity: .7, maxNativeZoom: 17, maxZoom: 18, minZoom: 9, attribution: 'ハザードマップポータルサイト' };
  for (const [id, urls] of Object.entries(HAZARD_TILES)) tileLayers[id] = L.layerGroup(urls.map(u => L.tileLayer(u, hzOpt)));

  // キキクル（いまの危険度）。URL は最新時刻が分かってから入れる
  for (const id of ['kland', 'kinund']) tileLayers[id] = L.tileLayer('', { opacity: .6, maxNativeZoom: 10, maxZoom: 18, minZoom: 6, className: 'pix', attribution: '気象庁' });

  canvasR = L.canvas({ padding: .3, tolerance: 9 });
  trackLayer = L.layerGroup().addTo(map);
  riverLayer = L.layerGroup().addTo(map);
  tcLayer = L.layerGroup().addTo(map);
  markerLayer = L.layerGroup().addTo(map);
  selLayer = L.layerGroup().addTo(map);
  originLayer = L.layerGroup().addTo(map);

  let moveTimer;
  map.on('moveend', () => {
    clearTimeout(moveTimer);
    moveTimer = setTimeout(() => { redrawMarkers(); if (!S.origin) renderList(); }, 120);
  });
  // 長押し（PCは右クリック）でその場所を診断
  map.on('contextmenu', e => runSpot(e.latlng.lat, e.latlng.lng, 'pin'));

  for (const id of ['flood', 'tide', 'land']) if (S.layers[id]) tileLayers[id].addTo(map);
  if (S.layers.tracks) loadTracks();
  renderLegend();
}

function markerStyle(s) {
  const v = vehicleInfo(s);
  if (s.kind === 'm') return { fillColor: '#2a9d8f', color: '#fff', weight: 2 };
  if (v.lvl >= 3) return { fillColor: '#f08a24', color: '#5a2d00', weight: 2.5 };
  if (v.lvl >= 1) return { fillColor: '#f08a24', color: '#fff', weight: 2 };
  return { fillColor: '#15507f', color: '#fff', weight: 2 };
}

function redrawMarkers() {
  if (!map) return;
  markerLayer.clearLayers();
  const b = map.getBounds().pad(.12);
  const s0 = b.getSouth(), n0 = b.getNorth(), w0 = b.getWest(), e0 = b.getEast();
  const vis = S.filtered.filter(s => s.lat >= s0 && s.lat <= n0 && s.lng >= w0 && s.lng <= e0);
  const z = map.getZoom();
  if (z < 7) return;                                                    // 広域（台風の進路を見る縮尺）では避難先の印を出さない

  const addPoint = s => {
    if (S.favs[s.key]) {
      L.marker([s.lat, s.lng], { icon: L.divIcon({ className: 'star-ic', html: '★', iconSize: [22, 22] }), keyboard: false })
        .on('click', () => select(s, { pan: false })).addTo(markerLayer);
      return;
    }
    L.circleMarker([s.lat, s.lng], { renderer: canvasR, radius: s.kind === 'm' ? 8 : 7, fillOpacity: .95, ...markerStyle(s) })
      .bindTooltip(esc(s.name), { direction: 'top', offset: [0, -6] })
      .on('click', () => select(s, { pan: false })).addTo(markerLayer);
  };

  if (vis.length <= 260 || z >= 15) { vis.forEach(addPoint); return; }

  // 件数が多いときは画面を格子に区切ってまとめる
  const CELL = 72, cells = new Map();
  for (const s of vis) {
    const p = map.project([s.lat, s.lng], z);
    const k = Math.floor(p.x / CELL) + ':' + Math.floor(p.y / CELL);
    let c = cells.get(k);
    if (!c) cells.set(k, c = { n: 0, lat: 0, lng: 0, one: s });
    c.n++; c.lat += s.lat; c.lng += s.lng;
  }
  for (const c of cells.values()) {
    if (c.n === 1) { addPoint(c.one); continue; }
    const size = c.n < 10 ? 28 : c.n < 100 ? 34 : c.n < 1000 ? 42 : 50;
    const ll = [c.lat / c.n, c.lng / c.n];
    L.marker(ll, { icon: L.divIcon({ className: '', html: `<div class="cl" style="width:${size}px;height:${size}px">${c.n}</div>`, iconSize: [size, size] }), keyboard: false })
      .on('click', () => map.setView(ll, Math.min(z + 2, 17))).addTo(markerLayer);
  }
}

function drawSelection() {
  selLayer.clearLayers();
  if (!S.sel) return;
  L.circleMarker([S.sel.lat, S.sel.lng], { radius: 15, color: '#d62839', weight: 3, fill: false, interactive: false }).addTo(selLayer);
}
function drawOrigin() {
  originLayer.clearLayers();
  if (!S.origin) return;
  const { lat, lng, src } = S.origin;
  if (src === 'gps') {
    L.circleMarker([lat, lng], { radius: 9, color: '#fff', weight: 3, fillColor: '#d62839', fillOpacity: 1, interactive: false }).addTo(originLayer);
  } else {
    L.marker([lat, lng], { icon: L.divIcon({ className: 'pin-ic', html: '📌', iconSize: [26, 26], iconAnchor: [6, 24] }), interactive: false }).addTo(originLayer);
  }
}

function setLayer(id, on) {
  S.layers[id] = on;
  lsSet('kvs.layers.v1', S.layers);
  const isRisk = id === 'kland' || id === 'kinund';
  if (isRisk) {
    applyRiskLayers();
    if (on && !S.risk.ok) toast('いまの危険度を取得できていません（通信を確認）');
  } else if (tileLayers[id]) { on ? tileLayers[id].addTo(map) : map.removeLayer(tileLayers[id]); }
  if (id === 'tracks') { on ? loadTracks() : trackLayer.clearLayers(); }
  if (id === 'michi') applyFilters();
  if (on && !isRisk && tileLayers[id] && map.getZoom() < 9) toast('ハザードマップは地図を拡大すると表示されます');
  renderLegend();
}
function renderLegend() {
  const el = $('#map-legend');
  const parts = [];
  if (S.layers.flood || S.layers.tide) {
    parts.push('<b>浸水の深さ（想定最大）</b><br>' + DEPTH.map(d => `<i style="background:rgb(${d[0]})"></i>${d[1]}`).join('　'));
  }
  if (S.layers.land) parts.push('<b>土砂災害警戒区域</b>（黄:警戒 / 赤:特別警戒）');
  if ((S.layers.kland || S.layers.kinund) && S.risk.ok) {
    parts.push(`<b>キキクル ${fmtTime(S.risk.at)}時点</b><br>` + [[2, '注意'], [3, '警戒'], [4, '危険'], [5, '災害切迫']].map(([l, n]) => `<i style="background:${RISK_LINE[l]}"></i>${n}`).join('　'));
  }
  el.innerHTML = parts.join('<br>');
  el.hidden = !parts.length;
}

/* =========================================================================
 * データ読み込み・絞り込み・一覧
 * ====================================================================== */
async function loadData() {
  const codes = Object.keys(PREFS);
  const rs = await Promise.allSettled([
    ...codes.map(c => getJSON(`data/shelters-${c}.json`, 40000)),
    getJSON('data/michinoeki.json', 20000), getJSON('data/areas.json', 20000), getJSON('data/meta.json', 20000),
    getJSON('data/rivers.json', 20000)
  ]);
  const items = [];
  let failed = 0;
  codes.forEach((code, i) => {
    if (rs[i].status !== 'fulfilled') { failed++; return; }
    for (const r of rs[i].value) {
      items.push({ kind: 's', pref: code, lat: r[0], lng: r[1], name: r[2], addr: r[3], flags: r[4], remarks: r[5] || '', cat: categorize(r[2]) });
    }
  });
  const mi = rs[codes.length];
  if (mi.status === 'fulfilled') {
    for (const r of mi.value) items.push({ kind: 'm', pref: r[3], lat: r[0], lng: r[1], name: r[2], addr: '', flags: 0, remarks: '', cat: 'michi' });
  }
  items.forEach((s, i) => {
    s.id = i;
    s.key = `${s.kind}|${s.name}|${s.lat.toFixed(4)}|${s.lng.toFixed(4)}`;
    S.byId.set(i, s);
  });
  S.items = items;
  S.areas = rs[codes.length + 1].status === 'fulfilled' ? rs[codes.length + 1].value : null;
  S.meta = rs[codes.length + 2].status === 'fulfilled' ? rs[codes.length + 2].value : null;
  if (rs[codes.length + 3].status === 'fulfilled') {
    S.rivers = rs[codes.length + 3].value.map(r => ({ code: r[0], name: r[1], nation: r[2] === 'n', segs: r[3] }));
    S.riverByCode = new Map(S.rivers.map(r => [r.code, r]));
  }
  if (failed === codes.length) {
    S.dataError = location.protocol === 'file:'
      ? 'ファイルを直接開いているため、避難場所データを読み込めません。README の手順でローカルサーバーから開いてください。'
      : '避難場所データを読み込めませんでした。通信状況を確認して再読み込みしてください。';
  } else if (failed) {
    toast(`${failed}県ぶんのデータを読み込めませんでした`);
  }
}

function applyFilters() {
  const hz = HZ.find(h => h.id === S.f.hz);
  S.filtered = S.items.filter(s => {
    if (S.f.pref && s.pref !== S.f.pref) return false;
    if (s.kind === 'm') {
      // 道の駅は避難場所の指定ではないので、災害種別で絞ったときは出さない
      if (!S.layers.michi || hz) return false;
    } else if (hz && !(s.flags & hz.bit)) return false;
    if (S.f.vehicle && vehicleInfo(s).lvl < 1) return false;
    if (S.f.fav && !S.favs[s.key]) return false;
    return true;
  });
  S.listLimit = 30;
  redrawMarkers();
  renderList();
}

function refPoint() {
  if (S.origin) return { lat: S.origin.lat, lng: S.origin.lng, label: S.origin.src === 'gps' ? '現在地から近い順' : '📌の場所から近い順' };
  const c = map.getCenter();
  return { lat: c.lat, lng: c.lng, label: '地図の中心（＋）から近い順' };
}

function tagsHtml(s) {
  const out = [];
  const v = vehicleInfo(s);
  if (S.favs[s.key]) out.push('<span class="tag fav">★ 保存済み</span>');
  if (s.kind === 'm') out.push('<span class="tag michi">道の駅</span>');
  if (v.lvl >= 3) out.push(`<span class="tag van3">🚐 ${esc(v.text)}</span>`);
  else if (v.lvl >= 1 && s.kind !== 'm') out.push(`<span class="tag van">🚐 ${esc(v.text)}</span>`);
  else if (v.lvl < 0) out.push(`<span class="tag">${esc(v.text)}</span>`);
  if (s.kind === 's') for (const h of HZ) out.push(`<span class="tag ${s.flags & h.bit ? 'hz-on' : 'hz-off'}">${h.label}</span>`);
  return out.join('');
}

function renderList() {
  const el = $('#list'), head = $('#list-head');
  $('#count').textContent = S.items.length ? S.filtered.length.toLocaleString() : '–';
  if (S.dataError) { head.textContent = ''; el.innerHTML = `<div class="empty">${esc(S.dataError)}</div>`; return; }
  if (!S.items.length) return;
  if (!S.filtered.length) {
    head.textContent = '';
    el.innerHTML = `<div class="empty">条件に合う避難先がありません。<br>${S.f.fav ? '★で保存した場所がまだありません。' : '絞り込みを変えてみてください。'}</div>${S.f.fav ? backupHtml() : ''}`;
    return;
  }
  const ref = refPoint();
  for (const s of S.filtered) s._d = distKm(ref.lat, ref.lng, s.lat, s.lng);
  const sorted = S.filtered.slice().sort((a, b) => a._d - b._d);
  const shown = sorted.slice(0, S.listLimit);
  const far = S.origin && sorted[0]._d > 100;
  head.innerHTML = `<span>${esc(ref.label)}</span><span>${far ? '※九州から離れています' : ''}</span>`;
  el.innerHTML = shown.map(s => `
    <div class="card" data-id="${s.id}">
      <div class="top"><span class="name">${esc(s.name)}</span><span class="dist">${fmtDist(s._d)}・${compass(ref.lat, ref.lng, s.lat, s.lng)}</span></div>
      <div class="meta">${esc(PREFS[s.pref] + s.addr)}${s.kind === 's' ? '｜' + CAT_LABEL[s.cat] : ''}</div>
      <div class="tags">${tagsHtml(s)}</div>
    </div>`).join('')
    + (sorted.length > shown.length ? `<button class="btn block" id="more">さらに表示（残り ${(sorted.length - shown.length).toLocaleString()} 件）</button>` : '')
    + (S.f.fav ? backupHtml() : '')
    + `<div class="legend-note">緑のタグ＝その災害に対応した指定緊急避難場所。取り消し線＝対象外（例: 「高潮」が消えている場所へ高潮では逃げない）。
       実際に開設されているかは自治体の発表で確認してください。</div>`;
}

function renderDetail() {
  const el = $('#detail'), s = S.sel;
  if (!s) { el.innerHTML = ''; return; }
  const fav = S.favs[s.key], v = vehicleInfo(s);
  const ref = S.origin;
  const dist = ref ? `${fmtDist(distKm(ref.lat, ref.lng, s.lat, s.lng))}・${compass(ref.lat, ref.lng, s.lat, s.lng)}` : '';
  const elev = s.elev === undefined ? '取得中…' : s.elev === null ? '取得できず' : `約 ${s.elev} m`;
  const nav = `https://www.google.com/maps/dir/?api=1&destination=${s.lat},${s.lng}&travelmode=driving`;
  const cover = s.kind === 's'
    ? `<div class="cover">${HZ.map(h => `<div class="${s.flags & h.bit ? 'on' : ''}">${h.label}<small>${s.flags & h.bit ? '対応' : '対象外'}</small></div>`).join('')}</div>`
    : `<div class="note">道の駅は<strong>避難場所の指定ではありません</strong>。海沿い・川沿いの駅も多いので、下の「📌 ここを診断」で標高と浸水想定を確認してください。</div>`;
  el.innerHTML = `
    <div class="detail">
      <button class="close-x" data-act="close" aria-label="詳細を閉じる">✕</button>
      <h3>${esc(s.name)}</h3>
      <div class="meta">${esc(PREFS[s.pref] + s.addr)}${s.kind === 's' ? '｜' + CAT_LABEL[s.cat] : ''}${dist ? '｜' + dist : ''}</div>
      ${cover}
      <div class="row">⛰ 標高 <strong>${elev}</strong>${v.text ? `　🚐 ${esc(v.text)}` : ''}</div>
      ${s.remarks ? `<div class="row">📝 自治体の備考: ${esc(s.remarks)}</div>` : ''}
      ${s.kind === 's' ? `<div class="row">🏃 開いているかは <a href="${evacUrl(s.pref)}" target="_blank" rel="noopener">${PREFS[s.pref]}の避難情報・開設状況</a> で確認</div>` : ''}
      <div class="actions">
        <a class="nav" href="${nav}" target="_blank" rel="noopener">🧭 ナビ開始</a>
        <button data-act="spot">📌 ここを診断</button>
        <button data-act="fav" class="${fav ? 'on' : ''}">${fav ? '★ 保存済み' : '☆ 保存'}</button>
      </div>
      ${fav ? `
        <div class="row" style="margin-bottom:0"><b>大型車（ハイエース・キャブコン等）で入れたか</b></div>
        <div class="seg">
          <button data-big="ok" class="${fav.big === 'ok' ? 'on' : ''}">入れた</button>
          <button data-big="ng" class="${fav.big === 'ng' ? 'on' : ''}">無理だった</button>
          <button data-big="" class="${!fav.big ? 'on' : ''}">未確認</button>
        </div>
        <textarea class="memo" id="memo" placeholder="メモ（高さ制限、路面、トイレ、電波など）" maxlength="400">${esc(fav.memo || '')}</textarea>` : ''}
    </div>`;
}

function select(s, opt = {}) {
  S.sel = s;
  if (opt.pan !== false) map.setView([s.lat, s.lng], Math.max(map.getZoom(), 14));
  drawSelection();
  switchTab('list');
  if ($('#main').classList.contains('sheet-min')) setSheet('half');
  renderDetail();
  $('#panel-list').scrollTop = 0;
  if (s.elev === undefined) {
    getElevation(s.lat, s.lng).then(e => { s.elev = e; if (S.sel === s) renderDetail(); });
  }
}

function toggleFav(s) {
  if (S.favs[s.key]) delete S.favs[s.key];
  else S.favs[s.key] = { name: s.name, big: '', memo: '', at: Date.now() };
  lsSet('kvs.fav.v1', S.favs);
  renderDetail();
  if (S.f.fav || S.f.vehicle) applyFilters(); else { redrawMarkers(); renderList(); }
}

/* ---------------- 保存した場所のバックアップ（書き出し・読み込み） ---------------- */
const BACKUP_APP = 'kyushu-vanlife-shelter';
const backupHtml = () => `<div class="actions backup"><button data-act="export">⬇ 保存した場所を書き出す</button><button data-act="import">⬆ ファイルから読み込む</button></div>`;

function exportData() {
  const n = Object.keys(S.favs).length;
  if (!n) { toast('保存した場所がまだありません'); return; }
  const d = new Date(), p2 = v => String(v).padStart(2, '0');
  const blob = new Blob([JSON.stringify({ app: BACKUP_APP, version: 1, exportedAt: d.toISOString(), favs: S.favs, checks: S.checks }, null, 1)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `taifu-hinan-backup-${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}.json`;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  toast(`保存した場所 ${n} 件を書き出しました`);
}

/* 読み込んだ中身を検査して、保存形式に合うものだけ返す */
function parseBackup(text) {
  const d = JSON.parse(text);
  if (!d || d.app !== BACKUP_APP || !d.favs || typeof d.favs !== 'object' || Array.isArray(d.favs)) throw new Error('format');
  const favs = {};
  for (const [k, v] of Object.entries(d.favs).slice(0, 3000)) {
    if (k.length > 200 || !/^[sm]\|.+\|-?\d+\.\d+\|-?\d+\.\d+$/.test(k) || !v || typeof v !== 'object') continue;
    favs[k] = { name: String(v.name ?? '').slice(0, 100), big: v.big === 'ok' || v.big === 'ng' ? v.big : '', memo: String(v.memo ?? '').slice(0, 400), at: Number(v.at) || Date.now() };
  }
  const ids = new Set(CHECKLIST.flatMap(g => g[1].map(i => i[0]))), checks = {};
  if (d.checks && typeof d.checks === 'object') for (const id of ids) if (d.checks[id] === true) checks[id] = true;
  return { favs, checks };
}

async function importData(file) {
  let data;
  try {
    if (file.size > 2e6) throw new Error('size');
    data = parseBackup(await file.text());
  } catch { toast('このアプリの書き出しファイルではないため、読み込めませんでした'); return; }
  const keys = Object.keys(data.favs);
  if (!keys.length) { toast('ファイルに保存した場所が入っていません'); return; }
  const dup = keys.filter(k => S.favs[k]).length;
  if (!confirm(`${keys.length} 件を読み込みます。${dup ? `うち ${dup} 件は今の端末にもあり、メモなどはファイルの内容で上書きされます。` : ''}よろしいですか？`)) return;
  Object.assign(S.favs, data.favs);
  Object.assign(S.checks, data.checks);
  lsSet('kvs.fav.v1', S.favs); lsSet('kvs.check.v1', S.checks);
  const known = new Set(S.items.map(s => s.key));
  const lost = keys.filter(k => !known.has(k)).length;
  applyFilters(); renderDetail();
  toast(`${keys.length} 件を読み込みました${lost ? `（うち ${lost} 件は現在の避難場所データに見つからず、一覧には出ません）` : ''}`);
}
function pickImport() {
  const i = document.createElement('input');
  i.type = 'file'; i.accept = '.json,application/json'; i.style.display = 'none';
  i.addEventListener('change', () => { if (i.files[0]) importData(i.files[0]); i.remove(); });
  document.body.appendChild(i);
  i.click();
}

/* =========================================================================
 * 外部API: 標高・住所・ハザード判定・風
 * ====================================================================== */
const elevCache = new Map();
async function getElevation(lat, lng) {
  const k = lat.toFixed(5) + ',' + lng.toFixed(5);
  if (elevCache.has(k)) return elevCache.get(k);
  try {
    const d = await getJSON(`https://cyberjapandata2.gsi.go.jp/general/dem/scripts/getelevation.php?lon=${lng.toFixed(6)}&lat=${lat.toFixed(6)}&outtype=JSON`);
    const e = typeof d.elevation === 'number' ? Math.round(d.elevation * 10) / 10 : null;
    elevCache.set(k, e);
    return e;
  } catch { return null; }
}

async function getMunicipality(lat, lng) {
  const d = await getJSON(`https://mreversegeocoder.gsi.go.jp/reverse-geocoder/LonLatToAddress?lat=${lat.toFixed(6)}&lon=${lng.toFixed(6)}`);
  const r = d?.results;
  if (!r?.muniCd) return { outside: true };
  await S.ready;                                                        // 区域表の読み込みを待つ
  const muni = String(r.muniCd).padStart(5, '0');
  const A = S.areas?.class20 || {};
  let codes = [muni + '00'].filter(k => A[k]);
  if (!codes.length) codes = Object.keys(A).filter(k => k.startsWith(muni));
  if (!codes.length) { const k = muni.slice(0, 4) + '000'; if (A[k]) codes = [k]; }   // 政令市の区 → 市
  if (!codes.length) return { outside: true, pref: PREFS[muni.slice(0, 2)] || '' };
  const class10 = A[codes[0]][1];
  return { muni, town: r.lv01Nm || '', name: A[codes[0]][0], class20: codes, class10, office: S.areas.class10[class10]?.office, pref: PREFS[muni.slice(0, 2)] || '' };
}

/* ハザードマップのタイル画像を読み、指定地点の画素が塗られているかを調べる */
async function sampleTile(tpl, lat, lng, { z = 15, R = 7, miss404 = true } = {}) {
  const n = 2 ** z, x = (lng + 180) / 360 * n, rad = lat * Math.PI / 180;
  const y = (1 - Math.asinh(Math.tan(rad)) / Math.PI) / 2 * n;
  const tx = Math.floor(x), ty = Math.floor(y), px = Math.floor((x - tx) * 256), py = Math.floor((y - ty) * 256);
  let res;
  try { res = await fetch(tpl.replace('{z}', z).replace('{x}', tx).replace('{y}', ty)); } catch { return { err: true }; }
  if (res.status === 404) return miss404 ? { hit: false, near: false } : { err: true };   // ハザードマップはタイルなし＝その一帯に指定なし
  if (!res.ok) return { err: true };
  try {
    const bmp = await createImageBitmap(await res.blob());
    const cv = document.createElement('canvas');
    cv.width = cv.height = 256;
    const ctx = cv.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(bmp, 0, 0);
    // R=7（z15）で約30m
    const x0 = Math.max(0, px - R), y0 = Math.max(0, py - R);
    const w = Math.min(255, px + R) - x0 + 1, h = Math.min(255, py + R) - y0 + 1;
    const d = ctx.getImageData(x0, y0, w, h).data;
    const at = (ix, iy) => { const i = ((iy - y0) * w + (ix - x0)) * 4; return [d[i], d[i + 1], d[i + 2], d[i + 3]]; };
    const c = at(px, py);
    let best = null, bd = Infinity;
    const all = [];                                                     // 範囲内の塗られた画素（キキクルの「周辺の最大」用）
    for (let iy = y0; iy < y0 + h; iy++) for (let ix = x0; ix < x0 + w; ix++) {
      const p = at(ix, iy);
      if (p[3] > 40) { all.push(p.slice(0, 3)); const dd = (ix - px) ** 2 + (iy - py) ** 2; if (dd < bd) { bd = dd; best = p; } }
    }
    if (c[3] > 40) return { hit: true, near: true, rgb: c.slice(0, 3), all };
    return best ? { hit: false, near: true, rgb: best.slice(0, 3), all } : { hit: false, near: false, all };
  } catch { return { err: true }; }
}
function depthOf(rgb) {
  if (!rgb) return null;
  let best = null, bd = Infinity;
  for (const d of DEPTH) {
    const dd = (d[0][0] - rgb[0]) ** 2 + (d[0][1] - rgb[1]) ** 2 + (d[0][2] - rgb[2]) ** 2;
    if (dd < bd) { bd = dd; best = d; }
  }
  return bd <= 45 * 45 ? { label: best[1], rank: best[2] } : null;
}

async function loadWind(lat, lng) {
  const u = `https://api.open-meteo.com/v1/forecast?latitude=${lat.toFixed(3)}&longitude=${lng.toFixed(3)}`
    + '&hourly=wind_speed_10m,wind_gusts_10m,wind_direction_10m,precipitation&wind_speed_unit=ms&timezone=Asia%2FTokyo&forecast_days=3';
  const d = await getJSON(u);
  const h = d.hourly;
  if (!h?.time?.length) throw new Error('no data');
  const now = Date.now();
  h.time = h.time.map(t => /[Z+]/.test(t.slice(10)) ? t : t + ':00+09:00');
  let i0 = h.time.findIndex(t => new Date(t).getTime() + 3600e3 > now);
  if (i0 < 0) i0 = 0;
  const w = { time: h.time, speed: h.wind_speed_10m, gust: h.wind_gusts_10m, rain: h.precipitation, i0, maxGust: 0, tGust: null, maxSpeed: 0, tSpeed: null, firstStrong: null };
  const end = Math.min(h.time.length, i0 + 48);
  for (let i = i0; i < end; i++) {
    const g = w.gust[i] ?? 0, sp = w.speed[i] ?? 0;
    if (g > w.maxGust) { w.maxGust = g; w.tGust = h.time[i]; }
    if (sp > w.maxSpeed) { w.maxSpeed = sp; w.tSpeed = h.time[i]; }
    if (w.firstStrong === null && (sp >= 15 || g >= 25)) w.firstStrong = h.time[i];
  }
  return w;
}
/* 気象庁「風の強さと吹き方」に沿った目安（平均風速ベース、突風は瞬間風速で補正） */
function windClass(speed, gust) {
  if (speed >= 25 || gust >= 40) return { lv: 'r', name: '猛烈な風のおそれ', note: '走行中のトラックが横転するレベル。車は動かさず、頑丈な建物へ。' };
  if (speed >= 20 || gust >= 30) return { lv: 'r', name: '非常に強い風', note: '通常の速度での運転が困難。車高の高い車は横風で横転の危険。' };
  if (speed >= 15 || gust >= 25) return { lv: 'y', name: '強い風', note: '横風に流される感覚が大きい。橋・高架・海沿いの移動はこの前に済ませる。' };
  if (speed >= 10 || gust >= 18) return { lv: 'y', name: 'やや強い風', note: '高速道路や橋の上では横風に流される感覚あり。' };
  return { lv: 'g', name: '強風の予想なし', note: '' };
}
function windChart(w) {
  const n = w.time.length, bw = 4, W = n * bw, H = 84, base = 66;
  const top = Math.max(25, ...w.gust.map(v => v ?? 0));
  const yOf = v => base - (v / top) * (base - 6);
  const col = g => g >= 30 ? '#d62839' : g >= 25 ? '#f08a24' : g >= 18 ? '#f6c453' : '#9fc5e8';
  let bars = '', marks = '';
  for (let i = 0; i < n; i++) {
    const g = w.gust[i] ?? 0, sp = w.speed[i] ?? 0;
    bars += `<rect x="${i * bw + .5}" y="${yOf(g).toFixed(1)}" width="${bw - 1}" height="${(base - yOf(g)).toFixed(1)}" fill="${col(g)}"/>`
      + `<rect x="${i * bw + 1}" y="${yOf(sp).toFixed(1)}" width="${bw - 2}" height="${(base - yOf(sp)).toFixed(1)}" fill="#0d3b66" opacity=".7"/>`;
    const d = new Date(w.time[i]);
    if (d.getHours() === 0) marks += `<line x1="${i * bw}" y1="4" x2="${i * bw}" y2="${base}" stroke="#cbd5e1" stroke-width=".6"/>`;
    if (d.getHours() === 12) marks += `<text x="${i * bw}" y="${H - 5}" font-size="9" text-anchor="middle" fill="#64748b">${d.getDate()}日</text>`;
  }
  const grid = [10, 20, 30].filter(v => v < top).map(v =>
    `<line x1="0" y1="${yOf(v).toFixed(1)}" x2="${W}" y2="${yOf(v).toFixed(1)}" stroke="#e2e8f0" stroke-width=".6" stroke-dasharray="2 2"/>`
    + `<text x="1" y="${(yOf(v) - 1.5).toFixed(1)}" font-size="7.5" fill="#94a3b8">${v}m/s</text>`).join('');
  const nowX = w.i0 * bw;
  return `<svg class="windchart" viewBox="0 0 ${W} ${H}" role="img" aria-label="72時間の風の予報グラフ">
    ${grid}${marks}${bars}
    <line x1="${nowX}" y1="2" x2="${nowX}" y2="${base}" stroke="#d62839" stroke-width="1"/>
    <text x="${nowX + 2}" y="9" font-size="8" fill="#d62839">いま</text>
    <line x1="0" y1="${base}" x2="${W}" y2="${base}" stroke="#94a3b8" stroke-width=".6"/></svg>
    <div class="muted">淡色＝最大瞬間風速、濃紺＝平均風速（Open-Meteo の数値予報。台風接近時は気象庁の発表を優先）</div>`;
}

/* =========================================================================
 * キキクル（いまの危険度）と指定河川の氾濫警報（気象庁）
 * ====================================================================== */
function riskLevel(rgb) {
  let best = 2, bd = Infinity;
  for (const [c, lv] of RISK_COLORS) {
    const dd = (c[0] - rgb[0]) ** 2 + (c[1] - rgb[1]) ** 2 + (c[2] - rgb[2]) ** 2;
    if (dd < bd) { bd = dd; best = lv; }
  }
  return bd <= 70 * 70 ? best : 2;                                      // 知らない色は「何か出ている」として注意扱い
}

/* 点から折れ線までの距離（km）。数十km以内なら平面近似で十分 */
function distToSegs(lat, lng, segs) {
  const k = Math.cos(lat * Math.PI / 180);
  let best = Infinity;
  for (const l of segs) for (let i = 0; i < l.length - 1; i++) {
    const ax = (l[i][1] - lng) * k, ay = l[i][0] - lat, bx = (l[i + 1][1] - lng) * k, by = l[i + 1][0] - lat;
    const dx = bx - ax, dy = by - ay, len = dx * dx + dy * dy;
    const t = len ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len)) : 0;
    const d = Math.hypot(ax + t * dx, ay + t * dy);
    if (d < best) best = d;
  }
  return best * 111.2;
}

function parseRivers(gj) {
  const out = [];
  for (const f of gj?.features || []) {
    const p = f.properties || {}, level = Math.min(Number(p.level) || 0, 5);
    if (level < 2) continue;
    const code = String(p.riverCode || (String(p.id || '').match(/(\d{12})$/) || [])[1] || '');
    const known = S.riverByCode.get(code);
    const g = f.geometry;
    const lines = g?.type === 'LineString' ? [g.coordinates] : g?.type === 'MultiLineString' ? g.coordinates : [];
    let segs = lines.map(l => (Array.isArray(l) ? l : []).filter(c => Array.isArray(c) && isFinite(c[0]) && isFinite(c[1])).map(c => [c[1], c[0]])).filter(l => l.length > 1);
    if (!segs.length && known) segs = known.segs;
    const inKyushu = known || segs.some(l => l.some(q => q[0] > 26 && q[0] < 34 && q[1] > 128 && q[1] < 132.1));
    if (!inKyushu || !segs.length) continue;
    out.push({ code, name: String(p.fcstAreaNameJP || known?.name || '指定河川'), level, segs });
  }
  return out.sort((a, b) => b.level - a.level || a.name.localeCompare(b.name, 'ja'));
}

async function loadRisk() {
  try {
    const tt = await getJSON(JMA + 'jmatile/data/risk/targetTimes.json');
    const now = (Array.isArray(tt) ? tt : [])
      .filter(t => /^\d{14}$/.test(t?.basetime) && t.basetime === t.validtime && /^[A-Za-z0-9_]+$/.test(t.member || '') && t.elements?.includes('land'))
      .sort((a, b) => b.basetime.localeCompare(a.basetime))[0];
    if (!now) throw new Error('no time');
    const b = now.basetime;
    const base = `${JMA}jmatile/data/risk/${b}/${now.member}/${b}/surf/`;
    const at = Date.UTC(+b.slice(0, 4), +b.slice(4, 6) - 1, +b.slice(6, 8), +b.slice(8, 10), +b.slice(10, 12));
    await S.ready;                                                      // 河川コード表（同梱）を待つ
    let rivers = null;
    try { rivers = parseRivers(await getJSON(base + 'designated_river/data.geojson')); } catch { /* 河川だけ取れないこともある */ }
    S.risk = { ok: true, loading: false, base, at, rivers };
  } catch {
    S.risk = { ...S.risk, ok: false, loading: false };
  }
  if (DEMO) {                                                           // 表示確認用（?demo=typhoon）
    await S.ready;
    const mk = (code, level) => { const r = S.riverByCode.get(code); return r ? { code, name: r.name, level, segs: r.segs, demo: true } : null; };
    S.risk.rivers = [mk('890911000100', 4), mk('890909000100', 3)].filter(Boolean);
    S.risk.demo = true;
  }
  applyRiskLayers();
  drawRivers();
  renderLegend();
}

function applyRiskLayers() {
  for (const [id, el] of [['kland', 'land'], ['kinund', 'inund']]) {
    const ly = tileLayers[id];
    if (!ly) continue;
    const want = S.layers[id] && S.risk.ok;
    if (want) {
      const url = S.risk.base + el + '/{z}/{x}/{y}.png';
      if (ly._url !== url) ly.setUrl(url);
      if (!map.hasLayer(ly)) ly.addTo(map);
    } else if (map.hasLayer(ly)) map.removeLayer(ly);
  }
}

function drawRivers() {
  if (!riverLayer) return;
  riverLayer.clearLayers();
  for (const r of S.risk.rivers || []) {
    L.polyline(r.segs, { color: '#fff', weight: 8, opacity: .9, interactive: false }).addTo(riverLayer);
    L.polyline(r.segs, { color: RISK_LINE[r.level] || RISK_LINE[2], weight: 5 })
      .bindTooltip(`${esc(r.name)}｜レベル${r.level} ${RIVER_LEVEL[r.level] || ''}${r.demo ? '（デモ）' : ''}`, { sticky: true }).addTo(riverLayer);
  }
}

/* 診断地点から10km以内の指定河川（発表中のもの / 近い順の全体） */
function spotRivers(sp) {
  const within = list => list.map(r => ({ r, km: distToSegs(sp.lat, sp.lng, r.segs) })).filter(x => x.km <= 10);
  return {
    active: within(S.risk.rivers || []).sort((a, b) => b.r.level - a.r.level || a.km - b.km),
    near: within(S.rivers).sort((a, b) => a.km - b.km)
  };
}

/* =========================================================================
 * 警報・注意報（気象庁 r8）
 * ====================================================================== */
function activeKinds(reports, itemKey, codeSet) {
  const out = new Map();
  for (const r of reports || []) {
    for (const a of r?.warning?.[itemKey] || []) {
      if (codeSet && !codeSet.has(a.areaCode)) continue;
      for (const k of a.kinds || []) {
        if (!k.code || /解除/.test(k.status || '')) continue;
        const def = WCODE[k.code];
        out.set(k.code, { code: k.code, name: def ? def[0] : `警報・注意報（コード${k.code}）`, level: def ? def[1] : 2, lv: def ? def[2] : 0, storm: STORM_CODES.has(k.code) });
      }
    }
  }
  return [...out.values()].sort((a, b) => b.level - a.level || a.code.localeCompare(b.code));
}
const kindLabel = k => (k.lv ? `レベル${k.level} ` : '') + k.name;
const kindsHtml = ks => ks.map(k => `<span class="wk l${k.level}">${esc(kindLabel(k))}</span>`).join('');
function latestReport(reports) {
  let t = 0;
  for (const r of reports || []) { const v = new Date(r.reportDatetime).getTime(); if (v > t) t = v; }
  return t;
}

async function refreshWeather() {
  S.riskReady = loadRisk();                                             // 診断が待てるよう、最初に走らせる
  const offices = Object.keys(OFFICES);
  const rs = await Promise.allSettled(offices.map(o => getJSON(`${JMA}warning/data/r8/${o}.json`)));
  const by = {};
  rs.forEach((r, i) => { if (r.status === 'fulfilled' && Array.isArray(r.value)) by[offices[i]] = r.value; });
  if (Object.keys(by).length) { S.wx.byOffice = by; S.wx.at = Date.now(); S.wx.ok = true; }
  else S.wx.ok = false;
  S.wx.loading = false;
  await Promise.allSettled([loadTyphoon(), S.riskReady]);
  renderStatus(); renderWx();
  if (S.spot) { fillSpotWarnings(); renderSpot(); }
}

function fillSpotWarnings() {
  const sp = S.spot;
  if (!sp || !sp.addr || sp.addr.outside) return;
  const reports = S.wx.byOffice[sp.addr.office];
  sp.warn = reports ? { kinds: activeKinds(reports, 'class20Items', new Set(sp.addr.class20)), at: latestReport(reports) } : null;
}

/* =========================================================================
 * 台風（気象庁）
 * ====================================================================== */
function tcPos(p) {
  let v = p?.deg ?? p;
  if (v && !Array.isArray(v) && typeof v === 'object') v = [v.lat ?? v.latitude, v.lon ?? v.lng ?? v.longitude];
  if (!Array.isArray(v) || v.length < 2) return null;
  let a = Number(v[0]), b = Number(v[1]);
  if (!isFinite(a) || !isFinite(b)) return null;
  if (Math.abs(a) > 90) [a, b] = [b, a];                                // [経度, 緯度] の並びにも対応
  return [a, b];
}
function parseSpec(spec) {
  const pts = [];
  for (const e of Array.isArray(spec) ? spec : []) {
    const pos = tcPos(e?.position);
    if (!pos) continue;
    const maxKm = arr => Math.max(0, ...(Array.isArray(arr) ? arr : []).map(x => Number(x?.range?.km) || 0));
    pts.push({
      h: Number(e.advancedHours) || 0, lat: pos[0], lng: pos[1], time: e.validtime?.JST || e.validtime?.UTC || '',
      cat: e.category?.jp || '', scale: e.scale || '', intensity: e.intensity || '', pressure: e.pressure,
      wind: Number(e.maximumWind?.sustained?.['m/s']) || 0, gust: Number(e.maximumWind?.gust?.['m/s']) || 0,
      storm: maxKm(e.stormWarning), gale: maxKm(e.galeWarning), probR: Number(e.probabilityCircleRadius?.km) || 0,
      course: e.course || '', speed: e.speed?.['km/h']
    });
  }
  return pts.sort((a, b) => a.h - b.h);
}
function demoSpec() {
  const t = h => ({ JST: new Date(Date.now() + h * 3600e3).toISOString() });
  const mk = (h, lat, lng, pr, w, g, storm, gale, probR) => ({
    advancedHours: h, validtime: t(h), category: { jp: '台風' }, scale: '大型', intensity: '非常に強い',
    position: { deg: [lat, lng] }, pressure: pr, course: '北', speed: { 'km/h': 20 },
    maximumWind: { sustained: { 'm/s': w }, gust: { 'm/s': g } },
    stormWarning: storm ? [{ area: '全域', range: { km: storm } }] : [], galeWarning: [{ area: '全域', range: { km: gale } }],
    ...(probR ? { probabilityCircleRadius: { km: probR } } : {})
  });
  return [{ part: 'title' }, mk(0, 25.6, 129.4, 935, 45, 65, 170, 450, 0), mk(24, 28.6, 129.0, 940, 45, 60, 200, 450, 95),
    mk(48, 31.4, 129.9, 955, 40, 55, 240, 420, 165), mk(72, 34.6, 132.4, 975, 30, 45, 300, 400, 260)];
}
const tcTitle = tc => tc.demo ? '台風（デモ表示）' : tc.number ? `台風第${Number(String(tc.number).slice(-2))}号` : '熱帯低気圧';

async function loadTyphoon() {
  try {
    let list;
    if (DEMO) list = [{ id: 'DEMO', demo: true }];
    else {
      const t = await getJSON(JMA + 'typhoon/data/targetTc.json');
      list = (Array.isArray(t) ? t : []).map(x => typeof x === 'string' ? { id: x } : { id: x.tropicalCyclone || '', number: x.typhoonNumber || '' }).filter(x => x.id);
    }
    for (const tc of list) {
      let spec = null;
      if (tc.demo) spec = demoSpec();
      else { try { spec = await getJSON(`${JMA}typhoon/data/${encodeURIComponent(tc.id)}/specifications.json`); } catch { /* 進路なしでも発生の事実は出す */ } }
      tc.points = parseSpec(spec);
      tc.now = tc.points.find(p => p.h === 0) || tc.points[0] || null;
    }
    S.tcs = list; S.tcLoaded = true;
  } catch { S.tcLoaded = false; }
  drawTyphoons();
}

function tcApproach(tc, lat, lng) {
  let best = null;
  for (const p of tc.points) {
    const d = distKm(lat, lng, p.lat, p.lng);
    if (!best || d < best.km) best = { km: d, p };
  }
  return best;
}

function drawTyphoons() {
  if (!tcLayer) return;
  tcLayer.clearLayers();
  for (const tc of S.tcs) {
    if (!tc.points?.length) continue;
    const line = tc.points.map(p => [p.lat, p.lng]);
    L.polyline(line, { color: '#b5121f', weight: 2.5, dashArray: '6 6', interactive: false }).addTo(tcLayer);
    for (const p of tc.points) {
      const tip = `${tcTitle(tc)}｜${fmtDayHour(p.time)}${p.h === 0 ? ' 現在' : ' 予報'}<br>${p.pressure ? esc(p.pressure) + ' hPa　' : ''}${p.wind ? '最大風速 ' + p.wind + ' m/s' : ''}`;
      if (p.h > 1 && p.probR) L.circle([p.lat, p.lng], { radius: p.probR * 1000, color: '#555', weight: 1.5, dashArray: '4 5', fill: false }).bindTooltip(tip + `<br>予報円 半径 ${p.probR} km`).addTo(tcLayer);
      if (p.h <= 1 && p.gale) L.circle([p.lat, p.lng], { radius: p.gale * 1000, color: '#e9b100', weight: 2, fillColor: '#e9b100', fillOpacity: .08, interactive: false }).addTo(tcLayer);
      if (p.h <= 1 && p.storm) L.circle([p.lat, p.lng], { radius: p.storm * 1000, color: '#d62839', weight: 2, fillColor: '#d62839', fillOpacity: .18, interactive: false }).addTo(tcLayer);
      if (p.h > 1) L.circleMarker([p.lat, p.lng], { radius: 4, color: '#b5121f', fillColor: '#fff', fillOpacity: 1, weight: 2 }).bindTooltip(tip).addTo(tcLayer);
    }
    if (tc.now) L.marker([tc.now.lat, tc.now.lng], { icon: L.divIcon({ className: 'tc-ic', html: '🌀', iconSize: [30, 30] }) })
      .bindTooltip(`${tcTitle(tc)}　${esc(tc.now.pressure || '')} hPa`).addTo(tcLayer);
  }
}
function showTyphoonOnMap() {
  const pts = S.tcs.flatMap(tc => (tc.points || []).map(p => [p.lat, p.lng]));
  if (!pts.length) return;
  pts.push([31.6, 130.6], [33.6, 130.4]);                                // 九州も一緒に収める
  map.fitBounds(L.latLngBounds(pts).pad(.15));
}

async function loadTracks() {
  try {
    if (!S.tracks) S.tracks = await getJSON(JMA + 'typhoon/data/pastTracks.json', 20000);
  } catch { toast('今年の台風経路を取得できませんでした'); return; }
  trackLayer.clearLayers();
  let near = 0;
  for (const tc of S.tracks || []) {
    const num = Number(String(tc.typhoonNumber || '').slice(-2));
    const segs = [];
    for (const [k, tr] of Object.entries(tc)) {
      if (!/^track\d+$/.test(k) || !tr) continue;
      if (Array.isArray(tr.typhoon) && tr.typhoon.length > 1) segs.push(tr.typhoon);
    }
    if (!segs.length) continue;
    const close = segs.some(sg => sg.some(p => distKm(32.3, 130.8, p[0], p[1]) < 300));
    if (close) near++;
    L.polyline(segs, { color: close ? '#7b2cbf' : '#8a9bb0', weight: close ? 2.5 : 1.2, opacity: close ? .85 : .6 })
      .bindTooltip(`${2000 + Number(String(tc.typhoonNumber).slice(0, 2))}年 台風第${num}号${close ? '（九州に接近）' : ''}`, { sticky: true }).addTo(trackLayer);
  }
  S.trackStat = { total: (S.tracks || []).length, near };
  renderWx();
}

/* =========================================================================
 * この場所の診断
 * ====================================================================== */
function runSpot(lat, lng, src) {
  S.origin = { lat, lng, src };
  drawOrigin();
  const sp = S.spot = { id: ++S.spotSeq, lat, lng, src, addr: undefined, elev: undefined, flood: undefined, tide: undefined, land: undefined, wind: undefined, warn: undefined, kiki: undefined };
  const cur = () => S.spot === sp;
  const done = () => { if (cur()) { renderSpot(); renderStatus(); if (S.tab === 'wx') renderWx(); } };

  getMunicipality(lat, lng).then(a => { sp.addr = a; fillSpotWarnings(); if (a && !a.outside) loadForecast(a); }, () => { sp.addr = null; }).finally(done);
  getElevation(lat, lng).then(e => { sp.elev = e; }).finally(done);
  sampleTile(HAZARD_TILES.flood[0], lat, lng).then(r => { sp.flood = r; }).finally(done);
  sampleTile(HAZARD_TILES.tide[0], lat, lng).then(r => { sp.tide = r; }).finally(done);
  Promise.all(HAZARD_TILES.land.map(u => sampleTile(u, lat, lng))).then(rs => {
    sp.land = { err: rs.every(r => r.err), hit: rs.map((r, i) => r.hit ? LAND_NAMES[i] : null).filter(Boolean), near: rs.map((r, i) => !r.hit && r.near ? LAND_NAMES[i] : null).filter(Boolean),
      special: rs.some(r => r.hit && r.rgb && r.rgb[1] < 120) };                 // 赤＝特別警戒区域（黄は 250,230,0）
  }).finally(done);
  loadWind(lat, lng).then(w => { sp.wind = w; }, () => { sp.wind = null; }).finally(done);
  // いまの危険度（キキクル）。1kmメッシュなので、その地点と周辺約500mの最大を見る
  Promise.resolve(S.riskReady).then(() => {
    if (!S.risk.ok) return null;
    const at = S.risk.at;
    return Promise.all(['land', 'inund'].map(el => sampleTile(S.risk.base + el + '/{z}/{x}/{y}.png', lat, lng, { z: 10, R: 4, miss404: false })))
      .then(rs => ({ rs, at }));
  }).then(v => {
    if (!v || v.rs.some(r => r.err)) { sp.kiki = { err: true }; return; }
    const lvOf = r => ({ at: r.hit ? riskLevel(r.rgb) : 0, around: Math.max(0, ...(r.all || []).map(riskLevel)) });
    sp.kiki = { land: lvOf(v.rs[0]), inund: lvOf(v.rs[1]), at: v.at };
  }, () => { sp.kiki = { err: true }; }).finally(done);

  switchTab('spot');
  if ($('#main').classList.contains('sheet-min')) setSheet('half');
  renderSpot(); renderList();
}

async function loadForecast(addr) {
  const office = addr.office === '460040' ? '460100' : addr.office;      // 奄美の天気予報は鹿児島のファイルに入る
  try {
    const d = await getJSON(`${JMA}forecast/data/forecast/${office}.json`);
    const ts = d?.[0]?.timeSeries?.[0];
    const area = ts?.areas?.find(a => a.area?.code === addr.class10) || ts?.areas?.[0];
    if (!area) return;
    const sp = S.spot;
    if (!sp || sp.addr !== addr) return;
    sp.fc = { at: d[0].reportDatetime, area: area.area?.name || '', days: (ts.timeDefines || []).slice(0, 2).map((t, i) => ({ t, weather: (area.weathers?.[i] || '').replace(/　/g, ' '), wind: (area.winds?.[i] || '').replace(/　/g, ' '), wave: (area.waves?.[i] || '').replace(/　/g, ' ') })) };
    if (S.tab === 'wx') renderWx();
  } catch { /* 予報文は無くても続行 */ }
}

/* 各項目を {lv:'r'|'y'|'g'|'n', text, sub} に評価する */
function evalSpot(sp) {
  const rows = [];
  const pending = v => v === undefined;
  const zone = (label, r, isDepth) => {
    if (pending(r)) return { ic: '⏳', k: label, lv: 'n', text: '確認中…' };
    if (r.err) return { ic: '❔', k: label, lv: 'n', text: '判定できませんでした（通信）' };
    const dp = isDepth ? depthOf(r.rgb) : null;
    if (r.hit) {
      const deep = !dp || dp.rank >= 2;
      return { ic: '🌊', k: label, lv: deep ? 'r' : 'y', text: `想定区域内${dp ? `（浸水深 ${dp.label}）` : ''}`, sub: deep ? '車が水没する深さの想定です。ここには停めない。' : '浅い浸水の想定。タイヤが浸かる前に移動を。' };
    }
    if (r.near) return { ic: '🌊', k: label, lv: 'y', text: `すぐ近く（約30m以内）に想定区域${dp ? `（${dp.label}）` : ''}`, sub: '少し高い側へ寄せるか、別の場所を。' };
    return { ic: '✅', k: label, lv: 'g', text: '想定区域の外' };
  };

  // 場所
  if (pending(sp.addr)) rows.push({ ic: '⏳', k: '場所', lv: 'n', text: '確認中…' });
  else if (!sp.addr) rows.push({ ic: '❔', k: '場所', lv: 'n', text: '住所を取得できませんでした（通信）' });
  else if (sp.addr.outside) rows.push({ ic: '🧭', k: '場所', lv: 'n', text: sp.addr.pref ? `${sp.addr.pref}（区域表にない場所）` : '海上、または九州7県の外です', sub: '警報の判定は九州7県のみ対応しています。' });
  else rows.push({ ic: '📍', k: '場所', lv: 'n', text: `${sp.addr.pref}${sp.addr.name} ${sp.addr.town}` });

  // 標高
  if (pending(sp.elev)) rows.push({ ic: '⏳', k: '標高', lv: 'n', text: '確認中…' });
  else if (sp.elev === null) rows.push({ ic: '❔', k: '標高', lv: 'n', text: '取得できませんでした' });
  else rows.push({ ic: '⛰', k: '標高', lv: sp.elev < 5 ? 'y' : 'g', text: `約 ${sp.elev} m`, sub: sp.elev < 5 ? '低い土地です。海・川が近いなら高潮と冠水に注意。' : '' });

  rows.push(zone('洪水（川の氾濫・想定最大規模）', sp.flood, true));
  rows.push(zone('高潮', sp.tide, true));

  // 土砂
  if (pending(sp.land)) rows.push({ ic: '⏳', k: '土砂災害', lv: 'n', text: '確認中…' });
  else if (sp.land.err) rows.push({ ic: '❔', k: '土砂災害', lv: 'n', text: '判定できませんでした（通信）' });
  else if (sp.land.hit.length) rows.push({ ic: '⛰', k: '土砂災害', lv: 'r', text: `${sp.land.special ? '特別警戒区域内' : '警戒区域内'}（${sp.land.hit.join('・')}）`, sub: sp.land.special ? '建物が壊れるおそれがある区域です。雨が強まる前に必ず離れる。' : '大雨のときは崖・沢から離れた場所へ。' });
  else if (sp.land.near.length) rows.push({ ic: '⛰', k: '土砂災害', lv: 'y', text: `すぐ近くに警戒区域（${sp.land.near.join('・')}）`, sub: '斜面の反対側へ移動を。' });
  else rows.push({ ic: '✅', k: '土砂災害', lv: 'g', text: '警戒区域の外' });

  // 警報
  if (pending(sp.addr) || (sp.addr && !sp.addr.outside && sp.warn === undefined && S.wx.loading)) rows.push({ ic: '⏳', k: '警報・注意報', lv: 'n', text: '確認中…' });
  else if (sp.addr?.outside) rows.push({ ic: '➖', k: '警報・注意報', lv: 'n', text: '九州7県の外のため対象外' });
  else if (!sp.addr || !sp.warn) rows.push({ ic: '❔', k: '警報・注意報', lv: 'n', text: '取得できませんでした' });
  else {
    const ks = sp.warn.kinds, st = ks.filter(k => k.storm);
    const top = st.length ? st[0].level : 0;
    rows.push({ ic: ks.length ? '⚠️' : '✅', k: `警報・注意報（${sp.addr.name}）`, lv: top >= 3 ? 'r' : top === 2 ? 'y' : 'g', html: ks.length ? kindsHtml(ks) : '発表なし', sub: sp.warn.at ? `気象庁 ${fmtTime(sp.warn.at)} 発表時点` : '' });
  }

  // いまの危険度（キキクル）
  if (pending(sp.kiki)) rows.push({ ic: '⏳', k: 'いまの危険度（キキクル）', lv: 'n', text: '確認中…' });
  else if (sp.kiki.err) rows.push({ ic: '❔', k: 'いまの危険度（キキクル）', lv: 'n', text: '取得できませんでした' });
  else {
    const kk = sp.kiki, here = Math.max(kk.land.at, kk.inund.at), around = Math.max(kk.land.around, kk.inund.around);
    const when = `気象庁 ${fmtTime(kk.at)} 時点。`;
    if (here >= 2) {
      rows.push({ ic: here >= 3 ? '🚨' : '⚠️', k: 'いまの危険度（キキクル）', lv: here >= 3 ? 'r' : 'y',
        text: [kk.land.at >= 2 ? `土砂: ${RISK_NAME[kk.land.at]}` : '', kk.inund.at >= 2 ? `浸水: ${RISK_NAME[kk.inund.at]}` : ''].filter(Boolean).join('・'),
        sub: when + (here >= 4 ? 'すでに危険な状況です。崖・川・低い土地から離れ、頑丈な建物へ。' : here === 3 ? '災害が起きてもおかしくない状況。暗くなる前・雨が強まる前に移動を。' : '雨が続くと危険度が上がります。') });
    } else if (around >= 2) {
      rows.push({ ic: '⚠️', k: 'いまの危険度（キキクル）', lv: 'y', text: `この地点は色なし、周辺約500mに「${RISK_NAME[around]}」`, sub: when + '危険度の高い側（斜面・低地）へ近づかない。' });
    } else rows.push({ ic: '✅', k: 'いまの危険度（キキクル）', lv: 'g', text: '土砂・浸水とも危険度の高まりなし', sub: when });
  }

  // 指定河川の氾濫警報
  if (S.risk.loading) rows.push({ ic: '⏳', k: '川の氾濫警報（指定河川）', lv: 'n', text: '確認中…' });
  else if (!S.risk.rivers) rows.push({ ic: '❔', k: '川の氾濫警報（指定河川）', lv: 'n', text: '取得できませんでした' });
  else {
    const rv = spotRivers(sp);
    if (rv.active.length) {
      const top = rv.active[0];
      const inZone = !!(sp.flood && (sp.flood.hit || sp.flood.near)) || top.km < 0.3;
      rows.push({ ic: '🌊', k: '川の氾濫警報（指定河川）', lv: top.r.level >= 3 && inZone ? 'r' : 'y',
        text: rv.active.slice(0, 3).map(a => `${a.r.name} レベル${a.r.level} ${RIVER_LEVEL[a.r.level] || ''}（約${fmtDist(a.km)}）`).join('、') + (S.risk.demo ? '［デモ］' : ''),
        sub: inZone ? 'この場所は川があふれたときに浸水する想定の範囲、または川のすぐそばです。すぐに離れる。' : 'この場所は浸水想定区域の外ですが、川沿いの道や橋が通れなくなるおそれがあります。' });
    } else if (rv.near.length) {
      rows.push({ ic: '✅', k: '川の氾濫警報（指定河川）', lv: 'g', text: `発表なし（最寄り: ${rv.near[0].r.name} 約${fmtDist(rv.near[0].km)}）` });
    } else rows.push({ ic: '✅', k: '川の氾濫警報（指定河川）', lv: 'g', text: '10km以内に指定河川なし', sub: '中小の川は対象外です。' });
  }

  // 風
  if (pending(sp.wind)) rows.push({ ic: '⏳', k: '風（今後48時間）', lv: 'n', text: '確認中…' });
  else if (!sp.wind) rows.push({ ic: '❔', k: '風（今後48時間）', lv: 'n', text: '取得できませんでした' });
  else {
    const w = sp.wind, c = windClass(w.maxSpeed, w.maxGust);
    rows.push({ ic: '💨', k: '風（今後48時間）', lv: c.lv, text: `最大瞬間 ${w.maxGust.toFixed(0)} m/s（${fmtDayHour(w.tGust)}ごろ）・平均 ${w.maxSpeed.toFixed(0)} m/s — ${c.name}`, sub: (w.firstStrong ? `強い風の始まり: ${fmtDayHour(w.firstStrong)}ごろ。` : '') + c.note });
  }

  // 台風
  for (const tc of S.tcs) {
    const ap = tc.points?.length ? tcApproach(tc, sp.lat, sp.lng) : null;
    if (!ap) { rows.push({ ic: '🌀', k: tcTitle(tc), lv: 'y', text: '発生中（進路は気象庁の台風情報で確認）' }); continue; }
    const reach = ap.p.storm + ap.p.probR;
    const lv = ap.km < Math.max(reach, 150) ? 'r' : ap.km < 500 ? 'y' : 'g';
    rows.push({ ic: '🌀', k: tcTitle(tc), lv, text: `最接近の見込み: ${fmtDayHour(ap.p.time)}ごろ、中心まで約 ${Math.round(ap.km)} km`, sub: lv === 'r' ? '暴風域に入るおそれ。風が強まる前（上の「強い風の始まり」より前）に移動を終える。' : '予報円には幅があります。最新の進路を確認。' });
  }

  const real = rows.filter(r => r.ic !== '⏳');
  const anyPending = rows.some(r => r.ic === '⏳');
  const short = r => r.k.replace(/（.*/, '');
  const reds = real.filter(r => r.lv === 'r'), yels = real.filter(r => r.lv === 'y'), unknown = real.filter(r => r.ic === '❔');
  const unkNote = unknown.length ? ` 未確認: ${unknown.map(short).join('・')}。` : '';
  let verdict;
  if (reds.length) verdict = { lv: 'r', title: 'ここは避けたほうがよい', text: `理由: ${reds.map(short).join('・')}。下の避難先か、想定区域の外の高い場所へ。${unkNote}` };
  else if (anyPending) verdict = { lv: 'n', title: '診断中…', text: '標高・ハザードマップ・気象を確認しています。' };
  // 取得できなかった項目があるうちは「大丈夫」とは言わない
  else if (unknown.length) verdict = { lv: 'n', title: '一部を確認できませんでした', text: `${unkNote.trim()} 電波のある場所でもう一度診断してください。${yels.length ? ` 気になる点: ${yels.map(short).join('・')}。` : ''}` };
  else if (yels.length) verdict = { lv: 'y', title: '注意して使える場所', text: `気になる点: ${yels.map(short).join('・')}。` };
  else verdict = { lv: 'g', title: 'データ上、目立つリスクなし', text: '指定のない小さな川や用水路、倒木・飛来物はデータに出ません。現地を見て判断してください。' };
  return { rows, verdict };
}

function nearestByHazard(lat, lng) {
  return HZ.map(h => {
    let best = null, bd = Infinity;
    for (const s of S.items) {
      if (s.kind !== 's' || !(s.flags & h.bit)) continue;
      const d = distKm(lat, lng, s.lat, s.lng);
      if (d < bd) { bd = d; best = s; }
    }
    return { h, s: best, km: bd };
  });
}

function renderSpot() {
  const el = $('#panel-spot'), sp = S.spot;
  if (!sp) {
    el.innerHTML = `<div class="empty">
      <strong>停めたい場所は安全？</strong><br>
      「📍 現在地」か、地図を動かして「📌 ＋の位置を診断」を押すと、<br>
      標高・洪水と高潮の浸水想定・土砂災害警戒区域・警報・風の予報をまとめて確認します。<br>
      <span class="muted">地図を長押し（PCは右クリック）しても診断できます。</span></div>`;
    return;
  }
  const { rows, verdict } = evalSpot(sp);
  const near = S.items.length ? nearestByHazard(sp.lat, sp.lng) : [];
  const spPref = sp.addr?.muni && PREFS[sp.addr.muni.slice(0, 2)] ? sp.addr.muni.slice(0, 2) : '';
  el.innerHTML = `
    <div class="verdict ${verdict.lv}"><h3>${esc(verdict.title)}</h3><p>${esc(verdict.text)}</p></div>
    ${rows.map(r => `<div class="chk ${r.lv}"><span class="ic">${r.ic}</span><div class="bd"><b>${esc(r.k)}</b><span>${r.html || esc(r.text)}</span>${r.sub ? `<small>${esc(r.sub)}</small>` : ''}</div></div>`).join('')}
    ${sp.wind ? windChart(sp.wind) : ''}
    <div class="sec-title"><span>ここから一番近い避難場所（災害別）</span></div>
    ${near.map(n => n.s ? `<div class="card" data-id="${n.s.id}"><div class="top"><span class="name">${n.h.label}：${esc(n.s.name)}</span><span class="dist">${fmtDist(n.km)}・${compass(sp.lat, sp.lng, n.s.lat, n.s.lng)}</span></div><div class="meta">${esc(PREFS[n.s.pref] + n.s.addr)}</div></div>` : '').join('') || '<div class="muted">避難場所データを読み込み中…</div>'}
    <button class="btn block" data-act="tolist">避難先の一覧を見る（近い順）</button>
    ${spPref ? `<a class="btn block" href="${evacUrl(spPref)}" target="_blank" rel="noopener">🏃 ${PREFS[spPref]}の避難指示・避難所の開設状況</a>` : ''}
    <div class="legend-note">浸水想定・警戒区域は「ハザードマップポータルサイト」の画像から約30m四方で判定した目安です。区域の指定がない＝安全、ではありません。
      キキクルは1kmメッシュの危険度で、中小の川の洪水（洪水キキクル）は<a href="https://www.jma.go.jp/bosai/risk/#elements:flood" target="_blank" rel="noopener">気象庁の地図</a>で確認してください。</div>`;
}

/* =========================================================================
 * ヘッダーの状況表示・気象タブ
 * ====================================================================== */
function overview() {
  let top = 0;
  const rows = Object.entries(OFFICES).map(([code, name]) => {
    const rep = S.wx.byOffice[code];
    if (!rep) return { code, name, kinds: null, level: -1 };
    const kinds = activeKinds(rep, 'class10Items');
    const level = kinds.length ? kinds[0].level : 0;
    if (level > top) top = level;
    return { code, name, kinds, level, at: latestReport(rep) };
  });
  return { rows, top };
}

function renderStatus() {
  const el = $('#status');
  let lv = 0, icon = '⛅', main = '', pill = '';
  const tc = S.tcs[0];
  const sp = S.spot;
  if (tc) {
    icon = '🌀'; lv = 3; pill = S.tcs.length > 1 ? `台風 ${S.tcs.length}個` : '台風';
    const ap = sp && tc.points?.length ? tcApproach(tc, sp.lat, sp.lng) : null;
    main = `<b>${esc(tcTitle(tc))} 発生中</b>` + (ap ? `<small>診断地点に最接近: ${fmtDayHour(ap.p.time)}ごろ 約${Math.round(ap.km)}km</small>` : tc.now ? `<small>${tc.now.pressure || '-'}hPa・最大風速${tc.now.wind || '-'}m/s｜タップで進路</small>` : '<small>タップで詳細</small>');
  } else if (sp?.addr && !sp.addr.outside && sp.warn) {
    const ks = sp.warn.kinds;
    lv = ks.length ? ks[0].level : 0;
    icon = lv >= 3 ? '🚨' : lv === 2 ? '⚠️' : '✅';
    pill = LEVEL_NAME[lv] || '';
    main = `<b>${esc(sp.addr.name)}</b>：${ks.length ? esc(ks.slice(0, 3).map(kindLabel).join('・')) + (ks.length > 3 ? ' ほか' : '') : '警報・注意報なし'}`
      + (sp.wind ? `<small>最大瞬間風速 ${sp.wind.maxGust.toFixed(0)}m/s（${fmtDayHour(sp.wind.tGust)}ごろ・48時間以内）</small>` : '');
  } else if (S.wx.ok) {
    const ov = overview();
    lv = ov.top;
    icon = lv >= 3 ? '🚨' : lv === 2 ? '⚠️' : '✅';
    pill = LEVEL_NAME[lv] || '';
    const warn = ov.rows.filter(r => r.level >= 3).map(r => r.name), adv = ov.rows.filter(r => r.level === 2).map(r => r.name);
    const rv = (S.risk.rivers || []).filter(r => r.level >= 3);
    if (rv.length && rv[0].level > lv) { lv = rv[0].level; icon = '🚨'; pill = LEVEL_NAME[lv] || ''; }
    main = `<b>九州の警報・注意報</b>：` + (warn.length ? `警報 ${esc(warn.join('・'))}` : adv.length ? `注意報 ${adv.length}地域` : '発表なし')
      + (rv.length ? `｜川 ${esc(rv.slice(0, 2).map(r => r.name).join('・'))}${rv.length > 2 ? ' ほか' : ''}` : '')
      + `<small>${S.tcLoaded ? '台風の発生なし｜' : ''}気象庁 ${fmtTime(S.wx.at)} 取得｜タップで詳細</small>`;
  } else if (S.wx.loading) {
    main = '気象情報を取得中…';
  } else {
    icon = '📡'; main = '気象情報を取得できません<small>オフラインの可能性。タップで気象庁へのリンク</small>';
  }
  el.className = 'status' + (lv >= 2 ? ' lv' + lv : '');
  el.querySelector('.st-icon').textContent = icon;
  el.querySelector('.st-main').innerHTML = main;
  const p = el.querySelector('.st-pill');
  p.textContent = pill; p.hidden = !pill;
  // 警報以上・台風のときはタブに赤い印
  const tab = document.querySelector('.tab[data-tab="wx"]');
  tab.innerHTML = '気象・台風' + (lv >= 3 ? '<span class="dot"></span>' : '');
}

function renderWx() {
  const el = $('#panel-wx');
  const sp = S.spot;
  let h = '';

  // 台風
  if (S.tcs.length) {
    for (const tc of S.tcs) {
      const n = tc.now, ap = sp && tc.points?.length ? tcApproach(tc, sp.lat, sp.lng) : null;
      h += `<div class="box tc"><h4>🌀 ${esc(tcTitle(tc))}${n?.scale && n.scale !== '-' ? '（' + esc(n.scale) + '）' : ''}</h4>
        ${tc.demo ? '<div class="muted">※表示確認用のサンプルです。実在の台風ではありません。</div>' : ''}
        ${n ? `${fmtDayHour(n.time)}現在　中心気圧 ${esc(n.pressure ?? '-')} hPa　最大風速 ${n.wind || '-'} m/s（瞬間 ${n.gust || '-'} m/s）<br>
               ${n.intensity ? '強さ: ' + esc(n.intensity) + '　' : ''}${n.course ? '進路: ' + esc(n.course) + (n.speed ? ` ${esc(n.speed)}km/h` : '') : ''}${n.storm ? `　暴風域 半径${n.storm}km` : ''}` : '進路データを取得できませんでした。気象庁の台風情報を確認してください。'}
        ${ap ? `<br><strong>診断地点への最接近: ${fmtDayHour(ap.p.time)}ごろ、中心まで約 ${Math.round(ap.km)} km</strong>` : n ? '<br><span class="muted">「この場所の診断」をすると、最接近の時刻と距離を出します。</span>' : ''}
        <div class="actions"><button data-act="tcmap">地図で進路を見る</button><a href="https://www.jma.go.jp/bosai/map.html#contents=typhoon" target="_blank" rel="noopener">気象庁の台風情報</a></div></div>`;
    }
  } else {
    h += `<div class="box"><h4>🌀 台風</h4>${S.tcLoaded ? '現在、台風・発達する熱帯低気圧の発表はありません。' : '台風情報を取得できませんでした。'}
      ${S.trackStat ? `<br><span class="muted">今年は ${S.trackStat.total} 個発生、うち ${S.trackStat.near} 個が九州の300km以内を通過（地図の紫の線）。</span>` : ''}
      <div class="actions"><button data-act="tracks">${S.layers.tracks ? '今年の経路を隠す' : '今年の台風経路を地図に表示'}</button></div></div>`;
  }

  // 診断地点
  if (sp?.addr && !sp.addr.outside) {
    const ks = sp.warn?.kinds;
    h += `<div class="box"><h4>📍 ${esc(sp.addr.pref + sp.addr.name)}</h4>
      ${ks ? (ks.length ? kindsHtml(ks) : '警報・注意報の発表なし') : '警報を取得できませんでした'}
      ${sp.fc ? `<div style="margin-top:6px">${sp.fc.days.map((d, i) => `<b>${i === 0 ? '今日' : '明日'}（${esc(sp.fc.area)}）</b> ${esc(d.weather)}<br>${d.wind ? '風: ' + esc(d.wind) + '<br>' : ''}${d.wave ? '波: ' + esc(d.wave) + '<br>' : ''}`).join('')}<span class="muted">気象庁 ${fmtTime(sp.fc.at)} 発表</span></div>` : ''}
      ${sp.wind ? windChart(sp.wind) : ''}</div>`;
  } else {
    h += `<div class="box"><span class="muted">「📍 現在地」か「📌 ＋の位置を診断」を使うと、その市町村の警報と72時間の風予報をここに表示します。</span></div>`;
  }

  // 九州一覧
  h += `<div class="sec-title"><span>九州の警報・注意報</span><button class="btn small" data-act="refresh">更新</button></div>`;
  if (S.wx.ok) {
    const ov = overview();
    h += ov.rows.map(r => `<div class="wrow"><span class="nm">${esc(r.name)}</span>
      <span class="kd">${r.kinds === null ? '<span class="muted">取得できず</span>' : r.kinds.length ? esc(r.kinds.map(kindLabel).join('・')) : '<span class="muted">発表なし</span>'}</span>
      <span class="lvb l${Math.max(r.level, 0)}">${r.level < 0 ? '—' : LEVEL_NAME[r.level]}</span></div>`).join('');
    h += `<div class="muted" style="margin-top:6px">気象庁の発表を ${fmtTime(S.wx.at)} に取得。県内のどこかで発表中の種別をまとめています。</div>`;
  } else {
    h += `<div class="muted">${S.wx.loading ? '取得中…' : '取得できませんでした（オフラインの可能性）。'}</div>`;
  }

  // 川の氾濫警報・キキクル
  const rk = S.risk;
  h += `<div class="sec-title"><span>川の氾濫警報・いまの危険度</span></div><div class="box"><h4>🌊 指定河川（国・県が指定した大きな川）</h4>`
    + (rk.loading ? '<span class="muted">取得中…</span>' : !rk.rivers ? '取得できませんでした。'
      : rk.rivers.length ? rk.rivers.map(r => `<div class="wrow"><span class="kd"><b>${esc(r.name)}</b></span><span class="lvb l${r.level}">レベル${r.level} ${RIVER_LEVEL[r.level] || ''}</span></div>`).join('')
        + (rk.demo ? '<div class="muted">※表示確認用のサンプルです。実際の発表ではありません。</div>' : '')
        : `九州の指定河川（${S.rivers.length}河川・区間）に、氾濫注意報以上の発表はありません。`)
    + `<div class="muted">${rk.ok ? `気象庁 ${fmtTime(rk.at)} 時点。` : ''}発表中の川は地図に色付きの線で出ます。中小の川は対象外です。</div>
      <div class="actions">
        <button data-act="kland" class="${S.layers.kland ? 'on' : ''}">${S.layers.kland ? '✓ ' : ''}土砂キキクルを地図に重ねる</button>
        <button data-act="kinund" class="${S.layers.kinund ? 'on' : ''}">${S.layers.kinund ? '✓ ' : ''}浸水キキクルを地図に重ねる</button>
      </div></div>`;

  // 公式情報へのリンク
  const link = ([t, u]) => `<a href="${u}" target="_blank" rel="noopener">${esc(t)}</a>`;
  const myPref = sp?.addr?.muni && PREFS[sp.addr.muni.slice(0, 2)] ? sp.addr.muni.slice(0, 2) : '';
  const prefOrder = Object.keys(PREFS).sort((a, b) => (b === myPref) - (a === myPref));
  h += `<div class="sec-title"><span>公式情報（避難指示・道路・フェリー）</span></div>
    <details class="box fold" ${myPref ? 'open' : ''}><summary>🏃 避難指示・避難所の開設状況</summary>
      ${prefOrder.map(c => `<div class="lrow${c === myPref ? ' me' : ''}"><b>${PREFS[c]}</b>${link(['避難情報・開設状況', evacUrl(c)])}${link(['県の防災ページ', PREF_PORTAL[c]])}</div>`).join('')}
      <div class="muted">「避難情報・開設状況」は Yahoo!防災の県別ページ（自治体の発表を集約）。確実なのは市町村の発表・防災無線です。</div></details>
    <details class="box fold"><summary>🚧 通行止め・道路</summary><div class="links">${ROAD_LINKS.map(link).join('')}</div>
      <div class="muted">台風時は橋・海沿い・峠から先に止まります。高速道路は風速で通行止めになります。</div></details>
    <details class="box fold"><summary>⛴ フェリーの運航状況</summary><div class="links">${FERRY_LINKS.map(link).join('')}</div>
      <div class="muted">主な航路のみ。離島・半島にいるときは、欠航が決まる前（2〜3日前）に動くのが安全です。</div></details>
    <div class="links">
      <a href="https://www.jma.go.jp/bosai/warning/" target="_blank" rel="noopener">気象庁 警報・注意報</a>
      <a href="https://www.jma.go.jp/bosai/risk/" target="_blank" rel="noopener">キキクル（危険度分布）</a>
      <a href="https://www.jma.go.jp/bosai/flood/" target="_blank" rel="noopener">指定河川洪水予報</a>
      <a href="https://www.river.go.jp/" target="_blank" rel="noopener">川の防災情報（水位）</a></div>`;
  el.innerHTML = h;
}

/* =========================================================================
 * モーダル: 重ねる / チェックリスト / このアプリについて
 * ====================================================================== */
function openModal(title, html) {
  $('#modal-title').textContent = title;
  $('#modal-body').innerHTML = html;
  $('#modal').hidden = false;
}
function closeModal() { $('#modal').hidden = true; }

function openLayers() {
  const row = (id, title, sub) => `<div class="sw"><input type="checkbox" id="ly-${id}" data-layer="${id}" ${S.layers[id] ? 'checked' : ''}><label for="ly-${id}">${title}<small>${sub}</small></label></div>`;
  openModal('地図に重ねる', `
    ${row('flood', '洪水の浸水想定区域', '想定しうる最大規模の雨で川が氾濫した場合の浸水の深さ')}
    ${row('tide', '高潮の浸水想定区域', '台風で海面が上がった場合の浸水の深さ（指定のある沿岸のみ）')}
    ${row('land', '土砂災害警戒区域', '土石流・急傾斜地の崩壊・地すべり')}
    <h3>いまの危険度（気象庁キキクル・10分ごと更新）</h3>
    ${row('kland', '土砂キキクル', '大雨による土砂災害の危険度。黄→赤→紫→黒の順に危険')}
    ${row('kinund', '浸水キキクル', '短時間の強い雨による浸水の危険度')}
    <h3>そのほか</h3>
    ${row('michi', '道の駅を表示', '緑の丸。避難場所の指定ではありません')}
    ${row('tracks', '今年の台風の経路', '気象庁の解析。九州の300km以内を通ったものは紫')}
    <h3>地図の印</h3>
    <div class="depth">
      <span><i style="background:#15507f;border-radius:50%"></i>指定緊急避難場所</span>
      <span><i style="background:#f08a24;border-radius:50%"></i>車向き（推定・備考あり）</span>
      <span><i style="background:#2a9d8f;border-radius:50%"></i>道の駅</span>
      <span>★ 保存済み</span>
    </div>
    <p class="muted">ハザードマップ（上の3つ）は「起こりうる最大の想定」で、地図を拡大（ズーム9以上）すると表示されます。キキクルは「いま実際に高まっている危険度」です。出典: ハザードマップポータルサイト（国土交通省・国土地理院）、気象庁</p>`);
}

const CHECKLIST = [
  ['2〜3日前（進路に入りそうなら）', [
    ['c1', '離島・半島の先にいるなら、フェリー欠航や橋の通行止めの前に本土側・内陸側へ出る'],
    ['c2', '燃料を満タンに。飲み水・食料・サブバッテリーの充電も済ませる'],
    ['c3', '進路の右側（東側）は風が強まりやすい。進路から離れる方向へ早めに移動する'],
    ['c4', 'このアプリで行き先候補を2〜3か所「★ 保存」しておく（電波が落ちる前に）']
  ]],
  ['前日〜当日（停める場所）', [
    ['c5', '海沿い・河口・川沿い・アンダーパスの近くに停めない（「診断」で浸水想定を確認）'],
    ['c6', '崖の下、沢の出口、大きな木・看板・足場・自販機の近くを避ける'],
    ['c7', '建物の風下側に、風に対して車の前か後ろを向けて停める（横風を受けない向き）'],
    ['c8', 'ルーフのソーラーパネル・キャリア・サイドオーニング・外の荷物をしまう'],
    ['c9', '立体駐車場を使うなら高さ制限を確認（ハイルーフは2.1m制限に入らないことが多い）'],
    ['c10', '暴風域に入る予報なら車に留まらず、避難場所や宿など頑丈な建物へ']
  ]],
  ['通過後', [
    ['c11', '吹き返しの風が収まるまで動かない。目に入っても再び強まる'],
    ['c12', '冠水した道には入らない。水に浸かった車はエンジンをかけない'],
    ['c13', '倒木・土砂・停電の信号に注意。山道より幹線道路を選ぶ']
  ]]
];
function openChecklist() {
  openModal('台風の備えチェックリスト', CHECKLIST.map(([title, items]) => `<h3>${title}</h3>`
    + items.map(([id, text]) => `<label class="ck"><input type="checkbox" data-check="${id}" ${S.checks[id] ? 'checked' : ''}><span>${esc(text)}</span></label>`).join('')).join('')
    + `<p><button class="btn small" data-act="resetcheck">チェックをすべて外す</button></p>
       <p class="muted">一般的な目安です。自治体の避難情報が出たら、それに従ってください。</p>`);
}

function openAbout() {
  const m = S.meta || {};
  const total = Object.values(m.shelterCounts || {}).reduce((a, b) => a + b, 0);
  openModal('データの出典と注意事項', `
    <h3>このアプリについて</h3>
    <p>九州を車中泊で旅する人が、台風のときに「いま停めている場所は大丈夫か」「どこへ逃げるか」を素早く判断するための道具です。試作段階であり、情報の正確さ・最新性は保証しません。<strong>避難の判断は自治体の避難情報と気象庁の発表を優先してください。</strong></p>
    <h3>出典</h3>
    <ul>
      <li>避難場所: 国土地理院「指定緊急避難場所データ」${total ? `（${total.toLocaleString()}件、${esc(m.sheltersBuilt || '')} 取得）` : ''}。市町村からの提供分のみで、未掲載の自治体・施設があります。</li>
      <li>道の駅: © OpenStreetMap contributors（ODbL）${m.michinoekiCount ? `（${m.michinoekiCount}駅、${esc(m.michinoekiBuilt || '')} 取得）` : ''}。位置・名称に誤りや抜けがあり得ます。</li>
      <li>地図・標高・住所: 国土地理院（地理院タイル、標高API、逆ジオコーダ）</li>
      <li>浸水想定・土砂災害警戒区域: ハザードマップポータルサイト</li>
      <li>警報・注意報、天気予報、台風、キキクル（危険度分布）、指定河川の氾濫警報: 気象庁ホームページの防災情報</li>
      <li>風の時間別予報: <a href="https://open-meteo.com/" target="_blank" rel="noopener">Open-Meteo</a>（数値予報モデル。公式の予報ではありません）</li>
    </ul>
    <h3>「車向き」の表示について</h3>
    <p>公的データに駐車場の広さや車高制限の情報はありません。オレンジの印は、施設名（公園・運動施設・体育館など）や自治体の備考からの<strong>推定</strong>です。実際に入れたかは「★ 保存」から自分で記録できます。</p>
    <h3>位置情報とプライバシー</h3>
    <p>診断した地点の座標は、標高・住所の取得のため国土地理院へ、風予報の取得のため Open-Meteo へ送られます（風予報は約100m単位に丸めます）。浸水想定やキキクルの確認では、その地点を含む地図タイルの番号がハザードマップポータルサイトと気象庁へ伝わります。保存した場所・メモ・チェックはこの端末の中だけに保存され、どこにも送信しません。</p>
    <h3>保存した場所のバックアップ</h3>
    <p>保存した場所とメモは、この端末のこのブラウザにだけ入っています。機種変更やブラウザのデータ消去に備えて、ファイルに書き出しておけます（別の端末で読み込めます）。</p>
    ${backupHtml()}
    <h3>オフライン</h3>
    <p>一度開くと、避難場所データと表示済みの地図は端末に残り、電波がなくても検索できます。気象情報・診断は通信が必要です。</p>`);
}

/* =========================================================================
 * UI
 * ====================================================================== */
function switchTab(tab) {
  S.tab = tab;
  document.querySelectorAll('.tab').forEach(b => { const on = b.dataset.tab === tab; b.classList.toggle('on', on); b.setAttribute('aria-selected', on); });
  for (const t of ['list', 'spot', 'wx']) $('#panel-' + t).hidden = t !== tab;
  if (tab === 'wx') renderWx();
  if (tab === 'spot') renderSpot();
}
function setSheet(mode) {
  const m = $('#main');
  m.classList.remove('sheet-min', 'sheet-half', 'sheet-full');
  m.classList.add('sheet-' + mode);
  setTimeout(() => map.invalidateSize({ animate: false }), 260);
}

function locate() {
  if (!navigator.geolocation) { toast('この端末では位置情報を使えません。地図を動かして「📌 ＋の位置を診断」を使ってください'); return; }
  toast('現在地を取得中…');
  navigator.geolocation.getCurrentPosition(
    pos => {
      const { latitude: lat, longitude: lng } = pos.coords;
      map.setView([lat, lng], Math.max(map.getZoom(), 13));
      runSpot(lat, lng, 'gps');
    },
    () => toast('位置情報を取得できませんでした。地図を動かして「📌 ＋の位置を診断」でも調べられます'),
    { enableHighAccuracy: true, timeout: 12000, maximumAge: 60000 }
  );
}

function bindUI() {
  $('#btn-locate').addEventListener('click', locate);
  $('#btn-pin').addEventListener('click', () => { const c = map.getCenter(); runSpot(c.lat, c.lng, 'pin'); });
  $('#btn-layers').addEventListener('click', openLayers);
  $('#btn-check').addEventListener('click', openChecklist);
  $('#btn-about').addEventListener('click', openAbout);
  $('#status').addEventListener('click', () => { switchTab('wx'); if ($('#main').classList.contains('sheet-min')) setSheet('half'); });

  $('#hz-select').addEventListener('change', e => { S.f.hz = e.target.value; e.target.classList.toggle('on', !!S.f.hz); applyFilters(); });
  $('#pref-select').addEventListener('change', e => {
    S.f.pref = e.target.value; e.target.classList.toggle('on', !!S.f.pref);
    applyFilters();
    if (S.f.pref && S.filtered.length) map.fitBounds(L.latLngBounds(S.filtered.map(s => [s.lat, s.lng])).pad(.05));
  });
  const tog = (id, key) => $(id).addEventListener('click', e => {
    S.f[key] = !S.f[key];
    e.currentTarget.classList.toggle('on', S.f[key]);
    e.currentTarget.setAttribute('aria-pressed', S.f[key]);
    applyFilters();
  });
  tog('#btn-vehicle', 'vehicle'); tog('#btn-fav', 'fav');

  document.querySelectorAll('.tab').forEach(b => b.addEventListener('click', () => { switchTab(b.dataset.tab); if ($('#main').classList.contains('sheet-min')) setSheet('half'); }));
  $('#grip').addEventListener('click', () => {
    const m = $('#main').classList;
    setSheet(m.contains('sheet-half') ? 'full' : m.contains('sheet-full') ? 'min' : 'half');
  });

  // 一覧・詳細
  $('#panel-list').addEventListener('click', e => {
    if (e.target.closest('a')) return;
    const act = e.target.closest('[data-act]')?.dataset.act;
    const big = e.target.closest('[data-big]');
    if (e.target.id === 'more') { S.listLimit += 30; renderList(); return; }
    if (act === 'close') { S.sel = null; drawSelection(); renderDetail(); return; }
    if (act === 'fav' && S.sel) { toggleFav(S.sel); return; }
    if (act === 'export') { exportData(); return; }
    if (act === 'import') { pickImport(); return; }
    if (act === 'spot' && S.sel) { runSpot(S.sel.lat, S.sel.lng, 'pin'); return; }
    if (big && S.sel && S.favs[S.sel.key]) {
      S.favs[S.sel.key].big = big.dataset.big;
      lsSet('kvs.fav.v1', S.favs);
      renderDetail();
      if (S.f.vehicle) applyFilters(); else { redrawMarkers(); renderList(); }
      return;
    }
    const card = e.target.closest('.card');
    if (card) select(S.byId.get(Number(card.dataset.id)));
  });
  $('#panel-list').addEventListener('input', e => {
    if (e.target.id === 'memo' && S.sel && S.favs[S.sel.key]) { S.favs[S.sel.key].memo = e.target.value; lsSet('kvs.fav.v1', S.favs); }
  });
  $('#panel-spot').addEventListener('click', e => {
    if (e.target.closest('[data-act="tolist"]')) { switchTab('list'); return; }
    const card = e.target.closest('.card');
    if (card) select(S.byId.get(Number(card.dataset.id)));
  });
  $('#panel-wx').addEventListener('click', e => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'refresh') { toast('気象情報を更新中…'); refreshWeather().then(() => toast('更新しました')); }
    if (act === 'tcmap') { showTyphoonOnMap(); if (window.innerWidth < 900) setSheet('min'); }
    if (act === 'kland' || act === 'kinund') { setLayer(act, !S.layers[act]); renderWx(); if (S.layers[act] && S.risk.ok && window.innerWidth < 900) setSheet('min'); }
    if (act === 'tracks') { setLayer('tracks', !S.layers.tracks); if (S.layers.tracks) { map.setView([30.5, 131], 5); if (window.innerWidth < 900) setSheet('min'); } renderWx(); }
  });

  // モーダル
  $('#modal-close').addEventListener('click', closeModal);
  $('#modal').addEventListener('click', e => { if (e.target.id === 'modal') closeModal(); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape') closeModal(); });
  $('#modal-body').addEventListener('change', e => {
    const ly = e.target.dataset.layer, ck = e.target.dataset.check;
    if (ly) setLayer(ly, e.target.checked);
    if (ck) { S.checks[ck] = e.target.checked; lsSet('kvs.check.v1', S.checks); }
  });
  $('#modal-body').addEventListener('click', e => {
    if (e.target.closest('[data-act="resetcheck"]')) { S.checks = {}; lsSet('kvs.check.v1', S.checks); openChecklist(); }
    if (e.target.closest('[data-act="export"]')) exportData();
    if (e.target.closest('[data-act="import"]')) { closeModal(); pickImport(); }
  });
}

/* ---------------- 起動 ---------------- */
window.addEventListener('DOMContentLoaded', async () => {
  initMap();
  bindUI();
  renderStatus(); renderSpot(); renderWx();
  S.ready = loadData().then(applyFilters);                              // 先に作る（気象側が河川コード表を待つ）
  refreshWeather();
  setInterval(() => { if (!document.hidden) refreshWeather(); }, 10 * 60 * 1000);
  await S.ready;
  if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(() => {});
});
