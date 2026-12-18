/**
 * MoonSpikeStats — автооновлення листа Alerts.
 *
 * Що робить кожні 30 хв:
 *  1. Зміни плеча — з власних листів бірж (Binance, Bybit, OKX, Bitget, Gate, HTX, Hyperliquid).
 *  2. Лістинги, делістинги, релістинги ф'ючерсів цих 7 бірж — з їхніх публічних API.
 *  3. Лістинги й делістинги з оголошень інших бірж: Binance, Bybit, OKX, KuCoin, Upbit, MEXC.
 * Нові події дописує в A–D, старі (не делістинги) прибирає через 30 днів після кінця позначки.
 * Рядки, додані вручну, не чіпає (крім очищення таких самих старих).
 * Стан кожного джерела пише в J2:K3 листа Alerts.
 *
 * Binance і Bybit блокують сервери Google (США), тому їхні дані приносить сервер у Франкфурті
 * (frankfurt-feed.mjs): він шле їх сюди через веб-застосунок (doPost) у прихований лист _feed.
 * Якщо свіжих даних з Франкфурта немає (старші 2 год) — скрипт пробує біржу напряму.
 *
 * Встановлення: Розширення → Apps Script → вставити цей файл → вибрати функцію setup → Виконати → дозволити доступ.
 * Потім: Розгорнути → Нове розгортання → Веб-застосунок (Виконувати від: я, Доступ: усі) → скопіювати URL.
 * Токен для сервера — у журналі виконання setup (рядок «FEED TOKEN»).
 */

const AL = {
  SHEET: 'Alerts',
  EVENT_SHEETS: ['Binance', 'Bybit', 'OKX', 'Bitget', 'Gate', 'HTX', 'Hyperliquid'],
  LEV_LOOKBACK_DAYS: 17,     // скільки днів подій читати для пошуку зміни плеча (вікно 14 + запас)
  ANN_LOOKBACK_DAYS: 60,     // оголошення старші за це — ігноруються
  KEEP_AFTER_DAYS: 30,       // скільки тримати прострочені рядки (не делістинги)
  EVERY_MIN: 30
};
const SS_ID = '1aEtmeordwiM-h3FcFROvfYQ6mD8wkRDxL9WYj4HbH94';
const DAY = 86400000;
const FEED = { SHEET: '_feed', MAX_AGE: 2 * 3600000 };

// ---------------- запуск ----------------
function setup() {
  const pr = PropertiesService.getScriptProperties();
  if (!pr.getProperty('feed_token')) pr.setProperty('feed_token', Utilities.getUuid().replace(/-/g, ''));
  console.log('FEED TOKEN: ' + pr.getProperty('feed_token'));
  ScriptApp.getProjectTriggers().filter(t => ['updateAlerts', 'updateLeverage'].includes(t.getHandlerFunction())).forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('updateAlerts').timeBased().everyMinutes(AL.EVERY_MIN).create();
  ScriptApp.newTrigger('updateLeverage').timeBased().everyHours(1).create();
  updateAlerts();
}

function updateAlerts() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) return;
  try { run_(); } finally { lock.releaseLock(); }
}

