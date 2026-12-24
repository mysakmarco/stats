import zlib from 'node:zlib';
const zip=async u=>{ const r=await fetch(u); if(!r.ok) return null; const b=Buffer.from(await r.arrayBuffer()); const o=30+b.readUInt16LE(26)+b.readUInt16LE(28); return zlib.inflateRawSync(b.subarray(o,o+b.readUInt32LE(18)||undefined),{finishFlush:zlib.constants.Z_SYNC_FLUSH}).toString(); };
const T=(await zip('https://data.binance.vision/data/futures/um/daily/aggTrades/KITEUSDT/KITEUSDT-aggTrades-2025-10-29.zip')).split('\n').slice(0,400000).map(l=>l.split(',')).filter(f=>+f[5]>0).map(f=>[+f[5],+f[1],+f[2],f[6].trim()]);
const iso=t=>new Date(t).toISOString().slice(11,23);
console.log('KITE перша угода',iso(T[0][0]),T[0][1],'усього',T.length);
const s0=Math.floor(T[0][0]/1000); for(let s=s0;s<s0+12;s++){ const v=T.filter(x=>Math.floor(x[0]/1000)===s); if(!v.length) continue; const p=v.map(x=>x[1]), lo=Math.min(...p), hi=Math.max(...p), usd=v.reduce((a,x)=>a+x[1]*x[2],0), lowUsd=v.filter(x=>x[1]<=lo*1.05).reduce((a,x)=>a+x[1]*x[2],0), hiUsd=v.filter(x=>x[1]>=hi*.95).reduce((a,x)=>a+x[1]*x[2],0);
 console.log('KITE',iso(s*1000),'угод',v.length,'мін',lo,'макс',hi,'оборот $'+Math.round(usd),'біля мін $'+Math.round(lowUsd),'біля макс $'+Math.round(hiUsd)); }
for(const l of T.slice(0,25)) console.log('KITE-T',iso(l[0]),l[1],l[2],l[3]);
