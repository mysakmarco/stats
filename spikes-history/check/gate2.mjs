import zlib from 'node:zlib'; import readline from 'node:readline'; import {Readable} from 'node:stream';
const Q={"BTC_USDT": [1771919812013, 1790755202355], "DOGE_USDT": [1747316038555, 1790755202100], "GT_USDT": [1790755213320, 1760131306305], "LA_USDT": [1749038642086, 1749038643110], "GFT_USDT": [1732884754950, 1732883467965]};
const mm=t=>new Date(t).toISOString().slice(0,7).replace('-',''); const iso=t=>new Date(t).toISOString().slice(0,23);
for(const [c,ts] of Object.entries(Q)) for(const t of ts){ const M=mm(t);
  const k=await fetch(`https://download.gatedata.org/futures_usdt/candlesticks_1m/${M}/${c}-${M}.csv.gz`); const K=zlib.gunzipSync(Buffer.from(await k.arrayBuffer())).toString().split('\n').map(l=>l.split(',')).find(f=>+f[0]===Math.floor(t/60000)*60);
  console.log('GATE',c,iso(t),'свічка 1m: макс',K&&K[3],'мін',K&&K[4]);
  const r=await fetch(`https://download.gatedata.org/futures_usdt/trades/${M}/${c}-${M}.csv.gz`); const rl=readline.createInterface({input:Readable.fromWeb(r.body).pipe(zlib.createGunzip())}); let n=0;
  for await(const l of rl){ const x=parseFloat(l)*1000; if(x>t+400) break; if(x>t-900&&n<14){ console.log('GATE   ',l); n++; } } rl.close(); }