function run_() {
  FEED_CACHE_ = null; FEED_KEYS_ = null;
  // Таблиця дуже велика, тож SpreadsheetApp на ній працює хвилинами. Усе читаємо й пишемо через Sheets API.
  const meta = Sheets.Spreadsheets.get(SS_ID, { fields: 'properties.timeZone,sheets.properties.title' });
  const tz = meta.properties.timeZone, titles = new Set(meta.sheets.map(x => x.properties.title));
  const now = Date.now(), win = (parseFloat(String((values_(AL.SHEET + '!K1')[0] || [])[0] || '').replace(',', '.')) || 14) * DAY;
  const status = [], found = [];
  const t0 = Date.now(), DEADLINE = t0 + 270000; // Apps Script обриває виконання через 6 хв — лишаємо запас на запис
  const step = (name, fn) => {
    if (Date.now() > DEADLINE) { status.push(name + ' — пропущено (час)'); return; }
    const s0 = Date.now();
    try { const n = fn(); status.push(name + ' ' + (n === undefined ? 'ok' : n)); } catch (e) { status.push(name + ' ✗ ' + String(e.message || e).slice(0, 60)); }
    console.log(name + ': ' + ((Date.now() - s0) / 1000).toFixed(1) + ' с');
  };

  // поточні рядки
  const rows = values_(AL.SHEET + '!A2:D').filter(r => r[0] && r[1]);
  const cur = rows.map(r => ({ ex: String(r[0]).trim(), coin: String(r[1]).trim().toUpperCase(), why: String(r[2]).trim(), t: toMs_(r[3], tz) }));


  // 2. контракти 7 бірж
  const props = PropertiesService.getScriptProperties();
  for (const ex of Object.keys(SRC_)) step(ex + (feed_('c_' + ex) ? ' (Франкфурт)' : ''), () => contracts_(ex, now, win, cur, found, props));

  // 3. оголошення
  for (const k of Object.keys(ANN_)) step('огол. ' + k + (feed_('a_' + k) ? ' (Франкфурт)' : ''), () => { const a = ANN_[k](now); a.forEach(x => found.push(x)); return a.length; });

  // 3. плече — з того, що назбирала функція updateLeverage (вона читає листи бірж окремо, раз на годину)
  step('плече', () => { let n = 0;
    for (const ex of AL.EVENT_SHEETS) { const st = feedAny_('lev_' + ex); if (!st) continue;
      for (const [coin, a, b, t] of st.ch || []) if (now - t <= win + DAY) { found.push({ ex, coin, why: 'Плече ' + fx_(a) + 'x → ' + fx_(b) + 'x', t }); n++; } }
    return n; });

  // злиття
  const out = merge_(cur, found, now, win);
  write_(out, tz, rows.length);
  put_(AL.SHEET + '!J2:K3', [['Оновлено', fmt_(now, tz)], ['Джерела', status.join(' · ')]]);
}

// ---------------- злиття й запис ----------------
const kind_ = why => (/^(Делістинг|Лістинг|Релістинг|Плече)/.exec(why) || ['', '?'])[1];
const spot_ = why => /спот/i.test(why);
const key_ = r => { const k = kind_(r.why); return [r.ex, r.coin, k + (spot_(r.why) ? 'S' : ''), k === 'Делістинг' ? '' : dayKey_(r.t), k === 'Плече' ? r.why : ''].join('|'); };
const dayKey_ = t => t ? new Date(t).toISOString().slice(0, 10) : '';

function merge_(cur, found, now, win) {
  const drop = new Set(found.filter(f => f.dropDelist).map(f => f.ex + '|' + f.coin));
  const map = new Map();
  for (const r of cur) {
    if (kind_(r.why) === 'Делістинг' && !spot_(r.why) && drop.has(r.ex + '|' + r.coin)) continue; // релістинг — старий делістинг більше не діє
    map.set(key_(r), r);
  }
  for (const f of found) {
    if (!f.coin || !/^[A-Z0-9]{1,20}USDT$/.test(f.coin)) continue;
    const k = key_(f);
    if (map.has(k)) continue;
    // делістинг: якщо вже є «оголошено» — не дублюємо фактичним
    if (kind_(f.why) === 'Делістинг') { const any = [...map.values()].some(r => r.ex === f.ex && r.coin === f.coin && kind_(r.why) === 'Делістинг' && spot_(r.why) === spot_(f.why)); if (any) continue; }
    map.set(k, { ex: f.ex, coin: f.coin, why: f.why, t: f.t || 0 });
  }
  const keep = now - win - AL.KEEP_AFTER_DAYS * DAY;
  return [...map.values()]
    .filter(r => kind_(r.why) === 'Делістинг' || !r.t || r.t >= keep)
    .sort((a, b) => (b.t || 0) - (a.t || 0));
}

function write_(out, tz, had) {
  const data = out.map(r => [r.ex, r.coin, r.why, r.t ? fmt_(r.t, tz) : '']);
  for (let i = out.length; i < had; i++) data.push(['', '', '', '']); // стерти хвіст, якщо рядків поменшало
  if (data.length) put_(AL.SHEET + '!A2:D' + (data.length + 1), data);
}
const fmt_ = (t, tz) => Utilities.formatDate(new Date(t), tz, 'dd.MM.yyyy HH:mm');
function put_(range, values) { Sheets.Spreadsheets.Values.update({ values }, SS_ID, range, { valueInputOption: 'USER_ENTERED' }); }

