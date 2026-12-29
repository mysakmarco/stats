// ================= Значки біля монет =================
// Жовтий — біржа змінила плече (2 тижні). Плече беремо з самих подій: момент зміни = перша подія з новим плечем.
// Червоний — делістинг (від оголошення: біржа ставить контракту дату зняття) або лістинг / релістинг (перші 2 тижні).
// Синій — анонс іншої біржі з листа Alerts таблиці MoonSpikeStats (лістинг / релістинг / делістинг). На «Варни» і розрахунки не впливає.
// Дати контрактів — з публічного API відкритої біржі; тримаємо копію в браузері, оновлюємо раз на 10 хв.
'use strict';
const MK_WIN=14*86400000, MK_EVERY=600000, MK_LS='moonstats_marks_';
const MKS={}; // біржа → {st:'loading'|'ok'|'err', t, m:{символ:[лістинг, зняття, знято]}, re:{символ:час повернення}}
const mkSym=s=>String(s||'').toUpperCase().replace(/-SWAP$/,'').replace(/[-_/\s]/g,'');
async function mkJson(url,body){
  const r=await fetch(url,body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{cache:'no-store'});
  if(!r.ok) throw new Error('HTTP '+r.status); return r.json(); }
const mkDate8=s=>{ const m=/^(\d{4})(\d\d)(\d\d)$/.exec(s||''); return m?Date.UTC(+m[1],m[2]-1,+m[3]):0; };
const MK_SRC={
  async binance(){ const d=await mkJson('https://fapi.binance.com/fapi/v1/exchangeInfo'), m={};
    // безстроковий контракт має дату поставки 2100 року; справжня дата з'являється, коли оголошено делістинг
    for(const s of d.symbols) if(!/_\d{6}$/.test(s.symbol)) m[mkSym(s.symbol)]=[+s.onboardDate||0,+s.deliveryDate<4e12?+s.deliveryDate||0:0,/^(SETTLING|PRE_SETTLE|CLOSE|DELIVER|PRE_DELIVER)/.test(s.status)?1:0];
    return m; },
  async bybit(){ const m={}; let cur='';
    for(let i=0;i<6;i++){ const d=await mkJson('https://api.bybit.com/v5/market/instruments-info?category=linear&limit=1000'+(cur?'&cursor='+encodeURIComponent(cur):''));
      for(const s of d.result.list) if(/Perpetual/.test(s.contractType)) m[mkSym(s.symbol)]=[+s.launchTime||0,+s.deliveryTime||0,/^(Settling|Delivering|Closed)$/.test(s.status)?1:0];
      cur=d.result.nextPageCursor||''; if(!cur) break; }
    return m; },
  async okx(){ const d=await mkJson('https://www.okx.com/api/v5/public/instruments?instType=SWAP'), m={};
    for(const s of d.data) m[mkSym(s.instId)]=[+s.listTime||0,+s.expTime||0,0]; return m; },
  async bitget(){ const d=await mkJson('https://api.bitget.com/api/v2/mix/market/contracts?productType=USDT-FUTURES'), m={};
    for(const s of d.data) m[mkSym(s.symbol)]=[+s.launchTime||+s.openTime||0,Math.max(0,+s.offTime||0,0)||Math.max(0,+s.limitOpenTime||0),s.symbolStatus==='off'?1:0]; return m; },
  async gate(){ const d=await mkJson('https://api.gateio.ws/api/v4/futures/usdt/contracts'), m={};
    for(const s of d) m[mkSym(s.name)]=[(+s.launch_time||+s.create_time||0)*1000,(+s.delisting_time||0)*1000,s.in_delisting||/^delist/.test(s.status||'')?1:0]; return m; },
  async htx(){ const d=await mkJson('https://api.hbdm.com/linear-swap-api/v1/swap_contract_info?business_type=swap'), m={};
    for(const s of d.data) m[mkSym(s.contract_code)]=[mkDate8(s.create_date),+s.delivery_time||mkDate8(s.delivery_date),s.contract_status===0||s.contract_status===8?1:0]; return m; },
  async hyperliquid(old){ const u='https://api.hyperliquid.xyz/info', d=await mkJson(u,{type:'meta'}), m={};
    for(const s of d.universe) m[mkSym(s.name)]=[0,0,s.isDelisted?1:0];
    // дату лістингу біржа не віддає — беремо час першої свічки. Номер монети в списку постійний, нові завжди в кінці:
    // ідемо з кінця, поки не трапляться 3 старі монети підряд. Відомі дати з минулої копії повторно не питаємо.
    const now=Date.now(), first=async(coin,interval,from)=>{ const c=await mkJson(u,{type:'candleSnapshot',req:{coin,interval,startTime:from,endTime:now}}); return c&&c.length?c[0].t:0; };
    for(const k in m) if(old&&old[k]&&old[k][0]) m[k][0]=old[k][0];
    for(let i=d.universe.length-1,aged=0,n=0;i>=0&&aged<3&&n<40;i--){ const s=d.universe[i], r=m[mkSym(s.name)]; if(s.isDelisted) continue;
      if(!r[0]){ n++; let t=await first(s.name,'1d',now-60*86400000); if(t&&now-t<MK_WIN+86400000) t=await first(s.name,'1h',t)||t; r[0]=t; }
      if(r[0]&&now-r[0]>=MK_WIN) aged++; else aged=0; }
    return m; }
};
const mkOff=(r,now)=>!!r&&(r[2]===1||r[1]>0&&r[1]<=now);
// порівняння з минулою копією: контракт, який був знятий або зник, знову торгується → релістинг (навіть якщо біржа лишила стару дату лістингу)
function mkMerge(old,m,now){
  const re={}; if(!old||!old.m||Object.keys(old.m).length<50) return re;
  for(const k in old.re||{}) if(now-old.re[k]<MK_WIN) re[k]=old.re[k];
  for(const k in m) if(!mkOff(m[k],now)&&!m[k][1]&&(!old.m[k]||mkOff(old.m[k],old.t))&&now-m[k][0]>MK_WIN) re[k]=now;
  return re; }
