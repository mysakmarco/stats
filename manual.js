// ================= «Ручний»: простий список подій з фільтрами й сортуванням як в Excel =================
// Дані — усі події вибраної біржі й вкладки (після «Очистки»), незалежно від фільтрів «Моєї таблиці».
// Стан (фільтри, сортування, збережені набори, типовий набір) зберігається в цьому браузері.
'use strict';
const MAN_KEY='moonstats_manual', MAN_STEP=300;
const MAN_COLS=[ // [ключ, назва, тип: list | num | date, клас]
  ['t','Дата','date','l'],['coin','Монета','list','l'],['lev','Плече','list',''],['side','Сторона','list',''],
  ['sp','Спайк, %','num',''],['rb','Відкат, %','num','']];
let MAN=(()=>{ try{ return JSON.parse(localStorage.getItem(MAN_KEY)||'null')||{}; }catch(e){ return {}; } })();
MAN.f=MAN.f||{}; MAN.s=MAN.s||{k:'t',d:-1}; MAN.pre=MAN.pre||{};
if(MAN.def&&MAN.pre[MAN.def]){ const p=MAN.pre[MAN.def]; MAN.f=structuredClone(p.f||{}); MAN.s=structuredClone(p.s||{k:'t',d:-1}); MAN.cur=MAN.def; }
let MAN_LIMIT=MAN_STEP, MAN_SEL='';
const manSave=()=>{ try{ localStorage.setItem(MAN_KEY,JSON.stringify(MAN)); }catch(e){} };
const manTitle=k=>(MAN_COLS.find(c=>c[0]===k)||[])[1]||k;
const manType=k=>(MAN_COLS.find(c=>c[0]===k)||[])[2];
const pad2=x=>String(x).padStart(2,'0');
const manDay=t=>{ const d=new Date(t); return d.getUTCFullYear()+'-'+pad2(d.getUTCMonth()+1)+'-'+pad2(d.getUTCDate()); };
const manDT=t=>{ const d=new Date(t); return `${pad2(d.getUTCDate())}.${pad2(d.getUTCMonth()+1)}.${d.getUTCFullYear()} ${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}:${pad2(d.getUTCSeconds())}`; };
const manNum=s=>{ const v=parseFloat(String(s).replace(',','.').replace('−','-')); return Number.isFinite(v)?v:null; };
const manFmt=v=>v==null?'—':String(Math.round(v*100)/100).replace('.',',');
function manVal(k,e){ // значення для фільтра/сортування
  if(k==='coin') return short(e.coin);
  if(k==='lev') return e.lev?String(e.lev):'—';
  if(k==='side') return e.side||'—';
  return e[k];
}
function manPass(e,skip){
  for(const k in MAN.f){ if(k===skip) continue; const c=MAN.f[k], ty=manType(k);
    if(ty==='list'){ if(!c.v.includes(manVal(k,e))) return false; }
    else if(ty==='date'){ const d=manDay(e.t); if(c.lo&&d<c.lo) return false; if(c.hi&&d>c.hi) return false; }
    else { const v=e[k]; if(v==null) return false; if(c.lo!=null&&v<c.lo) return false; if(c.hi!=null&&v>c.hi) return false; } }
  return true;
}
function manAll(){ return TLARGS?TLARGS[0]:[]; }