// ---------------- 1. зміна плеча з подій ----------------
// ---------------- зміна плеча (окремий тригер, раз на годину) ----------------
// Листи бірж величезні, тому читаємо лише нові рядки (від найновіших до тих, що вже бачили минулого разу).
// Стан на біржу — у прихованому листі _feed під ключем lev_<біржа>: {t: остання оброблена подія, m: {монета: плече}, ch: [[монета, було, стало, час]]}.
function updateLeverage() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) return;
  try {
    FEED_CACHE_ = null; FEED_KEYS_ = null;
    const meta = Sheets.Spreadsheets.get(SS_ID, { fields: 'properties.timeZone,sheets.properties.title' });
    const tz = meta.properties.timeZone, titles = new Set(meta.sheets.map(x => x.properties.title));
    const now = Date.now(), t0 = now, stop = now - AL.LEV_LOOKBACK_DAYS * DAY, CH = 5000;
    for (const ex of AL.EVENT_SHEETS) {
      if (!titles.has(ex) || Date.now() - t0 > 150000) continue; // один запит до великої таблиці буває до 1,5 хв — лишаємо запас до ліміту 6 хв
      const st = feedAny_('lev_' + ex) || { t: 0, m: {}, ch: [] }, fresh = [];
      const from = Math.max(st.t, stop);
      for (let r = 2, k = 0; k < 20 && Date.now() - t0 < 150000; r += CH, k++) {
        const rows = values_(ex + '!A' + r + ':D' + (r + CH - 1));
        let done = rows.length < CH;
        for (const x of rows) {
          const t = toMs_(x[0], tz); if (!t) continue;
          if (t <= from) { done = true; break; }
          const lev = parseFloat(String(x[3] || '').replace(',', '.')), coin = String(x[2] || '').trim().toUpperCase();
          if (lev > 0 && coin) fresh.push([t, coin, lev]);
        }
        if (done) break;
      }
      fresh.sort((p, q) => p[0] - q[0]);
      for (const [t, coin, lev] of fresh) { const was = st.m[coin]; if (was !== undefined && was !== lev) st.ch.push([coin, was, lev, t]); st.m[coin] = lev; if (t > st.t) st.t = t; }
      st.ch = st.ch.filter(c => now - c[3] < 20 * DAY);
      feedPut_('lev_' + ex, st);
      console.log(ex + ': нових подій ' + fresh.length + ', змін плеча за 20 днів ' + st.ch.length + ', ' + ((Date.now() - t0) / 1000).toFixed(0) + ' с від старту');
    }
  } finally { lock.releaseLock(); }
}
function values_(range) {
  const r = Sheets.Spreadsheets.Values.get(SS_ID, range, { valueRenderOption: 'FORMATTED_VALUE', majorDimension: 'ROWS' });
  return r.values || [];
}
const fx_ = v => String(Math.round(v * 100) / 100);

