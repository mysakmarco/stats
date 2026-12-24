// ================= Архів: історія спайків по роках =================
// Файли готує spikes-history (гілка spike-history): угоди з публічних архівів бірж, та сама формула, що й у колектора.
// index.json: {ex:{рік:{вкладка:{n,b,h}}}, note:{ex:'...'}}; файл — gzip: u32 довжина заголовка, JSON, колонки.
const HIST_BASE='https://raw.githubusercontent.com/mysakmarco/stats/spike-history/data/';
let HY=0, HIDX=null, HSAVE=null; // HY — вибраний рік, 0 = живі дані з таблиці
const histOf=ex=>(HIDX&&HIDX.ex&&HIDX.ex[ex])||{};
// у режимі архіву показуємо весь рік і не вирізаємо дані до S.dateFrom; у браузері зберігаються звичайні налаштування
function histOverride(on){
  const T=tlS();
  if(on&&!HSAVE){ HSAVE={days:S.days,pcal:S.pcal,dateFrom:S.dateFrom,td:T.days,tc:T.cal}; S.days=0; S.pcal=null; S.dateFrom=''; T.days=0; T.cal=null; }
  else if(!on&&HSAVE){ S.days=HSAVE.days; S.pcal=HSAVE.pcal; S.dateFrom=HSAVE.dateFrom; T.days=HSAVE.td; T.cal=HSAVE.tc; HSAVE=null; }
}
function histSettings(s){ // що зберігати в браузері
  if(!HSAVE) return s;
  return Object.assign({},s,{days:HSAVE.days,pcal:HSAVE.pcal,dateFrom:HSAVE.dateFrom,tl:Object.assign({},s.tl,{days:HSAVE.td,cal:HSAVE.tc})});
}
function histDecode(u8){
  const hl=new DataView(u8.buffer,u8.byteOffset).getUint32(0,true), H=JSON.parse(new TextDecoder().decode(u8.subarray(4,4+hl))), n=H.n;
  let o=u8.byteOffset+4+hl; const col=(T,m)=>{ const b=n*T.BYTES_PER_ELEMENT*m; const a=new T(u8.buffer.slice(o,o+b)); o+=b; return a; };
  const dt=col(Uint32Array,1), sp=col(Uint32Array,1), rb=col(Int32Array,1), c=col(Uint16Array,1), l=col(Uint8Array,1), s=col(Uint8Array,1);
  const T=new Float64Array(n), SP=new Float64Array(n), RB=new Float64Array(n); let t=H.t0;
  for(let i=0;i<n;i++){ t-=dt[i]; T[i]=t*1000; SP[i]=sp[i]/100; RB[i]=rb[i]/100; }
  return {n,bad:0,xcols:[],coins:H.coins,sides:['Long','Short'],levs:H.levs,x:[],t:T,sp:SP,rb:RB,c:Uint32Array.from(c),l:Uint16Array.from(l),s:Uint16Array.from(s)};
}
async function histFile(ex,y,tab,m){
  const url=HIST_BASE+ex+'/'+y+'-'+tab+'.bin?h='+m.h; let c=null, r=null;
  try{ c=await caches.open('moonstats-hist-v1'); r=await c.match(url); }catch(e){ c=null; }
  if(!r){ r=await fetch(url); if(!r.ok) throw new Error('архів '+y+': HTTP '+r.status); if(c) try{ await c.put(url,r.clone()); }catch(e){} }
  return histDecode(new Uint8Array(await new Response(r.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer()));
}
async function histLoad(MY){
  const tabs=histOf(MY.ex)[MY.year]||{}, names=SPIKE_TABS.map(([n])=>n).filter(n=>tabs[n]);
  if(!names.length) throw new Error('для '+EXN[MY.ex]+' немає архіву за '+MY.year+' рік');
  setLive('завантажую архів '+MY.year+'...');
  const book={server:true,hist:true,spike:true,sig:'hist'+MY.year,sheets:names.map(name=>({name})),loadTab:async n=>colsToTab(await histFile(MY.ex,MY.year,n,tabs[n]))};
  if(SRC!==MY) return;
  await useBook(book,EXN[MY.ex]+' · архів '+MY.year);
  if(SRC===MY) setLive('архів '+MY.year+' · '+names.reduce((a,n)=>a+tabs[n].n,0).toLocaleString('uk-UA')+' спайків · не оновлюється');
}
function histPaint(){
  const box=document.getElementById('yrbar'); if(!box) return;
  const H=histOf(EXCH), all=HIDX?[...new Set(Object.values(HIDX.ex).flatMap(o=>Object.keys(o)))].sort((a,b)=>b-a):[];
  box.style.display=all.length?'':'none'; if(!all.length) return;
  const any=Object.keys(H).length;
  box.innerHTML='<span class="muted">Дані</span><button data-y="0" class="'+(HY?'':'on')+'" title="Останні ~90 днів з таблиці, оновлюється">Зараз</button>'+
    all.map(y=>`<button data-y="${y}" class="${HY===+y?'on':''}" ${H[y]?`title="${Object.values(H[y]).reduce((a,x)=>a+x.n,0).toLocaleString('uk-UA')} спайків"`:'disabled title="Для цієї біржі архіву за цей рік немає"'}>${y}</button>`).join('')+
    `<span class="yrnote">${any?esc((HIDX.note||{})[EXCH]||''):'Для '+EXN[EXCH]+' біржа не викладає безкоштовного архіву угод'}</span>`;
  box.querySelectorAll('button').forEach(b=>b.onclick=()=>{ const y=+b.dataset.y; if(y===HY) return; HY=y; histOverride(!!HY); setExchange(EXCH,true); });
}
async function histInit(){
  try{ const r=await fetch(HIST_BASE+'index.json?_t='+Math.floor(Date.now()/600000)); if(!r.ok) return; HIDX=await r.json(); histPaint(); }catch(e){ console.warn('Moon Stats: архів недоступний',e); }
}
