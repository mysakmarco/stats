// Перевірка 2: обсяги, формати, зняті монети, межі архівів
import fs from 'node:fs'; import zlib from 'node:zlib';
const out=[]; const o=(...a)=>{const s=a.join(' ');console.log(s);out.push(s);};
const F=(u,opt={})=>fetch(u,{...opt,signal:AbortSignal.timeout(60000)});
const head=async u=>{ try{ const r=await F(u,{method:'HEAD'}); return r.ok?+r.headers.get('content-length')||1:-r.status; }catch(e){ return 'ERR '+(e.cause?.code||e.message); } };
const text=async u=>{ try{ const r=await F(u); return r.ok?await r.text():'HTTP '+r.status+' '+(await r.text()).slice(0,150); }catch(e){ return 'ERR '+(e.cause?.code||e.message); } };
async function pool(a,n,f){ let i=0; await Promise.all(Array.from({length:n},async()=>{ while(i<a.length){ const x=a[i++]; try{ await f(x); }catch(e){ o('!',x,e.message); } } })); }
const sec=async(n,f)=>{ o('== '+n); const t=Date.now(); try{ await f(); }catch(e){ o('FAIL',e.message); } o('   ',((Date.now()-t)/1000).toFixed(1)+'s'); };
function gz1(b,n=350){ return zlib.gunzipSync(b,{finishFlush:zlib.constants.Z_SYNC_FLUSH}).subarray(0,n).toString().replace(/\n/g,' ⏎ '); }
function zip1(b,n=350){ const off=30+b.readUInt16LE(26)+b.readUInt16LE(28); return zlib.inflateRawSync(b.subarray(off),{finishFlush:zlib.constants.Z_SYNC_FLUSH}).subarray(0,n).toString().replace(/\n/g,' ⏎ '); }
const part=async u=>{ const r=await F(u,{headers:{range:'bytes=0-60000'}}); return Buffer.from(await r.arrayBuffer()).subarray(0,60000); };
const S3='https://s3-ap-northeast-1.amazonaws.com/data.binance.vision?';
let binSyms=[];
await sec('binance size',async()=>{
  let m=''; for(;;){ const x=await text(S3+'delimiter=/&prefix=data/futures/um/daily/aggTrades/&marker='+encodeURIComponent(m)); for(const k of x.matchAll(/aggTrades\/([^\/<]+)\/<\/Prefix><\/CommonPrefixes>/g)) binSyms.push(k[1]); const n=/<NextMarker>([^<]+)/.exec(x); if(!n) break; m=n[1]; }
  const u=binSyms.filter(s=>/USDT$/.test(s)); o('symbols',binSyms.length,'USDT',u.length);
  const yr={}; let files=0;
  await pool(u,40,async s=>{ let m=`data/futures/um/daily/aggTrades/${s}/${s}-aggTrades-2022-12-29.zip.CHECKSUM`; for(;;){ const x=await text(S3+`prefix=data/futures/um/daily/aggTrades/${s}/&marker=${encodeURIComponent(m)}`); let last=''; for(const k of x.matchAll(/<Key>([^<]+)<\/Key>.*?<Size>(\d+)<\/Size>/gs)){ last=k[1]; if(k[1].endsWith('.zip')){ const y=/-(\d{4})-\d\d-\d\d\.zip/.exec(k[1])[1]; yr[y]=(yr[y]||0)+ +k[2]; files++; } } if(!/<IsTruncated>true/.test(x)||!last) break; m=last; } });
  o('files',files,JSON.stringify(Object.fromEntries(Object.entries(yr).map(([k,v])=>[k,(v/1e9).toFixed(0)+'GB']))));
  o(zip1(await part('https://data.binance.vision/data/futures/um/daily/aggTrades/DOGEUSDT/DOGEUSDT-aggTrades-2022-12-30.zip'),200));
  o(zip1(await part('https://data.binance.vision/data/futures/um/daily/aggTrades/DOGEUSDT/DOGEUSDT-aggTrades-2026-12-20.zip'),200));
});
let bySyms=[];
await sec('bybit',async()=>{
  const x=await text('https://public.bybit.com/trading/'); bySyms=[...x.matchAll(/href="([^"\/]+)\/"/g)].map(m=>m[1]); const u=bySyms.filter(s=>/USDT$/.test(s)); o('symbols',bySyms.length,'USDT',u.length);
  const k=await text('https://public.bybit.com/kline_for_metatrader4/'); const ks=[...k.matchAll(/href="([^"\/]+)\/"/g)].map(m=>m[1]); o('mt4 symbols',ks.length,ks.slice(0,40).join(','));
  const l=await text('https://public.bybit.com/kline_for_metatrader4/BTCUSDT/2023/'); o(l.replace(/<[^>]+>/g,' ').replace(/\s+/g,' ').slice(0,500));
  let files=0; const list=[]; await pool(u,20,async s=>{ const x=await text(`https://public.bybit.com/trading/${s}/`); for(const m of x.matchAll(/href="([^"]+?(\d{4}-\d\d-\d\d)\.csv\.gz)"/g)) if(m[2]>='2022-12-30'){ files++; if(Math.random()<0.002) list.push([s,m[1]]); } });
  let sum=0,c=0; await pool(list,20,async([s,f])=>{ const n=await head(`https://public.bybit.com/trading/${s}/${f}`); if(n>0){ sum+=n;c++; } }); o('files',files,'sample',c,'avg',(sum/c/1e6).toFixed(2)+'MB','total~',(sum/c*files/1e12).toFixed(2)+'TB');
  o(gz1(await part('https://public.bybit.com/trading/DOGEUSDT/DOGEUSDT2022-12-30.csv.gz')));
});
const bases=[...new Set([...binSyms,...bySyms].filter(s=>/USDT$/.test(s)).map(s=>s.replace(/USDT$/,'')))]; o('bases',bases.length);
await sec('okx',async()=>{
  for(const u of ['https://static.okx.com/cdn/okex/traderecords/trades/monthly/202301/DOGE-USDT-SWAP-trades-2023-01.zip','https://static.okx.com/cdn/okex/traderecords/aggtrades/monthly/202301/DOGE-USDT-SWAP-aggtrades-2023-01.zip','https://static.okx.com/cdn/okex/traderecords/trades/daily/20230102/LUNA-USDT-SWAP-trades-2023-01-02.zip']) o(await head(u),u);
  o((await text('https://www.okx.com/api/v5/public/market-data-history?module=1&instType=SWAP&instFamilyList=DOGE-USDT&dateAggrType=monthly&begin=1672531200000&end=1680307200000')).slice(0,600));
  const d=JSON.parse(await text('https://www.okx.com/api/v5/public/instruments?instType=SWAP')); const live=new Set(d.data.filter(x=>x.settleCcy==='USDT').map(x=>x.instId.split('-')[0])); o('live',live.size);
  for(const day of ['2022-12-30','2023-12-01','2024-12-01','2025-12-01']){ let n=0,del=[]; await pool([...new Set([...bases,...live])],40,async b=>{ if(await head(`https://static.okx.com/cdn/okex/traderecords/trades/daily/${day.replace(/-/g,'')}/${b}-USDT-SWAP-trades-${day}.zip`)>0){ n++; if(!live.has(b)) del.push(b); } }); o(day,'ринків',n,'з них зараз знято',del.length,del.slice(0,12).join(',')); 
    if(del[0]) o('  candles delisted',del[0],(await text(`https://www.okx.com/api/v5/market/history-candles?instId=${del[0]}-USDT-SWAP&bar=1m&after=${Date.parse(day)+864e5}&limit=2`)).slice(0,200)); }
  o(zip1(await part('https://static.okx.com/cdn/okex/traderecords/trades/daily/20221230/DOGE-USDT-SWAP-trades-2022-12-30.zip')));
});
await sec('bitget',async()=>{
  const U=(s,d,p='001')=>`https://img.bitgetimg.com/online/trades/UMCBL/${s}/${d}_${p}.zip`;
  for(const s of ['BTCUSDT','DOGEUSDT']){ const r=[]; for(let t=Date.parse('2023-01-01');t<Date.parse('2026-12-24');t+=14*864e5){ const d=new Date(t).toISOString().slice(0,10).replace(/-/g,''); const a=await head(U(s,d)); const b=a>0?await head(U(s,d,'002')):0; r.push(d+':'+(a>0?(a/1e6).toFixed(1):a)+(b>0?'+'+(b/1e6).toFixed(1):'')); } o(s,r.join(' ')); }
  o(zip1(await part(U('DOGEUSDT','20240601')))); 
  for(const u of ['https://img.bitgetimg.com/online/trades/UMCBL/BTCUSDT/2026-12-01_001.zip','https://img.bitgetimg.com/online/trades/USDT-FUTURES/BTCUSDT/20261201_001.zip','https://img.bitgetimg.com/online/kline/UMCBL/BTCUSDT/20240601.zip','https://img.bitgetimg.com/online/kline/BTCUSDT/UMCBL/20240601.zip']) o(await head(u),u);
  o((await text('https://api.bitget.com/api/v2/mix/market/history-candles?symbol=LUNAUSDT&productType=USDT-FUTURES&granularity=1m&endTime=1717200000000&limit=2')).slice(0,200));
});
await sec('gate',async()=>{
  for(const m of ['202212','202401','202610','202611','202612']) o(m,'BTC',await head(`https://download.gatedata.org/futures_usdt/trades/${m}/BTC_USDT-${m}.csv.gz`),'DOGE',await head(`https://download.gatedata.org/futures_usdt/trades/${m}/DOGE_USDT-${m}.csv.gz`));
  o((await text('https://api.gateio.ws/api/v4/futures/usdt/contracts_all?limit=2')).slice(0,300));
  let tot=0; for(const m of ['202301','202406','202512','202610']){ let n=0,s=0; await pool(bases,40,async b=>{ const z=await head(`https://download.gatedata.org/futures_usdt/trades/${m}/${b}_USDT-${m}.csv.gz`); if(z>0){ n++; s+=z; } }); o(m,'ринків',n,(s/1e9).toFixed(1)+'GB'); }
  o(gz1(await part('https://download.gatedata.org/futures_usdt/trades/202301/DOGE_USDT-202301.csv.gz'))); o(gz1(await part('https://download.gatedata.org/futures_usdt/candlesticks_1m/202301/DOGE_USDT-202301.csv.gz')));
});
await sec('htx',async()=>{
  o((await text('https://raw.githubusercontent.com/huobiapi/Historical-Data/master/README.md')).slice(0,1500));
  for(const u of ['https://futures.htx.com/data/trades/linear-swap/daily/BTC-USDT/BTC-USDT-trades-2023-01-02.zip','https://www.htx.com/data/trades/linear-swap/monthly/BTC-USDT/BTC-USDT-trades-2023-01.zip','https://futures.huobi.pro/data/trades/linear-swap/daily/BTC-USDT/BTC-USDT-trades-2023-01-02.zip']) o(await head(u),u);
});
fs.writeFileSync('probe.txt',out.join('\n')+'\n');