// ---------------- 2. контракти ----------------
const sym_ = s => String(s || '').toUpperCase().replace(/-SWAP$/, '').replace(/[-_/\s]/g, '');
const d8_ = s => { const m = /^(\d{4})(\d\d)(\d\d)$/.exec(s || ''); return m ? Date.UTC(+m[1], m[2] - 1, +m[3]) : 0; };
// біржа → {символ: [час лістингу, час зняття (0 — не оголошено), знято зараз 1/0]}
const SRC_ = {
  Binance() { const f = feed_('c_Binance'); if (f) return f;
    const d = getJson_('https://fapi.binance.com/fapi/v1/exchangeInfo'), m = {};
    for (const s of d.symbols) if (!/_\d{6}$/.test(s.symbol)) m[sym_(s.symbol)] = [+s.onboardDate || 0, +s.deliveryDate < 4e12 ? +s.deliveryDate || 0 : 0, /^(SETTLING|PRE_SETTLE|CLOSE|DELIVER|PRE_DELIVER)/.test(s.status) ? 1 : 0];
    return m; },
  Bybit() { const f = feed_('c_Bybit'); if (f) return f;
    const m = {}; let cur = '';
    for (let i = 0; i < 6; i++) { const d = getJson_('https://api.bybit.com/v5/market/instruments-info?category=linear&limit=1000' + (cur ? '&cursor=' + encodeURIComponent(cur) : ''));
      for (const s of d.result.list) if (/Perpetual/.test(s.contractType)) m[sym_(s.symbol)] = [+s.launchTime || 0, +s.deliveryTime || 0, /^(Settling|Delivering|Closed)$/.test(s.status) ? 1 : 0];
      cur = d.result.nextPageCursor || ''; if (!cur) break; }
    return m; },
  OKX() { const d = getJson_('https://www.okx.com/api/v5/public/instruments?instType=SWAP'), m = {};
    for (const s of d.data) m[sym_(s.instId)] = [+s.listTime || 0, +s.expTime || 0, s.state === 'live' ? 0 : (s.state === 'preopen' ? 0 : 1)]; return m; },
  Bitget() { const d = getJson_('https://api.bitget.com/api/v2/mix/market/contracts?productType=USDT-FUTURES'), m = {};
    for (const s of d.data) m[sym_(s.symbol)] = [+s.launchTime || +s.openTime || 0, Math.max(0, +s.offTime || 0) || Math.max(0, +s.limitOpenTime || 0), s.symbolStatus === 'off' ? 1 : 0]; return m; },
  Gate() { const d = getJson_('https://api.gateio.ws/api/v4/futures/usdt/contracts'), m = {};
    for (const s of d) m[sym_(s.name)] = [(+s.launch_time || +s.create_time || 0) * 1000, (+s.delisting_time || 0) * 1000, s.in_delisting || /^delist/.test(s.status || '') ? 1 : 0]; return m; },
  HTX() { const d = getJson_('https://api.hbdm.com/linear-swap-api/v1/swap_contract_info?business_type=swap'), m = {};
    for (const s of d.data) m[sym_(s.contract_code)] = [d8_(s.create_date), +s.delivery_time || d8_(s.delivery_date), s.contract_status === 0 || s.contract_status === 8 ? 1 : 0]; return m; },
  Hyperliquid(props) { const u = 'https://api.hyperliquid.xyz/info', d = postJson_(u, { type: 'meta' }), m = {};
    const firstKey = 'hl_first', first = JSON.parse(props.getProperty(firstKey) || '{}'), now = Date.now();
    for (const s of d.universe) if (!/:/.test(s.name)) m[sym_(s.name) + 'USDT'] = [first[s.name] || 0, 0, s.isDelisted ? 1 : 0];
    // дату лістингу біржа не віддає — беремо першу свічку для нових монет з кінця списку
    for (let i = d.universe.length - 1, aged = 0, n = 0; i >= 0 && aged < 3 && n < 15; i--) {
      const s = d.universe[i]; if (s.isDelisted || /:/.test(s.name)) continue;
      if (!first[s.name]) { n++; const c = postJson_(u, { type: 'candleSnapshot', req: { coin: s.name, interval: '1d', startTime: now - 60 * DAY, endTime: now } }); first[s.name] = c && c.length ? c[0].t : 1; m[sym_(s.name) + 'USDT'][0] = first[s.name]; }
      if (now - first[s.name] >= 14 * DAY) aged++; else aged = 0;
    }
    props.setProperty(firstKey, JSON.stringify(first));
    return m; }
};