// ---- анонси інших бірж: лист Alerts (його наповнюють скрипт таблиці й сервер анонсів)
const AN_URL='https://docs.google.com/spreadsheets/d/1aEtmeordwiM-h3FcFROvfYQ6mD8wkRDxL9WYj4HbH94/export?format=csv&gid=777001&range=A2:I1000';
const AN={st:'idle',at:0,m:null}; // m: монета → [[біржа, подія, дата]]
const anKey=c=>mkSym(c).replace(/USD[TC]?$/,'').replace(/^1000+(?=[A-Z])/,'');
function anParse(txt){
  const m=new Map(); for(const r of parseCsv(txt)){
    if(!r||r.length<9||!/^(Лістинг|Релістинг|Делістинг)/.test(r[2])||String(r[8]).trim().toUpperCase()!=='TRUE') continue; // колонка I: діє для інших бірж (2 тижні)
    const k=anKey(r[1]); if(!k) continue; if(!m.has(k)) m.set(k,[]); m.get(k).push([r[0].trim(),r[2].trim(),r[3].trim()]); }
  return m; }
function anLoad(){
  if(AN.st==='loading'||Date.now()-AN.at<MK_EVERY) return; AN.st='loading'; AN.at=Date.now();
  fetch(AN_URL+'&_t='+Date.now(),{cache:'no-store',signal:AbortSignal.timeout(120000)}).then(r=>{ if(!r.ok) throw new Error('HTTP '+r.status); return r.text(); })
    .then(t=>{ if(/^\s*<(!doctype|html)/i.test(t)) throw new Error('немає доступу до листа Alerts'); AN.m=anParse(t); AN.st='ok'; if(BOOK){ render(); if(MQ&&window._lastCoin) coinModal(window._lastCoin); } })
    .catch(e=>{ AN.st='err'; console.warn('Moon Stats: анонси',e); }); }
