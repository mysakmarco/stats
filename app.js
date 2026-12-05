"use strict";
// ================= ZIP + XLSX (без бібліотек) =================
async function inflateRaw(u8){
  const ds=new DecompressionStream('deflate-raw');
  const stream=new Blob([u8]).stream().pipeThrough(ds);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}
function readZip(buf){
  const d=new DataView(buf), u8=new Uint8Array(buf);
  let e=-1;
  for(let i=buf.byteLength-22;i>=Math.max(0,buf.byteLength-22-65535);i--){ if(d.getUint32(i,true)===0x06054b50){e=i;break;} }
  if(e<0) throw new Error('Це не схоже на .xlsx (не знайдено zip-структуру)');
  const cnt=d.getUint16(e+10,true); let p=d.getUint32(e+16,true);
  const map=new Map(), dec=new TextDecoder();
  for(let k=0;k<cnt;k++){
    if(d.getUint32(p,true)!==0x02014b50) throw new Error('Пошкоджений zip');
    const method=d.getUint16(p+10,true), csize=d.getUint32(p+20,true);
    const nl=d.getUint16(p+28,true), xl=d.getUint16(p+30,true), cl=d.getUint16(p+32,true), off=d.getUint32(p+42,true);
    const name=dec.decode(u8.subarray(p+46,p+46+nl));
    map.set(name.toLowerCase(),{method,csize,off});
    p+=46+nl+xl+cl;
  }
  return {
    has:n=>map.has(n.toLowerCase()),
    async text(n){
      const en=map.get(n.toLowerCase()); if(!en) return null;
      const st=en.off+30+d.getUint16(en.off+26,true)+d.getUint16(en.off+28,true);
      const raw=u8.subarray(st,st+en.csize);
      const out=en.method===0?raw:await inflateRaw(raw);
      return new TextDecoder('utf-8').decode(out);
    }
  };
}
const ENT={amp:'&',lt:'<',gt:'>',quot:'"',apos:"'"};
function unesc(s){
  if(s.indexOf('&')<0) return s;
  return s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi,(m,e)=>{
    if(e[0]==='#') return String.fromCodePoint(e[1]==='x'||e[1]==='X'?parseInt(e.slice(2),16):parseInt(e.slice(1),10));
    return ENT[e]??m;
  });
}
function attr(s,k){ const m=new RegExp('(?:^|\\s)(?:\\w+:)?'+k+'\\s*=\\s*"([^"]*)"').exec(s)||new RegExp('(?:^|\\s)(?:\\w+:)?'+k+"\\s*=\\s*'([^']*)'").exec(s); return m?unesc(m[1]):null; }
async function openBook(buf){
  const z=readZip(buf);
  const wb=await z.text('xl/workbook.xml'); if(!wb) throw new Error('У файлі немає xl/workbook.xml');
  const rels=await z.text('xl/_rels/workbook.xml.rels')||'';
  const relMap={}; for(const m of rels.matchAll(/<(?:\w+:)?Relationship\b([^>]*)>/g)){ relMap[attr(m[1],'Id')]=attr(m[1],'Target'); }
  const sheets=[]; for(const m of wb.matchAll(/<(?:\w+:)?sheet\b([^>]*)>/g)){
    const a=m[1], name=attr(a,'name'), rid=attr(a,'id');
    let t=relMap[rid]||''; t=t.startsWith('/')?t.slice(1):'xl/'+t.replace(/^\.\//,'');
    sheets.push({name,path:t});
  }
  let shared=null;
  async function getShared(){
    if(shared) return shared; shared=[];
    const ss=await z.text('xl/sharedStrings.xml'); if(!ss) return shared;
    for(const m of ss.matchAll(/<(?:\w+:)?si>([\s\S]*?)<\/(?:\w+:)?si>|<(?:\w+:)?si\/>/g)){
      if(m[1]===undefined){shared.push('');continue;}
      const inner=m[1].replace(/<(?:\w+:)?rPh\b[\s\S]*?<\/(?:\w+:)?rPh>/g,'');
      let s=''; for(const t of inner.matchAll(/<(?:\w+:)?t(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?t>/g)) s+=t[1];
      shared.push(unesc(s));
    }
    return shared;
  }
  async function readSheet(name, wantRows){
    const sh=sheets.find(s=>s.name.trim().toLowerCase()===name.trim().toLowerCase()); if(!sh) throw new Error('Аркуш '+name+' не знайдено');
    const xml=await z.text(sh.path); if(xml==null) throw new Error('Не вдалося прочитати '+sh.path);
    const sst=await getShared();
    const rows=[]; let autoRow=0;
    const re=/<(?:\w+:)?c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?c>)/g;
    let m;
    while((m=re.exec(xml))){
      const a=m[1], inner=m[2]||'';
      const r=attr(a,'r'); let row, col;
      if(r){ const mm=/^([A-Z]+)(\d+)$/i.exec(r); col=0; for(const ch of mm[1].toUpperCase()) col=col*26+(ch.charCodeAt(0)-64); col--; row=+mm[2]-1; }
      else { row=autoRow; col=(rows[row]||[]).length; }
      autoRow=row;
      if(wantRows && row>=wantRows) break;
      const t=attr(a,'t')||'n';
      let v=null;
      const vm=/<(?:\w+:)?v>([\s\S]*?)<\/(?:\w+:)?v>/.exec(inner);
      if(t==='s'){ v=vm?(sst[+vm[1]]??''):''; }
      else if(t==='inlineStr'){ let s=''; for(const tt of inner.matchAll(/<(?:\w+:)?t(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?t>/g)) s+=tt[1]; v=unesc(s); }
      else if(t==='str'||t==='e'||t==='d'){ v=vm?unesc(vm[1]):''; }
      else if(t==='b'){ v=vm?(+vm[1]):null; }
      else { if(vm){ const f=parseFloat(vm[1]); v=Number.isFinite(f)?f:unesc(vm[1]); } }
      (rows[row]||(rows[row]=[]))[col]=v;
    }
    return rows;
  }
  return {sheets, readSheet};
}

// ================= Розбір значень =================
const DAY=86400000;
function parseDt(v){
  if(v==null||v==='') return null;
  if(typeof v==='number'){ if(v>20000&&v<100000) return Math.round((v-25569)*DAY/1000)*1000; return null; }
  const s=String(v).trim(); if(!s) return null;
  const n=s.match(/\d+/g); if(!n||n.length<3) return null;
  const N=n.map(Number); let y,mo,d,r;
  if(s.includes('-')&&N[0]>1900){[y,mo,d]=N;r=N.slice(3);}
  else if(s.includes('/')){mo=N[0];d=N[1];y=N[2];r=N.slice(3);}   // американський формат
  else if(s.includes('.')&&N[2]>1900){d=N[0];mo=N[1];y=N[2];r=N.slice(3);}
  else return null;
  let h=r[0]||0; const mi=r[1]||0, se=r[2]||0, up=s.toUpperCase();
  if(up.includes('PM')&&h<12) h+=12; if(up.includes('AM')&&h===12) h=0;
  if(mo<1||mo>12||d<1||d>31||h>23||mi>59) return null;
  return Date.UTC(y,mo-1,d,h,mi,se);
}
function parsePct(v){
  if(v==null||v==='') return null;
  if(typeof v==='number') return v*100;
  const t=String(v).replace(/%/g,'').replace(/,/g,'.').replace(/\s+/g,'').replace(/−/g,'-');
  if(t==='') return null; const f=Number(t); return Number.isFinite(f)?f:null;
}
const pad=x=>String(x).padStart(2,'0');
const fDT=t=>{const d=new Date(t);return `${pad(d.getUTCDate())}.${pad(d.getUTCMonth()+1)}.${d.getUTCFullYear()} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`};
const fD=t=>{const d=new Date(t);return `${pad(d.getUTCDate())}.${pad(d.getUTCMonth()+1)}.${d.getUTCFullYear()}`};
const fHM=t=>{const d=new Date(t);return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`};

// ================= Налаштування =================
const DEF={
  dateFrom:'2026-06-01', cutFrom:'2026-08-22 08:07:00', cutTo:'2026-08-22 08:43:59',
  exclude:'Test_Program,MITOUSDT,PTBUSDT,SGCUSDT',
  negT:0, g0T:0, good:21, g35T:35, g50T:50, k:3, m:0.5,
  minN:5, top:20, days:10, side:'all',
  spike:{Events:4,_other:0.5}
};
const SET_FIELDS=[
  ['dateFrom','Дані з дати','text'],['cutFrom','Вирізати шматок: від','text'],['cutTo','Вирізати шматок: до','text'],
  ['exclude','Виключені монети (через кому)','text'],
  ['negT','Колонка «мінус»: відкат менше, %','number'],
  ['g0T','Колонка «≥»: відкат від, %','number'],
  ['good','Колонка «добрі»: відкат від, % (також для E і Long/Short %)','number'],
  ['g35T','Колонка «≥»: відкат від, % (друга)','number'],
  ['g50T','Колонка «≥»: відкат від, % (третя)','number'],
  ['k','k (стоп / тейк)','number'],['m','m (збиток на недовідкаті)','number'],
];
// підписи колонок з порогів
const nf=x=>String(+x||0).replace('.',',');
const lNeg=()=>'<'+nf(S.negT)+'%', lG0=()=>'≥'+nf(S.g0T)+'%', lGood=()=>'≥'+nf(S.good)+'%', lG35=()=>'≥'+nf(S.g35T)+'%', lG50=()=>'≥'+nf(S.g50T)+'%';
let S=structuredClone(DEF);
function loadSettings(){ try{ const s=VAULT.settings||null; if(s) return Object.assign(structuredClone(DEF),s,{spike:Object.assign({},DEF.spike,s.spike||{})}); }catch(e){} return structuredClone(DEF); }
function saveSettings(){ VAULT.settings=S; persist(); }

// ================= Стан =================
let BOOK=null, FILE='', TAB=null, TABS=[], CACHE={}, sortKey='n', sortDir=-1;
const PERIODS=[[1,'1д'],[3,'3д'],[7,'7д'],[10,'10д'],[14,'14д'],[30,'30д'],[0,'Все']];
const TOPS=[[0,'Всі'],[10,'10'],[20,'20'],[30,'30'],[50,'50']];
const SIDES=[['all','Всі'],['Long','Long'],['Short','Short']];
const sideTag=s=>s==='Long'?'<span class="sd L">Long</span>':s==='Short'?'<span class="sd S">Short</span>':esc(s??'');
const spikeDef=t=>S.spike[t]??(/^events$/i.test(t)?DEF.spike.Events:DEF.spike._other);
const isMain=t=>/^events$/i.test(t);
function bucketEdges(tab,min,max){
  let e=isMain(tab)?[4,5,6,8,10,12,15]:[1,1.5,2,3,4,5,8];
  e=e.filter(x=>x>min); e.unshift(min); if(max>0) e=e.filter(x=>x<max);
  return e;
}

// ================= Завантаження вкладки =================
function parseX(v,pct){
  if(v==null||v==='') return null;
  if(typeof v==='number') return pct?v*100:v;
  const s=String(v).trim(); if(!s) return null;
  const t=s.replace(/%/g,'').replace(/,/g,'.').replace(/\s+/g,'').replace(/−/g,'-');
  const f=Number(t); return Number.isFinite(f)?f:null;
}
function medianOf(a){ const v=a.filter(x=>x!=null&&Number.isFinite(x)).sort((x,y)=>x-y); const n=v.length; if(!n) return null; return n%2?v[(n-1)/2]:(v[n/2-1]+v[n/2])/2; }
function fx(v,pct){ if(v==null) return '—'; const a=Math.abs(v); const d=pct?2:(a>=100?0:a>=10?1:2); return (v<0?'−':'')+a.toFixed(d).replace('.',',')+(pct?'%':''); }
function xSel(){ const all=(CACHE[TAB]&&CACHE[TAB].xcols)||[]; const saved=(S.xcols||{})[TAB]; return saved?all.filter(c=>saved.includes(c.label)):all; }
async function loadTab(name){
  if(CACHE[name]) return CACHE[name];
  if(BOOK&&BOOK.server) return CACHE[name]=await BOOK.loadTab(name);
  const rows=await BOOK.readSheet(name);
  let hi=-1; for(let i=0;i<Math.min(rows.length,20);i++){ if((rows[i]||[]).some(c=>String(c??'').trim().toLowerCase()==='coin')){hi=i;break;} }
  if(hi<0) throw new Error(`На аркуші ${name} немає рядка заголовків (Date, Coin, ...)`);
  const h=rows[hi].map(c=>String(c??'').trim().toLowerCase());
  const f=p=>h.findIndex(x=>x&&x.startsWith(p));
  const ci={d:f('date'),c:f('coin'),l:f('leverage'),s:f('side'),sp:f('spike'),rb:f('rollback')};
  for(const [k,n] of [['d','Date'],['c','Coin'],['s','Side'],['sp','SpikePercent'],['rb','RollbackPercent']]) if(ci[k]<0) throw new Error(`На аркуші ${name} немає колонки ${n}`);
  // додаткові метрики: усі інші колонки, крім Notes
  const core=new Set(Object.values(ci).filter(x=>x>=0));
  const xcols=[]; rows[hi].forEach((c,idx)=>{ const lab=String(c??'').trim(); if(!lab||core.has(idx)||/^notes?$/i.test(lab)) return; xcols.push({label:lab,idx,pct:/\(%\)\s*$/.test(lab)}); });
  const ev=[]; let bad=0;
  for(let i=hi+1;i<rows.length;i++){
    const r=rows[i]; if(!r) continue;
    const coin=String(r[ci.c]??'').trim(); if(!coin) continue;
    const t=parseDt(r[ci.d]), sp=parsePct(r[ci.sp]), rb=parsePct(r[ci.rb]);
    if(t==null||sp==null||rb==null){bad++;continue;}
    let side=String(r[ci.s]??'').replace(/\s+/g,''); const sl=side.toLowerCase(); if(sl==='long') side='Long'; else if(sl==='short') side='Short';
    let lev=ci.l>=0?String(r[ci.l]??'').trim().replace(/x$/i,''):''; if(!(parseFloat(lev.replace(',','.'))>0)) lev='';
    ev.push({t,coin,cu:coin.toUpperCase(),side,lev,sp,rb,x:xcols.map(c=>parseX(r[c.idx],c.pct))});
  }
  // прибрати колонки без жодного числа (порожні/службові)
  const keep=xcols.map((c,j)=>!/^unnamed/i.test(c.label)&&ev.some(e=>e.x[j]!=null));
  if(keep.some(k=>!k)){ for(const e of ev) e.x=e.x.filter((_,j)=>keep[j]); }
  return CACHE[name]={ev,bad,xcols:xcols.filter((_,j)=>keep[j])};
}
function cleaned(name){
  const raw=CACHE[name]; const ex=S.exclude.split(',').map(x=>x.trim().toUpperCase()).filter(Boolean);
  const from=parseDt(S.dateFrom), cf=parseDt(S.cutFrom), ct=parseDt(S.cutTo);
  let rmEx=0,rmOld=0,rmCut=0; const out=[];
  for(const e of raw.ev){
    if(ex.some(x=>x===e.cu||x+'USDT'===e.cu)){rmEx++;continue;}
    if(from!=null&&e.t<from){rmOld++;continue;}
    if(cf!=null&&ct!=null&&e.t>=cf&&e.t<=ct){rmCut++;continue;}
    out.push(e);
  }
  return {ev:out,rmEx,rmOld,rmCut,bad:raw.bad};
}

// ================= Метрики =================
function metrics(a){
  const n=a.length; const v=a.slice().sort((x,y)=>x-y);
  const mean=v.reduce((s,x)=>s+x,0)/n;
  const med=n%2?v[(n-1)/2]:(v[n/2-1]+v[n/2])/2;
  const sd=n>1?Math.sqrt(v.reduce((s,x)=>s+(x-mean)**2,0)/(n-1)):0;
  const cv=n>1&&mean>0?sd/mean:null;
  const G=+S.good||0, NT=+S.negT||0, T0=+S.g0T||0, T35=+S.g35T||0, T50=+S.g50T||0;
  let g0=0,g19=0,g35=0,g50=0,neg=0,gm=0; for(const x of v){ if(x>=T0)g0++; if(x>=G)g19++; if(x>=T35)g35++; if(x>=T50)g50++; if(x<NT)neg++; else if(x<G)gm++; }
  const mid=gm;
  const e=(g19-S.m*mid-S.k*neg)/n;
  return {n,mean,med,cv,g0,g19,g35,g50,neg,mid,min:v[0],e};
}
const P=(k,n)=>`${Math.round(100*k/n)}% (${k})`;
const p1=x=>x.toFixed(1).replace('.',',')+'%';
const sg=x=>(x<0?'−':'+')+Math.abs(x).toFixed(1).replace('.',',')+'%';
const sg2=x=>(x<-1e-9?'−':'+')+Math.abs(x).toFixed(2).replace('.',',');
const cvs=c=>c==null?'—':c.toFixed(2).replace('.',',');
const short=c=>c.replace(/USDT$/i,'');
const esc=s=>String(s).replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));

// ================= Розрахунок =================
let LAST=null;
function compute(){
  const c=cleaned(TAB); const all=c.ev;
  if(!all.length) return {err:'Після очистки немає подій'};
  const last=all.reduce((m,e)=>e.t>m?e.t:m,-Infinity);
  const days=+S.days||0, from=days>0?last-days*DAY:-Infinity;
  const smin=+(S.spike[TAB]??spikeDef(TAB)), smax=+(S['smax_'+TAB]||0);
  const q=(document.getElementById('coinq').value||'').trim().toUpperCase();
  const levSel=((S.lev||{})[TAB]||[]).map(String); const levSet=new Set(levSel);
  const ev=all.filter(e=>e.t>=from && e.sp>=smin && (!(smax>0)||e.sp<smax) && (S.side==='all'||e.side===S.side) && (!levSet.size||levSet.has(String(e.lev))));
  return {c,last,from,days,smin,smax,ev,q};
}

function render(){
  if(!BOOK||!TAB||!CACHE[TAB]) return;
  const R=compute(); if(R.err){ document.getElementById('sum').textContent=R.err; return; }
  LAST=R;
  const {ev,last,from,days,smin,smax,c}=R; const n=ev.length;
  const first=ev.length?ev.reduce((m,e)=>e.t<m?e.t:m,Infinity):last;
  const coinsAll=new Map(); for(const e of ev){ (coinsAll.get(e.coin)||coinsAll.set(e.coin,[]).get(e.coin)).push(e); }
  const minN=Math.max(1,+S.minN||1);
  let rows=[]; let skC=0,skE=0;
  for(const [coin,es] of coinsAll){
    if(es.length<minN){skC++;skE+=es.length;continue;}
    const m=metrics(es.map(e=>e.rb));
    const sd=s=>{const x=es.filter(e=>e.side===s); return x.length?{k:x.filter(e=>e.rb>=S.good).length,n:x.length}:null;};
    const levs=[...new Set(es.map(e=>e.lev).filter(Boolean))].sort((a,b)=>(+a||1e9)-(+b||1e9));
    const xs=(CACHE[TAB].xcols||[]).map((c,j)=>medianOf(es.map(e=>e.x?e.x[j]:null)));
    const pn=es.map(netPct), pnl=pn.reduce((a,b)=>a+b,0);
    rows.push({coin,pnl,pnla:pnl/es.length,liq:pn.filter((v,i)=>v<0&&es[i].sp*es[i].rb/100<v-1e-9).length,m,L:sd('Long'),S:sd('Short'),lev:levs.join(', '),xs});
  }

  buildLevButtons(c.ev);
  if(document.activeElement!==document.getElementById('dslider')) syncSlider();
  // підсумок
  const spikeTxt=(smax>0?`${smin}–${smax}%`:`від ${smin}%`).replace(/\./g,',');
  document.getElementById('sum').innerHTML=
    `<b>${esc(TAB)}</b> · спайки <b>${spikeTxt}</b> · ${days>0?`<b>${days} дн.</b>: ${fDT(from)} — ${fDT(last)}`:`<b>весь період</b>: ${n?fDT(first):'—'} — ${fDT(last)}`}`+
    ` · відлік від останньої події у файлі${S.side!=='all'?` · сторона <b>${S.side}</b>`:''}${((S.lev||{})[TAB]||[]).length?` · плече <b>${(S.lev[TAB]).map(x=>x+'x').join(', ')}</b>`:''}<br>`+
    `<span class="note">Очистка: дані з ${esc(S.dateFrom)}; вирізано ${c.rmCut} подій (${esc(S.cutFrom)} — ${esc(S.cutTo)}); виключено ${c.rmEx} рядків монет (${esc(S.exclude)}); старіших за дату — ${c.rmOld}; нерозпізнаних — ${c.bad}.</span>`;
  // таблиця монет
  const q=R.q; let view=rows.filter(r=>!q||r.coin.toUpperCase().includes(q));
  const keyf={coin:r=>r.coin,n:r=>r.m.n,med:r=>r.m.med,cv:r=>r.m.cv??99,g0:r=>r.m.g0/r.m.n,g19:r=>r.m.g19/r.m.n,g35:r=>r.m.g35/r.m.n,g50:r=>r.m.g50/r.m.n,neg:r=>r.m.neg/r.m.n,min:r=>r.m.min,e:r=>r.m.e,pnl:r=>r.pnl,pnla:r=>r.pnla,L:r=>(r.L?r.L.n:0)/r.m.n,S:r=>(r.S?r.S.n:0)/r.m.n};
  const XS=xSel(), XALL=(CACHE[TAB].xcols||[]);
  XS.forEach(c=>{ const j=XALL.indexOf(c); keyf['x'+j]=r=>r.xs&&r.xs[j]!=null?r.xs[j]:(sortDir<0?-Infinity:Infinity); });
  if(!keyf[sortKey]){sortKey='n';sortDir=-1;} const kf=keyf[sortKey];
  view.sort((a,b)=>{const x=kf(a),y=kf(b); return (x<y?-1:x>y?1:0)*sortDir || (a.coin<b.coin?-1:1);});
  view.forEach((r,i)=>r.rank=i+1);
  // кнопки «Топ N» лише ті, що менші за кількість монет у періоді; інакше — «Всі»
  const nAll=rows.length;
  const topN=(+S.top>0&&+S.top<nAll)?+S.top:0;
  buttons('tops',TOPS.filter(([v])=>v===0||v<nAll),topN,v=>{S.top=v;saveSettings();render();});
  const shown=topN>0?view.slice(0,topN):view;
  document.getElementById('toptitle').textContent=`Топ-лист${topN?' — топ '+topN:''} (${shown.length} з ${rows.length} монет)`;
  // підсумок і списки рахуються по монетах, показаних у топ-листі
  const selEv=shown.flatMap(r=>coinsAll.get(r.coin)||[]);
  const nSel=selEv.length, mSel=nSel?metrics(selEv.map(e=>e.rb)):null;
  const selLbl=nSel<n?' (у вибірці)':'';
  document.getElementById('cards').innerHTML=!nSel?'<div class="card"><div class="v">0</div><div class="l">подій за цими умовами</div></div>':[
    [nSel,'подій'+selLbl],[shown.length,'монет'+selLbl],[p1(mSel.med),'медіана відкату'],[P(mSel.neg,nSel),lNeg()],[P(mSel.g19,nSel),lGood()],[sg2(mSel.e),'E (умовне)'],[(()=>{const t=selEv.reduce((a,e)=>a+netPct(e),0);return `<span class="${t<0?'neg':'pos'}">${sg2(t)}%</span>`;})(),'профіт Σ (по $100: $)']
  ].map(([v,l])=>`<div class="card"><div class="v">${v}</div><div class="l">${l}</div></div>`).join('')+
  (nSel<n?`<div class="card" style="opacity:.75"><div class="v">${n} / ${coinsAll.size}</div><div class="l">усього подій / монет за період</div></div>`:'');
  const sd=(x)=>x?`${Math.round(100*x.k/x.n)}% (${x.n})`:'—';
  const ls=(x,n)=>{ const k=x?x.n:0; return `${Math.round(100*k/n)}% (${k})`; };
  const MAIN=mainCols();
  const hid=new Set(S.hideCols||[]);
  const cell={
    rank:r=>`<td>${r.rank}</td>`, coin:r=>`<td class="l"><b>${esc(short(r.coin))}</b></td>`, n:r=>`<td>${r.m.n}</td>`,
    med:r=>`<td>${p1(r.m.med)}</td>`, cv:r=>`<td>${cvs(r.m.cv)}</td>`, neg:r=>`<td class="${r.m.neg?'neg':''}">${P(r.m.neg,r.m.n)}</td>`,
    g0:r=>`<td>${P(r.m.g0,r.m.n)}</td>`, g19:r=>`<td>${P(r.m.g19,r.m.n)}</td>`, g35:r=>`<td>${P(r.m.g35,r.m.n)}</td>`, g50:r=>`<td>${P(r.m.g50,r.m.n)}</td>`,
    min:r=>`<td class="${r.m.min<0?'neg':'pos'}">${sg(r.m.min)}</td>`, e:r=>`<td class="${r.m.e<0?'neg':''}">${sg2(r.m.e)}</td>`,
    pnl:r=>`<td class="${r.pnl<0?'neg':'pos'}" title="сума чистих % по ${r.m.n} позиціях = $ при позиціях по $100${r.liq?'; ліквідацій: '+r.liq:''}">${sg2(r.pnl)}%</td>`,
    pnla:r=>`<td class="${r.pnla<0?'neg':'pos'}" title="середній чистий % на позицію">${sg2(r.pnla)}%</td>`,
    L:r=>`<td title="${r.L?'≥'+S.good+'% на Long: '+sd(r.L):''}">${ls(r.L,r.m.n)}</td>`, S:r=>`<td title="${r.S?'≥'+S.good+'% на Short: '+sd(r.S):''}">${ls(r.S,r.m.n)}</td>`, lev:r=>`<td>${esc(r.lev)}</td>`
  };
  XS.forEach(c=>{ const j=XALL.indexOf(c); cell['x'+j]=r=>{ const v=r.xs?r.xs[j]:null; return `<td class="${c.pct&&v<0?'neg':''}">${fx(v,c.pct)}</td>`; }; });
  const cols=MAIN.filter(([k,,,fixed])=>fixed||!hid.has(k)).concat(XS.map(c=>['x'+XALL.indexOf(c),c.label,'xm']));
  document.getElementById('coins').innerHTML=
    `<thead><tr>${cols.map(([k,t,cl])=>`<th class="${cl||''} ${sortKey===k?'sorted':''}" data-k="${k}"${cl==='xm'?' title="медіана по подіях монети"':''}>${t}${sortKey===k?(sortDir<0?' ↓':' ↑'):''}</th>`).join('')}</tr></thead><tbody>`+
    shown.map(r=>`<tr class="click" data-c="${esc(r.coin)}">${cols.map(([k])=>cell[k](r)).join('')}</tr>`).join('')+'</tbody>';
  buildColPanel(); applyColW();
  document.querySelectorAll('#coins th').forEach(th=>th.onclick=()=>{if(Date.now()-COLDRAG<400)return; const k=th.dataset.k; if(k==='lev')return; if(k==='rank')return; if(sortKey===k) sortDir=-sortDir; else {sortKey=k; sortDir=(k==='coin'||k==='cv'||k==='neg')?1:-1;} render();});
  document.querySelectorAll('#coins tr.click').forEach(tr=>tr.onclick=()=>{ if(Date.now()-COLDRAG<400) return; coinModal(tr.dataset.c); });
  document.getElementById('coinnote').innerHTML=`Монети з N &lt; ${minN} не показані: ${skC} монет, ${skE} подій. Клік по монеті — детальна статистика. Клік по заголовку — сортування, # — номер рядка в поточному сортуванні.`;
  const tot=rows.reduce((s,r)=>s+r.m.n,0)+skE;

  // списки
  const L=(arr,us)=>arr.length?arr.map(r=>us?r.coin:short(r.coin)).join(','):'—';
  document.getElementById('lists').innerHTML=`<div class="list"><div class="head"><span>Монети в таблиці — ${shown.length}</span><span><button data-u="1">Копіювати з USDT</button> <button data-u="0">без USDT</button></span></div><pre>${esc(L(shown,true))}</pre></div>`+
    `<div class="note" style="grid-column:1/-1">Список у тому ж порядку, що й таблиця (з урахуванням сортування, «Топ» і пошуку).</div>`;
  document.querySelectorAll('#lists button').forEach(b=>b.onclick=()=>copy(L(shown,b.dataset.u==='1')));

  // ринок
  const mk=[]; let checks=[];
  if(n){
    const g=[['Усі',ev]]; const sides={}; for(const e of ev)(sides[e.side]||(sides[e.side]=[])).push(e);
    for(const k of Object.keys(sides).sort()) g.push([k,sides[k]]);
    mk.push(tbl('Загалом і по сторонах','Зріз',g)); checks.push(['сторони',Object.values(sides).reduce((s,a)=>s+a.length,0)]);
    const edges=bucketEdges(TAB,smin,smax); const bg=[];
    for(let i=0;i<edges.length;i++){ const a=edges[i], b=i+1<edges.length?edges[i+1]:(smax>0?smax:Infinity);
      bg.push([(b===Infinity?`${a}%+`:`${a}–${b}%`).replace(/\./g,','),ev.filter(e=>e.sp>=a&&e.sp<b)]); }
    mk.push(tbl('За розміром спайку','Спайк',bg)); checks.push(['розмір спайку',bg.reduce((s,x)=>s+x[1].length,0)]);
    const lv={}; for(const e of ev)(lv[e.lev]||(lv[e.lev]=[])).push(e);
    const lg=[]; const sm=[],smn=[];
    for(const k of Object.keys(lv).sort((a,b)=>(+a||1e9)-(+b||1e9))){ if(lv[k].length<20){smn.push((k||'?')+'x');sm.push(...lv[k]);} else lg.push([(k||'?')+'x',lv[k]]); }
    if(sm.length) lg.push([smn.join(', ')+' (мало даних)',sm]);
    mk.push(tbl('За плечем (групи <20 подій об\'єднані)','Плече',lg)); checks.push(['плече',lg.reduce((s,x)=>s+x[1].length,0)]);
    const monthly=(last-first)/DAY>31; const by=new Map();
    for(const e of ev){ const d=new Date(e.t); const k=monthly?d.getUTCFullYear()*100+d.getUTCMonth()+1:Math.floor(e.t/DAY); (by.get(k)||by.set(k,[]).get(k)).push(e); }
    const keys=[...by.keys()].sort((a,b)=>a-b);
    const dg=keys.map((k,i)=>{ let nm;
      if(monthly) nm=`${pad(k%100)}.${Math.floor(k/100)}`;
      else { nm=fD(k*DAY); if(i===0&&days>0&&k===Math.floor(from/DAY)) nm+=` (з ${fHM(from)})`; if(i===keys.length-1) nm+=` (до ${fHM(last)})`; }
      return [nm,by.get(k)]; });
    mk.push(tbl(monthly?'По місяцях':'По днях',monthly?'Місяць':'День',dg)); checks.push([monthly?'місяці':'дні',dg.reduce((s,x)=>s+x[1].length,0)]);
  }
  checks.push(['монети + відкинуті',tot]);
  const ok=checks.every(x=>x[1]===n);
  mk.push(`<div><h2>Перевірка сум (має бути ${n})</h2>${checks.map(([k,v])=>`<div class="${v===n?'':'neg'}">${k}: ${v} — ${v===n?'зійшлося':'НЕ ЗІЙШЛОСЯ'}</div>`).join('')}</div>`);
  document.getElementById('market').innerHTML=mk.join('');
  renderTL(c.ev,last);
  if(!ok) toast('Суми не зійшлися — перевір файл');
}

// ================= TopList (profit / hypLoss) =================
// Окремі параметри (S.tl), не залежать від фільтрів сторінки. Діє лише очистка (виключені монети, дата «з», вирізаний шматок).
const TLDEF={smin:4,smax:0,days:14,side:'all',lev:{},minN:1,top:0,q:'',bigSpike:6,dedupMin:15,win:30,minCount:3,orSpike:6,minRatio:1.2,lossFloor:2};
let TLC=TLDEF;
function tlS(){ if(!S.tl||typeof S.tl!=='object') S.tl={}; for(const k in TLDEF) if(!(k in S.tl)) S.tl[k]=structuredClone(TLDEF[k]); TLC=S.tl; return TLC; }
let TLARGS=null;
function tlSave(){ saveSettings(); if(TLARGS) renderTL(...TLARGS); }
let tlDeb; function tlLater(){ clearTimeout(tlDeb); tlDeb=setTimeout(()=>{ saveSettings(); if(TLARGS) renderTL(...TLARGS,true); },250); }
function tlControls(all){
  const T=tlS(), box=document.getElementById('tlctl'); if(!box) return;
  const cnt=new Map(); for(const e of all){ if(!e.lev) continue; const k=String(e.lev); cnt.set(k,(cnt.get(k)||0)+1); }
  const levs=[...cnt.keys()].sort((a,b)=>(+a||1e9)-(+b||1e9));
  const sel=new Set(((T.lev||{})[TAB]||[]).map(String).filter(x=>cnt.has(x)));
  const btn=(on,txt,act,title)=>`<button class="${on?'on':''}" data-a="${act}"${title?` title="${title}"`:''}>${txt}</button>`;
  const num=(k,w,step)=>`<input type="number" data-n="${k}" value="${(k==='smax'||k==='orSpike')?(+T[k]>0?T[k]:''):T[k]}" step="${step||'any'}" min="0" style="width:${w||64}px"${k==='smax'?' placeholder="∞"':k==='orSpike'?' placeholder="вимк."':''}>`;
  // повзунок періоду (як угорі сторінки): 1…N днів, крайнє праве = «Все»
  let mn=Infinity,mx=-Infinity; for(const e of all){ if(e.t<mn) mn=e.t; if(e.t>mx) mx=e.t; }
  const span=all.length?Math.max(1,Math.ceil((mx-mn)/DAY)):60, tlDays=+T.days||0, tlTicks=dTicks(span);
  box.innerHTML=
   `<div class="ctl-row"><div class="ctl-sec">Дані</div>`+
    `<div class="grp"><label>Спайк</label><span class="muted">від</span>${num('smin',64,0.5)}<span class="muted">до</span>${num('smax',64,0.5)}<span class="muted">%</span></div>`+
    `<div class="grp"><label>Період</label><span class="dsl-wrap"><input class="tl-dsl" type="range" min="1" max="${span+1}" step="1" value="${tlDays>0&&tlDays<=span?tlDays:span+1}"><span class="dmarks tl-marks">${tlTicks.map(v=>`<span data-v="${v}" class="${(tlDays>0&&tlDays<=span?tlDays:span+1)===v?'on':''}" style="left:${((v-1)/span)*100}%">${v>span?'Все':v}</span>`).join('')}</span></span><b class="tl-dlabel" style="min-width:60px;font-weight:600">${tlDays>0&&tlDays<=span?tlDays+' дн.':'Все'}</b></div></div>`+
   `<div class="ctl-row"><div class="ctl-sec">Фільтри</div>`+
    `<div class="grp"><label>Сторона</label>${SIDES.map(([v,t])=>btn(T.side===v,t,'s:'+v)).join('')}</div>`+
    `<div class="grp"><label>Плече</label>${btn(!sel.size,'Всі','l:')}${levs.map(k=>btn(sel.has(k),k+'x','l:'+k,'подій за весь файл: '+cnt.get(k)+' · можна вибрати кілька')).join('')}</div></div>`+
   `<div class="ctl-row"><div class="ctl-sec">Показ</div>`+
    `<div class="grp"><label>Топ</label>${TOPS.map(([v,t])=>btn(+T.top===v,t,'t:'+v)).join('')}</div>`+
    `<div class="grp"><label>Мін. подій</label>${num('minN',64,1)}</div>`+
    `<div class="grp"><label>Монета</label><input type="text" data-n="q" value="${esc(T.q||'')}" placeholder="пошук" style="width:130px"></div></div>`+
   `<div class="ctl-row"><div class="ctl-sec">Правила</div>`+
    `<div class="grp"><label>Win: відкат ≥</label>${num('win',56)}<span class="muted">%</span></div>`+
    `<div class="grp"><label>Угод ≥</label>${num('minCount',50,1)}<span class="muted">або спайк &gt;</span>${num('orSpike',56)}<span class="muted">%</span></div>`+
    `<div class="grp"><label>Ratio ≥</label>${num('minRatio',56)}</div>`+
    `<div class="grp"><label>Дублі ближче</label>${num('dedupMin',50,1)}<span class="muted">хв</span></div>`+
    `<div class="grp"><button data-a="reset">Стандартні</button></div></div>`+
   `<div class="ctl-row"><div class="ctl-sec">Мої</div><div class="grp" style="flex-wrap:wrap">`+
    (S.tlPresets||[]).map((p,i)=>`<span class="tlp"><button data-a="p:${i}" title="застосувати">${esc(p.name)}</button><button data-a="x:${i}" title="видалити" class="tlpx">×</button></span>`).join('')+
    `<input type="text" class="tlpname" placeholder="назва конфігурації" style="width:160px"><button data-a="save">Зберегти поточну</button></div></div>`;
  box.querySelectorAll('button[data-a]').forEach(b=>b.onclick=()=>{
    if(document.activeElement&&document.activeElement.blur) document.activeElement.blur();
    const T=tlS(); const [a,v]=b.dataset.a.split(/:(.*)/s);
    if(a==='d') T.days=+v; else if(a==='s') T.side=v; else if(a==='t') T.top=+v;
    else if(a==='l'){ T.lev=T.lev||{}; if(!v) T.lev[TAB]=[]; else { const s2=new Set(sel); s2.has(v)?s2.delete(v):s2.add(v); T.lev[TAB]=[...s2]; } }
    else if(a==='reset'){ S.tl=structuredClone(TLDEF); }
    else if(a==='save'){ const nm=(box.querySelector('.tlpname').value||'').trim()||('Конфіг '+((S.tlPresets||[]).length+1));
      S.tlPresets=(S.tlPresets||[]).filter(p=>p.name!==nm); const cfg=structuredClone(T); delete cfg.q; S.tlPresets.push({name:nm,cfg}); toast('Збережено: '+nm); }
    else if(a==='p'){ const pr=(S.tlPresets||[])[+v]; if(pr){ const q=T.q; S.tl=Object.assign(structuredClone(TLDEF),structuredClone(pr.cfg),{q}); toast('Застосовано: '+pr.name); } }
    else if(a==='x'){ (S.tlPresets||[]).splice(+v,1); }
    tlSave();
  });
  const tsl=box.querySelector('.tl-dsl'), tlb=box.querySelector('.tl-dlabel'), tmk=box.querySelectorAll('.tl-marks span');
  tsl.oninput=()=>{
    let v=+tsl.value; const tol=Math.max(2,Math.round(span*0.03));
    let best=null; for(const t of tlTicks){ if(Math.abs(t-v)<=tol&&(best==null||Math.abs(t-v)<Math.abs(best-v))) best=t; }
    if(best!=null&&best!==v){ v=best; tsl.value=v; }
    const days=v>span?0:v;
    tlb.textContent=days?days+' дн.':'Все';
    tmk.forEach(el=>el.classList.toggle('on',+el.dataset.v===v));
    tlS().days=days; tlLater();
  };
  tmk.forEach(el=>el.onclick=()=>{ tsl.value=el.dataset.v; tsl.oninput(); });
  box.querySelectorAll('input[data-n]').forEach(inp=>inp.oninput=()=>{
    const T=tlS(), k=inp.dataset.n;
    if(k==='q') T.q=inp.value;
    else { const f=parseFloat(String(inp.value).replace(',','.')); if(k==='smax'||k==='orSpike') T[k]=Number.isFinite(f)?f:0; else if(Number.isFinite(f)) T[k]=f; else return; }
    tlLater();
  });
}
let TLSORT={k:'ratio',d:-1};
function tlCalc(all,last){
  const T=TLC, from=+T.days>0?last-T.days*DAY:-Infinity;
  const levSet=new Set(((T.lev||{})[TAB]||[]).map(String));
  const ev=all.filter(e=>e.t>=from&&e.sp>=+T.smin&&(!(+T.smax>0)||e.sp<+T.smax)&&(e.side==='Long'||e.side==='Short')&&(T.side==='all'||e.side===T.side)&&(!levSet.size||levSet.has(String(e.lev||'?')))).sort((a,b)=>a.t-b.t);
  const lastKept=new Map(), groups=new Map(); let dup=0;
  for(const e of ev){
    const key=e.coin+'|'+e.side;
    if(e.sp<TLC.bigSpike){ const lt=lastKept.get(key); if(lt!=null&&e.t-lt<TLC.dedupMin*60000){dup++;continue;} }
    lastKept.set(key,e.t);
    const lev=parseFloat(String(e.lev).replace(',','.'));
    const liq=lev>0?100/lev:Infinity;
    const isWin=e.rb>=TLC.win;
    const profit=isWin?e.sp*(e.rb/100):0;
    let hl;
    if(e.sp<5) hl=e.rb>=50?0:1.5;
    else if(e.sp<6) hl=1.75;
    else hl=Math.max(0,Math.min(e.sp-4,liq));
    const g=groups.get(key)||groups.set(key,{coin:e.coin,side:e.side,count:0,wins:0,profit:0,hl:0,maxSp:0,noLev:0}).get(key);
    g.count++; if(isWin) g.wins++; g.profit+=profit; g.hl+=hl; if(e.sp>g.maxSp) g.maxSp=e.sp; if(!(lev>0)) g.noLev++;
  }
  const rows=[...groups.values()].map(g=>{
    const hlUsed=g.hl<TLC.lossFloor?TLC.lossFloor:g.hl;
    const ratio=g.profit/hlUsed;
    const ok=(g.count>=TLC.minCount||(+TLC.orSpike>0&&g.count>=1&&g.maxSp>+TLC.orSpike))&&ratio>=TLC.minRatio&&g.count>=Math.max(1,+T.minN||1);
    return Object.assign(g,{hlUsed,ratio,ok});
  });
  return {rows,used:ev.length-dup,dup,from,last};
}
function renderTL(all,last,keepCtl){
  TLARGS=[all,last]; tlS(); const ae=document.activeElement, box=document.getElementById('tlctl');
  if(!keepCtl&&!(box&&ae&&ae.tagName==='INPUT'&&box.contains(ae))) tlControls(all);
  const T=TLC; const R=tlCalc(all,last);
  const showAll=document.getElementById('tlall').checked;
  const q=(T.q||'').trim().toUpperCase();
  const kf={coin:r=>r.coin,side:r=>r.side,count:r=>r.count,wins:r=>r.wins/r.count,maxSp:r=>r.maxSp,profit:r=>r.profit,hl:r=>r.hlUsed,ratio:r=>r.ratio,ok:r=>r.ok?1:0}[TLSORT.k];
  const sorted=R.rows.filter(r=>(showAll||r.ok)&&(!q||r.coin.toUpperCase().includes(q)))
    .sort((a,b)=>{const x=kf(a),y=kf(b); return (x<y?-1:x>y?1:0)*TLSORT.d || b.ratio-a.ratio;});
  const topN=+T.top>0?+T.top:0; const view=topN?sorted.slice(0,topN):sorted;
  const okN=R.rows.filter(r=>r.ok).length;
  document.getElementById('tltitle').textContent=`TopList (profit / hypLoss) — показано ${view.length}${topN&&sorted.length>topN?' (топ '+topN+')':''}; пройшли ${okN} з ${R.rows.length} пар монета+сторона`;
  const f2=x=>x.toFixed(2).replace('.',',');
  const cols=[['#','#',''],['coin','Монета','l'],['side','Сторона','l'],['count','Угод',''],['wins','Win ≥'+TLC.win+'%',''],['maxSp','Max спайк',''],['profit','Σ profit',''],['hl','Σ hypLoss',''],['ratio','Ratio','']].concat(showAll?[['ok','Пройшла','l']]:[]);
  const cell={'#':(r,i)=>i+1,coin:r=>`<b>${esc(short(r.coin))}</b>`,side:r=>sideTag(r.side),count:r=>r.count,wins:r=>`${Math.round(100*r.wins/r.count)}% (${r.wins})`,maxSp:r=>p1(r.maxSp),
    profit:r=>f2(r.profit),hl:r=>r.hl<TLC.lossFloor?`<span title="фактично ${f2(r.hl)}, підставлено ${TLC.lossFloor}">${f2(r.hlUsed)}*</span>`:f2(r.hlUsed),
    ratio:r=>`<span class="${r.ratio>=TLC.minRatio?'pos':'neg'}">${f2(r.ratio)}</span>`,ok:r=>r.ok?'<span class="st top">так</span>':'<span class="st bl">ні</span>'};
  document.getElementById('tl').innerHTML=`<thead><tr>${cols.map(([k,t,cl])=>`<th class="${cl} ${TLSORT.k===k?'sorted':''}" data-k="${k}">${t}${TLSORT.k===k?(TLSORT.d<0?' ↓':' ↑'):''}</th>`).join('')}</tr></thead><tbody>`+
    (view.length?view.map((r,i)=>`<tr${r.ok?'':' style="opacity:.6"'}>${cols.map(([k,,cl])=>`<td class="${cl}">${cell[k](r,i)}</td>`).join('')}</tr>`).join(''):`<tr><td class="l" colspan="${cols.length}">Немає монет, що проходять умови</td></tr>`)+'</tbody>';
  document.querySelectorAll('#tl th').forEach(th=>th.onclick=()=>{const k=th.dataset.k; if(k==='#') return; if(TLSORT.k===k) TLSORT.d=-TLSORT.d; else TLSORT={k,d:(k==='coin'||k==='side')?1:-1}; renderTL(all,last,true);});
  // списки для бота
  const pick=s=>view.filter(r=>r.ok&&r.side===s).sort((a,b)=>b.ratio-a.ratio);
  const LL=[['Long',pick('Long')],['Short',pick('Short')]];
  document.getElementById('tllists').innerHTML=LL.map(([t,a],i)=>`<div class="list"><div class="head"><span class="st ${t==='Long'?'lg':'sh'}">TopList ${t} — ${a.length}</span><span><button data-i="${i}" data-u="1">Копіювати з USDT</button> <button data-i="${i}" data-u="0">без USDT</button></span></div><pre>${esc(a.length?a.map(r=>r.coin).join(','):'—')}</pre></div>`).join('');
  document.querySelectorAll('#tllists button').forEach(b=>b.onclick=()=>{const a=LL[+b.dataset.i][1]; copy(a.map(r=>b.dataset.u==='1'?r.coin:short(r.coin)).join(','));});
  const noLev=R.rows.reduce((s,r)=>s+r.noLev,0);
  document.getElementById('tlnote').innerHTML=`Параметри цієї таблиці окремі від фільтрів сторінки (зберігаються в браузері). Період: ${+T.days>0?T.days+' дн. ('+fDT(R.from)+' — '+fDT(R.last)+')':'весь період'}, відлік від останньої події у файлі. `+
    `Подій взято: ${R.used}; пропущено як дублі (спайк &lt; ${TLC.bigSpike}%, та сама монета й сторона ближче ${TLC.dedupMin} хв до попередньої взятої): ${R.dup}${R.other?`; без сторони Long/Short: ${R.other}`:''}.`+
    (+T.smin<4?` <span class="warn">Спайк від ${T.smin}% — нижче 4%, для таких подій hypLoss рахується як для 4–5%.</span>`:'')+`<br>`+
    `profit = відкат ≥ ${TLC.win}% ? спайк × відкат/100 : 0. hypLoss: 4–5% → відкат ≥ 50% ? 0 : 1,5; 5–6% → 1,75; ≥6% → min(спайк − 4, 100/плече). Σ hypLoss &lt; ${TLC.lossFloor} → ${TLC.lossFloor} (позначено *). `+
    `Умова: ${+TLC.orSpike>0?`(угод ≥ ${TLC.minCount} або max спайк &gt; ${TLC.orSpike}%)`:`угод ≥ ${TLC.minCount}`} і ratio ≥ ${TLC.minRatio}.`+
    (noLev?`<br><span class="warn">Подій без плеча: ${noLev} — для них ліквідація не обмежує hypLoss (береться спайк − 4).</span>`:'');
}
document.getElementById('tlall').onchange=()=>{ if(TLARGS) renderTL(...TLARGS,true); };
document.getElementById('tlcopy').onclick=()=>{
  const ths=[...document.querySelectorAll('#tl thead th')].map(th=>th.textContent.replace(/[↓↑]/g,'').trim());
  const trs=[...document.querySelectorAll('#tl tbody tr')];
  copy('| '+ths.join(' | ')+' |\n|'+ths.map(()=>'---').join('|')+'|\n'+trs.map(tr=>'| '+[...tr.children].map(td=>td.textContent.trim()).join(' | ')+' |').join('\n'));
};
function tbl(title,first,groups){
  let i=0;
  return `<div><h2>${title}</h2><div class="tw"><table><thead><tr><th>#</th><th class="l">${first}</th><th>N</th><th>Медіана</th><th>CV</th><th>${esc(lNeg())}</th><th>${lG0()}</th><th>${lGood()}</th><th>${lG35()}</th><th>${lG50()}</th><th>Мін.</th><th>E</th></tr></thead><tbody>`+
    groups.filter(g=>g[1].length).map(([nm,es])=>{const m=metrics(es.map(e=>e.rb)); i++;
      return `<tr><td>${i}</td><td class="l">${nm==='Long'||nm==='Short'?sideTag(nm):esc(nm)}</td><td>${m.n}</td><td>${p1(m.med)}</td><td>${cvs(m.cv)}</td><td class="${m.neg?'neg':''}">${P(m.neg,m.n)}</td><td>${P(m.g0,m.n)}</td><td>${P(m.g19,m.n)}</td><td>${P(m.g35,m.n)}</td><td>${P(m.g50,m.n)}</td><td class="${m.min<0?'neg':'pos'}">${sg(m.min)}</td><td class="${m.e<0?'neg':''}">${sg2(m.e)}</td></tr>`;}).join('')+'</tbody></table></div></div>';
}

function coinModal(coin){
  window._lastCoin=coin;
  const {ev,smin,smax,last,from,days}=LAST; const es=ev.filter(e=>e.coin===coin).sort((a,b)=>b.t-a.t);
  if(!es.length) return;
  const m=metrics(es.map(e=>e.rb));
  const g=[['Усі',es]]; for(const s of ['Long','Short']){ const x=es.filter(e=>e.side===s); if(x.length) g.push([s,x]); }
  const edges=bucketEdges(TAB,smin,smax); const bg=[];
  for(let i=0;i<edges.length;i++){ const a=edges[i], b=i+1<edges.length?edges[i+1]:(smax>0?smax:Infinity); bg.push([(b===Infinity?`${a}%+`:`${a}–${b}%`).replace(/\./g,','),es.filter(e=>e.sp>=a&&e.sp<b)]); }
  const first=es[es.length-1].t; const monthly=(last-first)/DAY>31; const by=new Map();
  for(const e of es){ const d=new Date(e.t); const k=monthly?d.getUTCFullYear()*100+d.getUTCMonth()+1:Math.floor(e.t/DAY); (by.get(k)||by.set(k,[]).get(k)).push(e); }
  const dg=[...by.keys()].sort((a,b)=>a-b).map(k=>[monthly?`${pad(k%100)}.${Math.floor(k/100)}`:fD(k*DAY),by.get(k)]);
  const worst=es.slice().sort((a,b)=>a.rb-b.rb).slice(0,5);
  // останні 15 подій монети — з тими ж фільтрами (спайк від/до, сторона, плече), але без обмеження періоду
  const cf=parseDt(S.cutFrom), ct=parseDt(S.cutTo);
  const levSet=new Set(((S.lev||{})[TAB]||[]).map(String));
  const recent=CACHE[TAB].ev.filter(e=>e.coin===coin&&!(cf!=null&&ct!=null&&e.t>=cf&&e.t<=ct)&&e.sp>=smin&&(!(smax>0)||e.sp<smax)&&(S.side==='all'||e.side===S.side)&&(!levSet.size||levSet.has(String(e.lev)))).sort((a,b)=>b.t-a.t).slice(0,15);
  const XS=xSel(), XALL=(CACHE[TAB].xcols||[]);
  const xh=XS.map(c=>`<th>${esc(c.label)}</th>`).join('');
  const evRows=a=>a.map(e=>`<tr><td class="l">${fDT(e.t)}</td><td class="l">${sideTag(e.side)}</td><td>${e.lev?e.lev+'x':'—'}</td><td>${p1(e.sp)}</td><td class="${e.rb<(+S.negT||0)?'neg':e.rb>=S.good?'pos':''}">${p1(e.rb)}</td>${XS.map(c=>{const v=e.x?e.x[XALL.indexOf(c)]:null; return `<td>${fx(v,c.pct)}</td>`;}).join('')}</tr>`).join('');
  document.getElementById('mbox').innerHTML=
    `<div style="display:flex;justify-content:space-between;align-items:center"><h2 style="font-size:18px">${esc(coin)} · ${esc(TAB)} · спайки ${(smax>0?`${smin}–${smax}%`:`від ${smin}%`).replace(/\./g,',')} · ${days>0?days+' дн.':'весь період'}</h2><button id="mclose">Закрити</button></div>`+
    `<div class="cards">${[[m.n,'подій'],[p1(m.med),'медіана'],[cvs(m.cv),'CV'],[P(m.neg,m.n),lNeg()],[P(m.g0,m.n),lG0()],[P(m.g19,m.n),lGood()],[P(m.g35,m.n),lG35()],[P(m.g50,m.n),lG50()],[sg(m.min),'мінімум'],[sg2(m.e),'E']].map(([v,l])=>`<div class="card"><div class="v">${v}</div><div class="l">${l}</div></div>`).join('')}</div>`+
    `<div class="grid2">${tbl('По сторонах','Зріз',g)}${tbl('За розміром спайку','Спайк',bg)}${tbl(monthly?'По місяцях':'По днях',monthly?'Місяць':'День',dg)}`+
    `<div><h2>Найгірші події</h2><div class="tw"><table><thead><tr><th class="l">Дата</th><th class="l">Сторона</th><th>Плече</th><th>Спайк</th><th>Відкат</th>${xh}</tr></thead><tbody>${evRows(worst)}</tbody></table></div>`+
    `<h2 style="margin-top:12px">Останні 15 подій <span class="muted" style="font-weight:400;font-size:12px">(спайк ${(smax>0?`${smin}–${smax}%`:`від ${smin}%`).replace(/[.]/g,',')}${S.side!=='all'?' · '+S.side:''}${levSet.size?' · плече '+[...levSet].map(x=>x+'x').join(', '):''} · за весь файл)</span></h2><div class="tw"><table><thead><tr><th class="l">Дата</th><th class="l">Сторона</th><th>Плече</th><th>Спайк</th><th>Відкат</th>${xh}</tr></thead><tbody>${evRows(recent)}</tbody></table></div></div></div>`+
    (XS.length?`<h2 style="margin-top:12px">Доп. метрики (медіана по подіях)</h2><div class="tw"><table><thead><tr>${xh}</tr></thead><tbody><tr>${XS.map(c=>{const j=XALL.indexOf(c); return `<td>${fx(medianOf(es.map(e=>e.x?e.x[j]:null)),c.pct)}</td>`;}).join('')}</tr></tbody></table></div>`:'')+
    `<div style="margin-top:12px"><button id="mcopy">Копіювати рядок монети (Markdown)</button></div>`;
  const md=document.getElementById('modal'); md.style.display='flex';
  document.getElementById('mclose').onclick=()=>{md.style.display='none';window._lastCoin=null;};
  md.onclick=e=>{if(e.target===md) md.style.display='none';};
  document.getElementById('mcopy').onclick=()=>{
    const sd=s=>{const x=es.filter(e=>e.side===s);return x.length?`${Math.round(100*x.filter(e=>e.rb>=S.good).length/x.length)}% (${x.length})`:'—';};
    copy(`| # | Монета | N | Медіана | CV | ${lNeg()} | ${lG0()} | ${lGood()} | ${lG35()} | ${lG50()} | Мін. | E | Long | Short | Плече |\n|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|\n| 1 | ${short(coin)} | ${m.n} | ${p1(m.med)} | ${cvs(m.cv)} | ${P(m.neg,m.n)} | ${P(m.g0,m.n)} | ${P(m.g19,m.n)} | ${P(m.g35,m.n)} | ${P(m.g50,m.n)} | ${sg(m.min)} | ${sg2(m.e)} | ${sd('Long')} | ${sd('Short')} | ${[...new Set(es.map(e=>e.lev).filter(Boolean))].join(', ')} |`);
  };
}

// чистий % профіту позиції від ролбеку: позиція проти спайку, без плеча на розмір (умовно $100)
// ролбек ≥0 → спайк×ролбек/100; ролбек <0 → −спайк×|ролбек|/100, але не більше ліквідації 100/плече
function netPct(e){ const lev=parseFloat(String(e.lev).replace(',','.')); const v=e.sp*e.rb/100; if(v>=0) return v; return lev>0?Math.max(v,-100/lev):v; }
function mainCols(){
  // [ключ, назва, клас, завжди видима]
  return [['rank','#','',true],['coin','Монета','l',true],['lev','Плече'],['n','N'],['med','Медіана'],['cv','CV'],['neg',lNeg()],['g0',lG0()],['g19',lGood()],['g35',lG35()],['g50',lG50()],['min','Мін.'],['e','E'],['pnl','Профіт Σ'],['pnla','Профіт сер.'],['L','Long %','cL'],['S','Short %','cS']];
}
function buildColPanel(){
  const box=document.getElementById('colpanel'); if(!box||!CACHE[TAB]) return;
  const hid=new Set(S.hideCols||[]);
  const all=CACHE[TAB].xcols||[]; const xsel=new Set(xSel().map(c=>c.label));
  const main=mainCols().filter(c=>!c[3]);
  const setMain=arr=>{ S.hideCols=arr; saveSettings(); render(); };
  const setX=arr=>{ S.xcols=S.xcols||{}; S.xcols[TAB]=arr; saveSettings(); render(); };
  box.querySelector('#cp-main').innerHTML=main.map(([k,t])=>`<label class="xchk"><input type="checkbox" data-k="${k}" ${hid.has(k)?'':'checked'}> ${esc(t)}</label>`).join('');
  box.querySelector('#cp-x').innerHTML=all.length?all.map(c=>`<label class="xchk"><input type="checkbox" data-l="${esc(c.label)}" ${xsel.has(c.label)?'checked':''}> ${esc(c.label)}</label>`).join(''):'<span class="muted">На цій вкладці додаткових метрик немає.</span>';
  box.querySelector('#cp-count').textContent=`${main.length-main.filter(c=>hid.has(c[0])).length+xsel.size} з ${main.length+all.length} увімкнено`;
  box.querySelectorAll('#cp-main input').forEach(inp=>inp.onchange=()=>setMain([...box.querySelectorAll('#cp-main input:not(:checked)')].map(i=>i.dataset.k)));
  box.querySelectorAll('#cp-x input').forEach(inp=>inp.onchange=()=>setX([...box.querySelectorAll('#cp-x input:checked')].map(i=>i.dataset.l)));
  box.querySelector('#cp-main-all').onclick=()=>setMain([]);
  box.querySelector('#cp-main-none').onclick=()=>setMain(main.map(c=>c[0]));
  box.querySelector('#cp-x-all').onclick=()=>setX(all.map(c=>c.label));
  box.querySelector('#cp-x-none').onclick=()=>setX([]);
}
document.getElementById('gear').onclick=()=>{ const p=document.getElementById('colpanel'); const open=p.classList.toggle('open'); if(open) buildColPanel(); };
document.getElementById('cp-close').onclick=()=>document.getElementById('colpanel').classList.remove('open');
// ---------- Ширина колонок і масштаб таблиці монет (як у Google Sheets / Excel) ----------
// Ширини зберігаються в «px при масштабі 100%», тому при зміні масштабу пропорції лишаються.
const COLW_KEY='moonstats_colw', TZ_KEY='moonstats_tz';
let COLW=(()=>{ try{ return JSON.parse(localStorage.getItem(COLW_KEY)||'{}')||{}; }catch(e){ return {}; } })();
let TZ=(()=>{ try{ const z=+localStorage.getItem(TZ_KEY); return z>=0.6&&z<=2?z:1; }catch(e){ return 1; } })();
let COLDRAG=0;
// висота рядків (одна на всі рядки, бо вони пересортовуються); 0 = авто
const ROWH_KEY='moonstats_rowh';
let ROWH=(()=>{ try{ const h=+localStorage.getItem(ROWH_KEY); return h>=18&&h<=200?h:0; }catch(e){ return 0; } })();
function applyRowH(){ document.documentElement.style.setProperty('--rh',ROWH?ROWH*TZ+'px':'auto'); }
function saveRowH(){ try{ if(ROWH) localStorage.setItem(ROWH_KEY,ROWH); else localStorage.removeItem(ROWH_KEY); }catch(e){} }
function startRowResize(e,tr){
  if(e.button!==0) return; e.preventDefault(); e.stopPropagation();
  const y0=e.clientY, h0=tr.getBoundingClientRect().height;
  document.body.classList.add('rowresizing');
  const mv=ev=>{ ROWH=Math.min(200,Math.max(18,h0+ev.clientY-y0))/TZ; applyRowH(); };
  const up=()=>{ removeEventListener('pointermove',mv); removeEventListener('pointerup',up); removeEventListener('pointercancel',up);
    document.body.classList.remove('rowresizing'); COLDRAG=Date.now(); saveRowH(); };
  addEventListener('pointermove',mv); addEventListener('pointerup',up); addEventListener('pointercancel',up);
} // час останнього перетягування: щоб клік після нього не сортував колонку
function saveColW(){ try{ localStorage.setItem(COLW_KEY,JSON.stringify(COLW)); }catch(e){} }
function applyTZ(){ document.documentElement.style.setProperty('--tz',TZ); const b=document.getElementById('tzval'); if(b) b.textContent=Math.round(TZ*100)+'%'; }
function setTZ(z){ TZ=Math.min(2,Math.max(0.6,Math.round(z*10)/10)); try{ localStorage.setItem(TZ_KEY,TZ); }catch(e){} applyTZ(); applyRowH(); applyColW(); }
function coinThs(){ const t=document.getElementById('coins'); return t&&t.tHead?[...t.tHead.rows[0].cells]:[]; }
function applyColW(){
  const t=document.getElementById('coins'), ths=coinThs(); if(!ths.length) return;
  ths.forEach(th=>{ if(th.querySelector('.crz')) return;
    const h=document.createElement('span'); h.className='crz'; h.title='Тягни: ширина колонки · подвійний клік: по вмісту';
    h.addEventListener('pointerdown',e=>startColResize(e,th));
    h.addEventListener('click',e=>e.stopPropagation());
    h.addEventListener('dblclick',e=>{ e.stopPropagation(); fitCol(th.dataset.k); });
    th.appendChild(h); });
  // ручка висоти рядка — у першій клітинці кожного рядка (як номери рядків в Excel)
  if(t.tBodies[0]) [...t.tBodies[0].rows].forEach(tr=>{ const td=tr.cells[0]; if(!td||td.querySelector('.rrz')) return;
    const h=document.createElement('span'); h.className='rrz'; h.title='Тягни: висота рядків · подвійний клік: авто';
    h.addEventListener('pointerdown',e=>startRowResize(e,tr));
    h.addEventListener('click',e=>e.stopPropagation());
    h.addEventListener('dblclick',e=>{ e.stopPropagation(); ROWH=0; saveRowH(); applyRowH(); COLDRAG=Date.now(); });
    td.appendChild(h); });
  applyRowH();
  const cg=t.querySelector('colgroup'); if(cg) cg.remove();
  t.classList.remove('fixedw'); t.style.width='';
  if(!ths.some(th=>COLW[th.dataset.k])) return;
  const auto=ths.map(th=>th.getBoundingClientRect().width);
  const g=document.createElement('colgroup'); let sum=0;
  ths.forEach((th,i)=>{ const w=COLW[th.dataset.k]?COLW[th.dataset.k]*TZ:auto[i]; sum+=w;
    const c=document.createElement('col'); c.dataset.k=th.dataset.k; c.style.width=w+'px'; g.appendChild(c); });
  t.insertBefore(g,t.firstChild); t.classList.add('fixedw'); t.style.width=sum+'px';
}
function startColResize(e,th){
  if(e.button!==0) return; e.preventDefault(); e.stopPropagation();
  const t=document.getElementById('coins');
  // перше перетягування фіксує поточні ширини всіх колонок, далі таблиця живе як у Excel
  coinThs().forEach(h=>{ if(!COLW[h.dataset.k]) COLW[h.dataset.k]=h.getBoundingClientRect().width/TZ; });
  applyColW();
  const k=th.dataset.k, x0=e.clientX, w0=COLW[k]*TZ;
  document.body.classList.add('colresizing');
  const mv=ev=>{ COLW[k]=Math.max(28,w0+ev.clientX-x0)/TZ;
    const col=t.querySelector(`col[data-k="${k}"]`); if(!col) return; col.style.width=COLW[k]*TZ+'px';
    t.style.width=[...t.querySelectorAll('col')].reduce((s,c)=>s+parseFloat(c.style.width),0)+'px'; };
  const up=()=>{ removeEventListener('pointermove',mv); removeEventListener('pointerup',up); removeEventListener('pointercancel',up);
    document.body.classList.remove('colresizing'); COLDRAG=Date.now(); saveColW(); };
  addEventListener('pointermove',mv); addEventListener('pointerup',up); addEventListener('pointercancel',up);
}
function fitCol(k){
  const t=document.getElementById('coins'); const cg=t.querySelector('colgroup'); if(cg) cg.remove();
  t.classList.remove('fixedw'); t.style.width='max-content';
  const th=t.querySelector(`thead th[data-k="${k}"]`); if(th) COLW[k]=th.getBoundingClientRect().width/TZ+2;
  COLDRAG=Date.now(); saveColW(); applyColW();
}
function resetColW(){ COLW={}; saveColW(); ROWH=0; saveRowH(); applyColW(); }
document.getElementById('tzminus').onclick=()=>setTZ(TZ-0.1);
document.getElementById('tzplus').onclick=()=>setTZ(TZ+0.1);
document.getElementById('tzval').onclick=()=>setTZ(1);
document.getElementById('colwreset').onclick=resetColW;
// Ctrl + коліщатко над таблицею: масштаб таблиці (а не всієї сторінки)
addEventListener('wheel',e=>{ if(!(e.ctrlKey||e.metaKey)||!e.target.closest||!e.target.closest('#coins')) return; e.preventDefault(); setTZ(TZ+(e.deltaY<0?0.1:-0.1)); },{passive:false});
applyTZ();

function copyMarkdown(){
  const trs=[...document.querySelectorAll('#coins tbody tr')];
  const ths=[...document.querySelectorAll('#coins thead th')].map(th=>th.textContent.replace(/[↓↑]/g,'').trim());
  const head='| '+ths.join(' | ')+' |\n|'+ths.map(()=>'---').join('|')+'|';
  copy(head+'\n'+trs.map(tr=>'| '+[...tr.children].map(td=>td.textContent.trim().replace(/\s*мало$/,' (мало)')).join(' | ')+' |').join('\n'));
}
function copy(t){
  const done=()=>toast('Скопійовано');
  if(navigator.clipboard&&window.isSecureContext) navigator.clipboard.writeText(t).then(done,()=>fallback(t));
  else fallback(t);
  function fallback(t){ const ta=document.createElement('textarea'); ta.value=t; document.body.appendChild(ta); ta.select(); try{document.execCommand('copy');done();}catch(e){prompt('Скопіюй вручну:',t);} ta.remove(); }
}
function toast(t){ const el=document.getElementById('toast'); el.textContent=t; el.style.display='block'; clearTimeout(el._t); el._t=setTimeout(()=>el.style.display='none',1600); }

// ================= Інтерфейс =================
function buttons(id,items,cur,onPick){
  const box=document.getElementById(id); box.querySelectorAll('button').forEach(b=>b.remove());
  for(const [v,t] of items){ const b=document.createElement('button'); b.textContent=t; b.dataset.v=v; if(String(v)===String(cur)) b.classList.add('on'); b.onclick=()=>onPick(v); box.appendChild(b); }
}
function buildLevButtons(all){
  const box=document.getElementById('levs'); if(!box) return;
  const cnt=new Map(); for(const e of all){ if(!e.lev) continue; const k=String(e.lev); cnt.set(k,(cnt.get(k)||0)+1); }
  const levs=[...cnt.keys()].sort((a,b)=>(+a||1e9)-(+b||1e9));
  S.lev=S.lev||{}; const sel=new Set((S.lev[TAB]||[]).map(String).filter(x=>cnt.has(x)));
  box.querySelectorAll('button').forEach(b=>b.remove());
  const mk=(txt,on,fn,title)=>{ const b=document.createElement('button'); b.textContent=txt; if(on) b.classList.add('on'); if(title) b.title=title; b.onclick=fn; box.appendChild(b); };
  mk('Всі',!sel.size,()=>{ S.lev[TAB]=[]; saveSettings(); render(); });
  for(const k of levs) mk(k+'x',sel.has(k),()=>{ const s2=new Set(sel); s2.has(k)?s2.delete(k):s2.add(k); S.lev[TAB]=[...s2]; saveSettings(); render(); },'подій за весь файл: '+cnt.get(k)+' · можна вибрати кілька');
}
function syncControls(){
  document.getElementById('smin').value=S.spike[TAB]??spikeDef(TAB);
  document.getElementById('smax').value=S['smax_'+TAB]||'';
  document.getElementById('minn').value=S.minN;
  syncSlider();
  buttons('sides',SIDES,S.side,v=>{S.side=v;saveSettings();syncControls();render();});
  buttons('tops',TOPS,S.top,v=>{S.top=v;saveSettings();syncControls();render();});
}
function buildSettings(){
  const box=document.getElementById('settings');
  const GR=[['Дані',['dateFrom','cutFrom','cutTo','exclude']],['Пороги колонок',['negT','g0T','good','g35T','g50T']],['E (умовне)',['k','m']]];
  const F=new Map(SET_FIELDS.map(f=>[f[0],f]));
  const row=k=>{ const f=F.get(k); if(!f) return ''; const [,t,ty]=f; const lbl=t;
    return `<tr><td>${esc(lbl)}</td><td class="v"><input data-k="${k}" type="${ty}" ${ty==='number'?'step="any"':''} value="${esc(S[k])}"></td></tr>`; };
  const used=new Set(GR.flatMap(g=>g[1]));
  const rest=SET_FIELDS.map(f=>f[0]).filter(k=>!used.has(k));
  box.innerHTML='<tbody>'+GR.map(([g,ks])=>`<tr class="g"><td colspan="2">${g}</td></tr>`+ks.map(row).join('')).join('')+(rest.length?'<tr class="g"><td colspan="2">Інше</td></tr>'+rest.map(row).join(''):'')+'</tbody>';
  box.querySelectorAll('input').forEach(inp=>inp.onchange=()=>{ const k=inp.dataset.k; S[k]=inp.type==='number'?+String(inp.value).replace(',','.'):inp.value; saveSettings(); render(); });
}
function buildTabs(){
  const nav=document.getElementById('tabs'); nav.innerHTML='';
  for(const t of TABS){ const b=document.createElement('button'); b.textContent=t.replace(/_Events$/i,'').replace(/^Events$/i,'Events'); b.title=t; if(t===TAB) b.classList.add('on'); b.onclick=()=>selectTab(t); nav.appendChild(b); }
}
async function selectTab(t){
  TAB=t; buildTabs(); syncControls();
  if(!CACHE[t]){ document.getElementById('sum').textContent='Читаю аркуш '+t+'...'; document.getElementById('cards').innerHTML=''; document.getElementById('coins').innerHTML=''; document.getElementById('market').innerHTML='';
    await new Promise(r=>setTimeout(r,20));
    try{ await loadTab(t); }catch(e){ document.getElementById('sum').innerHTML='<span class="neg">Помилка: '+esc(e.message)+'</span>'; return; } }
  render();
}
async function openBuffer(buf,name,silent){
  if(!silent) document.getElementById('fname').textContent='Відкриваю '+name+'...';
  await useBook(await openBook(buf),name);
}
async function useBook(book,name){
  const names=book.sheets.map(s=>s.name);
  const tabs=names.filter(n=>/events$/i.test(n.trim())&&!/^arhiv/i.test(n));
  if(!tabs.length) throw new Error('У файлі немає аркушів *Events. Аркуші: '+names.join(', '));
  tabs.sort((a,b)=>(isMain(b)-isMain(a)));
  BOOK=book; FILE=name; CACHE={}; TABS=tabs;
  document.getElementById('fname').textContent=name;
  document.getElementById('empty').style.display='none'; document.getElementById('app').style.display='';
  const modalOpen=document.getElementById('modal').style.display==='flex';
  await selectTab(TABS.includes(TAB)?TAB:TABS[0]);
  if(modalOpen&&LAST&&window._lastCoin) coinModal(window._lastCoin);
}
async function openFile(f){
  if(!f) return;
  stopLive();
  try{ await openBuffer(await f.arrayBuffer(),f.name); }
  catch(e){ document.getElementById('fname').innerHTML='<span class="neg">Помилка: '+esc(e.message)+'</span>'; }
}

// ---------- Живе оновлення: файл з ПК або Google Sheets ----------
let SRC=null, liveTimer=null, watchTimer=null, busy=false, PENDING=false;
const hm=()=>{const d=new Date();return pad(d.getHours())+':'+pad(d.getMinutes())+':'+pad(d.getSeconds());};
function setLive(txt,bad){ const el=document.getElementById('livest'); el.innerHTML=bad?'<span class="neg">'+esc(txt)+'</span>':esc(txt); }
function stopLive(){ clearInterval(liveTimer); clearInterval(watchTimer); SRC=null; document.getElementById('live').style.display='none'; }
function startLive(){
  document.getElementById('live').style.display='';
  clearInterval(liveTimer); clearInterval(watchTimer);
  const min=+document.getElementById('every').value||5;
  liveTimer=setInterval(()=>refreshNow(false),min*60000);
  if(SRC&&SRC.type==='handle') watchTimer=setInterval(checkFileChanged,15000);
}
async function checkFileChanged(){
  if(!SRC||SRC.type!=='handle'||busy) return;
  try{ const f=await SRC.handle.getFile(); if(f.lastModified!==SRC.lastMod) refreshNow(false); }catch(e){}
}
function gsToUrl(u){
  u=u.trim(); if(!u) return null;
  if(/\/pub(html)?\b|output=/.test(u)){
    u=u.replace('/pubhtml','/pub');
    if(/[?&]output=/.test(u)) u=u.replace(/([?&])output=[^&]*/,'$1output=xlsx'); else u+=(u.includes('?')?'&':'?')+'output=xlsx';
    u=u.replace(/[?&](gid|single)=[^&]*/g,'');
    return u;
  }
  const m=/\/spreadsheets\/d\/([a-zA-Z0-9_-]{20,})/.exec(u);
  if(m) return 'https://docs.google.com/spreadsheets/d/'+m[1]+'/export?format=xlsx';
  return u;
}
async function refreshNow(manual){
  if(!SRC||busy){ if(busy&&manual) PENDING=true; return; } busy=true; const MY=SRC;
  setLive('оновлюю...');
  if(MY.type==='srv'){
    try{ await refreshServer(MY); busy=false; if(PENDING){ PENDING=false; refreshNow(true); } return; }
    catch(e){ console.warn('Moon Stats: готових даних з сервера немає, качаю таблицю напряму:',e); if(SRC!==MY){ busy=false; return; } setLive('сервер недоступний, качаю таблицю напряму...'); }
  }
  if(MY.type==='spike'){
    try{ await refreshSpike(MY); }
    catch(e){ if(SRC===MY){ setLive('Помилка: '+e.message,true); if(!BOOK) document.getElementById('fname').innerHTML='<span class="neg">'+esc(e.message)+'</span>'; } }
    busy=false; if(PENDING){ PENDING=false; refreshNow(true); } return;
  }
  try{
    let buf,name,stamp;
    if(SRC.type==='handle'){
      const f=await SRC.handle.getFile();
      if(!manual&&f.lastModified===SRC.lastMod&&BOOK){ setLive('без змін, перевірено о '+hm()); busy=false; return; }
      buf=await f.arrayBuffer(); name=f.name; SRC.lastMod=f.lastModified;
      stamp='файл змінено '+new Date(f.lastModified).toLocaleString('uk-UA');
    } else {
      const sep=SRC.url.includes('?')?'&':'?';
      let r;
      try{ r=await fetch(SRC.url+sep+'_t='+Date.now(),{cache:'no-store'}); }
      catch(e){ throw new Error('не вдалося завантажити таблицю (немає інтернету або доступу). Перевір посилання; якщо не допоможе — опублікуй таблицю як .xlsx (Файл → Поділитися → Опублікувати в Інтернеті) і встав те посилання.'); }
      if(!r.ok) throw new Error('Google відповів '+r.status+'. Перевір, що таблиця опублікована в Інтернеті як .xlsx.');
      buf=await r.arrayBuffer();
      const head=new Uint8Array(buf.slice(0,2));
      if(!(head[0]===0x50&&head[1]===0x4b)) throw new Error('за посиланням не xlsx (схоже, сторінка входу Google). Увійди в Google в цьому Chrome під акаунтом, що має доступ до таблиці, або опублікуй таблицю як .xlsx і встав те посилання.');
      name='Moon_Scanner (Google Sheets)'; stamp='завантажено з Google';
    }
    if(SRC!==MY){ busy=false; if(PENDING){PENDING=false; refreshNow(true);} return; }
    if(MY.type!=='handle') name=EXN[EXCH]+' · '+name;
    await openBuffer(buf,name,true);
    const lastEv=LAST?fDT(LAST.last):'—';
    setLive('оновлено о '+hm()+' · '+stamp+' · остання подія '+lastEv);
  }catch(e){ if(SRC===MY){ setLive('Помилка: '+e.message,true); if(!BOOK) document.getElementById('fname').innerHTML='<span class="neg">'+esc(e.message)+'</span>'; } }
  busy=false;
  if(PENDING){ PENDING=false; refreshNow(true); }
}
// ---------- MoonSpikeStats: одна Google-таблиця для всіх бірж ----------
// На кожну біржу свій аркуш (Binance, Bybit, ...) з колонками Date, Type, Coin, Leverage, Side,
// SpikePercent, RollbackPercent(%). Качаємо лише аркуш обраної біржі як CSV і ділимо його за Type
// на вкладки Events / BigCoin_Events / TradFi_Events (як у Moon_Scanner).
const SPIKE_GID={binance:0,bybit:1,okx:2,bitget:3,gate:4,htx:5,hyperliquid:6};
const SPIKE_TABS=[['Events','Events'],['BigCoin_Events','BigCoins'],['TradFi_Events','TradFi']];
function spikeCsvUrl(raw,ex){
  const gid=SPIKE_GID[ex]; if(gid==null) return null;
  raw=String(raw||'').trim();
  if(/\/pub(html)?\b|output=/.test(raw)){
    const u=raw.replace('/pubhtml','/pub').replace(/[?&](gid|single|output)=[^&]*/g,'');
    return u+(u.includes('?')?'&':'?')+'output=csv&single=true&gid='+gid;
  }
  const m=/\/spreadsheets\/d\/([a-zA-Z0-9_-]{20,})/.exec(raw);
  return m?'https://docs.google.com/spreadsheets/d/'+m[1]+'/export?format=csv&gid='+gid:null;
}
function parseCsv(txt){
  const rows=[]; let row=[], f='', q=false;
  for(let i=0;i<txt.length;i++){
    const ch=txt[i];
    if(q){ if(ch==='"'){ if(txt[i+1]==='"'){ f+='"'; i++; } else q=false; } else f+=ch; }
    else if(ch==='"') q=true;
    else if(ch===','){ row.push(f); f=''; }
    else if(ch==='\n'){ row.push(f.replace(/\r$/,'')); rows.push(row); row=[]; f=''; }
    else f+=ch;
  }
  if(f||row.length){ row.push(f); rows.push(row); }
  return rows;
}
function spikeBook(rows,sig){
  const h=(rows[0]||[]).map(c=>String(c||'').trim().toLowerCase());
  const f=p=>h.findIndex(x=>x&&x.startsWith(p));
  const ci={d:f('date'),ty:f('type'),c:f('coin'),l:f('leverage'),s:f('side'),sp:f('spike'),rb:f('rollback')};
  for(const [k,n] of [['d','Date'],['ty','Type'],['c','Coin'],['s','Side'],['sp','SpikePercent'],['rb','RollbackPercent']]) if(ci[k]<0) throw new Error('у таблиці MoonSpikeStats немає колонки '+n);
  const by={}, bad={}; for(const [,ty] of SPIKE_TABS){ by[ty]=[]; bad[ty]=0; }
  for(let i=1;i<rows.length;i++){
    const r=rows[i]; const coin=String(r[ci.c]??'').trim(); if(!coin) continue;
    const ty=String(r[ci.ty]??'').trim(); if(!by[ty]) continue;
    const t=parseDt(r[ci.d]), sp=parsePct(r[ci.sp]), rb=parsePct(r[ci.rb]);
    if(t==null||sp==null||rb==null){ bad[ty]++; continue; }
    let side=String(r[ci.s]??'').replace(/\s+/g,''); const sl=side.toLowerCase(); if(sl==='long') side='Long'; else if(sl==='short') side='Short';
    let lev=ci.l>=0?String(r[ci.l]??'').trim().replace(/x$/i,''):''; if(!(parseFloat(lev.replace(',','.'))>0)) lev='';
    by[ty].push({t,coin,cu:coin.toUpperCase(),side,lev,sp,rb,x:[]});
  }
  return {server:true,spike:true,sig,sheets:SPIKE_TABS.map(([n])=>({name:n})),
    loadTab:async name=>{ const ty=(SPIKE_TABS.find(x=>x[0]===name)||[])[1]; return {ev:by[ty]||[],bad:bad[ty]||0,xcols:[]}; }};
}
async function refreshSpike(MY){
  const url=spikeCsvUrl(MY.url,MY.ex);
  if(!url) throw new Error('це не схоже на посилання Google-таблиці');
  let r;
  try{ r=await fetch(url+(url.includes('?')?'&':'?')+'_t='+Date.now(),{cache:'no-store'}); }
  catch(e){ throw new Error('не вдалося завантажити MoonSpikeStats. Відкрий доступ до таблиці: Поділитися → «Усі, хто має посилання» → Читач (або опублікуй її в Інтернеті).'); }
  if(!r.ok) throw new Error('Google відповів '+r.status+'. Перевір доступ до таблиці MoonSpikeStats за посиланням.');
  const txt=await r.text();
  if(/^\s*<(!doctype|html)/i.test(txt)) throw new Error('замість таблиці прийшла сторінка входу Google. Відкрий доступ: Поділитися → «Усі, хто має посилання» → Читач.');
  if(SRC!==MY) return;
  const sig=txt.length+':'+txt.slice(0,300);
  if(BOOK&&BOOK.spike&&BOOK.sig===sig&&FILE.startsWith(EXN[MY.ex])){ setLive('без змін, перевірено о '+hm()); return; }
  await useBook(spikeBook(parseCsv(txt),sig),EXN[MY.ex]+' · MoonSpikeStats');
  setLive('оновлено о '+hm()+' · остання подія '+(LAST?fDT(LAST.last):'—'));
}
// ---------- Готові дані з сервера (GitHub Actions → гілка moonstats-data) ----------
// Сервер сам качає таблицю, розбирає і шифрує ключем сайту. Браузер вантажить лише
// маленькі бінарні файли й тримає їх у кеші, тож відкривається одразу.
const DATA_BASE='https://raw.githubusercontent.com/mysakmarco/stats/moonstats-data/';
async function fetchBin(url){ const r=await fetch(url,{cache:'no-store'}); if(!r.ok) throw new Error('HTTP '+r.status); return new Uint8Array(await r.arrayBuffer()); }
async function cachedBin(url){
  let c=null;
  try{ c=await caches.open('moonstats-v1'); const hit=await c.match(url); if(hit) return new Uint8Array(await hit.arrayBuffer()); }catch(e){ c=null; }
  const r=await fetch(url); if(!r.ok) throw new Error('HTTP '+r.status);
  const b=await r.arrayBuffer();
  if(c){ try{ const base=url.split('?')[0]; for(const k of await c.keys()){ if(k.url.split('?')[0]===base&&k.url!==url) await c.delete(k); } await c.put(url,new Response(b.slice(0))); }catch(e){} }
  return new Uint8Array(b);
}
async function unseal(u8){
  if(!KEY) throw new Error('немає ключа');
  if(u8[0]!==77||u8[1]!==83||u8[2]!==49) throw new Error('невідомий формат даних');
  const pt=await crypto.subtle.decrypt({name:'AES-GCM',iv:u8.slice(3,15)},KEY,u8.slice(15));
  const out=new Blob([pt]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(out).arrayBuffer());
}
function decodeTab(u){
  const hl=new DataView(u.buffer,u.byteOffset,u.byteLength).getUint32(0,true);
  const H=JSON.parse(new TextDecoder().decode(u.subarray(4,4+hl)));
  let base=4+hl; base+=(8-base%8)%8;
  const C={}; for(const c of H.cols) C[c.key]=c;
  const raw=(c,T)=>new T(u.buffer.slice(u.byteOffset+base+c.off,u.byteOffset+base+c.off+c.len));
  const nums=c=>{ const n=H.n, out=new Array(n);
    if(c.dec<0){ const a=raw(c,Float64Array); for(let i=0;i<n;i++) out[i]=Number.isNaN(a[i])?null:a[i]; }
    else { const a=raw(c,Int32Array), k=10**c.dec; for(let i=0;i<n;i++) out[i]=a[i]===-2147483648?null:a[i]/k; }
    return out; };
  const td_=raw(C.t,Int32Array), ci=raw(C.c,C.c.w===4?Uint32Array:Uint16Array), li=raw(C.l,Uint16Array), si=raw(C.s,Uint16Array);
  const sp=nums(C.sp), rb=nums(C.rb), X=H.xcols.map((_,j)=>nums(C['x'+j]));
  const cu=H.coins.map(c=>c.toUpperCase());
  const ev=new Array(H.n); let t=0;
  for(let i=0;i<H.n;i++){ t+=td_[i]; const x=new Array(X.length); for(let j=0;j<X.length;j++) x[j]=X[j][i];
    ev[i]={t:t*1000,coin:H.coins[ci[i]],cu:cu[ci[i]],side:H.sides[si[i]],lev:(parseFloat(String(H.levs[li[i]]??'').replace(',','.'))>0?H.levs[li[i]]:''),sp:sp[i],rb:rb[i],x}; }
  return {ev,bad:H.bad,xcols:H.xcols};
}
async function openServer(idx,ex){
  const sig=idx.tabs.map(t=>t.h).join(',');
  const book={server:true,sig,sheets:idx.tabs.map(t=>({name:t.name})),
    loadTab:async name=>{ const t=idx.tabs.find(x=>x.name===name); return decodeTab(await unseal(await cachedBin(DATA_BASE+ex+'/'+t.file+'?h='+t.h))); }};
  await useBook(book,EXN[ex]+' · дані з сервера');
}
async function refreshServer(MY){
  const idx=JSON.parse(td.decode(await unseal(await fetchBin(DATA_BASE+MY.ex+'/index.bin?_t='+Date.now()))));
  if(SRC!==MY) return;
  const ch=idx.changed?' · дані змінились о '+new Date(idx.changed).toLocaleTimeString('uk-UA',{hour:'2-digit',minute:'2-digit'}):'';
  if(BOOK&&BOOK.server&&BOOK.sig===idx.tabs.map(t=>t.h).join(',')){ setLive('без змін, перевірено о '+hm()+ch); return; }
  try{ localStorage.setItem('moonstats_idx_'+MY.ex,JSON.stringify(idx)); }catch(e){}
  await openServer(idx,MY.ex);
  setLive('оновлено о '+hm()+ch+' · остання подія '+(LAST?fDT(LAST.last):'—'));
}
document.getElementById('linkfile').onclick=async()=>{
  if(!window.showOpenFilePicker){ toast('Цей браузер не вміє підв\'язувати файл'); return; }
  try{
    const [h]=await window.showOpenFilePicker({types:[{description:'Excel',accept:{'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet':['.xlsx']}}],multiple:false});
    SRC={type:'handle',handle:h,lastMod:null}; startLive(); await refreshNow(true);
  }catch(e){ if(e.name!=='AbortError') toast('Не вдалося: '+e.message); }
};
document.getElementById('gsbtn').onclick=()=>{ const b=document.getElementById('gsbox'); b.style.display=b.style.display==='none'?'':'none'; try{ document.getElementById('gsurl').value=VAULT.urls[EXCH]||''; }catch(e){} };
document.getElementById('gsclose').onclick=()=>document.getElementById('gsbox').style.display='none';
document.getElementById('gsgo').onclick=async()=>{
  const raw=document.getElementById('gsurl').value; const url=gsToUrl(raw); if(!url){toast('Встав посилання');return;}
  if(document.getElementById('gsspike').checked){ // MoonSpikeStats: одне посилання для всіх бірж
    VAULT.urls.spike=raw;
    if(KEY){ try{ const box=await seal(KEY,{url:raw}); localStorage.setItem('moonstats_ex_spike',JSON.stringify(box));
      const g=document.getElementById('gsex'); g.style.display='';
      g.innerHTML='MoonSpikeStats збережено зашифрованим у цьому браузері. Щоб він працював на всіх пристроях, скопіюй цей рядок і надішли Claude (пароля в ньому немає): <button id="gsexcp">Копіювати</button><pre style="white-space:pre-wrap;word-break:break-all;font:11px var(--mono)">'+esc(JSON.stringify({ex:'spike',box}))+'</pre>';
      document.getElementById('gsexcp').onclick=()=>copy(JSON.stringify({ex:'spike',box}));
    }catch(e){} }
    setExchange(EXCH,true); return;
  }
  VAULT.urls[EXCH]=raw;
  if(EXCH!=='binance'&&KEY){ // посилання іншої біржі: шифруємо ключем сайту і зберігаємо в цьому браузері
    try{ const box=await seal(KEY,{url:raw}); localStorage.setItem('moonstats_ex_'+EXCH,JSON.stringify(box));
      const g=document.getElementById('gsex'); g.style.display='';
      g.innerHTML='Посилання збережено зашифрованим у цьому браузері. Щоб '+EXN[EXCH]+' працював на всіх пристроях, скопіюй цей рядок і надішли Claude (пароля в ньому немає): <button id="gsexcp">Копіювати</button><pre style="white-space:pre-wrap;word-break:break-all;font:11px var(--mono)">'+esc(JSON.stringify({ex:EXCH,box}))+'</pre>';
      document.getElementById('gsexcp').onclick=()=>copy(JSON.stringify({ex:EXCH,box}));
    }catch(e){}
  }
  SRC={type:'url',url}; startLive(); await refreshNow(true);
  if(BOOK&&FILE==='Google Sheets') document.getElementById('gsbox').style.display='none';
};
document.getElementById('refresh').onclick=()=>refreshNow(true);
document.getElementById('unlink').onclick=()=>{ stopLive(); toast('Відв\'язано'); };
document.getElementById('every').onchange=()=>{ if(SRC) startLive(); };
// автопідключення Google Sheets, якщо посилання вже збережене
document.getElementById('file').onchange=e=>openFile(e.target.files[0]);
const drop=document.body;
drop.addEventListener('dragover',e=>{e.preventDefault();document.getElementById('drop').classList.add('over');});
drop.addEventListener('dragleave',()=>document.getElementById('drop').classList.remove('over'));
drop.addEventListener('drop',e=>{e.preventDefault();document.getElementById('drop').classList.remove('over');openFile(e.dataTransfer.files[0]);});
let deb; const later=f=>{clearTimeout(deb);deb=setTimeout(f,250);};
document.getElementById('smin').oninput=e=>later(()=>{const v=parseFloat(String(e.target.value).replace(',','.')); if(Number.isFinite(v)){S.spike[TAB]=v;saveSettings();render();}});
document.getElementById('smax').oninput=e=>later(()=>{const v=parseFloat(String(e.target.value).replace(',','.')); S['smax_'+TAB]=Number.isFinite(v)?v:0; saveSettings(); render();});
// повзунок періоду: 1…N днів, крайнє праве положення = «Все»
function tabSpanDays(){ const c=CACHE[TAB]; if(!c||!c.ev.length) return 60; let mn=Infinity,mx=-Infinity; for(const e of c.ev){ if(e.t<mn) mn=e.t; if(e.t>mx) mx=e.t; } return Math.max(1,Math.ceil((mx-mn)/DAY)); }
const DTICKS=[1,3,7,10,14,21,30,45,60,90];
function dTicks(span){ return DTICKS.filter(d=>d<span).concat([span+1]); } // span+1 = «Все»
function syncSlider(){
  const sl=document.getElementById('dslider'), lb=document.getElementById('dlabel'); if(!sl) return;
  const span=tabSpanDays(); sl.max=span+1;
  const d=+S.days||0; sl.value=(d<=0||d>span)?span+1:d;
  lb.textContent=(+sl.value>span)?'Все':sl.value+' дн.';
  const ticks=dTicks(span), pos=v=>((v-1)/(span))*100;
  document.getElementById('dticks').innerHTML=ticks.map(v=>`<option value="${v}"></option>`).join('');
  const mk=document.getElementById('dmarks');
  mk.innerHTML=ticks.map(v=>`<span data-v="${v}" class="${+sl.value===v?'on':''}" style="left:${pos(v)}%">${v>span?'Все':v}</span>`).join('');
  mk.querySelectorAll('span').forEach(el=>el.onclick=()=>{ sl.value=el.dataset.v; sl.oninput({target:sl}); sl.onchange&&sl.onchange(); });
}
document.getElementById('dslider').oninput=e=>{
  const sl=e.target, span=tabSpanDays(); let v=+sl.value;
  // «прилипання» до позначок: якщо поруч (±2 дні або ±3% шкали) — стає точно на позначку
  const tol=Math.max(2,Math.round(span*0.03));
  let best=null; for(const t of dTicks(span)){ if(Math.abs(t-v)<=tol&&(best==null||Math.abs(t-v)<Math.abs(best-v))) best=t; }
  if(best!=null&&best!==v){ v=best; sl.value=v; }
  const days=v>span?0:v;
  document.getElementById('dlabel').textContent=days?days+' дн.':'Все';
  document.querySelectorAll('#dmarks span').forEach(el=>el.classList.toggle('on',+el.dataset.v===v));
  later(()=>{ S.days=days; saveSettings(); render(); });
};
document.getElementById('minn').oninput=e=>later(()=>{const v=parseInt(e.target.value,10); if(v>=1){S.minN=v;saveSettings();render();}});
document.getElementById('coinq').oninput=()=>later(render);
document.getElementById('copymd').onclick=copyMarkdown;
document.getElementById('reset').onclick=()=>{const keep=S.tlPresets; S=structuredClone(DEF); if(keep) S.tlPresets=keep;saveSettings();buildSettings();syncControls();render();};
document.addEventListener('keydown',e=>{if(e.key==='Escape') document.getElementById('modal').style.display='none';});
if(typeof DecompressionStream==='undefined'){ document.getElementById('empty').innerHTML='<span class="neg">Цей браузер застарий: потрібен Chrome, Edge або Firefox свіжої версії.</span>'; }


// ================= Вхід за паролем (сайт) =================
let VAULT={settings:null,urls:{}}, KEY=null, LOGCFG=null;
// ---------- Біржі: у кожної своя таблиця ----------
// біржі, які підтримує MoonBot
const EXN={binance:'Binance',bybit:'Bybit',okx:'OKX',bitget:'Bitget',gate:'Gate',htx:'HTX',hyperliquid:'Hyperliquid'};
document.getElementById('exbar').insertAdjacentHTML('beforeend',Object.entries(EXN).map(([k,v])=>`<button data-ex="${k}"><img src="logos/${k}.png" alt="" width="22" height="22">${v}</button>`).join(''));
let EXCH=(()=>{ try{ const x=localStorage.getItem('moonstats_ex'); return EXN[x]?x:'binance'; }catch(e){ return 'binance'; } })();
function paintEx(){ document.querySelectorAll('#exbar button').forEach(b=>{ const on=b.dataset.ex===EXCH; b.classList.toggle('on',on);
  if(on){ const c=getComputedStyle(b).getPropertyValue('--ex').trim(); if(c) document.documentElement.style.setProperty('--exc',c); } }); }
function setExchange(ex,first){
  if(!EXN[ex]) return; const changed=ex!==EXCH; EXCH=ex; paintEx();
  try{ localStorage.setItem('moonstats_ex',ex); }catch(e){}
  if(!KEY) return;
  if(changed||first){
    stopLive(); BOOK=null; CACHE={}; LAST=null;
    document.getElementById('app').style.display='none'; document.getElementById('empty').style.display='';
    document.getElementById('fname').textContent='';
  }
  // одна таблиця MoonSpikeStats на всі біржі: беремо з неї аркуш обраної біржі
  if(VAULT.urls.spike){
    document.getElementById('gsex').style.display='none'; document.getElementById('gsbox').style.display='none';
    document.getElementById('empty').textContent='Завантажую '+EXN[ex]+' з MoonSpikeStats...';
    SRC={type:'spike',ex,url:VAULT.urls.spike}; startLive(); refreshNow(true); return;
  }
  const raw=VAULT.urls[ex], g=document.getElementById('gsex');
  if(!raw){
    document.getElementById('empty').textContent='Для '+EXN[ex]+' ще немає таблиці. Встав посилання на опубліковану таблицю '+EXN[ex]+' (як .xlsx) у полі вгорі й натисни «Підключити».';
    document.getElementById('gsbox').style.display=''; document.getElementById('gsurl').value='';
    g.style.display=''; g.innerHTML='<b>'+EXN[ex]+':</b> посилання ще не задано.'; return;
  }
  g.style.display='none'; document.getElementById('gsbox').style.display='none';
  document.getElementById('empty').textContent='Завантажую таблицю '+EXN[ex]+'...';
  // спершу готові дані з сервера (GitHub Actions), таблиця напряму — лише запасний варіант
  const my=SRC={type:'srv',ex,url:gsToUrl(raw)}; startLive();
  let cached=null; try{ cached=JSON.parse(localStorage.getItem('moonstats_idx_'+ex)||'null'); }catch(e){}
  if(cached&&cached.tabs) openServer(cached,ex).catch(()=>{}).then(()=>{ if(SRC===my) refreshNow(true); });
  else refreshNow(true);
}
document.querySelectorAll('#exbar button').forEach(b=>b.onclick=()=>{ if(b.dataset.ex!==EXCH) setExchange(b.dataset.ex); });
paintEx();
const te=new TextEncoder(), td=new TextDecoder();
const b64=u=>btoa(String.fromCharCode(...u));
const unb64=s=>Uint8Array.from(atob(s),c=>c.charCodeAt(0));
async function deriveKey(pw,salt){
  const base=await crypto.subtle.importKey('raw',te.encode(pw),'PBKDF2',false,['deriveKey']);
  return crypto.subtle.deriveKey({name:'PBKDF2',salt,iterations:310000,hash:'SHA-256'},base,{name:'AES-GCM',length:256},true,['encrypt','decrypt']);
}
async function seal(key,obj){ const iv=crypto.getRandomValues(new Uint8Array(12)); const ct=new Uint8Array(await crypto.subtle.encrypt({name:'AES-GCM',iv},key,te.encode(JSON.stringify(obj)))); return {iv:b64(iv),ct:b64(ct)}; }
async function open_(key,box){ const pt=await crypto.subtle.decrypt({name:'AES-GCM',iv:unb64(box.iv)},key,unb64(box.ct)); return JSON.parse(td.decode(pt)); }
function persist(){ try{ localStorage.setItem('moonstats_site',JSON.stringify(VAULT.settings)); }catch(e){} }
const KEYSTORE='moonstats_site_key';
function storedKey(){ try{ return sessionStorage.getItem(KEYSTORE)||localStorage.getItem(KEYSTORE); }catch(e){ return null; } }
function forgetKey(){ try{ sessionStorage.removeItem(KEYSTORE); localStorage.removeItem(KEYSTORE); }catch(e){} }
async function tryKey(key){
  const cfg=await open_(key,window.MOON_CFG);
  if(!cfg||!cfg.url) throw new Error('bad');
  KEY=key; VAULT.urls={binance:cfg.url}; LOGCFG=cfg.log&&cfg.k?{u:cfg.log,k:cfg.k}:null;
  try{ VAULT.settings=JSON.parse(localStorage.getItem('moonstats_site')||'null'); }catch(e){ VAULT.settings=null; }
  // таблиці інших бірж: спершу з config.js (MOON_CFG_EX, для всіх пристроїв), інакше збережене в цьому браузері
  for(const ex of Object.keys(EXN)){ if(ex==='binance') continue;
    let box=(window.MOON_CFG_EX||{})[ex]; if(cfg[ex]) { VAULT.urls[ex]=cfg[ex]; continue; }
    if(!box){ try{ box=JSON.parse(localStorage.getItem('moonstats_ex_'+ex)||'null'); }catch(e){} }
    if(box){ try{ const o=await open_(key,box); if(o&&o.url) VAULT.urls[ex]=o.url; }catch(e){} } }
  // MoonSpikeStats (одна таблиця для всіх бірж): з config.js або збережене в цьому браузері
  if(cfg.spike) VAULT.urls.spike=cfg.spike;
  else {
    let box=(window.MOON_CFG_EX||{}).spike;
    if(!box){ try{ box=JSON.parse(localStorage.getItem('moonstats_ex_spike')||'null'); }catch(e){} }
    if(box){ try{ const o=await open_(key,box); if(o&&o.url) VAULT.urls.spike=o.url; }catch(e){} }
  }
}
const NAMEKEY='moonstats_name';
function getName(){ try{ return localStorage.getItem(NAMEKEY)||''; }catch(e){ return ''; } }
function tabId(){ try{ let t=sessionStorage.getItem('moonstats_tab'); if(!t){ t=Math.random().toString(36).slice(2,10); sessionStorage.setItem('moonstats_tab',t); } return t; }catch(e){ return 'x'; } }
function device(){
  const ua=navigator.userAgent;
  const os=/Android/i.test(ua)?'Android':/iPhone|iPad|iPod/i.test(ua)?'iOS':/Windows/i.test(ua)?'Windows':/Mac OS X/i.test(ua)?'Mac':/Linux/i.test(ua)?'Linux':'?';
  const mob=/Mobi|Android|iPhone|iPad/i.test(ua)?'телефон':'ПК';
  const m=ua.match(/(Edg|OPR|YaBrowser|Firefox|Chrome|Version)\/(\d+)/);
  const br=m?(({Edg:'Edge',OPR:'Opera',YaBrowser:'Yandex',Version:'Safari'})[m[1]]||m[1])+' '+m[2]:'?';
  return {d:mob+', '+os, b:br, s:screen.width+'x'+screen.height};
}
function ping(ev){
  if(!LOGCFG) return;
  try{
    const q=new URLSearchParams(Object.assign({k:LOGCFG.k,n:getName()||'?',e:ev,i:tabId()},device()));
    fetch(LOGCFG.u+'?'+q.toString(),{mode:'no-cors',cache:'no-store'}).catch(()=>{});
  }catch(e){}
}
let hbT=null;
function startHeartbeat(){
  clearInterval(hbT);
  hbT=setInterval(()=>{ if(document.visibilityState==='visible') ping('онлайн'); },4*60000);
  document.addEventListener('visibilitychange',()=>{ if(document.visibilityState==='visible') ping('онлайн'); });
}
function afterUnlock(ev){
  document.getElementById('lock').style.display='none';
  document.getElementById('shell').style.display='';
  S=loadSettings(); buildSettings();
  setExchange(EXCH,true);
  const who=document.getElementById('whoami'); if(who) who.textContent=getName()||'?';
  let first=false; try{ first=!sessionStorage.getItem('moonstats_logged'); sessionStorage.setItem('moonstats_logged','1'); }catch(e){}
  if(ev==='вхід'||first) ping(ev==='вхід'?'вхід':'повернення'); else ping('онлайн');
  startHeartbeat();
}
async function initLock(){
  const L=document.getElementById('lock'), msg=document.getElementById('lmsg');
  document.getElementById('lpw2').style.display='none';
  if(!window.MOON_CFG||!window.MOON_CFG.ct){
    L.style.display='flex';
    document.getElementById('ltitle').textContent='Сайт ще не налаштовано: поклади поруч файл config.js, створений на сторінці setup.html.';
    document.getElementById('lform').querySelectorAll('input,button,label').forEach(e=>e.style.display='none');
    return;
  }
  const SALT=unb64(window.MOON_CFG.salt);
  const k=storedKey();
  if(k){ try{ await tryKey(await crypto.subtle.importKey('raw',unb64(k),{name:'AES-GCM'},true,['encrypt','decrypt'])); return afterUnlock('повернення'); }catch(e){ forgetKey(); } }
  L.style.display='flex'; document.getElementById('ltitle').textContent='Введи своє ім\'я і пароль';
  const nm=document.getElementById('lname'); nm.style.display=''; nm.value=getName(); (nm.value?document.getElementById('lpw'):nm).focus();
  document.getElementById('lform').onsubmit=async ev=>{
    ev.preventDefault(); msg.textContent='Перевіряю...';
    const pw=document.getElementById('lpw').value;
    const nmv=document.getElementById('lname').value.trim();
    if(!nmv){ msg.textContent='Вкажи ім\'я'; document.getElementById('lname').focus(); return; }
    try{ localStorage.setItem(NAMEKEY,nmv.slice(0,40)); }catch(e){}
    try{ await tryKey(await deriveKey(pw,SALT)); }
    catch(e){ msg.textContent='Невірний пароль'; document.getElementById('lpw').select(); return; }
    const raw=b64(new Uint8Array(await crypto.subtle.exportKey('raw',KEY)));
    try{ sessionStorage.setItem(KEYSTORE,raw); if(document.getElementById('lrem').checked) localStorage.setItem(KEYSTORE,raw); }catch(e){}
    document.getElementById('lpw').value=''; msg.textContent='';
    afterUnlock('вхід');
  };
}
document.getElementById('lockbtn').onclick=()=>{ forgetKey(); location.reload(); };
initLock();