function contracts_(ex, now, win, cur, found, props) {
  const m0 = SRC_[ex](props), m = {};
  for (const k in m0) if (/USDT$/.test(k) && !/USDTUSDT$/.test(k)) m[k] = m0[k];
  const n = Object.keys(m).length; if (n < 20) throw new Error('порожня відповідь');
  const pk = 'snap_' + ex, prevS = props.getProperty(pk), prev = prevS ? new Set(prevS.split(',')) : null;
  const off = r => r[2] === 1 || (r[1] > 0 && r[1] <= now);
  let c = 0;
  for (const coin in m) {
    const r = m[coin];
    if (r[1] > now) { found.push({ ex, coin, why: 'Делістинг оголошено', t: r[1] }); c++; continue; }
    // знятий контракт: дата зняття від біржі; без неї — «зараз», лише якщо минулого разу він ще торгувався,
    // інакше без дати (позначка тільки на своїй біржі, щоб давні делістинги не фарбували інші біржі)
    if (off(r)) { found.push({ ex, coin, why: 'Делістинг', t: r[1] || (prev && prev.has(coin) ? now : 0) }); c++; continue; }
    const back = prev && prev.size >= 50 && !prev.has(coin);
    const hadDelist = cur.some(x => x.ex === ex && x.coin === coin && kind_(x.why) === 'Делістинг' && !spot_(x.why) && x.t && x.t <= now);
    if (back && (hadDelist || (r[0] && now - r[0] > win))) { found.push({ ex, coin, why: 'Релістинг', t: now, dropDelist: true }); c++; continue; }
    if (r[0] > 1 && now - r[0] < win) { found.push({ ex, coin, why: hadDelist ? 'Релістинг' : 'Лістинг', t: r[0], dropDelist: hadDelist }); c++; }
  }
  // контракт зник з біржі
  if (prev && prev.size >= 50) for (const coin of prev) if (!m[coin]) { found.push({ ex, coin, why: 'Делістинг', t: now }); c++; }
  props.setProperty(pk, Object.keys(m).filter(k => !off(m[k])).join(','));
  return c;
}

