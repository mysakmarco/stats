// Moon Stats: серверна підготовка даних (GitHub Actions).
// Качає таблиці бірж (посилання беруться з зашифрованого config.js паролем сайту),
// розбирає .xlsx, перетворює аркуші *Events у компактний бінарний формат,
// шифрує тим самим ключем, що й сайт (PBKDF2 + AES-GCM), і пише в OUT/<біржа>/.
// Сайт потім вантажить готові файли замість цілого .xlsx — без розбору XML у браузері.
//
// Запуск: MOONSTATS_PASSWORD=... node moonstats/build.mjs <config.js> <OUT>
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import vm from 'node:vm';

const [cfgPath = 'config.js', OUT = 'data'] = process.argv.slice(2);
const PW = process.env.MOONSTATS_PASSWORD || '';
const LOCAL = process.env.MOONSTATS_LOCAL_XLSX || ''; // для тестів: ex=файл.xlsx;...

// ---------- ключ і шифрування (сумісно з WebCrypto на сайті) ----------
function loadCfg() {
  const ctx = { window: {} };
  vm.runInNewContext(fs.readFileSync(cfgPath, 'utf8'), ctx);
  return ctx.window;
}
function deriveKey(pw, saltB64) {
  return crypto.pbkdf2Sync(pw, Buffer.from(saltB64, 'base64'), 310000, 32, 'sha256');
}
function openBox(key, box) {
  const ct = Buffer.from(box.ct, 'base64');
  const d = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(box.iv, 'base64'));
  d.setAuthTag(ct.subarray(ct.length - 16));
  return JSON.parse(Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]).toString('utf8'));
}
function seal(key, buf) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([c.update(buf), c.final(), c.getAuthTag()]);
  return Buffer.concat([Buffer.from('MS1'), iv, ct]); // "MS1" + iv(12) + ciphertext+tag
}

// ---------- посилання ----------
function gsToUrl(u) {
  u = String(u || '').trim(); if (!u) return null;
  if (/\/pub(html)?\b|output=/.test(u)) {
    u = u.replace('/pubhtml', '/pub');
    if (/[?&]output=/.test(u)) u = u.replace(/([?&])output=[^&]*/, '$1output=xlsx'); else u += (u.includes('?') ? '&' : '?') + 'output=xlsx';
    return u.replace(/[?&](gid|single)=[^&]*/g, '');
  }
  const m = /\/spreadsheets\/d\/([a-zA-Z0-9_-]{20,})/.exec(u);
  if (m) return 'https://docs.google.com/spreadsheets/d/' + m[1] + '/export?format=xlsx';
  return u;
}

