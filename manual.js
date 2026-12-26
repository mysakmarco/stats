// ================= «Ручний»: список подій з фільтрами як у Google Таблицях / Excel =================
// Кожна колонка: сортування, «Фільтрувати за умовою» і «Фільтрувати за значеннями».
// «Режими фільтра» — названі збережені фільтри з сортуванням (як «Створити режим фільтра» у Google Таблицях):
// зміни в відкритому режимі зберігаються в нього самі, один режим можна зробити типовим (★, відкривається сам).
// Дані — усі події вибраної біржі й вкладки (після «Очистки»), незалежно від фільтрів «Моєї таблиці».
'use strict';
const MAN_KEY='moonstats_manual', MAN_STEP=300, MAN_LISTMAX=3000;
const MAN_COLS=[ // [ключ, назва, тип: date | text | num, клас]
  ['t','Дата','date','l'],['coin','Монета','text','l'],['lev','Плече','num',''],['side','Сторона','text',''],
  ['sp','Спайк, %','num',''],['rb','Відкат, %','num','']];
const MAN_CONDS={
  text:[['tcont','Текст містить'],['tncont','Текст не містить'],['tstart','Текст починається з'],['tend','Текст закінчується на'],['teq','Текст точно']],
  num:[['gt','Більше ніж'],['gte','Більше або дорівнює'],['lt','Менше ніж'],['lte','Менше або дорівнює'],['eq','Дорівнює'],['neq','Не дорівнює'],['btw','Між'],['nbtw','Не між']],
  date:[['deq','Дата: є'],['dbef','Дата: до'],['daft','Дата: після'],['dbtw','Дата: між']]};
const MAN_DREL=[['exact','точна дата'],['today','сьогодні'],['yesterday','вчора'],['week','за останній тиждень'],['month','за останній місяць']];
let MAN=(()=>{ try{ return JSON.parse(localStorage.getItem(MAN_KEY)||'null')||{}; }catch(e){ return {}; } })();
MAN.f=MAN.f||{}; MAN.s=MAN.s||{k:'t',d:-1}; MAN.views=MAN.views||{};
// перехід зі старої версії сторінки: набори → режими фільтра, «від/до» → умова
(()=>{ const conv=f=>{ for(const k in f){ const c=f[k]; if(c&&('lo' in c||'hi' in c)){ const ty=manType(k), lo=c.lo??null, hi=c.hi??null;
      f[k]={cond:ty==='date'?(lo&&hi?{t:'dbtw',a:'exact',x:lo,y:hi}:lo?{t:'daft',a:'exact',x:lo,inc:1}:{t:'dbef',a:'exact',x:hi,inc:1}):(lo!=null&&hi!=null?{t:'btw',x:lo,y:hi}:lo!=null?{t:'gte',x:lo}:{t:'lte',x:hi})}; } } return f; };
  conv(MAN.f);
  if(MAN.pre){ for(const n in MAN.pre){ const id='v'+Math.random().toString(36).slice(2,8); MAN.views[id]={name:n,f:conv(MAN.pre[n].f||{}),s:MAN.pre[n].s||{k:'t',d:-1}}; if(MAN.def===n) MAN.def=id; } delete MAN.pre; delete MAN.cur; }
  if(MAN.def&&!MAN.views[MAN.def]) MAN.def='';
  MAN.view=MAN.def||''; })();