// ---------------- 3. оголошення ----------------
const SKIP_ = new Set(['USDT', 'USDC', 'USD', 'BTC', 'ETH', 'KRW', 'UTC', 'KST']);
function coins_(title) {
  const s = new Set(); let m;
  const re1 = /\(([A-Z0-9]{2,12})\)/g; while ((m = re1.exec(title))) s.add(m[1]);
  const re2 = /\b([A-Z0-9]{2,15})USDT\b/g; while ((m = re2.exec(title))) s.add(m[1]);
  return [...s].filter(x => !/STOCK$/.test(x) && !/^\d+$/.test(x) && !SKIP_.has(x));
}
const ANN_ = {
  Binance(now) {
    const f = feed_('a_Binance');
    const out = [], get = cat => f ? f[cat] || [] : getJson_('https://www.binance.com/bapi/composite/v1/public/cms/article/list/query?type=1&pageNo=1&pageSize=20&catalogId=' + cat, { clienttype: 'web', lang: 'en' }).data.catalogs[0].articles;
    for (const a of get(161)) {
      const t = +a.releaseDate; if (now - t > AL.ANN_LOOKBACK_DAYS * DAY) continue;
      if (/margin|trading pair|pairs|futures|perpetual|options|earn|convert/i.test(a.title)) continue;
      const m = /Delist\s+(.+?)\s+on\s+(\d{4}-\d\d-\d\d)/i.exec(a.title); if (!m) continue;
      const when = Date.parse(m[2] + 'T03:00:00Z') || t;
      m[1].split(/\s*,\s*|\s+and\s+/i).map(x => x.trim().toUpperCase()).filter(x => /^[A-Z0-9]{2,12}$/.test(x)).forEach(c => out.push({ ex: 'Binance', coin: c + 'USDT', why: when > now ? 'Делістинг оголошено (спот)' : 'Делістинг (спот)', t: when }));
    }
    for (const a of get(48)) {
      const t = +a.releaseDate; if (now - t > AL.ANN_LOOKBACK_DAYS * DAY) continue;
      if (/futures|perpetual|margin|earn|convert|options|alpha|bstock/i.test(a.title)) continue;
      coins_(a.title).forEach(c => out.push({ ex: 'Binance', coin: c + 'USDT', why: 'Лістинг (спот)', t }));
    }
    return out; },
  Bybit(now) {
    const out = [], f = feed_('a_Bybit');
    for (const [type, why] of [['delistings', 'Делістинг'], ['new_crypto', 'Лістинг']]) {
      const l = f ? f[type] || [] : getJson_('https://api.bybit.com/v5/announcements/index?locale=en-US&limit=30&type=' + type).result.list;
      for (const a of l) {
        const t = +a.dateTimestamp || +a.publishTime || 0; if (now - t > AL.ANN_LOOKBACK_DAYS * DAY) continue;
        if (/alpha|tradfi|stock|xstock|launchpool|earn/i.test(a.title)) continue;
        coins_(a.title + ' ' + (a.description || '')).forEach(c => out.push({ ex: 'Bybit', coin: c + 'USDT', why: why === 'Делістинг' ? 'Делістинг оголошено' : 'Лістинг', t }));
      }
    }
    return out; },
  OKX(now) {
    const out = [];
    for (const [type, why] of [['announcements-delistings', 'Делістинг оголошено'], ['announcements-new-listings', 'Лістинг']]) {
      const d = getJson_('https://www.okx.com/api/v5/support/announcements?annType=' + type, { 'Accept-Language': 'en-US' }).data;
      for (const a of (d[0] && d[0].details) || []) {
        const t = +a.pTime; if (now - t > AL.ANN_LOOKBACK_DAYS * DAY) continue;
        if (/stock|x-perp|tradfi|pre-market|margin/i.test(a.title)) continue;
        coins_(a.title).forEach(c => out.push({ ex: 'OKX', coin: c + 'USDT', why, t }));
      }
    }
    return out; },
  KuCoin(now) {
    const out = [];
    for (const [type, why] of [['delistings', 'Делістинг оголошено'], ['new-listings', 'Лістинг']]) {
      const l = getJson_('https://api.kucoin.com/api/v3/announcements?lang=en_US&pageSize=30&annType=' + type).data.items || [];
      for (const a of l) {
        const t = +a.cTime; if (now - t > AL.ANN_LOOKBACK_DAYS * DAY) continue;
        if (/stock|index|quarterly|coin-margined|pre-ipo|relist/i.test(a.annTitle)) continue;
        coins_(a.annTitle).forEach(c => out.push({ ex: 'KuCoin', coin: c + 'USDT', why, t }));
      }
    }
    return out; },
  Upbit(now) {
    const out = [], l = getJson_('https://api-manager.upbit.com/api/v1/announcements?os=web&page=1&per_page=40&category=trade').data.notices;
    for (const a of l) {
      const t = Date.parse(a.first_listed_at || a.listed_at); if (!t || now - t > AL.ANN_LOOKBACK_DAYS * DAY) continue;
      const title = a.title;
      if (/거래지원 종료/.test(title)) {
        const m = /\((\d{1,2})\/(\d{1,2})\s+(\d{1,2}):(\d\d)\)/.exec(title); let when = t;
        if (m) { const y = new Date(t).getUTCFullYear() + (+m[1] < new Date(t).getUTCMonth() + 1 ? 1 : 0); when = Date.UTC(y, m[1] - 1, +m[2], +m[3] - 9, +m[4]); }
        coins_(title).forEach(c => out.push({ ex: 'Upbit', coin: c + 'USDT', why: when > now ? 'Делістинг оголошено' : 'Делістинг', t: when }));
      } else if (/신규 거래지원|디지털 자산 추가/.test(title) && !/유의/.test(title)) {
        const why = /KRW/.test(title) && /추가/.test(title) ? 'Лістинг (KRW)' : 'Лістинг';
        coins_(title).forEach(c => out.push({ ex: 'Upbit', coin: c + 'USDT', why, t }));
      }
    }
    return out; },
  MEXC(now) {
    const out = [], d = getJson_('https://contract.mexc.com/api/v1/contract/detail').data;
    for (const s of d) {
      if (!/_USDT$/.test(s.symbol) || /STOCK/.test(s.symbol) || !s.openingTime) continue;
      if (now - s.openingTime < 14 * DAY && s.openingTime <= now) out.push({ ex: 'MEXC', coin: s.symbol.replace('_USDT', '') + 'USDT', why: 'Лістинг', t: +s.openingTime });
    }
    return out; }
};

