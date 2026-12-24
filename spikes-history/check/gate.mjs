// Чому backfill на ПК не бачив частину спайків Gate: порівнюємо спайк з угод із хвилинною свічкою Gate за ту саму хвилину.
import fs from 'node:fs'; import zlib from 'node:zlib';
const Q=JSON.parse(fs.readFileSync(new URL('./gq.json',import.meta.url))); const M='202610', coins=[...new Set(Q.ext.map(x=>x[0]))];
const gz=async u=>{ const r=await fetch(u); if(!r.ok) return ''; return zlib.gunzipSync(Buffer.from(await r.arrayBuffer())).toString(); };
const res={ext:{n:0,miss:0,no:0},com:{n:0,miss:0,no:0}}; const ex=[];
for(const c of coins){ const m=new Map(); for(const l of (await gz(`https://download.gatedata.org/futures_usdt/candlesticks_1m/${M}/${c}-${M}.csv.gz`)).split('\n')){ const f=l.split(','); if(f.length>4) m.set(+f[0],[+f[3],+f[4]]); }
  for(const k of ['ext','com']) for(const [cc,t,sp] of Q[k]){ if(cc!==c) continue; const a=Math.floor(t/60000)*60; const ws=[m.get(a-60),m.get(a),m.get(a+60)].filter(Boolean); const r=res[k]; r.n++; if(!ws.length){ r.no++; continue; }
    const h=Math.max(...ws.map(w=>w[0])), l=Math.min(...ws.map(w=>w[1])), d=(h-l)/l; if(d<0.005) r.miss++; if(k==='ext'&&ex.length<6) ex.push([c,new Date(t).toISOString(),'спайк '+(sp*100).toFixed(2)+'%','свічки '+(d*100).toFixed(2)+'%']); } }
console.log('RESULT',JSON.stringify(res)); for(const e of ex) console.log('RESULT',e.join(' '));
// сирі угоди навколо одного прикладу
{ const [c,t]=Q.ext[0]; const T=await gz(`https://download.gatedata.org/futures_usdt/trades/${M}/${c}-${M}.csv.gz`); let n=0; for(const l of T.split('\n')){ const x=+l.split(',')[0]*1000; if(x>t-1500&&x<t+1200&&n<40){ console.log('TRADE',c,l); n++; } } }
