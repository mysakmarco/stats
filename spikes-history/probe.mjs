// Перевірка: які біржі віддають архіви угод з 30.12.2022 (лише публічні адреси, без ключів)
import fs from 'node:fs';
const out=[]; const o=(...a)=>{const s=a.join(' ');console.log(s);out.push(s);};
async function h(u,opt={}){ const t=Date.now(); try{ const r=await fetch(u,{...opt,signal:AbortSignal.timeout(40000)}); const len=r.headers.get('content-length'); let b=''; if(opt.method!=='HEAD'&&r.body){ const rd=r.body.getReader(); const c=await rd.read(); b=Buffer.from(c.value||[]).subarray(0,opt.n||220).toString('latin1').replace(/[^\x20-\x7e]/g,'.'); rd.cancel(); } o(r.status,len,Date.now()-t+'ms',u.slice(0,170),'|',b); }catch(e){ o('ERR',e.cause?.code||e.message,u.slice(0,170)); } }
const H={method:'HEAD'};
o('== binance');
await h('https://fapi.binance.com/fapi/v1/time');
await h('https://s3-ap-northeast-1.amazonaws.com/data.binance.vision?delimiter=/&prefix=data/futures/um/daily/aggTrades/',{n:500});
for(const d of ['2022-12-30','2024-06-01','2026-12-20']) await h(`https://data.binance.vision/data/futures/um/daily/aggTrades/BTCUSDT/BTCUSDT-aggTrades-${d}.zip`,H);
await h('https://data.binance.vision/data/futures/um/monthly/klines/BTCUSDT/1m/BTCUSDT-1m-2023-01.zip',H);
o('== bybit');
await h('https://api.bybit.com/v5/market/time'); await h('https://public.bybit.com/trading/',{n:600});
for(const d of ['2022-12-30','2024-06-01','2026-12-20']) await h(`https://public.bybit.com/trading/BTCUSDT/BTCUSDT${d}.csv.gz`,H);
await h('https://public.bybit.com/kline_for_metatrader4/BTCUSDT/2023/BTCUSDT_1_2023-01-01_2023-01-31.csv.gz',H);
o('== okx');
await h('https://www.okx.com/api/v5/public/time');
for(const d of ['2022-12-30','2023-06-01','2024-06-01','2026-12-20']) for(const s of ['BTC-USDT-SWAP','DOGE-USDT-SWAP']) await h(`https://static.okx.com/cdn/okex/traderecords/trades/daily/${d.replace(/-/g,'')}/${s}-trades-${d}.zip`,H);
await h('https://www.okx.com/api/v5/market/history-candles?instId=DOGE-USDT-SWAP&bar=1m&after=1672531200000&limit=3');
o('== bitget');
await h('https://api.bitget.com/api/v2/public/time');
for(const d of ['20221230','20230601','20240601','20250601','20261201']) await h(`https://img.bitgetimg.com/online/trades/UMCBL/BTCUSDT/${d}_001.zip`,H);
await h('https://api.bitget.com/api/v2/mix/market/history-candles?symbol=DOGEUSDT&productType=USDT-FUTURES&granularity=1m&endTime=1672531200000&limit=3');
o('== gate');
await h('https://api.gateio.ws/api/v4/futures/usdt/contracts/BTC_USDT');
for(const m of ['202212','202301','202406','202611']){ await h(`https://download.gatedata.org/futures_usdt/trades/${m}/DOGE_USDT-${m}.csv.gz`,H); await h(`https://download.gatedata.org/futures_usdt/candlesticks_1m/${m}/DOGE_USDT-${m}.csv.gz`,H); }
o('== htx');
await h('https://api.hbdm.com/linear-swap-api/v1/swap_contract_info?contract_code=BTC-USDT');
for(const b of ['https://futures.htx.com/data','https://futures.huobi.com/data','https://www.htx.com/data']) for(const d of ['2022-12-30','2024-06-01','2026-12-01']) await h(`${b}/trades/linear-swap/daily/BTC-USDT/BTC-USDT-trades-${d}.zip`,H);
o('== hyperliquid');
await h('https://api.hyperliquid.xyz/info',{method:'POST',headers:{'content-type':'application/json'},body:'{"type":"candleSnapshot","req":{"coin":"DOGE","interval":"1m","startTime":1704067200000,"endTime":1704070800000}}'});
await h('https://hl-mainnet-node-data.s3.amazonaws.com/?list-type=2&delimiter=/');
fs.writeFileSync('probe.txt',out.join('\n')+'\n');