function renderMan(){
  const box=document.getElementById('mantbl'); if(!box) return;
  const all=manAll();
  manControls();
  if(!all.length){ box.innerHTML=''; document.getElementById('mansum').textContent='Немає подій для цієї біржі й вкладки.'; return; }
  const rows=all.filter(e=>manPass(e));
  const {k,d}=MAN.s, num=manType(k)!=='list';
  rows.sort((a,b)=>{ const x=num?a[k]:manVal(k,a), y=num?b[k]:manVal(k,b);
    if(x==null||y==null) return x==null?(y==null?0:1):-1;
    const r=num?x-y:(k==='lev'?(+x||1e9)-(+y||1e9)||String(x).localeCompare(y):String(x).localeCompare(y));
    return r*d||b.t-a.t; });
  // підсумок по відфільтрованих подіях
  const rb=rows.map(e=>e.rb).filter(v=>v!=null).sort((a,b)=>a-b);
  const med=rb.length?(rb.length%2?rb[(rb.length-1)/2]:(rb[rb.length/2-1]+rb[rb.length/2])/2):null;
  const share=f=>rb.length?Math.round(100*rb.filter(f).length/rb.length)+'%':'—';
  const coins=new Set(rows.map(e=>e.coin)).size;
  document.getElementById('mansum').innerHTML=`Подій: <b>${rows.length}</b> з ${all.length} · монет: <b>${coins}</b> · медіана відкату: <b>${med==null?'—':p1(med)}</b> · ≥21%: <b>${share(v=>v>=21)}</b> · ≥35%: <b>${share(v=>v>=35)}</b> · &lt;0%: <b class="neg">${share(v=>v<0)}</b>`;
  // таблиця
  const shown=rows.slice(0,MAN_LIMIT);
  const cell={t:e=>`<td class="l mono">${manDT(e.t)}</td>`,coin:e=>`<td class="l"><b>${esc(short(e.coin))}</b></td>`,lev:e=>`<td class="lv">${e.lev?esc(e.lev)+'x':'—'}</td>`,
    side:e=>`<td>${sideTag(e.side)}</td>`,sp:e=>`<td>${e.sp==null?'—':p1(e.sp)}</td>`,rb:e=>`<td class="${e.rb<0?'neg':e.rb>=35?'pos':''}">${e.rb==null?'—':p1(e.rb)}</td>`};
  box.innerHTML=`<thead><tr><th class="rk">#</th>${MAN_COLS.map(([ck,t,,cl])=>`<th class="${cl} ${k===ck?'sorted':''}" data-k="${ck}">${t}${k===ck?(d<0?' ↓':' ↑'):''}<span class="fbtn${MAN.f[ck]?' on':''}" data-f="${ck}" title="Фільтр і сортування">▾</span></th>`).join('')}</tr></thead><tbody>`+
    shown.map((e,i)=>`<tr class="click" data-c="${esc(e.coin)}"><td class="rk">${i+1}</td>${MAN_COLS.map(([ck])=>cell[ck](e)).join('')}</tr>`).join('')+'</tbody>';
  box.querySelectorAll('th[data-k]').forEach(th=>th.onclick=()=>{ const ck=th.dataset.k; if(MAN.s.k===ck) MAN.s.d=-MAN.s.d; else MAN.s={k:ck,d:ck==='t'||manType(ck)==='num'?-1:1}; manChanged(); });
  box.querySelectorAll('.fbtn').forEach(b=>b.onclick=ev=>{ ev.stopPropagation(); manMenu(b.dataset.f,b); });
  box.querySelectorAll('tr.click').forEach(tr=>tr.onclick=()=>coinModal(tr.dataset.c));
  const more=document.getElementById('manmore');
  more.innerHTML=rows.length>MAN_LIMIT?`Показано ${shown.length} з ${rows.length}. <button id="manmore1">Показати ще ${Math.min(MAN_STEP,rows.length-MAN_LIMIT)}</button> <button id="manmoreall">Показати всі</button>`:(rows.length?`Показано всі ${rows.length}.`:'Під ці фільтри не підходить жодна подія.');
  const m1=document.getElementById('manmore1'); if(m1) m1.onclick=()=>{ MAN_LIMIT+=MAN_STEP; renderMan(); };
  const ma=document.getElementById('manmoreall'); if(ma) ma.onclick=()=>{ if(rows.length>20000&&!confirmMany(rows.length)) return; MAN_LIMIT=rows.length; renderMan(); };
  document.getElementById('mancopy').onclick=()=>copy([...new Set(rows.map(e=>e.coin))].join(','));
}
function confirmMany(n){ toast('Показую '+n+' рядків — це може зайняти кілька секунд'); return true; }
function manChanged(){ MAN.cur=''; MAN_LIMIT=MAN_STEP; manSave(); renderMan(); }