// ---------------- дані з Франкфурта ----------------
// сервер шле POST {token, data:{ключ: значення}}; кожен ключ — рядок у листі _feed: [ключ, JSON, час]
function doPost(e) {
  let b; try { b = JSON.parse(e.postData.contents); } catch (x) { return out_('bad json'); }
  if (!b || b.token !== PropertiesService.getScriptProperties().getProperty('feed_token')) return out_('bad token');
  for (const k of Object.keys(b.data || {})) if (!/^lev_/.test(k)) feedPut_(k, b.data[k]);
  return out_('ok');
}
const out_ = t => ContentService.createTextOutput(t);
let FEED_CACHE_ = null;
// запис у _feed: рядок на ключ [ключ, JSON, мітка часу]
let FEED_KEYS_ = null;
function feedPut_(k, obj) {
  const json = JSON.stringify(obj); if (json.length > 49000) throw new Error(k + ': завеликий запис');
  if (!FEED_KEYS_) {
    const meta = Sheets.Spreadsheets.get(SS_ID, { fields: 'sheets.properties.title' });
    if (!meta.sheets.some(x => x.properties.title === FEED.SHEET))
      Sheets.Spreadsheets.batchUpdate({ requests: [{ addSheet: { properties: { title: FEED.SHEET, hidden: true } } }] }, SS_ID);
    FEED_KEYS_ = values_(FEED.SHEET + '!A1:A').map(r => String(r[0] || ''));
  }
  let i = FEED_KEYS_.indexOf(k); if (i < 0) { FEED_KEYS_.push(k); i = FEED_KEYS_.length - 1; }
  Sheets.Spreadsheets.Values.update({ values: [[k, json, String(Date.now())]] }, SS_ID, FEED.SHEET + '!A' + (i + 1) + ':C' + (i + 1), { valueInputOption: 'RAW' });
}
function feedAny_(key) { feed_(''); const f = FEED_CACHE_[key]; if (!f) return null; try { return JSON.parse(f.json); } catch (x) { return null; } }
function feed_(key) {
  if (!FEED_CACHE_) {
    FEED_CACHE_ = {};
    let rows = []; try { rows = values_(FEED.SHEET + '!A1:C'); } catch (e) {}
    for (const r of rows) FEED_CACHE_[r[0]] = { json: r[1], t: +r[2] || 0 };
  }
  const f = FEED_CACHE_[key];
  if (!f || Date.now() - f.t > FEED.MAX_AGE) return null;
  try { return JSON.parse(f.json); } catch (x) { return null; }
}

// ---------------- утиліти ----------------
function getJson_(url, headers) {
  const r = UrlFetchApp.fetch(url, { muteHttpExceptions: true, headers: headers || {} });
  if (r.getResponseCode() !== 200) throw new Error('HTTP ' + r.getResponseCode());
  return JSON.parse(r.getContentText());
}
function postJson_(url, body) {
  const r = UrlFetchApp.fetch(url, { method: 'post', contentType: 'application/json', payload: JSON.stringify(body), muteHttpExceptions: true });
  if (r.getResponseCode() !== 200) throw new Error('HTTP ' + r.getResponseCode());
  return JSON.parse(r.getContentText());
}
// «дд.мм.рррр гг:хх:сс» у часовому поясі таблиці → мс. Utilities.parseDate надто повільний на десятках тисяч рядків,
// тож рахуємо самі, зі зсувом пояса на зараз (біля переходу на літній/зимовий час можлива похибка 1 год).
let TZ_OFF_ = null;
function toMs_(v, tz) {
  if (v instanceof Date) return v.getTime();
  const s = String(v || '').trim(); if (!s) return 0;
  const m = /^(\d{1,2})\.(\d{1,2})\.(\d{4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/.exec(s);
  if (!m) { const t = Date.parse(s); return isNaN(t) ? 0 : t; }
  if (TZ_OFF_ === null) { const z = Utilities.formatDate(new Date(), tz, 'Z'); TZ_OFF_ = (z[0] === '-' ? -1 : 1) * (+z.slice(1, 3) * 60 + +z.slice(3, 5)) * 60000; }
  return Date.UTC(+m[3], +m[2] - 1, +m[1], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0)) - TZ_OFF_;
}
