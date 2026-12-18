// MoonSpikeStats — дані Binance і Bybit для листа Alerts.
// Запускати на сервері у Франкфурті (Node 18+), без залежностей. Раз на 10 хв (cron).
// Бере контракти й оголошення Binance і Bybit та шле їх у веб-застосунок Apps Script таблиці.
//
//   FEED_URL=https://script.google.com/macros/s/…/exec FEED_TOKEN=… node frankfurt-feed.mjs
//
// FEED_URL — URL розгортання веб-застосунку, FEED_TOKEN — з журналу функції setup.

const URL_ = process.env.FEED_URL, TOKEN = process.env.FEED_TOKEN;
if (!URL_ || !TOKEN) { console.error('Задай FEED_URL і FEED_TOKEN'); process.exit(1); }

const sym = s => String(s || '').toUpperCase().replace(/[-_/\s]/g, '');
const get = async (url, headers = {}) => {
  const r = await fetch(url, { headers: { 'user-agent': 'Mozilla/5.0', ...headers }, signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw new Error(url.split('/')[2] + ' HTTP ' + r.status);
  return r.json();
};
const usdt = m => Object.fromEntries(Object.entries(m).filter(([k]) => /USDT$/.test(k)));

const jobs = {
  // {символ: [лістинг, зняття (0 — не оголошено), знято 1/0]}
  async c_Binance() {
    const d = await get('https://fapi.binance.com/fapi/v1/exchangeInfo'), m = {};
    for (const s of d.symbols) if (!/_\d{6}$/.test(s.symbol))
      m[sym(s.symbol)] = [+s.onboardDate || 0, +s.deliveryDate < 4e12 ? +s.deliveryDate || 0 : 0, /^(SETTLING|PRE_SETTLE|CLOSE|DELIVER|PRE_DELIVER)/.test(s.status) ? 1 : 0];
    return usdt(m);
  },
  async c_Bybit() {
    const m = {}; let cur = '';
    for (let i = 0; i < 6; i++) {
      const d = await get('https://api.bybit.com/v5/market/instruments-info?category=linear&limit=1000' + (cur ? '&cursor=' + encodeURIComponent(cur) : ''));
      for (const s of d.result.list) if (/Perpetual/.test(s.contractType))
        m[sym(s.symbol)] = [+s.launchTime || 0, +s.deliveryTime || 0, /^(Settling|Delivering|Closed)$/.test(s.status) ? 1 : 0];
      cur = d.result.nextPageCursor || ''; if (!cur) break;
    }
    return usdt(m);
  },
  // оголошення: лише заголовок і час
  async a_Binance() {
    const out = {};
    for (const cat of [161, 48]) {
      const d = await get('https://www.binance.com/bapi/composite/v1/public/cms/article/list/query?type=1&pageNo=1&pageSize=20&catalogId=' + cat, { clienttype: 'web', lang: 'en' });
      out[cat] = d.data.catalogs[0].articles.map(a => ({ title: a.title, releaseDate: a.releaseDate }));
    }
    return out;
  },
  async a_Bybit() {
    const out = {};
    for (const type of ['delistings', 'new_crypto']) {
      const d = await get('https://api.bybit.com/v5/announcements/index?locale=en-US&limit=30&type=' + type);
      out[type] = d.result.list.map(a => ({ title: a.title, description: String(a.description || '').slice(0, 300), dateTimestamp: a.dateTimestamp, publishTime: a.publishTime }));
    }
    return out;
  }
};

const data = {}, errs = [];
await Promise.all(Object.entries(jobs).map(async ([k, f]) => {
  try { data[k] = await f(); } catch (e) { errs.push(k + ': ' + e.message); }
}));
if (!Object.keys(data).length) { console.error('нічого не отримано:', errs.join('; ')); process.exit(1); }

const r = await fetch(URL_, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token: TOKEN, data }), redirect: 'follow', signal: AbortSignal.timeout(60000) });
const txt = (await r.text()).trim().slice(0, 100);
console.log(new Date().toISOString(), 'sent:', Object.keys(data).join(','), '→', r.status, txt, errs.length ? '| errors: ' + errs.join('; ') : '');
if (txt !== 'ok') process.exit(1);