function coinAnn(coin){ if(!AN.m) return []; const own=mkExName().toLowerCase();
  return (AN.m.get(anKey(coin))||[]).filter(a=>a[0].toLowerCase()!==own||/спот/.test(a[1])).map(([ex,why,d])=>ex+': '+why+(d?', '+d:'')); }
function mkLoad(){
  anLoad();
  const ex=typeof EXCH!=='undefined'?EXCH:''; if(!MK_SRC[ex]) return;
  let X=MKS[ex];
  if(!X){ X=MKS[ex]={st:'idle',t:0,at:0,m:null,re:{}};
    try{ const s=JSON.parse(localStorage.getItem(MK_LS+ex)||'null'); if(s&&s.m){ X.m=s.m; X.re=s.re||{}; X.t=s.t; } }catch(e){} }
  if(X.st==='loading'||Date.now()-X.at<MK_EVERY) return;
  X.st='loading'; X.at=Date.now();
  MK_SRC[ex](X.m).then(m=>{ if(Object.keys(m).length<20) throw new Error('порожня відповідь');
    const now=Date.now(); X.re=mkMerge(X,m,now); X.m=m; X.t=now; X.st='ok';
    try{ localStorage.setItem(MK_LS+ex,JSON.stringify({t:X.t,m:X.m,re:X.re})); }catch(e){}
  }).catch(e=>{ X.st='err'; console.warn('Moon Stats: дати лістингу '+ex,e); })
  .finally(()=>{ if(EXCH!==ex||!BOOK) return; render(); if(MQ&&window._lastCoin) coinModal(window._lastCoin); });
}
const mkFind=(m,coin)=>{ const k=mkSym(coin); return m[k]||m[k+'USDT']||m[k.replace(/USD[TC]?$/,'')]; };
// по подіях вкладки: остання зміна плеча, перша подія, чи збігаються назви монет з біржею (інакше «зниклі» не позначаємо)
const MK_EV=new WeakMap();
function mkTab(){
  const C=CACHE[TAB]; if(!C) return null; let T=MK_EV.get(C.ev);
  if(!T){ T={first:new Map(),lev:new Map(),m:null,ok:false}; const by=new Map();
    // події йдуть від нових до старих, тож досить пам'ятати межі відрізків з однаковим плечем
    const num=new Map(), at=new Map(); let desc=true, pt=Infinity; for(const e of C.ev){ if(e.t>pt){ desc=false; break; } pt=e.t; }
    for(const e of C.ev){ let s=at.get(e.coin); if(!s) at.set(e.coin,s={f:e.t,a:[]}); else if(e.t<s.f) s.f=e.t;
      let l=num.get(e.lev); if(l===undefined) num.set(e.lev,l=parseFloat(String(e.lev??'').replace(',','.'))||0); if(!(l>0)) continue;
      const a=s.a, z=a[a.length-1]; if(desc&&z&&z[1]===l) z[0]=e.t; else a.push([e.t,l]); }
    for(const [c,s] of at){ T.first.set(c,s.f); if(s.a.length) by.set(c,s.a); }
    for(const [c,a] of by){ a.sort((x,y)=>x[0]-y[0]); for(let i=a.length-1;i>0;i--) if(a[i][1]!==a[i-1][1]){ T.lev.set(c,{t:a[i][0],a:a[i-1][1],b:a[i][1]}); break; } }
    MK_EV.set(C.ev,T); }
  const X=MKS[EXCH];
  if(X&&X.m&&T.m!==X.m){ T.m=X.m; let n=0,k=0; for(const c of T.first.keys()) if(/USD[TC]$/i.test(c)){ n++; if(mkFind(X.m,c)) k++; } T.ok=n>0&&(k/n>=0.7||k>=60)&&Object.keys(X.m).length>=50; } // в «Весь час» багато монет уже знято, тому частка буває меншою
  return T; }
