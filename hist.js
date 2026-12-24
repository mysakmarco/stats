// ================= Весь час: історія спайків з 30.12.2022 + свіжі дані з таблиці =================
// Файли готує spikes-history (гілка spike-history): угоди з публічних архівів бірж, та сама формула, що й у колектора.
// index.json: {ex:{рік:{вкладка:{n,b,h}}}, note:{ex:'...'}}; файл — gzip: u32 довжина заголовка, JSON, колонки.
const HIST_BASE='https://raw.githubusercontent.com/mysakmarco/stats/spike-history/data/';
// Сайт завжди показує всю історію. HY=0 лише як запасний варіант: архів не завантажився — самі дані з таблиці.
let HY=0, HIDX=null; const HFAIL={};
const histOf=ex=>(HIDX&&HIDX.ex&&HIDX.ex[ex])||{};
const histUse=ex=>histHas(ex)&&!HFAIL[ex]?1:0;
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
  if(!r){ r=await fetch(url); if(!r.ok) throw new Error('історія '+y+': HTTP '+r.status); if(c) try{ await c.put(url,r.clone()); }catch(e){} }
  return histDecode(new Uint8Array(await new Response(r.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer()));
}
// усі роки вкладки одним списком, нові зверху; x спільний і порожній — на мільйонах подій це економить пам'ять
const HIST_X=[];
function histEv(C){
  const cu=C.coins.map(c=>c.toUpperCase()), ev=new Array(C.n);
  for(let i=0;i<C.n;i++){ const ci=C.c[i]; ev[i]={t:C.t[i],coin:C.coins[ci],cu:cu[ci],side:C.sides[C.s[i]],lev:C.levs[C.l[i]],sp:C.sp[i],rb:C.rb[i],x:HIST_X}; }
  return ev;
}
const histYears=ex=>Object.keys(histOf(ex)).sort((a,b)=>b-a);
const histHas=ex=>histYears(ex).length>0;
// до якого моменту дотягнувся архів біржі: свіжіші події беремо з таблиці
function histEnd(ex){ let m=(HIDX.end&&HIDX.end[ex]||0)*1000; const H=histOf(ex); for(const y in H) for(const t in H[y]) m=Math.max(m,H[y][t].to*1000); return m; }
async function histBase(ex,name){
  const H=histOf(ex), ys=histYears(ex).filter(y=>H[y][name]);
  const parts=await Promise.all(ys.map(async y=>histEv(await histFile(ex,y,name,H[y][name]))));
  return [].concat(...parts);
}
const histTab=(MY,name)=>{ const live=MY.live&&MY.live[name]||[]; return {ev:live.length?live.concat(MY.base[name]):MY.base[name],bad:0,xcols:[]}; };
async function histLoad(MY){
  const H=histOf(MY.ex), names=SPIKE_TABS.map(([n])=>n).filter(n=>histYears(MY.ex).some(y=>H[y][n]));
  if(!names.length) throw new Error('для '+EXN[MY.ex]+' архіву немає');
  setLive('завантажую всю історію...');
  MY.base={}; MY.total=0; for(const y in H) for(const t in H[y]) MY.total+=H[y][t].n;
  const book={server:true,hist:true,spike:true,sig:'hist',sheets:names.map(name=>({name})),loadTab:async n=>{ if(!MY.base[n]) MY.base[n]=await histBase(MY.ex,n); return histTab(MY,n); }};
  // свіжі події з минулого відкриття (кеш браузера), поки таблиця качається
  try{ const s=await snapLoad(snapKey(MY.ex,'spike',VAULT.urls.spike)); if(s&&SRC===MY&&!MY.live) histFresh(MY,s.tabs,s.meta.sig); }catch(e){}
  await book.loadTab(names.includes(TAB)?TAB:names[0]); // не завантажилось — помилка одразу, setExchange покаже дані з таблиці
  if(SRC!==MY) return;
  await useBook(book,EXN[MY.ex]+' · весь час');
  if(SRC===MY){ startLive(); histLive(MY); }
}
function histFresh(MY,cols,sig){
  MY.sig=sig; const end=histEnd(MY.ex); MY.live={}; MY.nl=0;
  for(const [n] of SPIKE_TABS){ const C=cols[n]; if(!C) continue; const ev=histEv(C).filter(e=>e.t>end); if(ev.length){ MY.live[n]=ev; MY.nl+=ev.length; } }
}
// свіжі події з таблиці, яких ще немає в архіві; оновлюються, як і звичайні дані
async function histLive(MY){
  if(MY.busy) return; MY.busy=true;
  const tot=k=>(MY.total+k).toLocaleString('uk-UA')+' спайків';
  setLive('весь час · '+tot(MY.nl||0)+' · оновлюю свіжі...');
  try{
    const R=await spikeCols(spikeCsvUrl(VAULT.urls.spike,MY.ex),MY.sig);
    if(SRC!==MY) return;
    if(!R.same){ histFresh(MY,R.cols,R.sig); snapSave(snapKey(MY.ex,'spike',VAULT.urls.spike),{sig:R.sig,name:EXN[MY.ex]+' · MoonSpikeStats'},R.cols);
      for(const n of Object.keys(CACHE)) if(MY.base[n]) CACHE[n]=histTab(MY,n);
      render(); if(document.getElementById('modal').style.display==='flex'&&window._lastCoin) coinModal(window._lastCoin); }
    setLive('весь час · '+tot(MY.nl||0)+' · оновлено о '+hm());
  }catch(e){ if(SRC===MY) setLive('весь час · '+tot(MY.nl||0)+' · свіжі дані не додались: '+e.message,true); }
  finally{ MY.busy=false; }
}
function histPaint(){
  const box=document.getElementById('yrbar'); if(!box) return; box.style.display='';
  box.innerHTML='<span class="muted">Дані</span>'+(HY?`<span class="yrall" title="Уся історія разом зі свіжими даними; потрібний відрізок обери в полі «Період»">Весь час</span><span class="yrnote">${esc((HIDX.note||{})[EXCH]||'з 30.12.2022')}</span>`:
    `<span class="yrnote">${HIDX===null?'завантажую...':'Архів не завантажився, показано лише останні дні з таблиці. Онови сторінку, щоб спробувати ще раз.'}</span>`);
}
async function histInit(){
  try{ const r=await fetch(HIST_BASE+'index.json?_t='+Math.floor(Date.now()/600000),{signal:AbortSignal.timeout(15000)}); if(!r.ok) throw new Error('HTTP '+r.status); HIDX=await r.json(); }
  catch(e){ HIDX={}; console.warn('Moon Stats: архів недоступний',e); }
}
