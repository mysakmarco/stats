// Еталон для тесту: той самий потік через Sym з collector.mjs
import fs from 'node:fs';
const src=fs.readFileSync(process.argv[2],'utf8'); const a=src.indexOf('const BUCKET_MS'), b=src.indexOf('// ---------------------------------------------------------------- з\'єднання');
const m=new Function('CFG','classify',src.slice(a,b).replace('export class','class')+';return Sym;');
const Sym=m({minDelta:4,bigCoinMinDelta:0.5,minRealMovePercent:30,signalDelayMs:1000},()=>({type:'BigCoins'}));
const s=new Sym('x',{id:'a',coin:'a'}),out=[]; for(const l of fs.readFileSync(process.argv[3],'utf8').split('\n')) if(l){const [t,p]=l.split(',');s.trade(+p,+t,out);} s.flush(out);
for(const d of out) console.log([d.t,d.side,d.sp.toFixed(6),d.rb.toFixed(6)].join(','));