// ---------- XLSX ----------
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
function unesc(s) {
  if (s.indexOf('&') < 0) return s;
  return s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e) => {
    if (e[0] === '#') return String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
    return ENT[e] ?? m;
  });
}
function attr(s, k) {
  const m = new RegExp('(?:^|\\s)(?:\\w+:)?' + k + '\\s*=\\s*"([^"]*)"').exec(s) || new RegExp('(?:^|\\s)(?:\\w+:)?' + k + "\\s*=\\s*'([^']*)'").exec(s);
  return m ? unesc(m[1]) : null;
}
function readZip(buf) {
  let e = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i--) if (buf.readUInt32LE(i) === 0x06054b50) { e = i; break; }
  if (e < 0) throw new Error('не xlsx (немає zip-структури)');
  const cnt = buf.readUInt16LE(e + 10); let p = buf.readUInt32LE(e + 16);
  const map = new Map();
  for (let k = 0; k < cnt; k++) {
    const method = buf.readUInt16LE(p + 10), csize = buf.readUInt32LE(p + 20);
    const nl = buf.readUInt16LE(p + 28), xl = buf.readUInt16LE(p + 30), cl = buf.readUInt16LE(p + 32), off = buf.readUInt32LE(p + 42);
    map.set(buf.toString('utf8', p + 46, p + 46 + nl).toLowerCase(), { method, csize, off });
    p += 46 + nl + xl + cl;
  }
  return n => {
    const en = map.get(n.toLowerCase()); if (!en) return null;
    const st = en.off + 30 + buf.readUInt16LE(en.off + 26) + buf.readUInt16LE(en.off + 28);
    const raw = buf.subarray(st, st + en.csize);
    return (en.method === 0 ? raw : zlib.inflateRawSync(raw)).toString('utf8');
  };
}
function openBook(buf) {
  const z = readZip(buf);
  const wb = z('xl/workbook.xml'); if (!wb) throw new Error('немає xl/workbook.xml');
  const rels = z('xl/_rels/workbook.xml.rels') || '';
  const relMap = {}; for (const m of rels.matchAll(/<(?:\w+:)?Relationship\b([^>]*)>/g)) relMap[attr(m[1], 'Id')] = attr(m[1], 'Target');
  const sheets = []; for (const m of wb.matchAll(/<(?:\w+:)?sheet\b([^>]*)>/g)) {
    let t = relMap[attr(m[1], 'id')] || ''; t = t.startsWith('/') ? t.slice(1) : 'xl/' + t.replace(/^\.\//, '');
    sheets.push({ name: attr(m[1], 'name'), path: t });
  }
  let shared = null;
  const getShared = () => {
    if (shared) return shared; shared = [];
    const ss = z('xl/sharedStrings.xml'); if (!ss) return shared;
    for (const m of ss.matchAll(/<(?:\w+:)?si>([\s\S]*?)<\/(?:\w+:)?si>|<(?:\w+:)?si\/>/g)) {
      if (m[1] === undefined) { shared.push(''); continue; }
      const inner = m[1].replace(/<(?:\w+:)?rPh\b[\s\S]*?<\/(?:\w+:)?rPh>/g, '');
      let s = ''; for (const t of inner.matchAll(/<(?:\w+:)?t(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?t>/g)) s += t[1];
      shared.push(unesc(s));
    }
    return shared;
  };
  function readSheet(name) {
    const sh = sheets.find(s => s.name.trim().toLowerCase() === name.trim().toLowerCase());
    const xml = z(sh.path); if (xml == null) throw new Error('не вдалося прочитати ' + sh.path);
    const sst = getShared();
    const rows = []; let autoRow = 0;
    const re = /<(?:\w+:)?c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?c>)/g;
    let m;
    while ((m = re.exec(xml))) {
      const a = m[1], inner = m[2] || '';
      const r = attr(a, 'r'); let row, col;
      if (r) { const mm = /^([A-Z]+)(\d+)$/i.exec(r); col = 0; for (const ch of mm[1].toUpperCase()) col = col * 26 + (ch.charCodeAt(0) - 64); col--; row = +mm[2] - 1; }
      else { row = autoRow; col = (rows[row] || []).length; }
      autoRow = row;
      const t = attr(a, 't') || 'n';
      let v = null;
      const vm_ = /<(?:\w+:)?v>([\s\S]*?)<\/(?:\w+:)?v>/.exec(inner);
      if (t === 's') v = vm_ ? (sst[+vm_[1]] ?? '') : '';
      else if (t === 'inlineStr') { let s = ''; for (const tt of inner.matchAll(/<(?:\w+:)?t(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?t>/g)) s += tt[1]; v = unesc(s); }
      else if (t === 'str' || t === 'e' || t === 'd') v = vm_ ? unesc(vm_[1]) : '';
      else if (t === 'b') v = vm_ ? (+vm_[1]) : null;
      else if (vm_) { const f = parseFloat(vm_[1]); v = Number.isFinite(f) ? f : unesc(vm_[1]); }
      (rows[row] || (rows[row] = []))[col] = v;
    }
    return rows;
  }
  return { sheets, readSheet };
}

// ---------- розбір значень (так само, як на сайті) ----------
const DAY = 86400000;
function parseDt(v) {
  if (v == null || v === '') return null;
  if (typeof v === 'number') { if (v > 20000 && v < 100000) return Math.round((v - 25569) * DAY / 1000) * 1000; return null; }
  const s = String(v).trim(); if (!s) return null;
  const n = s.match(/\d+/g); if (!n || n.length < 3) return null;
  const N = n.map(Number); let y, mo, d, r;
  if (s.includes('-') && N[0] > 1900) { [y, mo, d] = N; r = N.slice(3); }
  else if (s.includes('/')) { mo = N[0]; d = N[1]; y = N[2]; r = N.slice(3); }
  else if (s.includes('.') && N[2] > 1900) { d = N[0]; mo = N[1]; y = N[2]; r = N.slice(3); }
  else return null;
  let h = r[0] || 0; const mi = r[1] || 0, se = r[2] || 0, up = s.toUpperCase();
  if (up.includes('PM') && h < 12) h += 12; if (up.includes('AM') && h === 12) h = 0;
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59) return null;
  return Date.UTC(y, mo - 1, d, h, mi, se);
}
function parseX(v, pct) {
  if (v == null || v === '') return null;
  if (typeof v === 'number') return pct ? v * 100 : v;
  const s = String(v).trim(); if (!s) return null;
  const f = Number(s.replace(/%/g, '').replace(/,/g, '.').replace(/\s+/g, '').replace(/−/g, '-'));
  return Number.isFinite(f) ? f : null;
}
const parsePct = v => parseX(v, true);

// ---------- аркуш -> компактний бінарний формат ----------
// Числа зберігаються як Int32 з масштабом 10^dec (порожнє = NULL). Час — дельти в секундах.
const NULL = -2147483648;
function scaleFor(vals) {
  for (let dec = 0; dec <= 6; dec++) {
    const k = 10 ** dec; let ok = true, mx = 0;
    for (const v of vals) { if (v == null) continue; const s = v * k; if (Math.abs(s - Math.round(s)) > 1e-6 * Math.max(1, Math.abs(s))) { ok = false; break; } mx = Math.max(mx, Math.abs(s)); }
    if (ok) return mx < 2e9 ? dec : -1;
  }
  return -1; // не вміщається в Int32 → Float64
}
function packCol(vals) {
  const dec = scaleFor(vals);
  if (dec < 0) { const a = new Float64Array(vals.length); vals.forEach((v, i) => a[i] = v == null ? NaN : v); return { dec: -1, buf: Buffer.from(a.buffer) }; }
  const k = 10 ** dec, a = new Int32Array(vals.length);
  vals.forEach((v, i) => a[i] = v == null ? NULL : Math.round(v * k));
  return { dec, buf: Buffer.from(a.buffer) };
}
function buildTab(rows, name) {
  let hi = -1; for (let i = 0; i < Math.min(rows.length, 20); i++) if ((rows[i] || []).some(c => String(c ?? '').trim().toLowerCase() === 'coin')) { hi = i; break; }
  if (hi < 0) throw new Error(`на аркуші ${name} немає рядка заголовків`);
  const h = rows[hi].map(c => String(c ?? '').trim().toLowerCase());
  const f = p => h.findIndex(x => x && x.startsWith(p));
  const ci = { d: f('date'), c: f('coin'), l: f('leverage'), s: f('side'), sp: f('spike'), rb: f('rollback') };
  for (const k of ['d', 'c', 's', 'sp', 'rb']) if (ci[k] < 0) throw new Error(`на аркуші ${name} немає колонки ${k}`);
  const core = new Set(Object.values(ci).filter(x => x >= 0));
  let xcols = []; rows[hi].forEach((c, idx) => { const lab = String(c ?? '').trim(); if (!lab || core.has(idx) || /^notes?$/i.test(lab)) return; xcols.push({ label: lab, idx, pct: /\(%\)\s*$/.test(lab) }); });
  const T = [], C = [], L = [], SD = [], SP = [], RB = [], X = xcols.map(() => []);
  const dict = () => { const m = new Map(), a = []; return { a, id: s => { let i = m.get(s); if (i === undefined) { i = a.length; a.push(s); m.set(s, i); } return i; } }; };
  const coins = dict(), levs = dict(), sides = dict();
  let bad = 0;
  for (let i = hi + 1; i < rows.length; i++) {
    const r = rows[i]; if (!r) continue;
    const coin = String(r[ci.c] ?? '').trim(); if (!coin) continue;
    const t = parseDt(r[ci.d]), sp = parsePct(r[ci.sp]), rb = parsePct(r[ci.rb]);
    if (t == null || sp == null || rb == null) { bad++; continue; }
    let side = String(r[ci.s] ?? '').replace(/\s+/g, ''); const sl = side.toLowerCase(); if (sl === 'long') side = 'Long'; else if (sl === 'short') side = 'Short';
    const lev = ci.l >= 0 ? String(r[ci.l] ?? '').trim().replace(/x$/i, '') : '';
    T.push(t); C.push(coins.id(coin)); L.push(levs.id(lev)); SD.push(sides.id(side));
    SP.push(+sp.toFixed(6)); RB.push(+rb.toFixed(6));
    xcols.forEach((c, j) => { const v = parseX(r[c.idx], c.pct); X[j].push(v == null ? null : +v.toFixed(6)); });
  }
  // прибрати колонки без жодного числа
  const keep = xcols.map((c, j) => !/^unnamed/i.test(c.label) && X[j].some(v => v != null));
  const XK = X.filter((_, j) => keep[j]); xcols = xcols.filter((_, j) => keep[j]);
  const n = T.length;
  const tSec = new Int32Array(n); let prev = 0; for (let i = 0; i < n; i++) { const s = Math.round(T[i] / 1000); tSec[i] = s - prev; prev = s; }
  const parts = [], cols = [];
  const add = (key, buf, extra) => { cols.push(Object.assign({ key, len: buf.length }, extra)); parts.push(buf); };
  add('t', Buffer.from(tSec.buffer));
  add('c', Buffer.from((coins.a.length > 65535 ? Uint32Array : Uint16Array).from(C).buffer), { w: coins.a.length > 65535 ? 4 : 2 });
  add('l', Buffer.from(Uint16Array.from(L).buffer));
  add('s', Buffer.from(Uint16Array.from(SD).buffer));
  for (const [key, vals] of [['sp', SP], ['rb', RB]]) { const p = packCol(vals); add(key, p.buf, { dec: p.dec }); }
  XK.forEach((vals, j) => { const p = packCol(vals); add('x' + j, p.buf, { dec: p.dec }); });
  // вирівнювання по 8 байт
  const body = []; let off = 0;
  for (let i = 0; i < parts.length; i++) { const pad = (8 - (off % 8)) % 8; if (pad) { body.push(Buffer.alloc(pad)); off += pad; } cols[i].off = off; body.push(parts[i]); off += parts[i].length; }
  const head = Buffer.from(JSON.stringify({ v: 1, name, n, bad, coins: coins.a, levs: levs.a, sides: sides.a, xcols: xcols.map(c => ({ label: c.label, pct: c.pct })), cols }));
  const hl = Buffer.alloc(4); hl.writeUInt32LE(head.length);
  let pre = Buffer.concat([hl, head]); const pad = (8 - (pre.length % 8)) % 8; if (pad) pre = Buffer.concat([pre, Buffer.alloc(pad)]);
  return { n, bad, data: Buffer.concat([pre, ...body]) };
}

// ---------- головне ----------
async function download(url) {
  const sep = url.includes('?') ? '&' : '?';
  const r = await fetch(url + sep + '_t=' + Date.now(), { redirect: 'follow', headers: { 'user-agent': 'Mozilla/5.0 moonstats-bot' } });
  if (!r.ok) throw new Error('Google відповів ' + r.status);
  const buf = Buffer.from(await r.arrayBuffer());
  if (!(buf[0] === 0x50 && buf[1] === 0x4b)) throw new Error('за посиланням не xlsx — таблиця не опублікована (Файл → Поділитися → Опублікувати в Інтернеті → .xlsx) або потрібен вхід у Google');
  return buf;
}

async function main() {
  const t0 = Date.now();
  const W = loadCfg();
  let key = null, urls = {};
  if (LOCAL) {
    key = deriveKey(PW, W.MOON_CFG.salt);
    for (const part of LOCAL.split(';')) { const [ex, f] = part.split('='); urls[ex] = 'file:' + f; }
  } else {
    if (!PW) throw new Error('немає секрету MOONSTATS_PASSWORD');
    key = deriveKey(PW, W.MOON_CFG.salt);
    let cfg; try { cfg = openBox(key, W.MOON_CFG); } catch (e) { throw new Error('невірний MOONSTATS_PASSWORD (не розшифровує config.js)'); }
    urls.binance = cfg.url;
    for (const [ex, v] of Object.entries(cfg)) if (!['url', 'log', 'k', 'v'].includes(ex) && typeof v === 'string' && /^https?:/.test(v)) urls[ex] = v;
    for (const [ex, box] of Object.entries(W.MOON_CFG_EX || {})) if (!urls[ex]) { try { const o = openBox(key, box); if (o && o.url) urls[ex] = o.url; } catch (e) {} }
  }
  const status = { updated: new Date().toISOString(), ex: {} };
  for (const [ex, raw] of Object.entries(urls)) {
    const st = status.ex[ex] = { ok: false };
    const te = Date.now();
    try {
      const buf = raw.startsWith('file:') ? fs.readFileSync(raw.slice(5)) : await download(gsToUrl(raw));
      st.dl_ms = Date.now() - te; st.xlsx_bytes = buf.length;
      const book = openBook(buf);
      const tabs = book.sheets.map(s => s.name).filter(n => /events$/i.test(n.trim()) && !/^arhiv/i.test(n));
      if (!tabs.length) throw new Error('немає аркушів *Events');
      tabs.sort((a, b) => (/^events$/i.test(b) - /^events$/i.test(a)));
      const dir = path.join(OUT, ex); fs.mkdirSync(dir, { recursive: true });
      const index = { v: 1, updated: Date.now(), tabs: [] };
      const prevIdx = (() => { try { return JSON.parse(fs.readFileSync(path.join(dir, 'hashes.json'), 'utf8')); } catch (e) { return {}; } })();
      const hashes = {};
      for (const name of tabs) {
        const r = buildTab(book.readSheet(name), name);
        const gz = zlib.gzipSync(r.data, { level: 9 });
        const hash = crypto.createHash('sha1').update(r.data).digest('hex').slice(0, 16);
        const file = name.replace(/[^A-Za-z0-9_-]/g, '_') + '.bin';
        hashes[file] = hash;
        if (prevIdx[file] !== hash || !fs.existsSync(path.join(dir, file))) fs.writeFileSync(path.join(dir, file), seal(key, gz));
        index.tabs.push({ name, file, h: hash, n: r.n, bad: r.bad, bytes: fs.statSync(path.join(dir, file)).size });
      }
      const changed = JSON.stringify(hashes) !== JSON.stringify(prevIdx);
      if (changed) index.changed = Date.now(); else { try { const o = JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8')); index.changed = o.changed || Date.now(); } catch (e) { index.changed = Date.now(); } }
      fs.writeFileSync(path.join(dir, 'hashes.json'), JSON.stringify(hashes));
      fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify({ changed: index.changed }));
      if (changed || !fs.existsSync(path.join(dir, 'index.bin'))) fs.writeFileSync(path.join(dir, 'index.bin'), seal(key, zlib.gzipSync(Buffer.from(JSON.stringify(index)))));
      st.ok = true; st.changed = changed; st.tabs = index.tabs.map(t => t.name + ':' + t.n); st.ms = Date.now() - te;
      console.log(`${ex}: ${changed ? 'оновлено' : 'без змін'} · ${st.tabs.join(', ')} · ${st.ms} мс`);
    } catch (e) {
      st.err = e.message; console.log(`${ex}: ПОМИЛКА ${e.message}`);
    }
  }
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(OUT, 'status.json'), JSON.stringify(Object.assign(status, { ms: Date.now() - t0 }), null, 1));
}
main().catch(e => { console.error('ПОМИЛКА:', e.message); process.exit(1); });
