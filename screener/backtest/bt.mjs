// Бектест скрінера: прогін історії тим самим кодом аналізу зі screener/index.html.
// Дані: 5m свічки USDⓈ-M futures з https://data.binance.vision (місячні + денні zip),
// запасний варіант OKX REST. 15m / 4H / 1D збираються з 5m (межі UTC, як на біржах).
//
// Без заглядання в майбутнє:
//  • скан робиться в моменти T = початок 15m свічки + 5 хв і + 10 хв (бот live сканує кожні 5 хв);
//  • «жива» (незакрита) 15m свічка = агрегат 5m свічок, що закрились до T — так само неповна, як у live;
//  • незакриті 4H і 1D свічки так само зібрані лише з даних до T (analyze їх відрізає: slice(0,-1));
//  • результат угоди рахує та сама outcome()/simMkt() по 15m свічках ПІСЛЯ сигналу;
//    додатково — точніший прогін по 5m (st5/r5) і MFE/MAE у R по 5m.
//
// Використання:
//   node screener/backtest/bt.mjs [--from 2026-06-01] [--to 2026-12-14] [--coins A,B] [--out results] [--data data-cache]
//   node screener/backtest/bt.mjs --offline-synthetic   (без мережі: випадкові свічки, перевірка що все працює)
import fs from "node:fs";
import vm from "node:vm";
import path from "node:path";
import zlib from "node:zlib";
import {fileURLToPath} from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const arg = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const SYN = args.includes("--offline-synthetic");
const FROM = Date.parse((arg("--from", SYN ? "2026-11-01" : "2026-06-01")) + "T00:00:00Z");
const TO = Date.parse((arg("--to", SYN ? "2026-11-20" : "2026-12-14")) + "T23:59:59Z");
const OUT = path.resolve(arg("--out", SYN ? "results-synthetic" : "results"));
const DATA = path.resolve(arg("--data", "data-cache"));
const HIST_DAYS = 130;               // 1D потребує 120 свічок історії до першого скану
const M5 = 3e5, M15 = 9e5, H4 = 144e5, D1 = 864e5;
fs.mkdirSync(OUT, {recursive: true});
const log = (...a) => { const s = `[${new Date().toISOString().slice(11, 19)}] ` + a.join(" "); console.log(s); };

// ---------------------------------------------------------------- код скрінера у vm (без авто-скану)
const html = fs.readFileSync(path.join(here, "..", "index.html"), "utf8");
const code = html.match(/<script>([\s\S]*)<\/script>/)[1];
const mkEl = () => ({style: {}, dataset: {}, value: "", textContent: "", innerHTML: "", hidden: false, disabled: false,
  classList: {toggle() {}, add() {}, remove() {}, contains() { return false; }},
  addEventListener() {}, querySelector() { return mkEl(); }, querySelectorAll() { return []; },
  focus() {}, click() {}, scrollIntoView() {}, setSelectionRange() {}, appendChild() {}, remove() {},
  setAttribute() {}, getAttribute() { return null; }, closest() { return null; }, select() {}});
const els = {}, store = new Map();
store.set("smc-cfg", JSON.stringify({loop: 0, sound: "0", vibro: "0", notify: "0", lang: "uk"}));
const ctx = {
  document: {getElementById: id => (els[id] ||= mkEl()), querySelector: () => mkEl(), querySelectorAll: () => [],
    addEventListener() {}, createElement: () => mkEl(), createTreeWalker: () => ({nextNode: () => null}),
    documentElement: {lang: "uk"}, body: mkEl(), title: "", execCommand: () => false},
  localStorage: {getItem: k => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: k => store.delete(k)},
  fetch: () => Promise.reject(new Error("offline")), AbortController, Response, Blob, URL, console,
  setTimeout, clearTimeout, setInterval: () => 0, clearInterval() {}, navigator: {}, btoa, atob,
  NodeFilter: {SHOW_TEXT: 4}, location: {reload() {}}, isSecureContext: true, addEventListener() {},
};
ctx.window = ctx; ctx.self = ctx; ctx.top = {}; ctx.BOT = true;   // top≠self → scan() не стартує
vm.createContext(ctx);
vm.runInContext(code, ctx, {filename: "index.html"});
const ev = s => vm.runInContext(s, ctx);
const analyze = ev("analyze"), biasOf = ev("biasOf"), outcome = ev("outcome"), simMkt = ev("simMkt"),
  dupOf = ev("dupOf"), CRIT = ev("CRIT"), cfg = ev("cfg"), WIN_BARS = ev("WIN_BARS"), EXP_BARS = ev("EXP_BARS"),
  decOf = ev("decOf"), clean = ev("clean"), MODES = ev("MODES");