let MAN_LIMIT=MAN_STEP;
function manType(k){ return (MAN_COLS.find(c=>c[0]===k)||[])[2]; }
const manTitle=k=>(MAN_COLS.find(c=>c[0]===k)||[])[1]||k;
const manSave=()=>{ try{ localStorage.setItem(MAN_KEY,JSON.stringify(MAN)); }catch(e){} };
const manCur=()=>MAN.view&&MAN.views[MAN.view]?MAN.views[MAN.view]:MAN; // відкритий режим або тимчасовий фільтр
const pad2=x=>String(x).padStart(2,'0');
const manDay=t=>{ const d=new Date(t); return d.getUTCFullYear()+'-'+pad2(d.getUTCMonth()+1)+'-'+pad2(d.getUTCDate()); };
const manDayUA=s=>s?s.slice(8,10)+'.'+s.slice(5,7)+'.'+s.slice(0,4):'';
const MAN_WD=['Нд','Пн','Вт','Ср','Чт','Пт','Сб'];
const manDT=t=>{ const d=new Date(t); return `(${MAN_WD[d.getUTCDay()]}) ${pad2(d.getUTCDate())}.${pad2(d.getUTCMonth()+1)}.${d.getUTCFullYear()} ${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}:${pad2(d.getUTCSeconds())}`; };
const manNumM=new Map(); // ті самі рядки (поля фільтра, плечі) розбираються мільйони разів
const manNum=s=>{ let r=manNumM.get(s); if(r===undefined){ r=manNum0(s); if(manNumM.size<5000) manNumM.set(s,r); } return r; };
const manNum0=s=>{ const v=parseFloat(String(s??'').replace(/\s/g,'').replace(',','.').replace('−','-')); return Number.isFinite(v)?v:null; };
const manFmt=v=>v==null?'':String(Math.round(v*100)/100).replace('.',',');
function manToday(){ try{ const p=new Intl.DateTimeFormat('en-CA',{timeZone:'Europe/Kyiv',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date()); if(/^\d{4}-\d\d-\d\d$/.test(p)) return p; }catch(e){} return manDay(Date.now()+2*3600000); }
const manShift=(day,n)=>manDay(Date.parse(day+'T00:00:00Z')+n*86400000);
function manRef(a,x){ const t=manToday(); return a==='today'?t:a==='yesterday'?manShift(t,-1):a==='week'?manShift(t,-7):a==='month'?manShift(t,-30):x; }

// значення клітинки: num — число, text — рядок, disp — як у списку «за значеннями»
function manRaw(k,e){ if(k==='lev') return e.lev?manNum(e.lev):null; if(k==='coin') return short(e.coin); if(k==='side') return e.side||''; if(k==='t') return e.t; return e[k]; }
function manDisp(k,e){
  if(k==='t') return manDayUA(manDay(e.t));
  if(k==='lev') return e.lev?e.lev+'x':'(порожньо)';
  if(k==='sp'||k==='rb') return e[k]==null?'(порожньо)':p1(e[k]);
  return manRaw(k,e)||'(порожньо)';
}
function manCond(c,k,e){
  const ty=manType(k), t=c.t;
  if(ty==='text'){ const v=String(manRaw(k,e)).toUpperCase(), a=String(c.x??'').trim().toUpperCase();
    return t==='tcont'?v.includes(a):t==='tncont'?!v.includes(a):t==='tstart'?v.startsWith(a):t==='tend'?v.endsWith(a):t==='teq'?v===a:true; }
  if(ty==='date'){ const d=manDay(e.t), a=manRef(c.a,c.x), today=manToday();
    if(!a) return true;
    if(t==='deq') return c.a==='week'||c.a==='month'?d>=a&&d<=today:d===a;
    if(t==='dbef') return d<a; if(t==='daft') return d>a;
    if(t==='dbtw'){ const b=c.y||a; return d>=(a<b?a:b)&&d<=(a<b?b:a); } return true; }
  const v=manRaw(k,e), a=manNum(c.x), b=manNum(c.y); if(v==null) return false; if(a==null&&t!=='btw'&&t!=='nbtw') return true;
  const eq=(p,q)=>Math.abs(p-q)<1e-9;
  if(t==='gt') return v>a; if(t==='gte') return v>=a||eq(v,a); if(t==='lt') return v<a; if(t==='lte') return v<=a||eq(v,a);
  if(t==='eq') return eq(v,a); if(t==='neq') return !eq(v,a);
  if(t==='btw'||t==='nbtw'){ if(a==null||b==null) return true; const lo=Math.min(a,b), hi=Math.max(a,b), in_=v>=lo-1e-9&&v<=hi+1e-9; return t==='btw'?in_:!in_; }
  return true;
}
let MAN_RG=null; // діапазон дат швидкого пошуку, рахується перед проходом по подіях
function manPass(e,skip){
  const Q=manCur().q; if(Q&&!manQPass(e,Q,MAN_RG)) return false;
  const F=manCur().f;
  for(const k in F){ if(k===skip) continue; const c=F[k];
    if(c.cond&&!manCond(c.cond,k,e)) return false;
    if(c.v&&!c.v.includes(manDisp(k,e))) return false; }
  return true;
}
function manAll(){ return typeof TLARGS!=='undefined'&&TLARGS?TLARGS[0]:[]; }
function manFDesc(k,c){
  const ty=manType(k), out=[];
  if(c.cond){ const nm=((MAN_CONDS[ty]||[]).find(x=>x[0]===c.cond.t)||[])[1]||''; let v;
    if(ty==='date'){ const one=(a,x)=>a&&a!=='exact'?(MAN_DREL.find(r=>r[0]===a)||[])[1]:manDayUA(x); v=c.cond.t==='dbtw'?manDayUA(c.cond.x)+' – '+manDayUA(c.cond.y):one(c.cond.a,c.cond.x); }
    else v=c.cond.t==='btw'||c.cond.t==='nbtw'?manFmt(manNum(c.cond.x))+' і '+manFmt(manNum(c.cond.y)):ty==='num'?manFmt(manNum(c.cond.x)):'«'+c.cond.x+'»';
    out.push(nm.replace(/^Дата: /,'').toLowerCase()+' '+v); }
  if(c.v) out.push(c.v.length<=3?c.v.join(', '):c.v.length+' знач.');
  return out.join('; ');
}

function renderMan(){
  const box=document.getElementById('mantbl'); if(!box) return;
  manBar(); MAN_RG=manRange(manQ()); manFlushes(); manQBar();
  const all=manAll(), C=manCur();
  if(!all.length){ box.innerHTML=''; document.getElementById('mansum').textContent='Немає подій для цієї біржі й вкладки.'; document.getElementById('manmore').textContent=''; return; }
  const favC=new Map(), favE=c=>{ let v=favC.get(c); if(v===undefined) favC.set(c,v=favOk(c)); return v; };
  const rows=all.filter(e=>favE(e.coin)&&manPass(e));
  const {k,d}=C.s, ty=manType(k);
  if(k==='t') rows.sort(d<0?(a,b)=>b.t-a.t:(a,b)=>a.t-b.t); // найчастіший випадок — без зайвих перетворень
  else rows.sort((a,b)=>{ const x=manRaw(k,a), y=manRaw(k,b);
    if(x==null||y==null||x===''||y==='') return (x==null||x==='')?((y==null||y==='')?0:1):-1;
    const r=ty==='text'?String(x).localeCompare(String(y)):x-y; return r*d||b.t-a.t; });
  const rb=Float64Array.from(rows.map(e=>e.rb).filter(v=>v!=null)).sort();
  const med=rb.length?(rb.length%2?rb[(rb.length-1)/2]:(rb[rb.length/2-1]+rb[rb.length/2])/2):null;
  const share=f=>{ if(!rb.length) return '—'; let n=0; for(const v of rb) if(f(v)) n++; return Math.round(100*n/rb.length)+'%'; };
  const flOut=S.noflush&&typeof LAST!=='undefined'&&LAST&&LAST.c?LAST.c.rmFl||0:0;
  document.getElementById('mansum').innerHTML=`Подій: <b>${rows.length}</b> з ${all.length}${flOut?` <span class="muted">(${S.flalt?'проливи (alternative) прибрали':'проливи прибрали'} ${flOut})</span>`:''} · монет: <b>${new Set(rows.map(e=>e.coin)).size}</b> · медіана відкату: <b>${med==null?'—':p1(med)}</b> · ≥21%: <b>${share(v=>v>=21)}</b> · ≥35%: <b>${share(v=>v>=35)}</b> · &lt;0%: <b class="neg">${share(v=>v<0)}</b>`;
  // подія, відкрита з вікна монети: має бути серед показаних рядків
  if(MAN_HIT){ const i=rows.findIndex(e=>manKey(e)===MAN_HIT); if(i>=MAN_LIMIT) MAN_LIMIT=Math.ceil((i+1)/MAN_STEP)*MAN_STEP; }
  const shown=rows.slice(0,MAN_LIMIT);
  const mkc=new Map(), mks=c=>{ let h=mkc.get(c); if(h===undefined) mkc.set(c,h=marksHtml(c)); return h; };
  const cell={t:e=>`<td class="l mono">${manDT(e.t)}</td>`,coin:e=>`<td class="l cc" title="Клік — статистика монети, подвійний клік — лише ця монета">${favStar(e.coin)}<b>${esc(short(e.coin))}</b>${mks(e.coin)}</td>`,lev:e=>`<td class="lv">${e.lev?esc(e.lev)+'x':'—'}</td>`,
    side:e=>`<td>${sideTag(e.side)}</td>`,sp:e=>`<td class="${e.sp>=15?'sp3':e.sp>=10?'sp2':e.sp>=7?'sp1':''}">${e.sp==null?'—':e.sp.toFixed(2).replace('.',',')+'%'}</td>`,rb:e=>`<td class="${e.rb<0?'neg':e.rb>=35?'pos':''}">${e.rb==null?'—':p1(e.rb)}</td>`};
  const ico=on=>on?'<svg viewBox="0 0 16 16" width="12" height="12"><path d="M2 3h12l-4.6 5.6V13l-2.8 1.4V8.6z" fill="currentColor"/></svg>'
    :'<svg viewBox="0 0 16 16" width="12" height="12"><path d="M2 4h12M4.5 8h7M7 12h2" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>';
  box.innerHTML=`<thead><tr><th class="rk">#</th>${MAN_COLS.map(([ck,t,,cl])=>`<th class="${cl} ${k===ck?'sorted':''}" data-k="${ck}">${t}${k===ck?(d<0?' ↓':' ↑'):''}<span class="fbtn${C.f[ck]?' on':''}" data-f="${ck}" title="${C.f[ck]?'Фільтр: '+esc(manFDesc(ck,C.f[ck])):'Фільтр і сортування'}">${ico(!!C.f[ck])}</span></th>`).join('')}</tr></thead><tbody>`+
    shown.map((e,i)=>`<tr data-c="${esc(e.coin)}"${MAN_HIT&&manKey(e)===MAN_HIT?' class="hit"':''}><td class="rk">${i+1}</td>${MAN_COLS.map(([ck])=>cell[ck](e)).join('')}</tr>`).join('')+'</tbody>';
  box.querySelectorAll('th[data-k]').forEach(th=>th.onclick=()=>{ const ck=th.dataset.k, s=manCur().s; manCur().s=s.k===ck?{k:ck,d:-s.d}:{k:ck,d:manType(ck)==='text'?1:-1}; manChanged(); });
  box.querySelectorAll('.fbtn').forEach(b=>b.onclick=ev=>{ ev.stopPropagation(); manMenu(b.dataset.f,b); });
  // клік по монеті — вікно статистики монети; подвійний клік по монеті — фільтр «лише ця монета» (ще раз — зняти)
  let clickT=null;
  box.querySelectorAll('td.cc').forEach(td=>{ const tr=td.parentElement;
    td.onclick=()=>{ clearTimeout(clickT); clickT=setTimeout(()=>manCoinModal(tr.dataset.c),260); };
    td.ondblclick=e=>{ e.preventDefault(); if(e.target.closest('.fav,.wlb')) return; clearTimeout(clickT); const sel=getSelection&&getSelection(); if(sel) sel.removeAllRanges(); manOnlyCoin(tr.dataset.c); }; });
  const more=document.getElementById('manmore');
  more.innerHTML=rows.length>MAN_LIMIT?`Показано ${shown.length} з ${rows.length}. <button id="manmore1">Показати ще ${Math.min(MAN_STEP,rows.length-MAN_LIMIT)}</button> <button id="manmoreall">Показати всі</button>`:(rows.length?`Показано всі ${rows.length}.`:(S.favOnly&&!FAV.size?favEmpty():S.favOnly?'Під ці фільтри не підходить жодна подія улюблених монет.':'Під ці фільтри не підходить жодна подія.'));
  const m1=document.getElementById('manmore1'); if(m1) m1.onclick=()=>{ MAN_LIMIT+=MAN_STEP; renderMan(); };
  const ma=document.getElementById('manmoreall'); if(ma) ma.onclick=()=>{ if(rows.length>20000) toast('Показую '+rows.length+' рядків, це може зайняти кілька секунд'); MAN_LIMIT=rows.length; renderMan(); };
  document.getElementById('mancopy').onclick=()=>copy([...new Set(rows.map(e=>e.coin))].join(','));
}
function manChanged(){ MAN_LIMIT=MAN_STEP; manSave(); renderMan(); }

// перехід з вікна монети «Моєї таблиці» до конкретної події: тимчасовий фільтр «лише ця монета», рядок підсвічено.
// Збережені режими фільтра не змінюються — відкритий режим просто закривається.
let MAN_HIT='';
const manKey=e=>[e.coin,e.t,e.side,e.lev,e.sp,e.rb].join('|');
function manGoEvent(e){
  const key=manKey(e);
  if(!manAll().some(x=>manKey(x)===key)){ toast(S.noflush&&manInFlush(e.t)?'Ця подія в проливі, а проливи на сторінках прибрано':'Цієї події немає в «Ручному»: вона раніша за «Дані з дати»'); return; }
  document.getElementById('modal').style.display='none'; window._lastCoin=null;
  if(S.favOnly&&!isFav(e.coin)){ S.favOnly=false; saveSettings(); favPaint(); } // інакше фільтр «Улюблені» сховав би цю подію
  MAN.view=''; MAN.f={coin:{v:[short(e.coin)]}}; MAN.q={}; MAN.s={k:'t',d:-1}; MAN_HIT=key; MAN_LIMIT=MAN_STEP; manSave();
  const go=()=>{ renderMan(); const tr=document.querySelector('#mantbl tr.hit'); if(tr) tr.scrollIntoView({block:'center'}); };
  if(location.hash==='#manual') go(); else { addEventListener('hashchange',go,{once:true}); location.hash='manual'; }
}

// ---------- Режими фільтра (як у Google Таблицях) ----------
function manNewName(base){ const names=new Set(Object.values(MAN.views).map(v=>v.name)); let i=1; while(names.has(base+' '+i)) i++; return base+' '+i; }
function manOpenView(id){ MAN.view=id; manChanged(); }
function manCreate(copyFrom){ const id='v'+Date.now().toString(36);
  MAN.views[id]={name:manNewName('Режим фільтра'),f:copyFrom?structuredClone(copyFrom.f):{},s:copyFrom?structuredClone(copyFrom.s):{k:'t',d:-1},q:copyFrom?structuredClone(copyFrom.q||{}):{}};
  manOpenView(id); setTimeout(()=>{ const i=document.getElementById('manvname'); if(i){ i.focus(); i.select(); } },0); }
function manBar(){
  const bar=document.getElementById('manpre'), V=MAN.view&&MAN.views[MAN.view];
  const ids=Object.keys(MAN.views).sort((a,b)=>MAN.views[a].name.localeCompare(MAN.views[b].name));
  bar.innerHTML=`<div class="fvwrap"><button id="fvbtn" class="${V?'on':''}" title="Режими фільтра"><svg viewBox="0 0 16 16" width="13" height="13"><path d="M2 3h12l-4.6 5.6V13l-2.8 1.4V8.6z" fill="currentColor"/></svg> Режими фільтра ▾</button></div>`+
    (V?`<div class="fvbar"><span class="fvlbl">Назва:</span><input id="manvname" type="text" maxlength="40" value="${esc(V.name)}">`+
      `<button id="manvstar" class="${MAN.def===MAN.view?'on':''}" title="Типовий режим відкривається сам при кожному вході">${MAN.def===MAN.view?'★ Типовий':'☆ Зробити типовим'}</button>`+
      `<button id="manvdup" title="Створити копію цього режиму">Дублювати</button><button id="manvdel" title="Видалити цей режим фільтра">Видалити</button>`+
      `<button id="manvclose" class="fvx" title="Закрити режим фільтра">✕</button></div>`
     :`<span class="muted">${ids.length?'Режим не відкрито: фільтри тимчасові.':'Фільтри тимчасові. Щоб зберегти їх під назвою, створи режим фільтра.'}</span>`);
  const C=manCur(), fk=Object.keys(C.f);
  document.getElementById('manchips').innerHTML=(fk.length||manQOn()?fk.map(k=>`<span class="fchip">${esc(manTitle(k))}: ${esc(manFDesc(k,C.f[k]))}<button data-x="${k}" title="Прибрати фільтр">×</button></span>`).join('')+'<button id="manclr">Скинути всі фільтри</button>'
    :'<span class="muted">Фільтрів немає. Натисни значок фільтра біля назви колонки.</span>')+
    `<span class="muted mansort">Сортування: ${esc(manTitle(C.s.k))} ${C.s.d<0?'↓':'↑'}</span>`;
  const g=id=>document.getElementById(id);
  g('fvbtn').onclick=e=>{ e.stopPropagation(); manViewMenu(g('fvbtn')); };
  if(V){
    const nm=g('manvname'); nm.onchange=()=>{ V.name=nm.value.trim()||V.name; manSave(); manBar(); }; nm.onkeydown=e=>{ if(e.key==='Enter') nm.blur(); };
    g('manvstar').onclick=()=>{ MAN.def=MAN.def===MAN.view?'':MAN.view; manSave(); manBar(); toast(MAN.def?'«'+V.name+'» відкриватиметься сам':'Типовий режим знято'); };
    g('manvdup').onclick=()=>{ manCreate(V); toast('Створено копію'); };
    g('manvdel').onclick=()=>{ const n=V.name; delete MAN.views[MAN.view]; if(MAN.def===MAN.view) MAN.def=''; MAN.view=''; manChanged(); toast('Режим «'+n+'» видалено'); };
    g('manvclose').onclick=()=>{ MAN.view=''; manChanged(); };
  }
  document.querySelectorAll('#manchips [data-x]').forEach(b=>b.onclick=()=>{ delete manCur().f[b.dataset.x]; manChanged(); });
  const clr=g('manclr'); if(clr) clr.onclick=()=>{ manCur().f={}; manCur().q={}; manChanged(); };
}
function manViewMenu(anchor){
  const was=document.getElementById('fmenu'); manClose(); if(was&&was.dataset.k==='#views') return;
  const ids=Object.keys(MAN.views).sort((a,b)=>MAN.views[a].name.localeCompare(MAN.views[b].name));
  const m=manPop('#views',
    `<button data-a="new">+ Створити новий режим фільтра</button>`+
    (!MAN.view&&(Object.keys(MAN.f).length||manQOn())?`<button data-a="save">Зберегти поточні фільтри як режим</button>`:'')+
    (ids.length?'<hr><div class="ft muted">Збережені режими</div>'+ids.map(id=>`<button data-v="${id}" class="${id===MAN.view?'cur':''}">${id===MAN.def?'★ ':''}${esc(MAN.views[id].name)}</button>`).join(''):'')+
    (MAN.view?'<hr><button data-a="none">Закрити режим (без фільтра)</button>':''),anchor,true);
  m.querySelectorAll('[data-a]').forEach(b=>b.onclick=()=>{ const a=b.dataset.a; manClose();
    if(a==='new') manCreate(null); else if(a==='save'){ manCreate(MAN); MAN.f={}; MAN.q={}; manSave(); } else { MAN.view=''; manChanged(); } });
  m.querySelectorAll('[data-v]').forEach(b=>b.onclick=()=>{ manClose(); manOpenView(b.dataset.v); });
}

// ---------- Меню колонки ----------
function manClose(){ const m=document.getElementById('fmenu'); if(m) m.remove(); removeEventListener('pointerdown',manOut,true); removeEventListener('keydown',manEsc,true); }
function manOut(e){ const m=document.getElementById('fmenu'); if(m&&!m.contains(e.target)&&!e.target.closest('.fbtn,#fvbtn,#gflush,#mbflush')) manClose(); }
function manEsc(e){ if(e.key==='Escape'){ e.stopPropagation(); manClose(); } }
function manPop(k,html,anchor,left){
  const m=document.createElement('div'); m.id='fmenu'; m.dataset.k=k; m.innerHTML=html; document.body.appendChild(m);
  const r=anchor.getBoundingClientRect(), w=m.offsetWidth;
  m.style.left=Math.max(8,Math.min(left?r.left:r.right-w,innerWidth-w-8))+'px';
  m.style.top=Math.max(8,Math.min(r.bottom+4,innerHeight-m.offsetHeight-8))+'px';
  addEventListener('pointerdown',manOut,true); addEventListener('keydown',manEsc,true);
  return m;
}
function manMenu(k,anchor){
  const was=document.getElementById('fmenu'); manClose(); if(was&&was.dataset.k===k) return;
  MAN_RG=manRange(manQ()); manFlushes();
  const C=manCur(), ty=manType(k), cur=C.f[k]||{}, all=manAll(), cc=cur.cond||{};
  // значення для «за значеннями»: з урахуванням фільтрів інших колонок
  const cnt=new Map(), ord=new Map();
  for(const e of all) if(manPass(e,k)){ const v=manDisp(k,e); cnt.set(v,(cnt.get(v)||0)+1); if(!ord.has(v)) ord.set(v,manRaw(k,e)); }
  if(cur.v) cur.v.forEach(v=>{ if(!cnt.has(v)){ cnt.set(v,0); ord.set(v,null); } });
  const vals=[...cnt.keys()].sort((a,b)=>{ const x=ord.get(a), y=ord.get(b); if(x==null||y==null) return x==null?1:-1; return ty==='text'?String(x).localeCompare(String(y)):x-y; });
  const az=ty==='text';
  const opts=(MAN_CONDS[ty]||[]).map(([v,t])=>`<option value="${v}" ${cc.t===v?'selected':''}>${t}</option>`).join('');
  const inp=(cls,val,ph)=>ty==='date'?`<input type="date" class="${cls}" value="${esc(val||'')}">`:`<input type="text" ${ty==='num'?'inputmode="decimal"':''} class="${cls}" value="${esc(val==null?'':ty==='num'?manFmt(manNum(val)):val)}" placeholder="${ph}">`;
  const rel=`<select class="frel">${MAN_DREL.map(([v,t])=>`<option value="${v}" ${(cc.a||'exact')===v?'selected':''}>${t}</option>`).join('')}</select>`;
  const html=`<div class="ft">${esc(manTitle(k))}</div>`+
    `<button data-s="1">${az?'Сортувати А → Я':ty==='date'?'Сортувати: спершу старі':'Сортувати за зростанням'}</button><button data-s="-1">${az?'Сортувати Я → А':ty==='date'?'Сортувати: спершу нові':'Сортувати за спаданням'}</button><hr>`+
    `<details class="fsec" ${cur.cond?'open':''}><summary>Фільтрувати за умовою</summary>`+
      `<select class="fcond"><option value="">Немає</option>${opts}</select>`+
      `<div class="fargs">${ty==='date'?rel+inp('fx',cc.x):inp('fx',cc.x,'Значення')}<span class="fand">і</span>${inp('fy',cc.y,'Значення')}</div></details>`+
    `<details class="fsec" ${cur.cond&&!cur.v?'':'open'}><summary>Фільтрувати за значеннями</summary>`+
      `<div class="flinks"><a href="#" class="fsel">Вибрати все (${vals.length})</a> · <a href="#" class="fnone">Очистити</a></div>`+
      `<input type="text" class="fq" placeholder="Пошук">`+
      `<div class="flist">${vals.slice(0,MAN_LISTMAX).map(v=>`<label data-v="${esc(String(v).toUpperCase())}"><input type="checkbox" value="${esc(v)}" ${!cur.v||cur.v.includes(v)?'checked':''}> ${esc(v)}<span class="ct">${cnt.get(v)}</span><span class="fonly" title="Вибрати лише це значення">лише</span></label>`).join('')}</div>`+
      (vals.length>MAN_LISTMAX?`<div class="muted fhint">Показано перші ${MAN_LISTMAX} з ${vals.length} значень, скористайся пошуком або умовою.</div>`:'')+
    `</details><div class="fbtns"><button class="fclr" title="Прибрати фільтр цієї колонки">Очистити</button><button class="fno">Скасувати</button><button class="fok on">OK</button></div>`;
  const m=manPop(k,html,anchor,false);
  m.querySelectorAll('[data-s]').forEach(b=>b.onclick=()=>{ manCur().s={k,d:+b.dataset.s}; manClose(); manChanged(); });
  m.querySelector('.fno').onclick=manClose;
  m.querySelector('.fclr').onclick=()=>{ delete manCur().f[k]; manClose(); manChanged(); };
  // умова: показ полів залежно від типу
  const sel=m.querySelector('.fcond'), fx=m.querySelector('.fx'), fy=m.querySelector('.fy'), fand=m.querySelector('.fand'), frel=m.querySelector('.frel');
  const syncCond=()=>{ const t=sel.value, two=t==='btw'||t==='nbtw'||t==='dbtw';
    m.querySelector('.fargs').style.display=t?'':'none';
    if(frel){ frel.style.display=t==='dbtw'?'none':''; fx.style.display=t==='dbtw'||frel.value==='exact'?'':'none'; }
    fy.style.display=fand.style.display=two?'':'none'; };
  sel.onchange=()=>{ syncCond(); (frel&&sel.value!=='dbtw'?frel:fx).focus(); }; if(frel) frel.onchange=syncCond; syncCond();
  // значення: пошук і «вибрати все / очистити» — для видимих у списку
  const q=m.querySelector('.fq'), labels=[...m.querySelectorAll('.flist label')];
  const vis=()=>labels.filter(l=>l.style.display!=='none');
  q.oninput=()=>{ const s=q.value.trim().toUpperCase(); labels.forEach(l=>l.style.display=!s||l.dataset.v.includes(s)?'':'none'); };
  labels.forEach(l=>l.querySelector('.fonly').onclick=e=>{ e.preventDefault(); e.stopPropagation(); labels.forEach(x=>x.querySelector('input').checked=x===l); });
  m.querySelector('.fsel').onclick=e=>{ e.preventDefault(); vis().forEach(l=>l.querySelector('input').checked=true); };
  m.querySelector('.fnone').onclick=e=>{ e.preventDefault(); vis().forEach(l=>l.querySelector('input').checked=false); };
  const ok=()=>{
    const F=manCur().f, nf={};
    const t=sel.value;
    if(t){ const c={t}; if(ty==='date'){ if(t==='dbtw'){ c.a='exact'; c.x=fx.value; c.y=fy.value; } else { c.a=frel.value; if(c.a==='exact') c.x=fx.value; } }
      else { c.x=fx.value.trim(); if(t==='btw'||t==='nbtw') c.y=fy.value.trim(); }
      const bad=ty==='date'?(c.a==='exact'&&!c.x)||(t==='dbtw'&&(!c.x||!c.y)):ty==='num'?manNum(c.x)==null||((t==='btw'||t==='nbtw')&&manNum(c.y)==null):c.x==='';
      if(bad){ toast('Заповни значення умови'); return; }
      nf.cond=c; }
    const boxes=labels.map(l=>l.querySelector('input')), picked=boxes.filter(b=>b.checked).map(b=>b.value);
    if(!picked.length){ toast('Вибери хоча б одне значення'); return; }
    const hidden=vals.length>MAN_LISTMAX;
    if(picked.length<vals.length&&!(hidden&&picked.length===boxes.length)) nf.v=picked;
    if(nf.cond||nf.v) F[k]=nf; else delete F[k];
    manClose(); manChanged();
  };
  m.querySelector('.fok').onclick=ok;
  m.querySelectorAll('input[type=text],input[type=date]').forEach(i=>i.addEventListener('keydown',e=>{ if(e.key==='Enter'&&!i.classList.contains('fq')) ok(); }));
  q.onkeydown=e=>{ if(e.key==='Enter') ok(); };
  (cur.cond?sel:q).focus();
}

// ---------- Швидкий пошук над таблицею: монета, спайк від/до, період (кнопки + свій період з календарем) ----------
// Стан у manCur().q = {coin, smin, smax, per, from, to}; from/to — 'YYYY-MM-DDTHH:MM' за Києвом.
// [значення, напис на кнопці, повна назва] — кнопки «Ручного» і «Тестового»
const MAN_PER=[['1d','1','1 день'],['3d','3','3 дні'],['7d','7','7 днів'],['10d','10','10 днів'],['21d','21','21 день'],['30d','30','30 днів'],['90d','90','90 днів'],['all','ALL','весь час']];
const manPerFix=q=>{ const v={today:'1d',yesterday:'1d',month:'30d'}[q.per]; if(v) q.per=v; return q; }; // збережений вибір старих кнопок
const MAN_MON=['Січень','Лютий','Березень','Квітень','Травень','Червень','Липень','Серпень','Вересень','Жовтень','Листопад','Грудень'];
function manQ(){ const C=manCur(); C.q=C.q||{}; return manPerFix(C.q); }
function manQOn(){ const q=manCur().q||{}; return !!((q.coin||'').trim()||manNum(q.smin)!=null||manNum(q.smax)!=null||(q.per&&q.per!=='all')); }
// «зараз» у тій самій шкалі, що й час подій (київський час, записаний як UTC)
function manNowK(){ try{ const p=Object.fromEntries(new Intl.DateTimeFormat('en-GB',{timeZone:'Europe/Kyiv',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'}).formatToParts(new Date()).map(x=>[x.type,x.value]));
  return Date.UTC(+p.year,+p.month-1,+p.day,+p.hour,+p.minute,+p.second); }catch(e){ return Date.now()+2*3600000; } }
const manK=s=>{ const m=/^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d)$/.exec(s||''); return m?Date.UTC(+m[1],m[2]-1,+m[3],+m[4],+m[5]):null; };
const manKS=t=>{ const d=new Date(t); return d.getUTCFullYear()+'-'+pad2(d.getUTCMonth()+1)+'-'+pad2(d.getUTCDate())+'T'+pad2(d.getUTCHours())+':'+pad2(d.getUTCMinutes()); };
const manKUA=s=>s?s.slice(8,10)+'.'+s.slice(5,7)+'.'+s.slice(0,4)+' '+s.slice(11,16):'';
function manRange(q){ // [від, до) у мс або null
  if(['pmonth','year'].includes(q.per)) q.per='all'; // ці кнопки прибрані
  const per=q.per||'all'; if(per==='all') return null;
  if(per==='custom'){ let a=manK(q.from), b=manK(q.to); if(b!=null) b+=60000; if(a!=null&&b!=null&&a>b){ const x=a; a=b-60000; b=x+60000; } return [a??-Infinity,b??Infinity]; }
  const now=manNowK(), d=new Date(now), Y=d.getUTCFullYear(), M=d.getUTCMonth(), D=d.getUTCDate(), day0=Date.UTC(Y,M,D), DAYMS=86400000;
  const nd=/^(\d+)d$/.exec(per); if(nd) return [now-nd[1]*DAYMS,Infinity];
  return {today:[day0,Infinity],yesterday:[day0-DAYMS,day0],month:[Date.UTC(Y,M,1),Infinity],pmonth:[Date.UTC(Y,M-1,1),Date.UTC(Y,M,1)], year:[Date.UTC(Y,0,1),Infinity]}[per]||null;
}
function manQPass(e,q,rg){
  const c=(q.coin||'').trim().toUpperCase();
  if(c){ const cu=e.coin.toUpperCase(); if(!c.split(/[\s,;]+/).filter(Boolean).some(x=>cu.includes(x))) return false; }
  const a=manNum(q.smin), b=manNum(q.smax);
  if(a!=null&&!(e.sp>=a)) return false; if(b!=null&&!(e.sp<=b)) return false;
  if(rg&&!(e.t>=rg[0]&&e.t<rg[1])) return false;
  return true;
}
let manQDeb=null;
function manQBar(){
  const box=document.getElementById('manq'); if(!box) return; const q=manQ(), per=q.per||'all';
  if(box.contains(document.activeElement)&&document.activeElement.tagName==='INPUT'){ box.querySelectorAll('[data-per]').forEach(b=>b.classList.toggle('on',b.dataset.per===per)); return; }
  const cal='<svg viewBox="0 0 16 16" width="14" height="14"><rect x="2" y="3" width="12" height="11" rx="2" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M2 6.5h12M5.5 1.5v3M10.5 1.5v3" stroke="currentColor" stroke-width="1.4"/></svg>';
  box.innerHTML=`<div class="mqrow"><label>Монета</label><span class="mqwrap"><input id="mqcoin" type="text" autocomplete="off" spellcheck="false" placeholder="пошук, можна кілька через кому" value="${esc(q.coin||'')}"><div id="mqsug" role="listbox"></div></span>${favBtn()}`+
    `<label>Спайк від</label><input id="mqsmin" type="text" inputmode="decimal" placeholder="—" value="${esc(q.smin??'')}"><label>до</label><input id="mqsmax" type="text" inputmode="decimal" placeholder="∞" value="${esc(q.smax??'')}"><span class="muted">%</span>`+
    (manQOn()?'<button id="mqreset" title="Скинути монету, спайк і період">Скинути</button>':'')+`</div>`+
    `<div class="mqper">${MAN_PER.map(([v,t,f])=>`<button data-per="${v}" class="${per===v?'on':''}" title="${v==='all'?'Весь час':'Останні '+f}">${t}</button>`).join('')}`+
    `<span class="mqsep"></span><span class="muted">Свій період</span><button class="mqdt ${per==='custom'&&q.from?'set':''}" title="Вибрати період у календарі">${per==='custom'&&q.from?manKUA(q.from)+' — '+(q.to?manKUA(q.to):'…'):'<span class="ph">з дати — по дату</span>'}${cal}</button></div>`;
  const later=()=>{ clearTimeout(manQDeb); manQDeb=setTimeout(manChanged,250); };
  const g=id=>document.getElementById(id);
  g('mqcoin').oninput=e=>{ manQ().coin=e.target.value; later(); manSuggest(e.target); };
  g('mqcoin').onkeydown=e=>manSugKey(e);
  g('mqcoin').onfocus=e=>manSuggest(e.target);
  g('mqsmin').oninput=e=>{ manQ().smin=e.target.value.trim(); later(); };
  g('mqsmax').oninput=e=>{ manQ().smax=e.target.value.trim(); later(); };
  box.querySelectorAll('input').forEach(i=>i.onblur=()=>setTimeout(()=>{ if(!box.contains(document.activeElement)) manQBar(); },0));
  const r=g('mqreset'); if(r) r.onclick=()=>{ manCur().q={}; manChanged(); };
  box.querySelectorAll('[data-per]').forEach(b=>b.onclick=()=>{ const q=manQ(); q.per=b.dataset.per; q.from=''; q.to=''; manChanged(); });
  box.querySelectorAll('.mqdt').forEach(b=>b.onclick=ev=>{ ev.stopPropagation(); manCal(null,b); });
}

// календар періоду: один календар, перший клік — початок, другий — кінець; час «з» і «по» там же
// ctx = {q:()=>стан {per,from,to}, changed:()=>перерахунок, bar:()=>перемалювати кнопку}; без ctx — «Ручний»
let MCAL_CTX=null;
const manCalCtx=()=>MCAL_CTX||{q:manQ,changed:manChanged,bar:manQBar};
function manCalClose(){ const c=document.getElementById('mcal'); if(c) c.remove(); removeEventListener('pointerdown',manCalOut,true); removeEventListener('keydown',manCalEsc,true); }
function manCalOut(e){ const c=document.getElementById('mcal'); if(c&&!c.contains(e.target)&&!e.target.closest('.mqdt')){ const X=manCalCtx(); manCalClose(); X.bar(); } }
function manCalEsc(e){ if(e.key==='Escape'){ e.stopPropagation(); manCalClose(); } }
function manCal(ctx,anchor){
  const was=document.getElementById('mcal'); manCalClose(); if(was) return;
  MCAL_CTX=ctx||null; const X=manCalCtx(), Q0=X.q(), today=manNowK(), td=manKS(today).slice(0,10), custom=Q0.per==='custom';
  let a=custom&&Q0.from?Q0.from.slice(0,10):'', b=custom&&Q0.to?Q0.to.slice(0,10):'';
  let t={fh:custom&&Q0.from?+Q0.from.slice(11,13):0, fm:custom&&Q0.from?+Q0.from.slice(14,16):0,
         th:custom&&Q0.to?+Q0.to.slice(11,13):23, tm:custom&&Q0.to?+Q0.to.slice(14,16):59};
  let hover='', stage=a&&!b?1:0; // 0 — наступний клік починає новий період, 1 — ставить кінець
  const base=manK((a||td)+'T00:00'); let vy=new Date(base).getUTCFullYear(), vm=new Date(base).getUTCMonth();
  const c=document.createElement('div'); c.id='mcal'; document.body.appendChild(c);
  const apply=()=>{ const Q=X.q();
    if(!a){ Q.from=''; Q.to=''; if(Q.per==='custom') Q.per='all'; }
    else { Q.per='custom'; Q.from=a+'T'+pad2(t.fh)+':'+pad2(t.fm); Q.to=b?b+'T'+pad2(t.th)+':'+pad2(t.tm):''; }
    X.changed(); };
  const lbl=()=>`<div class="mcsel"><span class="${stage===0&&!a?'on':''}">з <b>${a?manDayUA(a)+' '+pad2(t.fh)+':'+pad2(t.fm):'—'}</b></span><span class="${stage===1?'on':''}">по <b>${b?manDayUA(b)+' '+pad2(t.th)+':'+pad2(t.tm):'—'}</b></span></div>`+
    `<div class="muted mchint">${stage===1?'Тепер вибери кінцевий день':'Клікни початковий день, потім кінцевий'}</div>`;
  const wheel=(n,v,key)=>`<div class="mwh" data-key="${key}">${Array.from({length:n},(_,i)=>`<div data-v="${i}" class="${i===v?'on':''}">${pad2(i)}</div>`).join('')}</div>`;
  // дні малюються лише при зміні місяця; вибір і підсвітка під мишкою — тільки класи (щоб клік не губився)
  const paint=()=>{
    const end=b||(stage===1&&hover?hover:''), lo=a&&end?(a<end?a:end):a, hi=a&&end?(a<end?end:a):a;
    c.querySelectorAll('.mcd button').forEach(x=>{ const d=x.dataset.d;
      x.classList.toggle('inr',!!lo&&d>=lo&&d<=hi); x.classList.toggle('rs',!!lo&&d===lo); x.classList.toggle('re',!!hi&&d===hi); });
    c.querySelector('.mctop').innerHTML=lbl(); };
  const pick=d=>{
    if(stage===0){ a=d; b=''; stage=1; }
    else { if(d<a){ b=a; a=d; } else b=d; stage=0; hover=''; }
    const dt=new Date(manK(d+'T00:00'));
    if(dt.getUTCMonth()!==vm||dt.getUTCFullYear()!==vy){ vy=dt.getUTCFullYear(); vm=dt.getUTCMonth(); drawDays(); } else paint();
    apply(); };
  const drawDays=()=>{
    const first=Date.UTC(vy,vm,1), dow=(new Date(first).getUTCDay()+6)%7, start=first-dow*86400000;
    let cells=''; for(let i=0;i<42;i++){ const tt=start+i*86400000, d=manKS(tt).slice(0,10), m=new Date(tt).getUTCMonth()!==vm;
      cells+=`<button type="button" data-d="${d}" class="${m?'oth':''}${d===td?' tod':''}">${new Date(tt).getUTCDate()}</button>`; }
    c.querySelector('.mch span').textContent=MAN_MON[vm]+' '+vy;
    c.querySelector('.mcd').innerHTML=cells; paint(); };
  c.innerHTML=`<div class="mctop">${lbl()}</div>`+
    `<div class="mch"><button class="mpy" title="На рік назад">«</button><button class="mprev" title="Попередній місяць">‹</button><span></span><button class="mnext" title="Наступний місяць">›</button><button class="mny" title="На рік уперед">»</button></div>`+
    `<div class="mcw">${['Пн','Вт','Ср','Чт','Пт','Сб','Нд'].map(x=>`<span>${x}</span>`).join('')}</div><div class="mcd"></div>`+
    `<div class="mct2"><div><span class="muted">з</span>${wheel(24,t.fh,'fh')}<b>:</b>${wheel(60,t.fm,'fm')}</div><div><span class="muted">по</span>${wheel(24,t.th,'th')}<b>:</b>${wheel(60,t.tm,'tm')}</div></div>`+
    `<div class="mcb"><button class="mclr">Очистити</button><button class="mtoday" title="Лише сьогоднішній день">Сьогодні</button><button class="mok on">Готово</button></div>`;
  c.querySelector('.mprev').onclick=()=>{ vm--; if(vm<0){ vm=11; vy--; } drawDays(); };
  c.querySelector('.mnext').onclick=()=>{ vm++; if(vm>11){ vm=0; vy++; } drawDays(); };
  c.querySelector('.mpy').onclick=()=>{ vy--; drawDays(); };
  c.querySelector('.mny').onclick=()=>{ vy++; drawDays(); };
  const grid=c.querySelector('.mcd');
  grid.addEventListener('click',e=>{ const x=e.target.closest('button[data-d]'); if(x) pick(x.dataset.d); });
  grid.addEventListener('mouseover',e=>{ const x=e.target.closest('button[data-d]'); if(x&&stage===1&&hover!==x.dataset.d){ hover=x.dataset.d; paint(); } });
  grid.onmouseleave=()=>{ if(hover){ hover=''; paint(); } };
  c.querySelector('.mtoday').onclick=()=>{ a=b=td; stage=0; hover=''; const d=new Date(today); vy=d.getUTCFullYear(); vm=d.getUTCMonth(); drawDays(); apply(); };
  c.querySelector('.mclr').onclick=()=>{ a=b=''; stage=0; manCalClose(); apply(); };
  c.querySelector('.mok').onclick=()=>{ manCalClose(); X.bar(); };
  c.querySelectorAll('.mwh').forEach(w=>{ const IH=22, key=w.dataset.key; w.scrollTop=t[key]*IH; let tm=null;
    w.onscroll=()=>{ clearTimeout(tm); tm=setTimeout(()=>{ const v=Math.max(0,Math.min(w.children.length-1,Math.round(w.scrollTop/IH)));
      if(t[key]===v) return; t[key]=v; w.querySelectorAll('div').forEach(x=>x.classList.toggle('on',+x.dataset.v===v));
      paint(); if(a) apply(); },140); };
    w.querySelectorAll('div').forEach(x=>x.onclick=()=>w.scrollTo({top:+x.dataset.v*IH,behavior:'smooth'})); });
  drawDays();
  const r=anchor.getBoundingClientRect(), w=c.offsetWidth;
  c.style.left=Math.max(8,Math.min(r.left,innerWidth-w-8))+'px';
  c.style.top=Math.max(8,Math.min(r.bottom+6,innerHeight-c.offsetHeight-8))+'px';
  addEventListener('pointerdown',manCalOut,true); addEventListener('keydown',manCalEsc,true);
}

// ---------- Підказки монет у пошуку (як у Google): спершу ті, що починаються з введеного, далі ті, що містять ----------
let MAN_SUGC={ref:null,list:[]};
function manCoinList(){ const all=manAll(); if(MAN_SUGC.ref===all) return MAN_SUGC.list;
  const m=new Map(); for(const e of all){ const s=short(e.coin); m.set(s,(m.get(s)||0)+1); }
  MAN_SUGC={ref:all,list:[...m].map(([name,n])=>({name,u:name.toUpperCase(),n}))}; return MAN_SUGC.list; }
function manSugHide(){ const b=document.getElementById('mqsug'); if(b){ b.style.display='none'; b.innerHTML=''; } }
function manSuggest(inp){
  const box=document.getElementById('mqsug'); if(!box) return;
  const parts=inp.value.split(','), last=parts[parts.length-1].trim().toUpperCase();
  if(!last){ manSugHide(); return; }
  const chosen=new Set(parts.slice(0,-1).map(x=>x.trim().toUpperCase()).filter(Boolean));
  const hits=manCoinList().filter(c=>c.u.includes(last)&&!chosen.has(c.u))
    .sort((a,b)=>(b.u.startsWith(last)-a.u.startsWith(last))||(b.n-a.n)||a.u.localeCompare(b.u)).slice(0,8);
  if(!hits.length||(hits.length===1&&hits[0].u===last)){ box.innerHTML='<div class="sgnone muted">'+(hits.length?'':'Такої монети немає на цій вкладці')+'</div>'; box.style.display=hits.length?'none':'block'; return; }
  const hl=s=>{ const i=s.toUpperCase().indexOf(last); return esc(s.slice(0,i))+'<b>'+esc(s.slice(i,i+last.length))+'</b>'+esc(s.slice(i+last.length)); };
  box.innerHTML=hits.map((c,i)=>`<div class="sg" role="option" data-v="${esc(c.name)}"><span>${hl(c.name)}</span><span class="ct">${c.n} подій</span></div>`).join('');
  box.style.display='block';
  box.querySelectorAll('.sg').forEach(el=>{ el.onpointerdown=ev=>{ ev.preventDefault(); manSugPick(el.dataset.v); };
    el.onmouseenter=()=>{ box.querySelectorAll('.sg').forEach(x=>x.classList.toggle('on',x===el)); }; });
}
function manSugPick(v){
  const inp=document.getElementById('mqcoin'); if(!inp) return;
  const parts=inp.value.split(','); parts[parts.length-1]=(parts.length>1?' ':'')+v;
  inp.value=parts.join(','); manQ().coin=inp.value; manSugHide(); clearTimeout(manQDeb); manChanged(); inp.focus();
}
function manSugKey(e){
  const box=document.getElementById('mqsug'); if(!box||box.style.display!=='block') return;
  if(e.key==='Escape'){ e.stopPropagation(); manSugHide(); return; }
  const items=[...box.querySelectorAll('.sg')]; if(!items.length) return;
  let i=items.findIndex(x=>x.classList.contains('on'));
  if(e.key==='ArrowDown'||e.key==='ArrowUp'){ e.preventDefault(); i=e.key==='ArrowDown'?(i+1)%items.length:(i<=0?items.length-1:i-1);
    items.forEach((x,k)=>x.classList.toggle('on',k===i)); items[i].scrollIntoView({block:'nearest'}); }
  else if((e.key==='Enter'||e.key==='Tab')&&i>=0){ e.preventDefault(); manSugPick(items[i].dataset.v); }
  else if(e.key==='Escape'){ e.stopPropagation(); manSugHide(); }
}

function manOnlyCoin(coin){
  const C=manCur(), name=short(coin), f=C.f.coin;
  if(f&&f.v&&f.v.length===1&&f.v[0]===name&&!f.cond){ delete C.f.coin; toast('Фільтр монети знято'); }
  else { C.f.coin={v:[name]}; if(C.q) C.q.coin=''; toast('Лише '+name+' · двічі клікни ще раз, щоб зняти'); }
  manChanged(); scrollTo({top:document.getElementById('pg-manual').offsetTop,behavior:'smooth'});
}

// ---------- Вікно монети для «Ручного»: рахує за фільтрами цієї сторінки, цифри не повторюють таблицю й підсумок ----------
function manPassNoCoin(e){ // усі фільтри «Ручного», крім фільтрів монети
  const Q=manCur().q; if(Q&&!manQPass(e,{...Q,coin:''},MAN_RG)) return false;
  const F=manCur().f; for(const k in F){ if(k==='coin') continue; const c=F[k];
    if(c.cond&&!manCond(c.cond,k,e)) return false; if(c.v&&!c.v.includes(manDisp(k,e))) return false; }
  return true;
}
const manMed=a=>{ const s=a.filter(v=>v!=null).sort((x,y)=>x-y), n=s.length; return n?(n%2?s[(n-1)/2]:(s[n/2-1]+s[n/2])/2):null; };
const manPct=(k,n)=>n?Math.round(100*k/n)+'%':'—';
function manDur(ms){ if(ms==null||!isFinite(ms)) return '—'; const m=Math.round(ms/60000); if(m<1) return Math.max(1,Math.round(ms/1000))+' с';
  if(m<60) return m+' хв'; const h=Math.floor(m/60); if(h<48) return h+' год'+(m%60?' '+m%60+' хв':''); const d=Math.floor(h/24); return d+' дн'+(h%24?' '+h%24+' год':''); }
function manGrpRows(groups){ // [назва, події] → рядки: N, медіана, ≥35%, <0%
  return groups.filter(g=>g[1].length).map(([nm,a])=>{ const rb=a.map(e=>e.rb), md=manMed(rb);
    return `<tr><td class="l">${nm}</td><td>${a.length}</td><td class="${md<0?'neg':md>=35?'pos':''}">${md==null?'—':p1(md)}</td><td>${manPct(rb.filter(v=>v>=35).length,a.length)}</td><td class="${rb.some(v=>v<0)?'neg':''}">${manPct(rb.filter(v=>v<0).length,a.length)}</td></tr>`; }).join(''); }
const manGrpTbl=(title,first,groups,note)=>`<div><h2>${title}${note?` <span class="muted" style="font-weight:400;font-size:12px">${note}</span>`:''}</h2><div class="tw"><table><thead><tr><th class="l">${first}</th><th>N</th><th>Медіана відкату</th><th>≥35%</th><th>&lt;0%</th></tr></thead><tbody>${manGrpRows(groups)||'<tr><td colspan="5" class="muted">немає даних</td></tr>'}</tbody></table></div></div>`;

function manCoinModal(coin){
  MAN_RG=manRange(manQ()); manFlushes();
  const base=manAll().filter(manPassNoCoin), es=base.filter(e=>e.coin===coin).sort((a,b)=>a.t-b.t);
  if(!es.length){ toast('Під поточні фільтри подій цієї монети немає'); return; }
  const name=short(coin), n=es.length, now=manNowK(), DAYMS=86400000;
  // фільтри, за якими рахується вікно
  const q=manQ(), per=(MAN_PER.find(p=>p[0]===(q.per||'all'))||[])[2];
  const fl=[q.per==='custom'?'період '+manKUA(q.from)+' — '+(q.to?manKUA(q.to):'…'):'період: '+(per||'весь час'),
    (manNum(q.smin)!=null||manNum(q.smax)!=null)?'спайк '+(manNum(q.smin)!=null?'від '+manFmt(manNum(q.smin)):'')+(manNum(q.smax)!=null?' до '+manFmt(manNum(q.smax)):'')+'%':'',
    S.noflush?(S.flalt?'пролив: alternative':'пролив: classic'):'',
    ...Object.keys(manCur().f).filter(k=>k!=='coin').map(k=>manTitle(k)+': '+manFDesc(k,manCur().f[k]))].filter(Boolean).join(' · ');
  // ритм
  const gaps=[]; let maxGap=0, maxGapAt=null; for(let i=1;i<n;i++){ const g=es[i].t-es[i-1].t; gaps.push(g); if(g>maxGap){ maxGap=g; maxGapAt=[es[i-1].t,es[i].t]; } }
  const byDay=new Map(); es.forEach(e=>{ const d=manDay(e.t); byDay.set(d,(byDay.get(d)||0)+1); });
  const span=Math.max(1,Math.round((Date.parse(manDay(es[n-1].t)+'T00:00:00Z')-Date.parse(manDay(es[0].t)+'T00:00:00Z'))/DAYMS)+1);
  const top=[...byDay].sort((a,b)=>b[1]-a[1])[0];
  // серії: спайки, між якими ≤ 60 с
  const first=[], rep=[]; let clusters=0;
  es.forEach((e,i)=>{ const inS=i>0&&e.t-es[i-1].t<=60000; if(inS){ rep.push(e); if(!(i>1&&es[i-1].t-es[i-2].t<=60000)) clusters++; } else first.push(e); });
  const ago=now-es[n-1].t;
  const fm=qtForm(es);
  const cards=[[manDT(es[0].t).slice(5,15),'перша подія'],[manDT(es[n-1].t).slice(5,21),'остання подія'],[ago>=0?manDur(ago)+' тому':'—','від останньої'],
    [manDur(manMed(gaps)),'типова пауза між подіями'],[manDur(maxGap),'найдовша пауза'+(maxGapAt?`<br><span class="muted">${manDT(maxGapAt[0]).slice(5,15)} → ${manDT(maxGapAt[1]).slice(5,15)}</span>`:'')],
    [`${byDay.size} з ${span}`,'днів з подіями'],[top?`${top[1]}`:'—',top?'найбільше за день · '+manDayUA(top[0]):'найактивніший день'],[(n/byDay.size).toFixed(1).replace('.',','),'подій у день, коли вони є'],
    [clusters,'серій (спайки з інтервалом ≤ 60 с)'],[`<span class="fm" title="${fmTip(fm)}">${fmHtml(fm)}</span>`,`форма: останні ${fm.a.length} відкатів`]];
  // розподіл відкату
  const B=[['< 0%',v=>v<0,'neg'],['0–10%',v=>v>=0&&v<10,''],['10–21%',v=>v>=10&&v<21,''],['21–35%',v=>v>=21&&v<35,''],['35–50%',v=>v>=35&&v<50,'pos'],['50–75%',v=>v>=50&&v<75,'pos'],['75–100%',v=>v>=75&&v<100,'pos'],['≥ 100%',v=>v>=100,'pos']];
  const bc=B.map(([l,f,c])=>[l,es.filter(e=>e.rb!=null&&f(e.rb)).length,c]), bmax=Math.max(1,...bc.map(b=>b[1]));
  const hist=`<div><h2>Розподіл відкату</h2><div class="mhist">${bc.map(([l,k,c])=>`<div class="mhr"><span class="mhl">${l}</span><span class="mhb"><i class="${c}" style="width:${(100*k/bmax).toFixed(1)}%"></i></span><span class="mhv">${k} · ${manPct(k,n)}</span></div>`).join('')}</div></div>`;
  // години доби
  const H=Array.from({length:24},(_,h)=>es.filter(e=>new Date(e.t).getUTCHours()===h)), hmax=Math.max(1,...H.map(a=>a.length));
  const hc=a=>{ if(!a.length) return 'none'; const md=manMed(a.map(e=>e.rb)); return md>=35?'good':md>=21?'mid':'bad'; };
  const hs=H.map((a,h)=>({h,n:a.length,md:manMed(a.map(e=>e.rb))})).filter(x=>x.n>=3).sort((a,b)=>b.md-a.md);
  const hours=`<div><h2>Години доби <span class="muted" style="font-weight:400;font-size:12px">київський час · висота — кількість, колір — медіана відкату</span></h2>`+
    `<div class="mhours">${H.map((a,h)=>`<div class="mhc" title="${pad2(h)}:00 — ${a.length} подій${a.length?', медіана відкату '+p1(manMed(a.map(e=>e.rb))):''}"><i class="${hc(a)}" style="height:${a.length?Math.max(6,100*a.length/hmax):0}%"></i><span>${h}</span></div>`).join('')}</div>`+
    `<div class="muted mhleg"><i class="good"></i> ≥35% <i class="mid"></i> 21–35% <i class="bad"></i> &lt;21%${hs.length?` · найкраща година: <b>${pad2(hs[0].h)}:00</b> (${p1(hs[0].md)}, ${hs[0].n}) · найгірша: <b>${pad2(hs[hs.length-1].h)}:00</b> (${p1(hs[hs.length-1].md)}, ${hs[hs.length-1].n})`:''}</div></div>`;
  // дні тижня і плече
  const wd=[1,2,3,4,5,6,0].map(d=>[MAN_WD[d],es.filter(e=>new Date(e.t).getUTCDay()===d)]);
  const levs=[...new Set(es.map(e=>e.lev||''))].sort((a,b)=>(+a||1e9)-(+b||1e9)).map(l=>[l?l+'x':'—',es.filter(e=>(e.lev||'')===l)]);
  // порівняння з іншими монетами за тими самими фільтрами
  const others=base.filter(e=>e.coin!==coin), byCoin=new Map(); base.forEach(e=>{ (byCoin.get(e.coin)||byCoin.set(e.coin,[]).get(e.coin)).push(e.rb); });
  const ranked=[...byCoin].filter(([,a])=>a.length>=5).map(([c,a])=>[c,manMed(a)]).sort((a,b)=>b[1]-a[1]), place=ranked.findIndex(r=>r[0]===coin)+1;
  const cmpRow=(l,a)=>{ const rb=a.map(e=>e.rb), md=manMed(rb); return `<tr><td class="l">${l}</td><td>${a.length}</td><td class="${md<0?'neg':md>=35?'pos':''}">${md==null?'—':p1(md)}</td><td>${manPct(rb.filter(v=>v>=35).length,a.length)}</td><td>${manPct(rb.filter(v=>v<0).length,a.length)}</td><td>${a.length?p1(manMed(a.map(e=>e.sp))):'—'}</td></tr>`; };
  const cmp=`<div><h2>Порівняно з іншими монетами <span class="muted" style="font-weight:400;font-size:12px">ті самі фільтри</span></h2><div class="tw"><table><thead><tr><th class="l"></th><th>N</th><th>Медіана відкату</th><th>≥35%</th><th>&lt;0%</th><th>Медіана спайку</th></tr></thead><tbody>${cmpRow(esc(name),es)}${cmpRow('Інші монети ('+(byCoin.size-1)+')',others)}</tbody></table></div>`+
    `<div class="muted" style="margin-top:6px;font-size:12.5px">${place?`Місце за медіаною відкату: <b>${place}</b> з ${ranked.length} монет (з 5+ подіями).`:`Менше 5 подій — у рейтинг монет не входить (${ranked.length} монет мають 5+).`}</div></div>`;
  document.getElementById('mbox').innerHTML=
    `<div style="display:flex;justify-content:space-between;align-items:center;gap:10px"><h2 style="font-size:18px">${favStar(coin)}${esc(name)} · ${esc(TAB||'')} · ${n} подій</h2><button id="mclose">Закрити</button></div>`+
    `<div id="mmk">${marksLine(coin)}</div>`+
    `<div class="muted" style="font-size:12.5px;margin:2px 0 10px">Рахується за фільтрами «Ручного»: ${esc(fl)}</div>`+
    `<div class="cards mcards">${cards.map(([v,l])=>`<div class="card"><div class="v">${v}</div><div class="l">${l}</div></div>`).join('')}</div>`+
    `<div class="grid2">${hist}${hours}`+
    (rep.length?manGrpTbl('Перший спайк серії і повторні','Спайк',[['Перший (або одиночний)',first],['Повторний ≤ 60 с після попереднього',rep]],'чи гірше відкочуються повторні'):'')+
    manGrpTbl('Дні тижня','День',wd)+manGrpTbl('Плече','Плече',levs)+cmp+`</div>`;
  const md=document.getElementById('modal'); md.style.display='flex'; md.scrollTop=0;
  document.getElementById('mclose').onclick=()=>{ md.style.display='none'; };
  md.onclick=e=>{ if(e.target===md) md.style.display='none'; };
}

// ---------- Проливи: рух усього ринку ----------
// Пролив = за 2 хв спайкнуло (спайк від 4%) щонайменше 10% усіх монет біржі і не менше 20 монет.
// Шукаємо по всіх вкладках відкритої біржі і по Binance (найповніші дані; підтягується у фоні), бо пролив — подія всього ринку.
// Вікно проливу: від першого до останнього спайку сплеску (сплески ближче 30 хв — одне вікно) і ще ±1 хв.
// Перемикач «Прибрати проливи» (S.noflush, app.js) прибирає ці події на всіх сторінках сайту.
const MAN_FLW=120000, MAN_FLSP=4, MAN_FLSHARE=10, MAN_FLMIN=20, MAN_FLPAD=60000, MAN_FLGAP=30*60000;
let MAN_FL={key:'',w:[],near:[]}, MAN_GFL={st:'idle',ev:[],t:0};
function manFlDetect(ev){ // ev — події зі спайком ≥4%, відсортовані за часом
  if(!ev.length) return [];
  const total=new Set(ev.map(e=>e.coin)).size, win=new Map(), out=[]; let j=0;
  for(let i=0;i<ev.length;i++){
    win.set(ev[i].coin,(win.get(ev[i].coin)||0)+1);
    while(ev[j].t<ev[i].t-MAN_FLW){ const c=ev[j].coin, k=win.get(c)-1; if(k) win.set(c,k); else win.delete(c); j++; }
    if(win.size>=5){ const a=ev[j].t, b=ev[i].t, l=out[out.length-1];
      if(l&&a<=l.b+MAN_FLGAP){ l.b=Math.max(l.b,b); l.max=Math.max(l.max,win.size); } else out.push({a,b,max:win.size}); }
  }
  const lo=t=>{ let a=0,b=ev.length; while(a<b){ const m=(a+b)>>1; if(ev[m].t<t) a=m+1; else b=m; } return a; };
  for(const x of out){ x.share=100*x.max/total; x.total=total; x.ok=x.share>=MAN_FLSHARE&&x.max>=MAN_FLMIN;
    let n=0,L=0; for(let i=lo(x.a-MAN_FLPAD);i<ev.length&&ev[i].t<=x.b+MAN_FLPAD;i++){ n++; if(ev[i].side==='Long') L++; } x.long=n?Math.round(100*L/n):0; }
  return out;
}
function manExEvents(){ // усі вкладки відкритої біржі, спайк ≥4%
  const out=[]; for(const n of (typeof TABS!=='undefined'?TABS:[])){ let c=CACHE[n];
    if(!c&&BOOK&&BOOK.cols&&BOOK.cols[n]&&typeof colsToTab==='function'){ try{ c=CACHE[n]=colsToTab(BOOK.cols[n]); }catch(e){} }
    if(c) for(const e of c.ev) if(e.sp>=MAN_FLSP) out.push(e); }
  return out.sort((a,b)=>a.t-b.t);
}
// спайки ≥4% Binance: історія — з архіву, останні дні — верхні рядки аркуша (раз на 30 хв і лише після свіжих даних самої біржі)
async function manLoadGlobal(){
  if(MAN_GFL.st==='loading'||(MAN_GFL.st!=='idle'&&Date.now()-MAN_GFL.t<1800000)) return;
  if(typeof histHas!=='function'||!histHas('binance')){ return; }
  const had=MAN_GFL.ev; MAN_GFL={st:'loading',ev:had,t:Date.now()};
  const set=ev=>{ MAN_GFL={st:MAN_GFL.st,ev,t:MAN_GFL.t}; MAN_FL.key=''; };
  const redraw=()=>{ if(EXCH==='binance') return; if(typeof paintFlushBtn==='function') paintFlushBtn(); if(document.getElementById('pg-manual').style.display!=='none') renderMan(); if(S&&S.noflush) render();
    if(typeof MQ!=='undefined'&&MQ&&MQ.noflush&&window._lastCoin) coinModal(window._lastCoin); };
  try{
    let base=had; if(!base.length){ base=(await histBase('binance','Events')).sort((a,b)=>a.t-b.t); MAN_GFL.st='ok'; set(base); redraw(); }
    for(let i=0;i<120&&!(SRC&&SRC.ok);i++) await new Promise(r=>setTimeout(r,1000));
    const url=spikeCsvUrl(VAULT.urls.spike,'binance'), R=await spikeCols(url.includes('/export?')?url+'&range=A1:G5000':url,null);
    const last=base.length?base[base.length-1].t:0, add=[]; for(const n in R.cols||{}) for(const e of histEv(R.cols[n])) if(e.sp>=MAN_FLSP&&e.t>last) add.push(e);
    MAN_GFL.st='ok'; if(add.length){ set(base.concat(add.sort((a,b)=>a.t-b.t))); redraw(); }
  }catch(e){ MAN_GFL.st=MAN_GFL.ev.length?'ok':'err'; console.warn('Moon Stats: Binance для проливів',e); }
}
function manFlushes(){
  const all=manAll(), isBin=typeof EXCH!=='undefined'&&EXCH==='binance';
  if(!isBin) manLoadGlobal(); // на самому Binance ці дані вже є
  const key=[all.length,all.length?all[0].t:0,typeof EXCH!=='undefined'?EXCH:'',MAN_GFL.ev.length].join('|');
  if(MAN_FL.key===key&&MAN_FL.ref===all) return MAN_FL.w;
  const exName=typeof EXN!=='undefined'&&EXN[EXCH]?EXN[EXCH]:'ця біржа';
  const own=manFlDetect(manExEvents()).map(x=>({...x,src:exName}));
  const glob=!isBin&&MAN_GFL.ev.length?manFlDetect(MAN_GFL.ev).map(x=>({...x,src:'Binance'})):[];
  // підтверджені вікна з обох джерел зливаємо в одне, якщо перетинаються
  const ok=[...own,...glob].filter(x=>x.ok).map(x=>({...x,a:x.a-MAN_FLPAD,b:x.b+MAN_FLPAD,srcs:[x.src+' '+x.max+' мон. ('+x.share.toFixed(0)+'%)']})).sort((p,q)=>p.a-q.a), w=[];
  for(const x of ok){ const l=w[w.length-1]; if(l&&x.a<=l.b){ l.b=Math.max(l.b,x.b); l.a=Math.min(l.a,x.a); l.srcs.push(...x.srcs); if(x.share>l.share){ l.share=x.share; l.max=x.max; l.long=x.long; } } else w.push(x); }
  const rawEv=typeof CACHE!=='undefined'&&TAB&&CACHE[TAB]?CACHE[TAB].ev:all; // скільки подій вкладки в проливі (до прибирання)
  for(const x of w) x.n=0;
  if(w.length) for(const e of rawEv){ let a=0,b=w.length-1; while(a<=b){ const m=(a+b)>>1; if(e.t<w[m].a) b=m-1; else if(e.t>w[m].b) a=m+1; else { w[m].n++; break; } } }
  // схожі сплески, які не дотягують до проливу
  const near=[...own,...glob].filter(x=>!x.ok&&x.max>=10&&!w.some(f=>x.a<=f.b&&x.b>=f.a)).sort((p,q)=>q.share-p.share).slice(0,6);
  MAN_FL={key,ref:all,w,near}; return w;
}
function manInFlush(t){ const w=MAN_FL.w; let lo=0, hi=w.length-1;
  while(lo<=hi){ const m=(lo+hi)>>1; if(t<w[m].a) hi=m-1; else if(t>w[m].b) lo=m+1; else return true; } return false; }
// alternative: у кожному проливі для кожної монети й кожної сторони окремо лишаються перша подія і лише нові максимуми —
// події, у яких спайк більший за всі попередні в цьому проливі.
let MAN_FLK={ev:null,w:null,set:null};
function manFlKeep(ev){ const w=MAN_FL.w; if(MAN_FLK.ev===ev&&MAN_FLK.w===w) return MAN_FLK.set;
  const set=new Set(), inn=[]; for(let i=ev.length-1;i>=0;i--) if(manInFlush(ev[i].t)) inn.push(ev[i]); // дані йдуть від нових до старих
  inn.sort((a,b)=>a.t-b.t); let k=0, top=new Map();
  for(const e of inn){ while(e.t>w[k].b){ k++; top=new Map(); } const c=e.coin+'|'+e.side, p=top.get(c); if(p===undefined||e.sp>p){ set.add(e); top.set(c,e.sp); } }
  MAN_FLK={ev,w,set}; return set; }
// меню кнопки: вибір типу (get/put — для всього сайту або лише для вікна монети) і список знайдених проливів
function manFlushMenu(anchor,get,put){
  const was=document.getElementById('fmenu'); manClose(); if(was&&was.dataset.k==='#flush') return;
  const w=manFlushes().slice().reverse(), near=MAN_FL.near;
  const dir=l=>l>=60?'<span class="pos">вниз (Long)</span>':l<=40?'<span class="neg">памп (Short)</span>':'в обидва боки';
  const row=(x,ok)=>`<div class="flr${ok?'':' no'}"><span class="mono">(${MAN_WD[new Date(x.a+(ok?MAN_FLPAD:0)).getUTCDay()]}) ${manDT(x.a+(ok?MAN_FLPAD:0)).slice(5,21)}</span><span>${manDur(x.b-x.a)}</span><span>${ok?x.n+' под.':''}</span><span>${dir(x.long)}</span><span class="flwhy">${ok?esc(x.srcs.join(' · ')):esc(x.src)+': '+x.max+' мон. ('+x.share.toFixed(1).replace('.',',')+'%) — '+(x.max<MAN_FLMIN?'менше '+MAN_FLMIN+' монет':'менше '+MAN_FLSHARE+'% ринку')}</span></div>`;
  const st=MAN_GFL.st==='loading'?'<div class="muted fhint" style="padding:0 6px">Ще підтягую Binance…</div>':MAN_GFL.st==='err'?'<div class="muted fhint" style="padding:0 6px">Binance не завантажився — рахую лише по цій біржі.</div>':'';
  const opt=(k,t,d)=>`<label class="flopt"><input type="checkbox" data-fm="${k}"${get()===k?' checked':''}><b>${t}</b><span class="muted">${d}</span></label>`;
  const m=manPop('#flush',`<div class="ft">Прибрати проливи</div>`+opt('all','classic','весь пролив')+opt('alt','alternative','лишити першу подію і нові максимуми спайку, Long і Short окремо')+`<hr><div class="ft">Проливи · ${w.length}</div>`+
    `<div class="muted fhint" style="padding:0 6px 4px">Пролив — коли за 2 хв спайкнуло (від ${MAN_FLSP}%) щонайменше ${MAN_FLSHARE}% усіх монет біржі і не менше ${MAN_FLMIN} монет. Шукаю по відкритій біржі${typeof EXCH!=='undefined'&&EXCH!=='binance'?' і по Binance':''}; прибирається весь сплеск ±1 хв.</div>`+st+
    (w.length?`<div class="flist flw">${w.map(x=>row(x,true)).join('')}</div>`:'<div class="muted" style="padding:6px">Проливів не знайдено.</div>')+
    (near.length?`<div class="ft muted" style="margin-top:6px">Схожі сплески — не пролив</div><div class="flist flw">${near.map(x=>row(x,false)).join('')}</div>`:''),anchor,true);
  m.onchange=e=>{ const k=e.target.dataset.fm; if(!k) return; put(e.target.checked?k:''); m.querySelectorAll('[data-fm]').forEach(x=>x.checked=get()===x.dataset.fm); };
}

// app.js міг намалювати «Тестовий» до завантаження цього файлу — перемалювати з повними кнопками періоду й календарем
try{ const pt=document.getElementById('pg-test'); if(pt&&pt.style.display!=='none'&&typeof TLARGS!=='undefined'&&TLARGS&&typeof renderQT==='function') renderQT(...TLARGS); }catch(e){}