const mkD=t=>new Date(t).toLocaleString('uk-UA',{timeZone:'Europe/Kyiv',day:'2-digit',month:'2-digit',year:'numeric',hour:'2-digit',minute:'2-digit'}).replace(',','');
// [[колір, текст]] для монети
function coinMarks(coin){
  const out=[], T=mkTab(); if(!T) return out; const X=MKS[EXCH], now=Date.now();
  if(X&&X.m){ const r=mkFind(X.m,coin), k=mkSym(coin);
    if(!r){ if(T.ok&&/USD[TC]$/i.test(coin)&&!coin.includes('\ufffd')) out.push(['r','Делістинг: контракту вже немає на біржі']); }
    else if(r[1]>now) out.push(['r','Делістинг оголошено: знімуть '+mkD(r[1])]);
    else if(mkOff(r,now)) out.push(['r','Делістинг'+(r[1]?': знято '+mkD(r[1]):'')]);
    else if(X.re[k]&&now-X.re[k]<MK_WIN) out.push(['r','Релістинг: знову торгується, помічено '+mkD(X.re[k])]);
    else if(r[0]&&now-r[0]<MK_WIN){ const was=T.first.get(coin)<r[0]-86400000; out.push(['r',(was?'Релістинг ':'Лістинг ')+mkD(r[0])+' · позначка 2 тижні']); } }
  const l=T.lev.get(coin); if(l&&manNowK()-l.t<MK_WIN) out.push(['y','Зміна плеча: '+l.a+'x → '+l.b+'x, з '+fDT(l.t)]);
  return out; }