const TFS = MODES[cfg.mode];
// pass() з render() із налаштуваннями за замовчуванням (бот їх не міняє)
const pass = s => (cfg.critonly !== "1" || s.cOk === s.cAll) && s.score >= (+cfg.min || 0) && s.rr >= (+cfg.minrr || 0)
  && s.nOk >= (+cfg.minrules || 0) && (cfg.dir === "all" || s.dir === cfg.dir) && !(cfg.btc === "hide" && s.btcBad);
const A = {tfs: TFS, balance: 0, risk: 1, lookback: Math.max(20, +cfg.lookback || 80), bars: 48};

// ---------------------------------------------------------------- час Києва
const kfmt = new Intl.DateTimeFormat("en-GB", {timeZone: "Europe/Kyiv", weekday: "short", hour: "2-digit", minute: "2-digit", hour12: false});
const kyivAt = t => { const p = kfmt.formatToParts(new Date(t)), g = k => p.find(x => x.type === k).value;
  return {hour: +g("hour") % 24, min: +g("minute"), wd: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].indexOf(g("weekday"))}; };

// ---------------------------------------------------------------- дані
function unzipFirst(buf) {   // мінімальний розбір zip: перший файл через central directory
  let e = buf.length - 22; while (e >= 0 && buf.readUInt32LE(e) !== 0x06054b50) e--;
  if (e < 0) throw new Error("bad zip");
  const cd = buf.readUInt32LE(e + 16), method = buf.readUInt16LE(cd + 10), csize = buf.readUInt32LE(cd + 20), loc = buf.readUInt32LE(cd + 42);
  const start = loc + 30 + buf.readUInt16LE(loc + 26) + buf.readUInt16LE(loc + 28), raw = buf.subarray(start, start + csize);
  return method === 8 ? zlib.inflateRawSync(raw) : raw;
}
let maxDec = 0;
function parseCsv(txt) {
  const out = [];
  for (const line of txt.split("\n")) {
    if (!line || line[0] < "0" || line[0] > "9") continue;   // заголовок
    const f = line.split(",");
    for (const k of [1, 2, 3, 4]) { const i = f[k].indexOf("."); if (i >= 0) { const d = f[k].replace(/0+$/, "").length - i - 1; if (d > maxDec) maxDec = d; } }
    let ts = +f[0]; if (ts > 1e14) ts = Math.floor(ts / 1000);   // мікросекунди → мс
    out.push([ts, +f[1], +f[2], +f[3], +f[4], +f[5]]);
  }
  return out;
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function get(url, tries = 3) {
  for (let a = 0; a < tries; a++) {
    try { const r = await fetch(url); if (r.status === 404) return null; if (!r.ok) throw new Error("HTTP " + r.status);
      return Buffer.from(await r.arrayBuffer()); }
    catch (e) { if (a === tries - 1) throw e; await sleep(1000 * (a + 1)); }
  }
}
async function pool(items, n, fn) { let i = 0; await Promise.all(Array.from({length: n}, async () => { while (i < items.length) { const x = items[i++]; await fn(x); } })); }
const ym = t => new Date(t).toISOString().slice(0, 7), ymd = t => new Date(t).toISOString().slice(0, 10);

async function binance5m(sym, from, to) {
  const dir = path.join(DATA, sym); fs.mkdirSync(dir, {recursive: true});
  const nowMonth = ym(Date.now()), files = [];
  for (let t = Date.parse(ym(from) + "-01T00:00:00Z"); t <= to; ) {
    const m = ym(t), d = new Date(t); d.setUTCMonth(d.getUTCMonth() + 1);
    files.push({k: m, url: `https://data.binance.vision/data/futures/um/monthly/klines/${sym}/5m/${sym}-5m-${m}.zip`, m, mEnd: d.getTime()});
    t = d.getTime();
  }
  const rows = []; maxDec = 0; let found = 0;
  const parts = [];
  for (const f of files) {
    let txt = null; const cache = path.join(dir, f.k + ".csv");
    if (fs.existsSync(cache)) txt = fs.readFileSync(cache, "utf8");
    else if (f.m !== nowMonth) { const b = await get(f.url); if (b) { txt = unzipFirst(b).toString("utf8"); fs.writeFileSync(cache, txt); } }
    if (txt != null) { parts.push(parseCsv(txt)); found++; continue; }
    // місяця ще немає в архіві — беремо денні файли
    const days = [];
    for (let t = Date.parse(f.m + "-01T00:00:00Z"); t < Math.min(f.mEnd, to + 1); t += D1) days.push(ymd(t));
    const got = {};
    await pool(days, 6, async dd => {
      const c = path.join(dir, dd + ".csv");
      if (fs.existsSync(c)) { got[dd] = fs.readFileSync(c, "utf8"); return; }
      const b = await get(`https://data.binance.vision/data/futures/um/daily/klines/${sym}/5m/${sym}-5m-${dd}.zip`);
      if (b) { got[dd] = unzipFirst(b).toString("utf8"); fs.writeFileSync(c, got[dd]); }
    });
    for (const dd of days) if (got[dd]) { parts.push(parseCsv(got[dd])); found++; }
  }
  for (const p of parts) for (const r of p) rows.push(r);
  if (!found) return null;
  rows.sort((a, b) => a[0] - b[0]);
  return {rows: rows.filter((r, i) => i === 0 || r[0] !== rows[i - 1][0]), dec: Math.min(10, maxDec)};
}
async function okx5m(sym, from, to) {   // запасний варіант: OKX history-candles (по 100 штук)
  const inst = sym.replace(/USDT$/, "") + "-USDT-SWAP", rows = []; let after = to + 1;
  for (let i = 0; i < 2000; i++) {
    const b = await get(`https://www.okx.com/api/v5/market/history-candles?instId=${inst}&bar=5m&limit=100&after=${after}`);
    if (!b) return null; const d = JSON.parse(b.toString()); if (d.code !== "0" || !d.data.length) break;
    for (const r of d.data) rows.push([+r[0], +r[1], +r[2], +r[3], +r[4], +r[5]]);
    after = +d.data[d.data.length - 1][0]; if (after <= from) break; await sleep(120);
  }
  if (!rows.length) return null;
  rows.sort((a, b) => a[0] - b[0]);
  const dec = Math.max(...rows.slice(-500).map(r => { const s = String(r[4]); const i = s.indexOf("."); return i < 0 ? 0 : s.length - i - 1; }));
  return {rows: rows.filter((r, i) => i === 0 || r[0] !== rows[i - 1][0]), dec, src: "OKX"};
}
function synthetic5m(sym, from, to) {   // випадкове блукання з трендовими фазами
  let seed = [...sym].reduce((a, c) => a * 31 + c.charCodeAt(0), 7) >>> 0;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  const rows = []; let p = 100 + rnd() * 50, drift = 0;
  for (let t = from; t <= to; t += M5) {
    if (rnd() < 0.002) drift = (rnd() - 0.5) * 0.0008;
    const o = p, c = o * (1 + drift + (rnd() - 0.5) * 0.006), h = Math.max(o, c) * (1 + rnd() * 0.002), l = Math.min(o, c) * (1 - rnd() * 0.002);
    rows.push([t, +o.toFixed(4), +h.toFixed(4), +l.toFixed(4), +c.toFixed(4), Math.round(1000 + rnd() * 5000)]); p = c;
  }
  return {rows, dec: 4, src: "synthetic"};
}

// ---------------------------------------------------------------- агрегація
function agg(rows, tf) {   // закриті свічки tf з 5m (лише повні бакети)
  const out = []; let cur = null, n = 0, need = tf / M5;
  for (const r of rows) {
    const b = Math.floor(r[0] / tf) * tf;
    if (!cur || cur[0] !== b) { if (cur && n === need) out.push(cur); cur = [b, r[1], r[2], r[3], r[4], r[5]]; n = 1; }
    else { cur[2] = Math.max(cur[2], r[2]); cur[3] = Math.min(cur[3], r[3]); cur[4] = r[4]; cur[5] += r[5]; n++; }
  }
  if (cur && n === need) out.push(cur);
  return out;
}
function lowerBound(a, t) { let lo = 0, hi = a.length; while (lo < hi) { const m = (lo + hi) >> 1; if (a[m][0] < t) lo = m + 1; else hi = m; } return lo; }
// незакрита свічка tf на момент T: агрегат 5m, що закрились до T
function forming(r5, i5start, i5end, bucket) {
  if (i5end <= i5start) return null;
  let o = r5[i5start][1], h = -Infinity, l = Infinity, c = 0, v = 0;
  for (let i = i5start; i < i5end; i++) { const r = r5[i]; if (r[2] > h) h = r[2]; if (r[3] < l) l = r[3]; c = r[4]; v += r[5]; }
  return [bucket, o, h, l, c, v];
}

// ---------------------------------------------------------------- MFE/MAE та 5m-прогін
function excursion(j, r5) {
  if (j.tf1 == null) return {};
  const L1 = j.dir === "LONG", risk = Math.abs(j.entry - j.sl);
  let i = lowerBound(r5, j.tf1); const endT = j.t1 != null ? j.t1 + M15 : Infinity;
  // точний момент наливу всередині 15m свічки
  for (; i < r5.length && r5[i][0] < j.tf1 + M15; i++) if (L1 ? r5[i][3] <= j.entry : r5[i][2] >= j.entry) break;
  let mfe = 0, mae = 0;
  for (; i < r5.length && r5[i][0] < endT; i++) {
    const r = r5[i];
    mfe = Math.max(mfe, (L1 ? r[2] - j.entry : j.entry - r[3]) / risk);
    mae = Math.max(mae, (L1 ? j.entry - r[3] : r[2] - j.entry) / risk);
    if (j.t1 == null && (L1 ? r[3] <= j.sl : r[2] >= j.sl)) break;
  }
  return {mfe: +mfe.toFixed(2), mae: +Math.min(mae, 99).toFixed(2)};
}
function ambiguous(j, c15) {
  if (j.tf1 == null) return false;
  const L1 = j.dir === "LONG";
  const fb = c15[lowerBound(c15, j.tf1)];
  if (fb && (L1 ? fb[2] >= j.tp : fb[3] <= j.tp)) return true;          // у свічці наливу торкнулись і TP
  if (j.t1 != null) { const xb = c15[lowerBound(c15, j.t1)];
    if (xb && (L1 ? xb[3] <= j.sl && xb[2] >= j.tp : xb[2] >= j.sl && xb[3] <= j.tp)) return true; }
  return false;
}

// ---------------------------------------------------------------- прогін однієї монети
function replay(sym, d, btc, src) {
  const r5 = clean(d.rows), c15 = agg(r5, M15), c4 = agg(r5, H4), c1 = agg(r5, D1);
  const tick = Math.pow(10, -d.dec), dec = decOf(tick);
  const J = [], seen = new Set(); let scans = 0, flatSkip = 0;
  let i15 = lowerBound(c15, FROM);
  for (; i15 < c15.length && c15[i15][0] <= TO; i15++) {
    const b15 = c15[i15][0];
    for (const off of [M5, 2 * M5]) {
      const T = b15 + off;
      // 4H контекст: закриті 4H до T + незакрита
      const b4 = Math.floor(T / H4) * H4, k4 = lowerBound(c4, b4);
      if (k4 < 61) continue;
      const htfC = c4.slice(Math.max(0, k4 - 199), k4);
      if (biasOf(htfC)[0] === "flat") { flatSkip++; continue; }          // те саме, що flat-фільтр у scan()
      const i5 = lowerBound(r5, T), f4 = forming(r5, lowerBound(r5, b4), i5, b4);
      const b1 = Math.floor(T / D1) * D1, k1 = lowerBound(c1, b1), f1 = forming(r5, lowerBound(r5, b1), i5, b1);
      const f15 = forming(r5, lowerBound(r5, b15), i5, b15);
      if (!f4 || !f1 || !f15 || k1 < 10) continue;
      const htf = htfC.concat([f4]), ctx1 = c1.slice(Math.max(0, k1 - 119), k1).concat([f1]);
      const ltf = c15.slice(Math.max(0, i15 - 299), i15).concat([f15]);
      if (ltf.length < 60) continue;
      const now = kyivAt(T); scans++;
      let s;
      try { s = analyze(sym, ctx1, htf, ltf, now, Object.assign({}, A, {tick, dec})); } catch (e) { continue; }
      if (!s || s.state !== "ENTER") continue;
      // BTC 4H (як у scan: закриті 200 свічок)
      if (btc) { const kb = lowerBound(btc, b4); const hb = biasOf(btc.slice(Math.max(0, kb - 199), kb))[0];
        if (hb) { const ok = (s.dir === "LONG" && hb === "bull") || (s.dir === "SHORT" && hb === "bear"); s.btcBad = !ok && hb !== "flat";
          s.checks.push({k: "btc", ok, t: hb === "flat" ? "BTC без тренду" : `BTC 4H ${hb}` + (ok ? ", в ту ж сторону" : ", проти угоди")}); } }
      s.nAll = s.checks.length; s.nOk = s.checks.filter(c => c.ok === true).length;
      const cr = s.checks.filter(c => CRIT.has(c.k)), op = s.checks.filter(c => !CRIT.has(c.k));
      s.cAll = cr.length; s.cOk = cr.filter(c => c.ok === true).length; s.oAll = op.length; s.oOk = op.filter(c => c.ok === true).length;
      if (!pass(s) || seen.has(s.id)) continue;                          // jAdd: один запис на id
      if (dupOf({id: s.id, symbol: s.symbol, dir: s.dir, t0: T, entry: s.entry, sl: s.sl}, J)) continue;
      seen.add(s.id);
      J.push({id: s.id, win: WIN_BARS, symbol: sym, dir: s.dir, group: "crypto", src, ex: src.toLowerCase(), tf: TFS[2], t0: T, dec,
        entry: s.entry, sl: s.sl, tp: s.tp, rr: +s.rr.toFixed(2), nOk: s.nOk, nAll: s.nAll, tier: s.tier, score: s.score,
        kz: [9, 10, 11, 14, 15, 16].includes(now.hour), wd: now.wd, hour: now.hour, st: "wait", p0: s.price,
        cOk: s.cOk, cAll: s.cAll, oOk: s.oOk, oAll: s.oAll,
        ck: s.checks.map(c => [c.ok === true ? 1 : c.ok === false ? 0 : -1, c.k, CRIT.has(c.k) ? 1 : 0])});
    }
  }
  // результати
  for (const j of J) {
    const k = lowerBound(c15, j.t0 - M15), cs = c15.slice(k, k + 30 * 96);
    simMkt(j, cs);
    const o = outcome(j, cs, WIN_BARS); j.st = o.st; for (const x of ["tf1", "t1", "r", "px1"]) if (o[x] != null) j[x] = o[x];
    if (o.st === "expired") { const a = outcome(j, cs, EXP_BARS); j.alt = {st: a.st, r: a.r ?? null}; }
    const k5 = lowerBound(r5, j.t0 - M5), j5 = Object.assign({}, j, {tf: "5m"}), o5 = outcome(j5, r5.slice(k5, k5 + 30 * 288), WIN_BARS * 3);
    j.st5 = o5.st; j.r5 = o5.r ?? null;
    Object.assign(j, excursion(j, r5));
    j.amb = ambiguous(j, c15);
    if (j.tf1 != null) j.barsFill = Math.round((j.tf1 - Math.floor(j.t0 / M15) * M15) / M15);
    if (j.t1 != null && j.tf1 != null) j.barsHold = Math.round((j.t1 - j.tf1) / M15);
  }
  return {J, scans, flatSkip, bars: c15.length};
}

// ---------------------------------------------------------------- список монет
const LIQUID = ["BTCUSDT", "ETHUSDT", "SOLUSDT", "XRPUSDT", "DOGEUSDT", "BNBUSDT", "ADAUSDT", "LINKUSDT", "AVAXUSDT", "SUIUSDT",
  "LTCUSDT", "BCHUSDT", "DOTUSDT", "NEARUSDT", "AAVEUSDT", "UNIUSDT", "ARBUSDT", "OPUSDT", "APTUSDT", "TIAUSDT", "INJUSDT",
  "ENAUSDT", "WLDUSDT", "TAOUSDT", "FETUSDT", "1000PEPEUSDT", "WIFUSDT", "ONDOUSDT", "TRXUSDT", "HBARUSDT", "FILUSDT",
  "CRVUSDT", "LDOUSDT", "SEIUSDT", "ZECUSDT", "XMRUSDT", "ETCUSDT", "ATOMUSDT", "PENGUUSDT", "HYPEUSDT"];
function coinList() {
  if (arg("--coins")) return arg("--coins").split(",").map(s => s.trim().toUpperCase()).filter(Boolean);
  let jr = [];
  for (const p of [path.join(here, "journal-symbols.txt")]) try { jr = fs.readFileSync(p, "utf8").split(/\s+/).filter(Boolean); } catch (e) {}
  const okJ = jr.filter(s => /^[A-Z0-9]+USDT$/.test(s) && !/STOCK|^NC|QQQ|USDUSDT$|^XA|^XP|COPPER|OIL|SILVER|NVIDIA|SKHYNIX|SNDK|SNPS|NBIS|CRCL/.test(s));
  return [...new Set(["BTCUSDT", ...LIQUID, ...okJ])];
}

// ---------------------------------------------------------------- головне
const t0 = Date.now();
const coins = SYN ? ["BTCUSDT", "AAAUSDT", "BBBUSDT"] : coinList();
log(`coins ${coins.length}, period ${ymd(FROM)}..${ymd(TO)}, synthetic=${SYN}`);
const HFROM = FROM - HIST_DAYS * D1;
async function load(sym) {
  if (SYN) return synthetic5m(sym, HFROM, TO + 10 * D1);
  let d = null, src = "Binance";
  try { d = await binance5m(sym, HFROM, TO + 10 * D1); } catch (e) { log(sym, "binance error", e.message); }
  if (!d) { try { d = await okx5m(sym, HFROM, TO + 10 * D1); src = "OKX"; } catch (e) { log(sym, "okx error", e.message); } }
  if (d) d.src = d.src || src;
  return d;
}
const btcD = await load("BTCUSDT");
const btc4 = btcD ? agg(clean(btcD.rows), H4) : null;
const tradesF = fs.createWriteStream(path.join(OUT, "trades.jsonl"));
const per = {}, all = [];
for (const sym of coins) {
  const s0 = Date.now();
  const d = sym === "BTCUSDT" ? btcD : await load(sym);
  if (!d || d.rows.length < 1000 || d.rows[d.rows.length - 1][0] < FROM) { per[sym] = {skip: d ? "too little data" : "no data"}; log(sym, "skip"); continue; }
  const r = replay(sym, d, btc4, d.src);
  for (const j of r.J) { tradesF.write(JSON.stringify(j) + "\n"); all.push(j); }
  per[sym] = {src: d.src, dec: d.dec, bars15: r.bars, scans: r.scans, flatSkip: r.flatSkip, signals: r.J.length, sec: +((Date.now() - s0) / 1000).toFixed(1)};
  log(sym, JSON.stringify(per[sym]));
}
await new Promise(r => tradesF.end(r));

// ---------------------------------------------------------------- підсумок
function stat(rows, st = "st", r = "r") {
  const c = rows.filter(j => j[st] === "win" || j[st] === "loss"), w = c.filter(j => j[st] === "win");
  const tot = c.reduce((s, j) => s + (j[r] || 0), 0);
  return {n: c.length, win: w.length, wr: c.length ? +(w.length / c.length * 100).toFixed(1) : null, avgR: c.length ? +(tot / c.length).toFixed(3) : null, totR: +tot.toFixed(1)};
}
const mkt = rows => { const c = rows.filter(j => j.mst); const t = c.reduce((s, j) => s + j.mr, 0);
  return {n: c.length, wr: c.length ? +(c.filter(j => j.mst === "win").length / c.length * 100).toFixed(1) : null, avgR: c.length ? +(t / c.length).toFixed(3) : null, totR: +t.toFixed(1)}; };
const cnt = {}; for (const j of all) cnt[j.st] = (cnt[j.st] || 0) + 1;
const summary = {
  generated: new Date().toISOString(), synthetic: SYN, from: ymd(FROM), to: ymd(TO), runtimeSec: Math.round((Date.now() - t0) / 1000),
  setups: all.length, byStatus: cnt,
  limit: stat(all), limit5m: stat(all, "st5", "r5"), market: mkt(all),
  kz: {in: stat(all.filter(j => j.kz)), out: stat(all.filter(j => !j.kz))},
  ambiguous: all.filter(j => j.amb).length,
  notes: ["Монети з Binance futures (або OKX), не з тих бірж, що в live-журналі",
    "Список монет фіксований, а live бере топ-30 за обсягом на момент скану",
    "Скан двічі на 15m свічку (+5 і +10 хв), live — кожні 5 хв",
    "tick оцінений з точності цін у CSV"],
  coins: per,
};
fs.writeFileSync(path.join(OUT, "summary.json"), JSON.stringify(summary, null, 1));
log("done", JSON.stringify({setups: all.length, limit: summary.limit, market: summary.market, kz: summary.kz, runtimeSec: summary.runtimeSec}));