// панель над таблицею: набори фільтрів і активні фільтри
function manControls(){
  const names=Object.keys(MAN.pre).sort((a,b)=>a.localeCompare(b));
  if(MAN_SEL&&!MAN.pre[MAN_SEL]) MAN_SEL='';
  const sel=MAN_SEL||MAN.cur||'';
  document.getElementById('manpre').innerHTML=
    `<label>Набір</label><select id="mansel"><option value="">— без набору —</option>${names.map(n=>`<option value="${esc(n)}" ${n===sel?'selected':''}>${n===MAN.def?'★ ':''}${esc(n)}</option>`).join('')}</select>`+
    `<button id="manapply" ${sel?'':'disabled'}>Застосувати</button><button id="manstar" ${sel?'':'disabled'} title="Цей набір відкривається сам при кожному вході">${sel&&sel===MAN.def?'★ Типовий (зняти)':'☆ Зробити типовим'}</button><button id="mandel" ${sel?'':'disabled'}>Видалити</button>`+
    `<span class="mansep"></span><input id="manname" type="text" placeholder="назва набору" maxlength="40"><button id="mansave" class="on">Зберегти поточні</button>`;
  const fk=Object.keys(MAN.f);
  document.getElementById('manchips').innerHTML=(fk.length?fk.map(k=>{ const c=MAN.f[k], ty=manType(k);
      const v=ty==='list'?(c.v.length<=3?c.v.join(', '):c.v.length+' знач.'):[c.lo!=null&&c.lo!==''?'від '+(ty==='date'?c.lo:manFmt(c.lo)):'',c.hi!=null&&c.hi!==''?'до '+(ty==='date'?c.hi:manFmt(c.hi)):''].filter(Boolean).join(' ');
      return `<span class="fchip">${esc(manTitle(k))}: ${esc(v)}<button data-x="${k}" title="Прибрати фільтр">×</button></span>`; }).join('')+'<button id="manclr">Скинути всі фільтри</button>'
    :'<span class="muted">Фільтрів немає. Натисни ▾ біля назви колонки, щоб відфільтрувати або відсортувати.</span>')+
    `<span class="muted mansort">Сортування: ${esc(manTitle(MAN.s.k))} ${MAN.s.d<0?'↓':'↑'}</span>`;
  const g=id=>document.getElementById(id), cur=()=>g('mansel').value;
  g('mansel').onchange=()=>{ MAN_SEL=cur(); manControls(); };
  g('manapply').onclick=()=>{ const n=cur(), p=MAN.pre[n]; if(!p) return; MAN.f=structuredClone(p.f||{}); MAN.s=structuredClone(p.s||{k:'t',d:-1}); MAN_LIMIT=MAN_STEP; manSave(); MAN.cur=n; MAN_SEL=''; manSave(); renderMan(); toast('Набір «'+n+'» застосовано'); };
  g('manstar').onclick=()=>{ const n=cur(); if(!n) return; MAN.def=MAN.def===n?'':n; manSave(); MAN_SEL=n; manControls(); toast(MAN.def?'«'+n+'» тепер типовий':'Типовий набір знято'); };
  g('mandel').onclick=()=>{ const n=cur(); if(!n) return; delete MAN.pre[n]; if(MAN.def===n) MAN.def=''; if(MAN.cur===n) MAN.cur=''; MAN_SEL=''; manSave(); manControls(); toast('Набір «'+n+'» видалено'); };
  const save=()=>{ const n=g('manname').value.trim()||sel; if(!n){ g('manname').focus(); toast('Впиши назву набору'); return; }
    MAN.pre[n]={f:structuredClone(MAN.f),s:structuredClone(MAN.s)}; MAN.cur=n; MAN_SEL=''; manSave(); manControls(); toast('Збережено як «'+n+'»'); };
  g('mansave').onclick=save; g('manname').onkeydown=e=>{ if(e.key==='Enter') save(); };
  document.querySelectorAll('#manchips [data-x]').forEach(b=>b.onclick=()=>{ delete MAN.f[b.dataset.x]; manChanged(); });
  const clr=g('manclr'); if(clr) clr.onclick=()=>{ MAN.f={}; manChanged(); };
}