const mkSvg=c=>`<svg viewBox="0 0 20 18" aria-hidden="true"><path d="M10 2 18.2 16.2H1.8Z" fill="currentColor" stroke="currentColor" stroke-width="2.6" stroke-linejoin="round"/><path d="M10 6.4v5" stroke="${c!=='y'?'#fff':'#17130a'}" stroke-width="2.1" stroke-linecap="round"/><circle cx="10" cy="14.4" r="1.25" fill="${c!=='y'?'#fff':'#17130a'}"/></svg>`;
const marksHtml=coin=>coinMarks(coin).map(([c,t])=>`<span class="mk ${c}" role="img" aria-label="${esc(t)}" data-tip="${esc(t)}">${mkSvg(c)}</span>`).join('')+(a=>a.length?`<span class="mk a" role="img" aria-label="${esc(a.join('; '))}" data-tip="${esc(a.join('\n'))}">${mkSvg('a')}</span>`:'')(coinAnn(coin));
// ---- підказка при наведенні на значок: картка з типом, датою і що з цим робити
(()=>{
  let tip=null;
  const kinds=[[/^Делістинг оголошено/,'Делістинг оголошено','Біржа знімає контракт. Позначка до самого зняття.'],[/^Делістинг/,'Делістинг','Контракт знято або зникає з біржі.'],[/^Релістинг/,'Релістинг','Монету повернули на біржу. Позначка 2 тижні.'],[/^Лістинг/,'Лістинг','Нова монета на біржі. Позначка 2 тижні.'],[/^Зміна плеча/,'Зміна плеча','Біржа змінила максимальне плече. Позначка 2 тижні.']];
  const show=el=>{
    const t=el.dataset.tip||''; const k=kinds.find(x=>x[0].test(t))||[null,t.split(':')[0],''];
    const rest=t.replace(/^[^:]*:\s*/,'').replace(/\s*·\s*позначка 2 тижні$/,'');
    if(!tip){ tip=document.createElement('div'); tip.id='mktip'; document.body.appendChild(tip); }
    const c=el.classList.contains('a')?'a':el.classList.contains('r')?'r':'y';
    const exn=typeof EXCH!=='undefined'?((typeof EXN!=='undefined'&&EXN[EXCH])||EXCH):'';
    tip.className=c; if(c==='a') tip.innerHTML=`<div class="mkt-h"><span class="mk a">${mkSvg('a')}</span>Анонси інших бірж</div>`+t.split('\n').map(x=>`<div class="mkt-d">${esc(x)}</div>`).join('')+'<div class="mkt-n">З листа Alerts. Позначка 2 тижні, час київський.</div>';
    else tip.innerHTML=`<div class="mkt-h"><span class="mk ${c}">${mkSvg(c)}</span>${esc(k[1])}${exn?`<span class="mkt-ex" data-ex="${esc(EXCH)}"><img src="logos/${esc(EXCH)}.png" alt="" width="18" height="18">${esc(exn)}</span>`:''}</div>`+(rest&&rest!==t?`<div class="mkt-d">${esc(rest)}</div>`:'')+(k[2]?`<div class="mkt-n">${esc(k[2])}</div>`:'');
    tip.style.display='block';
    const r=el.getBoundingClientRect(), w=tip.offsetWidth, h=tip.offsetHeight;
    let x=r.left+r.width/2-w/2, y=r.bottom+8; if(y+h>innerHeight-6) y=r.top-h-8;
    tip.style.left=Math.max(6,Math.min(x,innerWidth-w-6))+'px'; tip.style.top=Math.max(6,y)+'px';
  };
  document.addEventListener('mouseover',e=>{ const el=e.target.closest&&e.target.closest('.mk[data-tip]'); if(el) show(el); else if(tip) tip.style.display='none'; });
  document.addEventListener('scroll',()=>{ if(tip) tip.style.display='none'; },true);
})();
// ---- «Варни»: прибрати з розрахунків монети з червоним і/або жовтим значком (S.mkHide = {r,y}, на всіх сторінках)
// g (S.hideGone, кнопка «Delist») — монети, яких біржа зараз не торгує
function mkHideSet(){ const H=(typeof S!=='undefined'&&S&&S.mkHide)||{}, g=!!(typeof S!=='undefined'&&S&&S.hideGone); return {r:!!H.r,y:!!H.y,g,any:!!(H.r||H.y||g)}; }
// чи зник контракт монети з біржі; поки список контрактів не завантажився — нікого не ховаємо
function mkGone(coin){
  const X=MKS[typeof EXCH!=='undefined'?EXCH:'']; if(!X||!X.m) return false;
  if(X.nm!==X.m){ X.nm=X.m; X.size=Object.keys(X.m).length; } if(X.size<50) return false;
  if(!/USD[TC]$/i.test(coin)||coin.includes('\ufffd')) return false;
  const now=Date.now();
  if(EXCH==='hyperliquid'){ const r=mkFind(X.m,coin)||X.m[mkSym(coin).replace(/^1000/,'K').replace(/USD[TC]$/,'')]; return mkOff(r,now); } // тут біржа лишає зняті монети в списку, а акції — в окремому
  const r=mkFind(X.m,coin); return !r||mkOff(r,now); }
function mkGoneBtn(){ const b=document.getElementById('gonebtn'); if(!b) return; const on=mkHideSet().g; let X={}, n='біржа'; try{ X=MKS[EXCH]||{}; n=mkExName()||n; }catch(e){} // під час завантаження сторінки біржу ще не вибрано
  b.classList.toggle('on',on); b.textContent='Delist: '+(on?'on':'off');
  b.title=(on?'Прибрано монети, яких '+n+' зараз не торгує':'Прибрати монети, яких '+n+' зараз не торгує. Діє на всіх сторінках')+(X.st==='err'&&!X.m?'. Біржа не віддала список контрактів, тому поки нічого не прибирається':''); }
function mkGoneToggle(){ S.hideGone=!S.hideGone; saveSettings(); mkGoneBtn(); render(); toast(S.hideGone?'Монети, яких немає на біржі, прибрано':'Монети, яких немає на біржі, знову враховано'); }
function mkHidden(coin,memo){ const H=mkHideSet(); if(!H.any) return false; let v=memo&&memo.get(coin);
  if(v===undefined){ const m=coinMarks(coin); v=(H.g&&mkGone(coin))||(H.r&&m.some(x=>x[0]==='r'))||(H.y&&m.some(x=>x[0]==='y')); if(memo) memo.set(coin,v); } return v; }