// випадне меню колонки, як фільтр в Excel
function manClose(){ const m=document.getElementById('fmenu'); if(m) m.remove(); removeEventListener('pointerdown',manOut,true); removeEventListener('keydown',manEsc,true); }
function manOut(e){ const m=document.getElementById('fmenu'); if(m&&!m.contains(e.target)&&!e.target.closest('.fbtn')) manClose(); }
function manEsc(e){ if(e.key==='Escape'){ e.stopPropagation(); manClose(); } }
function manMenu(k,anchor){
  const open=document.getElementById('fmenu'); manClose(); if(open&&open.dataset.k===k) return;
  const ty=manType(k), cur=MAN.f[k], all=manAll();
  const m=document.createElement('div'); m.id='fmenu'; m.dataset.k=k;
  const az=ty==='list'&&k!=='lev';
  let h=`<div class="ft">${esc(manTitle(k))}</div><button data-s="1">${az?'Сортувати А → Я':ty==='date'?'Спершу старі':'Сортувати за зростанням'}</button><button data-s="-1">${az?'Сортувати Я → А':ty==='date'?'Спершу нові':'Сортувати за спаданням'}</button><hr>`;
  if(ty==='list'){
    const cnt=new Map(); for(const e of all) if(manPass(e,k)){ const v=manVal(k,e); cnt.set(v,(cnt.get(v)||0)+1); }
    if(cur) cur.v.forEach(v=>{ if(!cnt.has(v)) cnt.set(v,0); });
    const vals=[...cnt.keys()].sort(k==='lev'?(a,b)=>(+a||1e9)-(+b||1e9):(a,b)=>a.localeCompare(b));
    h+=`<input type="text" class="fq" placeholder="Пошук">`+
      `<label class="fall"><input type="checkbox"> <b>(Виділити все)</b></label>`+
      `<div class="flist">${vals.map(v=>`<label data-v="${esc(v.toUpperCase())}"><input type="checkbox" value="${esc(v)}" ${!cur||cur.v.includes(v)?'checked':''}> ${esc(k==='lev'&&v!=='—'?v+'x':v)}<span class="ct">${cnt.get(v)}</span></label>`).join('')}</div>`;
  } else {
    const vs=all.filter(e=>manPass(e,k)).map(e=>ty==='date'?manDay(e.t):e[k]).filter(v=>v!=null);
    const lo=vs.length?vs.reduce((a,b)=>a<b?a:b):null, hi=vs.length?vs.reduce((a,b)=>a>b?a:b):null;
    const it=ty==='date'?'type="date"':'type="text" inputmode="decimal"';
    const val=v=>v==null?'':(ty==='date'?v:manFmt(v));
    h+=`<div class="fnum"><label>від<input ${it} class="flo" value="${val(cur&&cur.lo)}" placeholder="${val(lo)}"></label><label>до<input ${it} class="fhi" value="${val(cur&&cur.hi)}" placeholder="${val(hi)}"></label></div>`+
      `<div class="muted fhint">Зараз у списку: ${val(lo)||'—'} … ${val(hi)||'—'}. Порожнє поле = без обмеження.</div>`;
  }
  h+=`<div class="fbtns"><button class="fclr">Очистити</button><button class="fno">Скасувати</button><button class="fok on">OK</button></div>`;
  m.innerHTML=h; document.body.appendChild(m);
  const r=anchor.getBoundingClientRect(), w=m.offsetWidth;
  m.style.left=Math.max(8,Math.min(r.left-w+r.width+8,innerWidth-w-8))+'px';
  m.style.top=Math.min(r.bottom+4,Math.max(8,innerHeight-m.offsetHeight-8))+'px';
  addEventListener('pointerdown',manOut,true); addEventListener('keydown',manEsc,true);
  m.querySelectorAll('[data-s]').forEach(b=>b.onclick=()=>{ MAN.s={k,d:+b.dataset.s}; manClose(); manChanged(); });
  m.querySelector('.fno').onclick=manClose;
  m.querySelector('.fclr').onclick=()=>{ delete MAN.f[k]; manClose(); manChanged(); };
  const ok=()=>{
    if(ty==='list'){
      const q=m.querySelector('.fq').value.trim();
      const boxes=[...m.querySelectorAll('.flist label')].filter(l=>l.style.display!=='none').map(l=>l.querySelector('input'));
      const picked=boxes.filter(b=>b.checked).map(b=>b.value), total=m.querySelectorAll('.flist input').length;
      if(!picked.length){ toast('Вибери хоча б одне значення'); return; }
      if(!q&&picked.length===total&&!(cur&&cur.v.some(v=>!picked.includes(v)))) delete MAN.f[k]; else MAN.f[k]={v:picked};
    } else {
      const rd=c=>{ const s=m.querySelector(c).value.trim(); return s===''?null:(ty==='date'?s:manNum(s)); };
      const lo=rd('.flo'), hi=rd('.fhi');
      if(lo==null&&hi==null) delete MAN.f[k]; else MAN.f[k]={lo,hi};
    }
    manClose(); manChanged();
  };
  m.querySelector('.fok').onclick=ok;
  m.querySelectorAll('input[type=text],input[type=date]').forEach(i=>i.addEventListener('keydown',e=>{ if(e.key==='Enter'&&!i.classList.contains('fq')) ok(); }));
  if(ty==='list'){
    const q=m.querySelector('.fq'), allB=m.querySelector('.fall input'), labels=[...m.querySelectorAll('.flist label')];
    const vis=()=>labels.filter(l=>l.style.display!=='none');
    const sync=()=>{ const v=vis(), c=v.filter(l=>l.querySelector('input').checked).length; allB.checked=v.length>0&&c===v.length; allB.indeterminate=c>0&&c<v.length; };
    q.oninput=()=>{ const s=q.value.trim().toUpperCase(); labels.forEach(l=>l.style.display=!s||l.dataset.v.includes(s)?'':'none');
      if(s) vis().forEach(l=>l.querySelector('input').checked=true); sync(); };
    q.onkeydown=e=>{ if(e.key==='Enter') ok(); };
    allB.onchange=()=>{ vis().forEach(l=>l.querySelector('input').checked=allB.checked); sync(); };
    labels.forEach(l=>l.querySelector('input').onchange=sync); sync(); q.focus();
  } else { const f=m.querySelector('.flo'); if(f) f.focus(); }
}