function mkPaintBtn(){ mkGoneBtn(); const b=document.getElementById('mkbtn'); if(!b) return; const H=mkHideSet(); H.any=H.r||H.y;
  // обидва значки прибрано — зелена; лише один — жовта (частково); жодного — червона
  b.classList.toggle('on',H.any); b.classList.toggle('part',H.any&&!(H.r&&H.y));
  b.textContent=H.any?(H.r&&H.y?'Warn: on ▾':H.r?'Warn: red ▾':'Warn: yellow ▾'):'Warn: off ▾';
  b.title=H.any?(H.r&&H.y?'Прибрано монети з червоним і жовтим значком':H.r?'Прибрано лише монети з червоним значком':'Прибрано лише монети з жовтим значком'):'Прибрати з розрахунків монети з червоним або жовтим значком'; }
function mkMenu(anchor){
  let m=document.getElementById('mkmenu'); if(m){ m.remove(); return; }
  const H=mkHideSet();
  m=document.createElement('div'); m.id='mkmenu';
  m.innerHTML=`<div class="ft">Прибрати монети зі значками</div>`+
    `<label><input type="checkbox" data-k="r"${H.r?' checked':''}><span class="mk r">${mkSvg('r')}</span>Червоні — делістинг, лістинг, релістинг</label>`+
    `<label><input type="checkbox" data-k="y"${H.y?' checked':''}><span class="mk y">${mkSvg('y')}</span>Жовті — зміна плеча</label>`+
    `<div class="muted fhint">Події таких монет не рахуються ні в таблиці, ні в TopList, ні в «Ручному». Діє на всіх сторінках.</div>`;
  document.body.appendChild(m);
  const r=anchor.getBoundingClientRect(); m.style.top=(r.bottom+6)+'px'; m.style.left=Math.max(6,Math.min(r.left,innerWidth-m.offsetWidth-6))+'px';
  m.onchange=e=>{ const k=e.target.dataset.k; if(!k) return; S.mkHide=Object.assign({},S.mkHide||{},{[k]:e.target.checked}); saveSettings(); mkPaintBtn(); render();
    toast(mkHideSet().r||mkHideSet().y?'Монети з вибраними значками прибрано':'Монети зі значками знову враховано'); };
  setTimeout(()=>document.addEventListener('mousedown',function f(e){ if(!m.contains(e.target)&&e.target.id!=='mkbtn'&&!e.target.closest('#mkbtn')){ m.remove(); document.removeEventListener('mousedown',f); } }),0);
}
const mkExName=()=>typeof EXCH!=='undefined'?((typeof EXN!=='undefined'&&EXN[EXCH])||EXCH):'';
const marksLine=coin=>coinMarks(coin).map(([c,t])=>`<span class="mkl"><span class="mk ${c}">${mkSvg(c)}</span>${esc(t)}${mkExName()?' · '+esc(mkExName()):''}</span>`).join('')+coinAnn(coin).map(t=>`<span class="mkl"><span class="mk a">${mkSvg('a')}</span>${esc(t)}</span>`).join('');
function marksNote(){ const X=MKS[typeof EXCH!=='undefined'?EXCH:'']||{};
  return `<br><span class="mk y">${mkSvg('y')}</span> зміна плеча (2 тижні) · <span class="mk r">${mkSvg('r')}</span> делістинг (від оголошення) або лістинг / релістинг (2 тижні) · <span class="mk a">${mkSvg('a')}</span> анонс іншої біржі (2 тижні)`+
    (X.st==='err'?` · <span class="neg">біржа не віддала дати контрактів${X.m?', показано збережені від '+mkD(X.t):', червоних значків немає'}</span>`:''); }
