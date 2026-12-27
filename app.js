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
// регулярки для attr() створюються один раз на ім'я атрибута (раніше — двічі на кожну клітинку)
const ATTR_RE={};
function attr(s,k){ const R=ATTR_RE[k]||(ATTR_RE[k]=[new RegExp('(?:^|\\s)(?:\\w+:)?'+k+'\\s*=\\s*"([^"]*)"'),new RegExp('(?:^|\\s)(?:\\w+:)?'+k+"\\s*=\\s*'([^']*)'")]); const m=R[0].exec(s)||R[1].exec(s); return m?unesc(m[1]):null; }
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
    // швидкий шлях для типового запису Google/Excel: r="A2" [s="3"] [t="s"] і <v>…</v> без вкладених тегів
    const FAST=/^\s+r="([A-Z]+)(\d+)"(?:\s+s="\d+")?(?:\s+t="(\w+)")?\s*$/;
    while((m=re.exec(xml))){
      const a=m[1], inner=m[2]||'';
      const fm=FAST.exec(a);
      let row, col, t;
      if(fm){ const L=fm[1]; col=0; for(let k=0;k<L.length;k++) col=col*26+(L.charCodeAt(k)-64); col--; row=+fm[2]-1; t=fm[3]||'n'; }
      else {
        const r=attr(a,'r');
        if(r){ const mm=/^([A-Z]+)(\d+)$/i.exec(r); col=0; for(const ch of mm[1].toUpperCase()) col=col*26+(ch.charCodeAt(0)-64); col--; row=+mm[2]-1; }
        else { row=autoRow; col=(rows[row]||[]).length; }
        t=attr(a,'t')||'n';
      }
      autoRow=row;
      if(wantRows && row>=wantRows) break;
      let v=null;
      const vm=inner.length>7&&inner.startsWith('<v>')&&inner.endsWith('</v>')&&inner.indexOf('<',3)===inner.length-4?[inner,inner.slice(3,-4)]:/<(?:\w+:)?v>([\s\S]*?)<\/(?:\w+:)?v>/.exec(inner);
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
// швидкий шлях для «дд.мм.рррр гг:хх[:сс]» (формат MoonSpikeStats) — той самий результат, без регулярок
const d2=(s,i)=>{ const a=s.charCodeAt(i)-48, b=s.charCodeAt(i+1)-48; return a>=0&&a<=9&&b>=0&&b<=9?a*10+b:-1; };
function parseDtFast(s){
  const L=s.length; if((L!==16&&L!==19)||s.charCodeAt(2)!==46||s.charCodeAt(5)!==46||s.charCodeAt(10)!==32||s.charCodeAt(13)!==58||(L===19&&s.charCodeAt(16)!==58)) return undefined;
  const d=d2(s,0), mo=d2(s,3), y1=d2(s,6), y2=d2(s,8), h=d2(s,11), mi=d2(s,14), se=L===19?d2(s,17):0;
  if(d<0||mo<0||y1<0||y2<0||h<0||mi<0||se<0) return undefined;
  const y=y1*100+y2; if(y<=1900) return undefined;
  if(mo<1||mo>12||d<1||d>31||h>23||mi>59) return null;
  return Date.UTC(y,mo-1,d,h,mi,se);
}
function parseDt(v){
  if(v==null||v==='') return null;
  if(typeof v==='number'){ if(v>20000&&v<100000) return Math.round((v-25569)*DAY/1000)*1000; return null; }
  if(typeof v==='string'){ const f=parseDtFast(v); if(f!==undefined) return f; }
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
  if(typeof v==='string'&&/^-?\d+(?:,\d+)?%?$/.test(v)){ const f=Number(v.replace('%','').replace(',','.')); return Number.isFinite(f)?f:null; }
  const t=String(v).replace(/%/g,'').replace(/,/g,'.').replace(/\s+/g,'').replace(/−/g,'-');
  if(t==='') return null; const f=Number(t); return Number.isFinite(f)?f:null;
}
const pad=x=>String(x).padStart(2,'0');
const fDT=t=>{const d=new Date(t);return `${pad(d.getUTCDate())}.${pad(d.getUTCMonth()+1)}.${d.getUTCFullYear()} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`};
const fD=t=>{const d=new Date(t);return `${pad(d.getUTCDate())}.${pad(d.getUTCMonth()+1)}.${d.getUTCFullYear()}`};
const fHM=t=>{const d=new Date(t);return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`};

// ================= Налаштування =================
const DEF={
  dateFrom:'', cutFrom:'2026-08-22 08:07:00', cutTo:'2026-08-22 08:43:59',
  exclude:'Test_Program,MITOUSDT,PTBUSDT,SGCUSDT',
  negT:0, g0T:0, good:25, g35T:35, g50T:50, k:3, m:0.5,
  minN:5, top:20, days:10, side:'all',
  spike:{Events:4,_other:0.5},
  // стандартний набір колонок: Плече, N, <0%, ≥0%, ≥25%, ≥35%, ≥50%, Форма, Long %, Short %
  hideCols:['ds','med','cv','min','e','pnl','pnla'], showCols:[], colv:2
};
const SET_FIELDS=[
  // «Дані з дати», «Вирізати шматок», «Виключені монети» прибрано з панелі; діють збережені значення (за замовчуванням — DEF)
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
// 27.12.2026: додаткові параметри (COL_EXT) один раз ховаються і в збережених налаштуваннях; далі діє вибір у панелі колонок
function colMigrate(s){ if(s.colv>=2) return s; return Object.assign({},s,{colv:2,showCols:[],hideCols:[...new Set([...(s.hideCols||[]),...DEF.hideCols])]}); }
function loadSettings(){ try{ const s=VAULT.settings?colMigrate(VAULT.settings):null; if(s) return Object.assign(structuredClone(DEF),s,s.dateFrom==='2026-06-01'?{dateFrom:''}:{},{spike:Object.assign({},DEF.spike,s.spike||{})}); }catch(e){} return structuredClone(DEF); }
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
function xSel(){ return []; } // «Доп. метрики» (інші колонки аркуша) прибрано з таблиці й панелі колонок 27.12.2026
async function loadTab(name){
  if(CACHE[name]) return CACHE[name];
  if(BOOK&&BOOK.server) return CACHE[name]=await BOOK.loadTab(name);
  if(BOOK&&BOOK.tabCols){ const cols=await BOOK.tabCols(name); (BOOK.cols||(BOOK.cols={}))[name]=cols; return CACHE[name]=colsToTab(cols); }
  return CACHE[name]=colsToTab(rowsToTabCols(await BOOK.readSheet(name),name));
}
// ---------- Колонковий формат подій: його готує фоновий потік (Web Worker) і він же йде в кеш ----------
// t/sp/rb — Float64Array, монета/сторона/плече — індекси в словники, доп. метрики — Float64Array (NaN = порожньо).
function makeCols(nx){
  const T=[],SP=[],RB=[],C=[],SD=[],L=[],X=Array.from({length:nx},()=>[]);
  const coins=[],sides=[],levs=[],cm=new Map(),sm=new Map(),lm=new Map();
  const idx=(m,arr,v)=>{ let i=m.get(v); if(i===undefined){ i=arr.length; arr.push(v); m.set(v,i); } return i; };
  return {push(t,coin,side,lev,sp,rb,xs){ T.push(t); SP.push(sp); RB.push(rb); C.push(idx(cm,coins,coin)); SD.push(idx(sm,sides,side)); L.push(idx(lm,levs,lev)); for(let j=0;j<nx;j++) X[j].push(xs[j]==null?NaN:xs[j]); },
    done(bad,xcols){ fixCoins(coins,C,L,levs); return {n:T.length,bad,xcols:xcols||[],t:Float64Array.from(T),sp:Float64Array.from(SP),rb:Float64Array.from(RB),
      c:Uint32Array.from(C),s:Uint16Array.from(SD),l:Uint16Array.from(L),coins,sides,levs,x:X.map(a=>Float64Array.from(a))}; }};
}
// Старі рядки таблиці (до ~22.10.2026) мають зіпсовані назви: кожен байт UTF-8 ієрогліфа став «�»
// (币安人生USDT → 12×�+USDT). Відновлюємо за нормальною назвою з тих самих даних: та сама кількість
// байтів і той самий ASCII-хвіст; якщо кандидатів кілька — обираємо за найчастішим плечем.
function fixCoins(coins,C,L,levs){
  const R='\ufffd'; if(!coins.some(c=>c.includes(R))) return;
  const FIXC_KNOWN={'\ufffd\ufffd\ufffd\ufffd\ufffd\ufffdUSDT':'\u9f99\u867eUSDT'}; // 6 байтів: 龙虾 чи 牛来 → 龙虾 (07–22.10.2026)
  const u8len=s=>{ let n=0; for(const ch of s){ const k=ch.codePointAt(0); n+=k<128?1:k<2048?2:k<65536?3:4; } return n; };
  const skel=s=>s.replace(/[^\x00-\x7f]/g,''); // ASCII-частина (USDT тощо)
  const bytes=s=>u8len(s.replace(/[\x00-\x7f]/g,'')); // байти не-ASCII частини
  const lev=new Map(); if(C&&L) for(let i=0;i<C.length;i++){ let m=lev.get(C[i]); if(!m) lev.set(C[i],m=new Map()); m.set(L[i],(m.get(L[i])||0)+1); }
  const topLev=i=>{ const m=lev.get(i); if(!m) return null; let b=null,bn=-1; for(const [k,n] of m) if(n>bn){b=k;bn=n;} return levs?levs[b]:b; };
  const good=[]; coins.forEach((c,i)=>{ if(!c.includes(R)&&/[^\x00-\x7f]/.test(c)) good.push(i); });
  coins.forEach((c,i)=>{ if(!c.includes(R)) return;
    const n=(c.match(/\ufffd/g)||[]).length, sk=c.replace(/\ufffd/g,'');
    let cand=good.filter(j=>bytes(coins[j])===n&&skel(coins[j])===sk);
    if(cand.length>1){ const lv=topLev(i); const same=cand.filter(j=>topLev(j)===lv); if(same.length) cand=same; }
    // неоднозначні випадки, звірені вручну зі свічками Binance (спайки збігаються за часом і розміром)
    if(cand.length>1){ const k=FIXC_KNOWN[c]; const j=k&&cand.find(j=>coins[j]===k); if(j!=null) cand=[j]; }
    if(cand.length===1) coins[i]=coins[cand[0]]; });
}
function colsBuffers(C){ return [C.t.buffer,C.sp.buffer,C.rb.buffer,C.c.buffer,C.s.buffer,C.l.buffer,...C.x.map(a=>a.buffer)]; }
// нормалізація сторони й плеча — як і раніше, але один раз на кожне різне значення
function normSide(raw){ let side=raw.replace(/\s+/g,''); const sl=side.toLowerCase(); if(sl==='long') side='Long'; else if(sl==='short') side='Short'; return side; }
function normLev(raw){ let lev=raw.trim().replace(/x$/i,''); if(!(parseFloat(lev.replace(',','.'))>0)) lev=''; return lev; }
function memo(f){ const m=new Map(); return k=>{ let v=m.get(k); if(v===undefined){ v=f(k); m.set(k,v); } return v; }; }
function colsToTab(C){
  fixCoins(C.coins,C.c,C.l,C.levs);
  const cu=C.coins.map(c=>c.toUpperCase()), nx=C.x.length, ev=new Array(C.n);
  for(let i=0;i<C.n;i++){ const ci=C.c[i]; const x=new Array(nx); for(let j=0;j<nx;j++){ const v=C.x[j][i]; x[j]=v!==v?null:v; }
    ev[i]={t:C.t[i],coin:C.coins[ci],cu:cu[ci],side:C.sides[C.s[i]],lev:C.levs[C.l[i]],sp:C.sp[i],rb:C.rb[i],x}; }
  return {ev,bad:C.bad,xcols:C.xcols};
}
function rowsToTabCols(rows,name){
  let hi=-1; for(let i=0;i<Math.min(rows.length,20);i++){ if((rows[i]||[]).some(c=>String(c??'').trim().toLowerCase()==='coin')){hi=i;break;} }
  if(hi<0) throw new Error(`На аркуші ${name} немає рядка заголовків (Date, Coin, ...)`);
  const h=rows[hi].map(c=>String(c??'').trim().toLowerCase());
  const f=p=>h.findIndex(x=>x&&x.startsWith(p));
  const ci={d:f('date'),c:f('coin'),l:f('leverage'),s:f('side'),sp:f('spike'),rb:f('rollback')};
  for(const [k,n] of [['d','Date'],['c','Coin'],['s','Side'],['sp','SpikePercent'],['rb','RollbackPercent']]) if(ci[k]<0) throw new Error(`На аркуші ${name} немає колонки ${n}`);
  // додаткові метрики: усі інші колонки, крім Notes
  const core=new Set(Object.values(ci).filter(x=>x>=0));
  const xcols=[]; rows[hi].forEach((c,idx)=>{ const lab=String(c??'').trim(); if(!lab||core.has(idx)||/^notes?$/i.test(lab)) return; xcols.push({label:lab,idx,pct:/\(%\)\s*$/.test(lab)}); });
  const cols=makeCols(xcols.length); let bad=0; const SD=memo(normSide), LV=memo(normLev);
  for(let i=hi+1;i<rows.length;i++){
    const r=rows[i]; if(!r) continue;
    const coin=String(r[ci.c]??'').trim(); if(!coin) continue;
    const t=parseDt(r[ci.d]), sp=parsePct(r[ci.sp]), rb=parsePct(r[ci.rb]);
    if(t==null||sp==null||rb==null){bad++;continue;}
    cols.push(t,coin,SD(String(r[ci.s]??'')),ci.l>=0?LV(String(r[ci.l]??'')):'',sp,rb,xcols.map(c=>parseX(r[c.idx],c.pct)));
  }
  const C=cols.done(bad,xcols);
  // прибрати колонки без жодного числа (порожні/службові)
  const keep=xcols.map((c,j)=>!/^unnamed/i.test(c.label)&&C.x[j].some(v=>v===v));
  C.x=C.x.filter((_,j)=>keep[j]); C.xcols=xcols.filter((_,j)=>keep[j]);
  return C;
}
// події вкладки після базової очистки (дата, виключені монети, вирізаний шматок) — для пошуку inplay-монет (inplay.js)
let IPB={ref:null,key:'',ev:null};
function ipBase(name){ const raw=CACHE[name]; if(!raw) return null; const key=[S.exclude,S.dateFrom,S.cutFrom,S.cutTo].join('|');
  if(IPB.ref===raw&&IPB.key===key) return IPB.ev;
  const ex=S.exclude.split(',').map(x=>x.trim().toUpperCase()).filter(Boolean), from=parseDt(S.dateFrom), cf=parseDt(S.cutFrom), ct=parseDt(S.cutTo);
  const ev=raw.ev.filter(e=>!ex.some(x=>x===e.cu||x+'USDT'===e.cu)&&!(from!=null&&e.t<from)&&!(cf!=null&&ct!=null&&e.t>=cf&&e.t<=ct));
  IPB={ref:raw,key,ev}; return ev; }
function cleaned(name){
  const raw=CACHE[name]; const ex=S.exclude.split(',').map(x=>x.trim().toUpperCase()).filter(Boolean);
  const from=parseDt(S.dateFrom), cf=parseDt(S.cutFrom), ct=parseDt(S.cutTo);
  const ipSet=S.noinplay&&typeof ipFind==='function'?ipFind(ipBase(name)):null; let rmIp=0;
  // «Прибрати проливи» (S.noflush) — один перемикач для всього сайту; проливи шукає manual.js
  const fl=S.noflush&&typeof manFlushes==='function'; if(fl) manFlushes(); const flKeep=fl&&S.flalt?manFlKeep(raw.ev):null;
  let rmEx=0,rmOld=0,rmCut=0,rmFl=0,rmMk=0; const out=[];
  const mkOn=typeof mkHideSet==='function'&&mkHideSet().any, mkMemo=new Map(), exS=new Set(ex.flatMap(x=>[x,x+'USDT']));
  for(const e of raw.ev){
    if(fl&&manInFlush(e.t)&&!(flKeep&&flKeep.has(e))){rmFl++;continue;}
    if(mkOn&&mkHidden(e.coin,mkMemo)){rmMk++;continue;}
    if(ipSet&&ipSet.has(e.coin)){rmIp++;continue;}
    if(exS.has(e.cu)){rmEx++;continue;}
    if(from!=null&&e.t<from){rmOld++;continue;}
    if(cf!=null&&ct!=null&&e.t>=cf&&e.t<=ct){rmCut++;continue;}
    out.push(e);
  }
  return {ev:out,rmEx,rmOld,rmCut,rmFl,rmMk,rmIp,ipN:ipSet?ipSet.size:0,bad:raw.bad};
}

// ================= Метрики =================
// Великі вибірки: відкати мають 2 знаки після коми, тож замість сортування рахуємо, скільки разів трапилось кожне
// значення. Результат той самий, а на мільйонах подій у рази швидше. null — значення не підходять, рахує metrics().
function metricsBig(a){
  const n=a.length, q=new Int32Array(n); let lo=Infinity, hi=-Infinity;
  for(let i=0;i<n;i++){ const k=Math.round(a[i]*100); if(k/100!==a[i]) return null; q[i]=k; if(k<lo) lo=k; if(k>hi) hi=k; }
  if(!(hi-lo<4e6)) return null;
  const H=new Int32Array(hi-lo+1); for(let i=0;i<n;i++) H[q[i]-lo]++;
  const G=+S.good||0, NT=+S.negT||0, T0=+S.g0T||0, T35=+S.g35T||0, T50=+S.g50T||0;
  let sum=0,g0=0,g19=0,g35=0,g50=0,neg=0,mid=0;
  for(let i=0;i<H.length;i++){ const c=H[i]; if(!c) continue; const x=(i+lo)/100; sum+=c*x;
    if(x>=T0)g0+=c; if(x>=G)g19+=c; if(x>=T35)g35+=c; if(x>=T50)g50+=c; if(x<NT)neg+=c; else if(x<G)mid+=c; }
  const mean=sum/n; let ss=0; for(let i=0;i<H.length;i++){ const c=H[i]; if(c){ const d=(i+lo)/100-mean; ss+=c*d*d; } }
  const sd=Math.sqrt(ss/(n-1)), cv=mean>0?sd/mean:null, e=(g19-S.m*mid-S.k*neg)/n;
  // значення на місцях j (за зростанням) — одним проходом
  const hs=[.25,.5,.75].map(p=>(n-1)*p), need=[...new Set(hs.flatMap(h=>[Math.floor(h),Math.min(n-1,Math.floor(h)+1)]))].sort((x,y)=>x-y), at=new Map();
  { let cum=0,j=0; for(let i=0;i<H.length&&j<need.length;i++){ cum+=H[i]; while(j<need.length&&need[j]<cum) at.set(need[j++],(i+lo)/100); } }
  const pq=h=>{ const l=Math.floor(h); return l+1<n?at.get(l)+(at.get(l+1)-at.get(l))*(h-l):at.get(l); };
  const med=n%2?at.get((n-1)/2):(at.get(n/2-1)+at.get(n/2))/2;
  return {n,mean,med,cv,g0,g19,g35,g50,neg,mid,min:lo/100,e,max:hi/100,p25:pq(hs[0]),p75:pq(hs[2])};
}
function metrics(a){
  if(a.length>3000){ const b=metricsBig(a); if(b) return b; }
  // Float64Array.sort — числове сортування без функції-порівняння (у рази швидше на 100k+ подій)
  const n=a.length; const v=Float64Array.from(a).sort();
  const mean=v.reduce((s,x)=>s+x,0)/n;
  const med=n%2?v[(n-1)/2]:(v[n/2-1]+v[n/2])/2;
  const sd=n>1?Math.sqrt(v.reduce((s,x)=>s+(x-mean)**2,0)/(n-1)):0;
  const cv=n>1&&mean>0?sd/mean:null;
  const G=+S.good||0, NT=+S.negT||0, T0=+S.g0T||0, T35=+S.g35T||0, T50=+S.g50T||0;
  let g0=0,g19=0,g35=0,g50=0,neg=0,gm=0; for(const x of v){ if(x>=T0)g0++; if(x>=G)g19++; if(x>=T35)g35++; if(x>=T50)g50++; if(x<NT)neg++; else if(x<G)gm++; }
  const mid=gm;
  const e=(g19-S.m*mid-S.k*neg)/n;
  const pq=q=>{ const h=(n-1)*q, lo=Math.floor(h); return lo+1<n?v[lo]+(v[lo+1]-v[lo])*(h-lo):v[lo]; };
  return {n,mean,med,cv,g0,g19,g35,g50,neg,mid,min:v[0],e,max:v[n-1],p25:pq(.25),p75:pq(.75)};
}
// нижня межа 95% довірчого інтервалу Вілсона для частки k/n — «надійна частка»: штрафує малі вибірки
function wilson(k,n){ if(!n) return 0; const z=1.96, p=k/n, z2=z*z; return Math.max(0,(p+z2/(2*n)-z*Math.sqrt(p*(1-p)/n+z2/(4*n*n)))/(1+z2/n)); }
// додаткові методи по подіях монети (хронологічно): profit factor, Sharpe, просадка, серія мінусів, свіжа форма, частота
function advStats(es,spanDays,sorted){
  const a=sorted?es:es.slice().sort((x,y)=>x.t-y.t), n=a.length, G=+S.good||0, NT=+S.negT||0;
  let win=0,loss=0,sum=0,sum2=0,cum=0,peak=0,dd=0,ser=0,cur=0,sp=0;
  for(const e of a){ const v=netPct(e); if(v>0) win+=v; else loss-=v; sum+=v; sum2+=v*v; cum+=v; if(cum>peak) peak=cum; if(cum-peak<dd) dd=cum-peak;
    if(e.rb<NT){ cur++; if(cur>ser) ser=cur; } else cur=0; sp+=e.sp; }
  const mean=sum/n, sd=n>1?Math.sqrt(Math.max(0,(sum2-n*mean*mean)/(n-1))):0;
  const r=a.slice(-10);
  return {pf:loss>0?win/loss:(win>0?Infinity:null), sh:sd>0?mean/sd:null, dd, ser, rec:{k:r.filter(e=>e.rb>=G).length,n:r.length}, freq:n/Math.max(spanDays,1/24), spm:sp/n};
}
const P=(k,n)=>`${Math.round(100*k/n)}% (${k})`;
// клітинка «частка (кількість)»: текст той самий, що в P(), але кількість приглушена,
// а фон підсвічено пропорційно частці (зелений — добрі відкати, червоний — мінуси)
const HEAT_KEY='moonstats_heat';
let HEAT=(()=>{ try{ return localStorage.getItem(HEAT_KEY)!=='0'; }catch(e){ return true; } })();
function hcell(k,n,cls,bad){
  // мінуси (відкат < порогу): такий самий м'який фон, як зелений, лише червоний. Частка мінусів зазвичай мала,
  // тому шкала крутіша: ~22% мінусів дає таку саму насиченість, як ~90% у зелених колонках
  if(bad){ const s=n?100*k/n:0, h=HEAT&&k>0, a=Math.min(38,Math.max(5,Math.round(s*1.6)));
    return `<td class="${h?'hb':(cls||'')}"${h?` style="--a:${a}%"`:''}>${Math.round(100*k/n)}%<span class="ct"> (${k})</span></td>`; }
  const a=n?k/n:0, h=HEAT&&k>0;
  return `<td class="${cls||''}${h?(bad?' hb':' ht'):''}"${h?` style="--a:${Math.max(4,Math.round(a*38))}%"`:''}>${Math.round(100*k/n)}%<span class="ct"> (${k})</span></td>`;
}
const COLGROUP={rank:'id',coin:'id',lev:'id',fm:'pct',n:'smp',freq:'smp',spm:'smp',med:'smp',mean:'smp',p25:'smp',p75:'smp',max:'smp',cv:'smp',neg:'pct',g0:'pct',g19:'pct',g35:'pct',g50:'pct',wil:'pct',rec:'pct',min:'res',e:'res',pnl:'res',pnla:'res',pf:'res',sh:'res',dd:'res',ser:'res',L:'side',S:'side',ds:'lim'};
const colGroupLabel=g=>({id:'',smp:'Вибірка',pct:'Частка подій з відкатом',res:'Ризик і результат',side:'Сторони',lim:'Ліміти',x:'Доп. метрики (медіана)'})[g]??'';
const p1=x=>x.toFixed(1).replace('.',',')+'%';
const sg=x=>(x<0?'−':'+')+Math.abs(x).toFixed(1).replace('.',',')+'%';
const sg2=x=>(x<-1e-9?'−':'+')+Math.abs(x).toFixed(2).replace('.',',');
const cvs=c=>c==null?'—':c.toFixed(2).replace('.',',');
const pfs=x=>x==null?'—':x===Infinity?'∞':x.toFixed(2).replace('.',',');
const f1=x=>x>=10?Math.round(x)+'':x.toFixed(1).replace('.',',');
// підказки до заголовків колонок
const COLTIP={ds:'де ставити ліміт у кожній зоні; поруч — скільки $ дали б усі три ліміти за історією монети. Сортування — за цією сумою',freq:'подій монети на добу за період',spm:'середній розмір спайку монети',mean:'середній відкат (чутливий до викидів, на відміну від медіани)',
  p25:'25-й перцентиль: у 75% подій відкат не менший — «песимістична типова» подія',p75:'75-й перцентиль: верхня чверть подій',max:'найкращий відкат',
  wil:()=>'надійна частка відкатів '+lGood()+': нижня межа 95% інтервалу Вілсона — враховує малу N, чесніше для сортування',
  rec:()=>'частка відкатів '+lGood()+' серед останніх 10 подій монети у вибірці — свіжа форма',
  fm:()=>`останні ${QT_FS} відкатів монети у вибірці (новіші праворуч, ${QT_FN} останні яскравіші): зелений ≥${QT_LO}%, жовтий 0–${QT_LO}%, червоний — мінус. Число — скільки з останніх ${QT_FN} добрі`,
  pf:'Profit factor = сума плюсових / сума мінусових чистих % (>1 — у плюсі, ∞ — без мінусів)',sh:'Sharpe на угоду = середній чистий % / його станд. відхилення (стабільність профіту)',
  dd:'максимальна просадка накопиченого профіту (по $100 на угоду, хронологічно)',ser:()=>'найдовша серія подій поспіль з відкатом '+lNeg()};
const colTip=k=>{ const t=COLTIP[k]; return t?(typeof t==='function'?t():t):''; };
const short=c=>c.replace(/USDT$/i,'');
// ================= Улюблені монети =================
// окремо від S, щоб «Скинути» їх не стирало; спільні для всіх бірж і вкладок (ключ — назва без USDT)
const FAV_KEY='moonstats_fav';
const favK=c=>String(c).toUpperCase().replace(/[-_\/]?USDT([-_]?SWAP)?$/,'');
function favLoad(){ try{ const a=JSON.parse(localStorage.getItem(FAV_KEY)||'[]'); return new Set(Array.isArray(a)?a:[]); }catch(e){ return null; } }
let FAV=favLoad()||new Set();
const isFav=c=>FAV.has(favK(c));
const favOk=c=>!S.favOnly||isFav(c);
const favTip=on=>on?'Прибрати з улюблених':'Додати в улюблені';
const favStar=c=>{ const on=isFav(c); return `<button type="button" class="fav${on?' fs':''}" data-fav="${esc(favK(c))}" aria-pressed="${on}" title="${favTip(on)}" aria-label="${favTip(on)}: ${esc(short(c))}">${on?'★':'☆'}</button>`+wlAdd(c); };
let FAVU=null; // щойно очищений список, щоб можна було повернути
const favBtn=()=>`<span class="favgrp"><button type="button" class="favflt${S.favOnly?' on':''}" title="Показати лише монети із зірочкою (діє на всіх сторінках)">★ Улюблені (${FAV.size})</button>`+
  (FAV.size?'<button type="button" class="favclr" title="Прибрати всі монети з улюблених">Очистити ★</button>':FAVU?`<button type="button" class="favclr" title="Повернути очищений список">Повернути ★ (${FAVU.length})</button>`:'')+'</span>';
const favEmpty=()=>S.favOnly?(FAV.size?'Жодна улюблена монета зараз не проходить за критеріями':'Улюблених ще немає. Вимкни «Улюблені» й натисни ☆ біля монети'):'';
function favPaint(){ document.querySelectorAll('.favgrp').forEach(b=>{ b.outerHTML=favBtn(); });
  document.querySelectorAll('.fav').forEach(b=>{ const on=FAV.has(b.dataset.fav); b.classList.toggle('fs',on); b.textContent=on?'★':'☆'; b.title=favTip(on); b.setAttribute('aria-pressed',on); b.setAttribute('aria-label',favTip(on)+': '+b.dataset.fav); }); }
function favToggle(k){ FAV=favLoad()||FAV; FAV.has(k)?FAV.delete(k):FAV.add(k);
  FAVU=null; favSave(); }
function favSave(){ try{ localStorage.setItem(FAV_KEY,JSON.stringify([...FAV])); }catch(e){}
  favPaint(); setTimeout(render,0); }
function favClear(){ // очистити або повернути щойно очищене
  if(FAV.size){ FAVU=[...FAV]; FAV=new Set(); if(S.favOnly){ S.favOnly=false; saveSettings(); } } else if(FAVU){ FAV=new Set(FAVU); FAVU=null; }
  favSave(); }
// перехоплення до обробника рядка, щоб зірочка не відкривала вікно монети
document.addEventListener('click',e=>{ const t=e.target.closest&&e.target.closest('.fav,.favflt,.favclr,.wlb,.wlc,.wlx'); if(!t) return;
  e.stopPropagation(); e.preventDefault();
  if(t.dataset.wl) wlToggle(t.dataset.wl); else if(t.classList.contains('wlx')) wlAct(t.dataset.a);
  else if(t.classList.contains('favclr')) favClear();
  else if(t.dataset.fav) favToggle(t.dataset.fav); else { S.favOnly=!S.favOnly; saveSettings(); favPaint(); render(); } },true);
addEventListener('storage',e=>{ if(e.key===FAV_KEY){ FAV=favLoad()||FAV; favPaint(); render(); } else if(e.key===WL_KEY){ WL=wlLoad()||WL; wlPaint(); } });
// ================= Вайтліст =================
// Кнопка + біля монети додає її в список, який копіюється в бота. Свій список у кожної біржі, порядок — як додавали.
const WL_KEY='moonstats_wl';
function wlLoad(){ try{ const o=JSON.parse(localStorage.getItem(WL_KEY)||'{}'), r={}; for(const k in o) if(Array.isArray(o[k])) r[k]=o[k].map(String); return r; }catch(e){ return null; } }
let WL=wlLoad()||{}, WLU={}; // WLU — щойно очищені списки
const wlOf=()=>WL[EXCH]||[];
const wlTip=on=>on?'Прибрати з вайтліста':'Додати у вайтліст';
const wlAdd=c=>{ const on=wlOf().includes(c); return `<button type="button" class="wlb${on?' ws':''}" data-wl="${esc(c)}" aria-pressed="${on}" title="${wlTip(on)}" aria-label="${wlTip(on)}: ${esc(short(c))}"></button>`; };
function wlBox(){ const a=wlOf(), u=WLU[EXCH];
  return `<div class="list"><div class="head"><span>Вайтліст ${EXN[EXCH]} — ${a.length}</span><span>`+
    (a.length?'<button class="wlx" data-a="1">Копіювати з USDT</button> <button class="wlx" data-a="0">без USDT</button> <button class="wlx" data-a="x" title="Прибрати всі монети з вайтліста">Очистити</button>':u?`<button class="wlx" data-a="u" title="Повернути очищений список">Повернути (${u.length})</button>`:'')+
    `</span></div>${a.length?`<div class="wll">${a.map(c=>`<button type="button" class="wlc" data-wl="${esc(c)}" title="Прибрати з вайтліста">${esc(short(c))}</button>`).join('')}</div>`:'<div class="muted wle">Порожній. Натисни + біля монети в таблиці, щоб додати її.</div>'}</div>`; }
function wlPaint(){ document.querySelectorAll('.wlbox').forEach(b=>{ b.innerHTML=wlBox(); }); const s=new Set(wlOf());
  document.querySelectorAll('.wlb').forEach(b=>{ const on=s.has(b.dataset.wl); if(on===b.classList.contains('ws')) return; b.classList.toggle('ws',on); b.title=wlTip(on); b.setAttribute('aria-pressed',on); b.setAttribute('aria-label',wlTip(on)+': '+short(b.dataset.wl)); }); }
function wlSave(a){ WL[EXCH]=a; try{ localStorage.setItem(WL_KEY,JSON.stringify(WL)); }catch(e){} wlPaint(); }
function wlToggle(c){ WL=wlLoad()||WL; const a=wlOf(), on=a.includes(c); delete WLU[EXCH]; wlSave(on?a.filter(x=>x!==c):a.concat(c)); toast(short(c)+(on?' прибрано з вайтліста':' у вайтлісті')+' ('+wlOf().length+')'); }
function wlAct(k){ WL=wlLoad()||WL; const a=wlOf();
  if(k==='x'){ WLU[EXCH]=a; wlSave([]); } else if(k==='u'){ const u=WLU[EXCH]||[]; delete WLU[EXCH]; wlSave(u); }
  else copy(a.map(c=>k==='1'?c:short(c)).join(',')); }
// ---- Улюблені, що не пройшли за критеріями: показуються внизу таблиці приглушено, з причиною ----
const favTabSets=new WeakMap();
function favOnTab(t,k){ const C=CACHE[t]; if(!C||!C.ev) return false; let s=favTabSets.get(C);
  if(!s){ s=new Set(); const seen=new Set(); for(const e of C.ev) if(!seen.has(e.coin)){ seen.add(e.coin); s.add(favK(e.coin)); } favTabSets.set(C,s); } return s.has(k); }
const favTabName=t=>t.replace(/_Events$/i,'');
// перевірки фільтрів: f — чи проходить подія, why — пояснення за подіями монети, які цей фільтр відсіяв
function favTests({side,levs,smin,smax,from,to,per}){
  const T=[], n1=x=>String(+x).replace('.',',');
  if(side!=='all') T.push({f:e=>e.side===side,why:es=>`сторона ${side}: подій немає, усі ${es.length} — ${side==='Long'?'Short':'Long'}`});
  if(levs.length){ const L=new Set(levs); T.push({f:e=>L.has(String(e.lev||'?')),why:es=>`плече ${levs.map(x=>x+'x').join(', ')}: у монети ${[...new Set(es.map(e=>e.lev).filter(Boolean))].map(x=>x+'x').join(', ')||'інше'}`}); }
  T.push({f:e=>e.sp>=smin&&(!(smax>0)||e.sp<smax),why:es=>{ const mx=es.reduce((m,e)=>Math.max(m,e.sp),0); return smax>0?`спайк ${n1(smin)}–${n1(smax)}%: таких немає`:`спайк від ${n1(smin)}%: найбільший був ${n1(mx.toFixed(2))}%`; }});
  T.push({f:e=>e.t>=from&&e.t<to,why:es=>{ const l=es.reduce((m,e)=>Math.max(m,e.t),-Infinity); return `${per}: подій немає, остання ${fDT(l)}`; }});
  return T;
}
// shown — монети, що вже в таблиці; late(coin,події) — причина для монет, які пройшли фільтри подій; повертає рядки таблиці
function favOffRows({all,tests,minN,shown,q,span,late}){
  if(!FAV.size) return '';
  const on=new Set(shown.map(favK)), by=new Map(), known=new Map();
  for(const e of all){ let k=known.get(e.coin); if(k===undefined){ k=favK(e.coin); known.set(e.coin,k=FAV.has(k)&&!on.has(k)?k:null); } if(k) (by.get(k)||by.set(k,[]).get(k)).push(e); }
  const out=[];
  for(const k of [...FAV].filter(k=>!on.has(k)).sort()){
    const es=by.get(k), coin=es?es[0].coin:k; if(q&&!(coin+' '+k+'USDT').toUpperCase().includes(q)) continue;
    let why;
    if(!es){ const o=TABS.filter(t=>t!==TAB&&favOnTab(t,k)).map(favTabName); why='на цій вкладці подій немає'+(o.length?` (є на ${o.join(', ')})`:''); }
    else {
      // спершу фільтри, які самі по собі відсіюють усе; інакше — той, на якому закінчились події
      const bad=tests.filter(t=>!es.some(t.f)); let left=es;
      if(bad.length) why=bad.map(t=>t.why(es)).join(' · ');
      else for(const t of tests){ const nx=left.filter(t.f); if(!nx.length){ why=t.why(left)+' (з урахуванням інших фільтрів)'; break; } left=nx; }
      if(!why) why=left.length<minN?`мало подій: ${left.length}, треба від ${minN}`:late(coin,left);
    }
    out.push(`<tr class="favoff${es?' click':''}"${es?` data-c="${esc(coin)}"`:''}><td class="rk">—</td><td class="l">${favStar(coin)}<b>${esc(short(coin))}</b>${marksHtml(coin)}</td><td class="l" colspan="${span-2}"><span class="favwhy"><i>не проходить</i> ${esc(why)}</span></td></tr>`);
  }
  return out.length?`<tr class="favoff favhd"><td class="l" colspan="${span}">★ Улюблені, що зараз не проходять за критеріями — ${out.length}</td></tr>`+out.join(''):'';
}
const esc=s=>String(s).replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));

// ================= Розрахунок =================
let LAST=null;
function compute(){
  const c=cleaned(TAB); const all=c.ev;
  if(!all.length) return {err:'Після очистки немає подій'};
  const last=all.reduce((m,e)=>e.t>m?e.t:m,-Infinity);
  // свій період з календаря (S.pcal) має пріоритет над кнопками днів
  const cal=pcalOn()?S.pcal:null; let days=cal?0:(+S.days||0), from=days>0?last-days*DAY:-Infinity, to=Infinity;
  if(cal){ from=manK(cal.from)??-Infinity; to=cal.to?manK(cal.to)+60000:Infinity; if(to<from){ const x=from; from=to-60000; to=x+60000; } }
  const smin=+(S.spike[TAB]??spikeDef(TAB)), smax=+(S['smax_'+TAB]||0);
  const q=(document.getElementById('coinq').value||'').trim().toUpperCase();
  const levSel=((S.lev||{})[TAB]||[]).map(String); const levSet=new Set(levSel);
  const ev=all.filter(e=>e.t>=from && e.t<to && e.sp>=smin && (!(smax>0)||e.sp<smax) && (S.side==='all'||e.side===S.side) && (!levSet.size||levSet.has(String(e.lev))));
  return {c,last,from,to,cal,days,smin,smax,ev,q,flOut:c.rmFl||0};
}

// рядок монети для головної таблиці й вікна монети: es — події монети, spanDays — довжина періоду в добах
// події від нових до старих → від старих до нових; події тієї самої секунди лишаються у своєму порядку, як при сортуванні
function ascT(es){ const o=[]; let j=es.length; while(j>0){ let i=j-1; const t=es[i].t; while(i>0&&es[i-1].t===t) i--; for(let k=i;k<j;k++) o.push(es[k]); j=i; } return o; }
function coinRow(coin,es,spanDays){
  const N=es.length, rb=new Array(N), pn=new Array(N), lset=new Set(), sc={Long:[0,0],Short:[0,0]}; let pnl=0,liq=0,desc=true,pt=Infinity;
  for(let i=0;i<N;i++){ const e=es[i], v=netPct(e); rb[i]=e.rb; pn[i]=v; pnl+=v; if(v<0&&e.sp*e.rb/100<v-1e-9) liq++; if(e.lev) lset.add(e.lev);
    const q=sc[e.side]; if(q){ q[1]++; if(e.rb>=S.good) q[0]++; } if(e.t>pt) desc=false; pt=e.t; }
  const m=metrics(rb), asc=desc?ascT(es):es.slice().sort((x,y)=>x.t-y.t); // події за часом, від старих до нових
  const sd=s=>sc[s][1]?{k:sc[s][0],n:sc[s][1]}:null;
  const levs=[...lset].sort((a,b)=>(+a||1e9)-(+b||1e9));
  const xs=(CACHE[TAB].xcols||[]).map((c,j)=>medianOf(es.map(e=>e.x?e.x[j]:null)));
  const ad=advStats(asc,spanDays,true);
  return {coin,ad,fm:qtForm(asc,true),wil:wilson(m.g19,m.n),pnl,pnla:pnl/es.length,liq,m,L:sd('Long'),S:sd('Short'),lev:levs.join(', '),xs};
}
// колонки таблиці монет: видимі колонки, шапка з групами і рядок — спільні для головної таблиці й вікна монети
function coinView(){
  const XS=xSel(), XALL=(CACHE[TAB].xcols||[]);
  const sd=(x)=>x?`${Math.round(100*x.k/x.n)}% (${x.n})`:'—';
  const ls=(x,n)=>{ const k=x?x.n:0; return `${Math.round(100*k/n)}%<span class="ct"> (${k})</span>`; };
  const MAIN=mainCols();
  const cell={
    rank:r=>`<td class="rk">${r.rank}</td>`, coin:r=>`<td class="l">${favStar(r.coin)}<b>${esc(short(r.coin))}</b>${marksHtml(r.coin)}</td>`, n:r=>`<td>${r.m.n}</td>`,
    med:r=>`<td>${p1(r.m.med)}</td>`, cv:r=>`<td>${cvs(r.m.cv)}</td>`, neg:r=>hcell(r.m.neg,r.m.n,r.m.neg?'neg':'',true),
    g0:r=>hcell(r.m.g0,r.m.n), g19:r=>hcell(r.m.g19,r.m.n), g35:r=>hcell(r.m.g35,r.m.n), g50:r=>hcell(r.m.g50,r.m.n),
    min:r=>`<td class="${r.m.min<0?'neg':'pos'}">${sg(r.m.min)}</td>`, e:r=>`<td class="${r.m.e<0?'neg':''}">${sg2(r.m.e)}</td>`,
    pnl:r=>`<td class="${r.pnl<0?'neg':'pos'}" title="сума чистих % по ${r.m.n} позиціях = $ при позиціях по $100${r.liq?'; ліквідацій: '+r.liq:''}">${sg2(r.pnl)}%</td>`,
    pnla:r=>`<td class="${r.pnla<0?'neg':'pos'}" title="середній чистий % на позицію">${sg2(r.pnla)}%</td>`,
    mean:r=>`<td>${p1(r.m.mean)}</td>`, p25:r=>`<td class="${r.m.p25<0?'neg':''}">${p1(r.m.p25)}</td>`, p75:r=>`<td>${p1(r.m.p75)}</td>`, max:r=>`<td>${p1(r.m.max)}</td>`,
    wil:r=>`<td title="сира частка ${Math.round(100*r.m.g19/r.m.n)}% з ${r.m.n}">${Math.round(100*r.wil)}%</td>`,
    rec:r=>`<td>${r.ad.rec.n?Math.round(100*r.ad.rec.k/r.ad.rec.n)+'%<span class="ct"> ('+r.ad.rec.k+'/'+r.ad.rec.n+')</span>':'—'}</td>`,
    fm:r=>fmCell(r.fm),
    pf:r=>`<td class="${r.ad.pf!=null&&r.ad.pf<1?'neg':'pos'}">${pfs(r.ad.pf)}</td>`, sh:r=>`<td class="${r.ad.sh<0?'neg':''}">${r.ad.sh==null?'—':sg2(r.ad.sh)}</td>`,
    dd:r=>`<td class="${r.ad.dd<0?'neg':''}">${r.ad.dd<0?sg2(r.ad.dd)+'%':'0'}</td>`, ser:r=>`<td class="${r.ad.ser>=3?'neg':''}">${r.ad.ser}</td>`,
    freq:r=>`<td>${f1(r.ad.freq)}</td>`, spm:r=>`<td>${p1(r.ad.spm)}</td>`,
    L:r=>`<td title="${r.L?'≥'+S.good+'% на Long: '+sd(r.L):''}">${ls(r.L,r.m.n)}</td>`, S:r=>`<td title="${r.S?'≥'+S.good+'% на Short: '+sd(r.S):''}">${ls(r.S,r.m.n)}</td>`, lev:r=>`<td class="lv">${esc(r.lev)}</td>`,
    ds:r=>dsCell(r.coin)
  };
  XS.forEach(c=>{ const j=XALL.indexOf(c); cell['x'+j]=r=>{ const v=r.xs?r.xs[j]:null; return `<td class="${c.pct&&v<0?'neg':''}">${fx(v,c.pct)}</td>`; }; });
  const cols=MAIN.filter(colVis).concat(XS.map(c=>['x'+XALL.indexOf(c),c.label,'xm']));
  // групи колонок: підпис над групою і розділювач лише між групами — око не губиться в рядку
  const gOf=k=>k[0]==='x'&&k!=='x'?'x':(COLGROUP[k]||'id');
  const starts=new Set(); cols.forEach(([k],i)=>{ if(i>0&&gOf(k)!==gOf(cols[i-1][0])) starts.add(k); });
  const spans=[]; for(const [k] of cols){ const g=gOf(k), last=spans[spans.length-1]; if(last&&last.g===g) last.n++; else spans.push({g,n:1,k}); }
  const gcell=(k,html)=>starts.has(k)?html.replace(/^<t([dh])/,'<t$1 data-g="1"'):html;
  const head=(sk,sdir)=>`<thead><tr class="cgrp">${spans.map(s=>`<th colspan="${s.n}"${starts.has(s.k)?' data-g="1"':''} class="g-${s.g}">${esc(colGroupLabel(s.g))}</th>`).join('')}</tr>`+
    `<tr>${cols.map(([k,t,cl])=>gcell(k,`<th class="${cl||''} ${sk===k?'sorted':''}" data-k="${k}"${cl==='xm'?' title="медіана по подіях монети"':colTip(k)?` title="${esc(colTip(k))}"`:''}>${t}${sk===k?(sdir<0?' ↓':' ↑'):''}</th>`)).join('')}</tr></thead>`;
  const row=r=>cols.map(([k])=>gcell(k,cell[k](r))).join('');
  return {head,row,n:cols.length};
}

let RCOST=0; // скільки мс зайняв останній перерахунок сторінки
function render(){ const t0=performance.now(); try{ renderAll(); } finally{ RCOST=performance.now()-t0; } }
let ROWM=null; // готові рядки монет останнього перерахунку
function renderAll(){
  if(!BOOK||!TAB||!CACHE[TAB]) return;
  mkLoad();
  const R=compute(); if(R.err){ LAST=null; document.getElementById('sum').textContent=R.err; for(const id of ['cards','coins','market']) document.getElementById(id).innerHTML=''; document.getElementById('coinnote').textContent=''; return; }
  LAST=R;
  // «Моя таблиця» прихована — рахуємо лише відкриту сторінку, таблиця порахується при переході на неї
  TBLOLD=document.getElementById('pg-table').style.display==='none'; if(TBLOLD){ renderPages(R.c,R.last); return; }
  const {ev,last,from,to,cal,days,smin,smax,c}=R; const n=ev.length;
  const minN=Math.max(1,+S.minN||1);
  // Рядки монет залежать лише від подій і порогів. Сортування, пошук, «Топ», зірочка й вайтліст їх не міняють — тоді беремо готові.
  const rk=JSON.stringify([TAB,EXCH,ev.length,n&&ev[0].t,n&&ev[n-1].t,c.ev.length,from,to,smin,smax,S.side,(S.lev||{})[TAB],minN,S.good,S.negT,S.g0T,S.g35T,S.g50T,S.k,S.m,S.exclude,S.cutFrom,S.cutTo,S.dateFrom]);
  const same=ROWM&&ROWM.raw===CACHE[TAB]&&ROWM.k===rk&&ROWM.sum===flMode()+c.rmFl+'|'+c.rmMk+'|'+c.rmIp;
  if(!same){
    const first=ev.length?ev.reduce((m,e)=>e.t<m?e.t:m,Infinity):last;
    const coinsAll=new Map(); for(const e of ev){ (coinsAll.get(e.coin)||coinsAll.set(e.coin,[]).get(e.coin)).push(e); }
    const rows=[]; let skC=0,skE=0; const spanDays=days>0?days:cal?Math.max((Math.min(to,last)-(Number.isFinite(from)?from:first))/DAY,1/24):Math.max((last-first)/DAY,1/24);
    for(const [coin,es] of coinsAll){
      if(es.length<minN){skC++;skE+=es.length;continue;}
      rows.push(coinRow(coin,es,spanDays));
    }
    ROWM={raw:CACHE[TAB],k:rk,sum:flMode()+c.rmFl+'|'+c.rmMk+'|'+c.rmIp,first,coinsAll,rows,skC,skE,mk:false};
  }
  const {first,coinsAll,rows,skC,skE}=ROWM;

  if(!same) buildLevButtons(c.ev);
  { const pb=document.getElementById('pbox'); if(!(pb&&pb.contains(document.activeElement))) syncSlider(); }
  // підсумок
  const spikeTxt=(smax>0?`${smin}–${smax}%`:`від ${smin}%`).replace(/\./g,',');
  document.getElementById('sum').innerHTML=
    `<b>${esc(TAB)}</b> · спайки <b>${spikeTxt}</b> · ${cal?`<b>свій період</b>: ${manKUA(cal.from)} — ${cal.to?manKUA(cal.to):'…'}`:days>0?`<b>${days} дн.</b>: ${fDT(from)} — ${fDT(last)}`:`<b>весь період</b>: ${n?fDT(first):'—'} — ${fDT(last)}`}`+
    ` · відлік від останньої події у файлі${S.noflush?` · <b>${S.flalt?'пролив: alternative':'пролив: classic'}</b> (прибрано ${R.flOut} под.)`:''}${S.side!=='all'?` · сторона <b>${S.side}</b>`:''}${((S.lev||{})[TAB]||[]).length?` · плече <b>${(S.lev[TAB]).map(x=>x+'x').join(', ')}</b>`:''}`;
  // таблиця монет
  const q=R.q; let view=rows.filter(r=>favOk(r.coin)&&(!q||r.coin.toUpperCase().includes(q)));
  const keyf={ds:r=>dsKey(r.coin),coin:r=>r.coin,n:r=>r.m.n,med:r=>r.m.med,cv:r=>r.m.cv??99,g0:r=>r.m.g0/r.m.n,g19:r=>r.m.g19/r.m.n,g35:r=>r.m.g35/r.m.n,g50:r=>r.m.g50/r.m.n,neg:r=>r.m.neg/r.m.n,min:r=>r.m.min,e:r=>r.m.e,pnl:r=>r.pnl,pnla:r=>r.pnla,mean:r=>r.m.mean,p25:r=>r.m.p25,p75:r=>r.m.p75,max:r=>r.m.max,wil:r=>r.wil,rec:r=>r.ad.rec.n?r.ad.rec.k/r.ad.rec.n:-1,fm:r=>r.fm.k/r.fm.n*1000+r.fm.avg,pf:r=>r.ad.pf??-1,sh:r=>r.ad.sh??-99,dd:r=>r.ad.dd,ser:r=>r.ad.ser,freq:r=>r.ad.freq,spm:r=>r.ad.spm,L:r=>(r.L?r.L.n:0)/r.m.n,S:r=>(r.S?r.S.n:0)/r.m.n};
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
  const V=coinView();
  document.getElementById('coins').innerHTML=V.head(sortKey,sortDir)+'<tbody>'+
    shown.map(r=>`<tr class="click" data-c="${esc(r.coin)}">${V.row(r)}</tr>`).join('')+(!shown.length&&S.favOnly?`<tr><td class="l" colspan="60">${favEmpty()}</td></tr>`:'')+
    favOffRows({all:c.ev,minN,shown:shown.map(r=>r.coin),q,span:V.n,
      tests:favTests({side:S.side,levs:((S.lev||{})[TAB]||[]).map(String),smin,smax,from,to,per:cal?'свій період':`за ${days} дн.`}),
      late:coin=>`не в топ-${topN}: місце ${view.findIndex(r=>r.coin===coin)+1} з ${view.length}`})+'</tbody>';
  buildColPanel(); applyColW();
  document.querySelectorAll('#coins th[data-k]').forEach(th=>th.onclick=()=>{if(Date.now()-COLDRAG<400)return; const k=th.dataset.k; if(k==='lev')return; if(k==='rank')return; if(sortKey===k) sortDir=-sortDir; else {sortKey=k; sortDir=(k==='coin'||k==='cv'||k==='neg'||k==='ser')?1:-1;} render();});
  document.querySelectorAll('#coins tr.click').forEach(tr=>tr.onclick=()=>{ if(Date.now()-COLDRAG<400) return; coinModal(tr.dataset.c); });
  document.getElementById('coinnote').innerHTML=`Монети з N &lt; ${minN} не показані: ${skC} монет, ${skE} подій. Клік по монеті — детальна статистика. Клік по заголовку — сортування, # — номер рядка в поточному сортуванні.`+marksNote();
  const tot=rows.reduce((s,r)=>s+r.m.n,0)+skE;


  renderPages(c,last);
  // «Ринок» рахується окремим кроком після таблиці, щоб таблиця з'являлась одразу
  if(!ROWM.mk){ const M=ROWM, go=()=>{ if(ROWM!==M||M.mk||M.raw!==CACHE[TAB]) return; M.mk=true; renderMarket(M,{ev,last,from,days,smin,smax,tot}); }; if(n>60000){ clearTimeout(MKT); MKT=setTimeout(go,60); } else go(); }
}
let MKT=0;
function renderMarket(M,{ev,last,from,days,smin,smax,tot}){
  const n=ev.length, first=M.first;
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
    const mon=new Map(); for(const e of ev){ let k=Math.floor(e.t/DAY); if(monthly){ let m=mon.get(k); if(m===undefined){ const d=new Date(k*DAY); mon.set(k,m=d.getUTCFullYear()*100+d.getUTCMonth()+1); } k=m; } (by.get(k)||by.set(k,[]).get(k)).push(e); }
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
  if(!ok) toast('Суми не зійшлися — перевір файл');
}
let TBLOLD=false; // «Моя таблиця» ще не перерахована після останніх змін
// інші сторінки рахуються лише коли відкриті (інакше — при переході на них)
function renderPages(c,last){
  TLARGS=[c.ev,last]; if(document.getElementById('pg-toplist').style.display!=='none') renderTL(c.ev,last);
  if(document.getElementById('pg-test').style.display!=='none') renderQT(c.ev,last);
  { const pm=document.getElementById('pg-manual'); if(pm&&pm.style.display!=='none'&&window.renderMan) renderMan(); }
}

// ================= Тестовий (якість монети) =================
// Окрема сторінка зі своїми фільтрами (S.qt). Період — S.qt.per (кнопки як на «Ручному» або свій період з календарем; за замовчуванням 30 днів).
// Q = (ΣU + QT_K·U0)/(n+QT_K), U = (V + (R−21)/19)/2; R — відкат у межах −50…60; U0 — середнє U вибірки.
// V: мінус → −3; 0–21% → −1 (погано); 21–40% → від 0 до +1 (21% — лише мінімум); від 40% → +1. Бал 0–100 — Q на сталій шкалі (qtScore).
const QT_DAYS=30, QT_K=5, QT_MIN=3, QT_LO=21, QT_OK=35, QT_HI=40, QT_TOP=50;
const qtU=r=>{ const x=(Math.max(-50,Math.min(60,r))-QT_LO)/(QT_HI-QT_LO); return ((r<0?-3:r<QT_LO?-1:Math.min(1,x))+x)/2; };
const QTDEF={smin:{},smax:{},side:'all',lev:{},minN:QT_MIN,top:20,q:'',per:'30d',from:'',to:''};
// manual.js може завантажитись пізніше за app.js — тоді працюємо без нього, а manual.js сам перемалює сторінку
const qtPers=()=>typeof MAN_PER!=='undefined'?MAN_PER:[['30d','30','30 днів'],['all','ALL','весь час']], qtKUA=s=>typeof manKUA==='function'?manKUA(s):s.replace('T',' ');
const qtRange=T=>typeof manRange==='function'?manRange(T):[Date.now()-QT_DAYS*DAY,Infinity];
function qtPerTxt(T){ if(T.per==='custom'&&T.from) return qtKUA(T.from)+' — '+(T.to?qtKUA(T.to):'…'); const p=qtPers().find(x=>x[0]===T.per); return p?p[2]:'30 днів'; }
const QT_CAL={q:()=>qtS(),changed:()=>{ saveSettings(); if(TLARGS) renderQT(...TLARGS); },bar:()=>{ if(TLARGS) renderQT(...TLARGS); }};
function qtS(){ if(!S.qt||typeof S.qt!=='object') S.qt={}; for(const k in QTDEF) if(!(k in S.qt)) S.qt[k]=structuredClone(QTDEF[k]); return typeof manPerFix==='function'?manPerFix(S.qt):S.qt; }
let QTSORT={k:'q',d:-1}, qtDeb;
// Бал 0–100 — сама якість Q на сталій шкалі, без порівняння з іншими монетами: QT_S0 → 0, QT_S1 → 100.
// Орієнтир: монета, що завжди відкатується на 25% → 42, 30% → 57, 35% → 73, 40% → 88, 50% → 100. Звичайна монета Binance — близько 50.
// QT_K=5 перевірено на історії Binance 2023–2026: з 0, 10, 15, 20, 30, 50 зв'язок балу з наступними 30 днями не кращий.
const QT_S0=-0.5, QT_S1=1.2;
const qtScore=q=>Math.max(0,Math.min(100,100*(q-QT_S0)/(QT_S1-QT_S0)));
// «Бал весь час»: та сама формула й фільтри спайку, сторони й плеча, але за всю історію монет, незалежно від вибраного періоду
let QTA={all:null,key:'',m:null};
function qtAllTime(all,T,smin,smax,levSet){
  const key=[smin,smax,T.side,[...levSet].join(',')].join('|'); if(QTA.all===all&&QTA.key===key) return QTA.m;
  const by=new Map(); let s0=0,n0=0;
  for(const e of all){ if(!(e.sp>=smin)||(smax>0&&e.sp>=smax)||(T.side!=='all'&&e.side!==T.side)||(levSet.size&&!levSet.has(String(e.lev)))||!Number.isFinite(e.rb)) continue;
    const u=qtU(e.rb); let o=by.get(e.coin); if(!o) by.set(e.coin,o={s:0,n:0}); o.s+=u; o.n++; s0+=u; n0++; }
  const rows=[]; for(const [coin,o] of by) if(o.n>=QT_MIN) rows.push({coin,n:o.n,q:(o.s+QT_K*s0/n0)/(o.n+QT_K)});
  for(const x of rows) x.v=qtScore(x.q); QTA={all,key,m:new Map(rows.map(x=>[x.coin,x]))}; return QTA.m; }
// «Оцінка» 0–100 — одна формула з усіх параметрів монети, від вибраного періоду не залежить. 6 блоків, вага — QTB.
// Свіжі блоки: вага події вдвічі менша кожні QT_HL день; «Уся історія» — без згасання. Серія (та сама монета й сторона, пауза до 60 с) важить як одна подія.
// Кожен параметр стягується до ринку (QT_K подій) і переводиться в 0–100 на сталій шкалі [погано, добре]. Гроші ділимо на середній спайк ринку (NM), щоб шкала підходила будь-якій вкладці.
// Перевірка на архіві 2023–2026 (зв'язок з доходом наступних 30 днів, у дужках — попередня версія): Binance 0,33 (0,30), Bybit 0,31 (0,28), Bitget 0,41 (0,38), Gate 0,33 (0,29).
const QT_HL=21, QT_SER=60000, QT_SP=5.6;
const QTB=[['Добрі відкати',20,{g25:1,g35:1,g50:1}],['Розмір відкату',20,{med:2,p75:2,mean:1,p25:1}],['Профіт',20,{pnl:2,pf:1,sh:1}],['Мінуси і ризик',10,{pos:2,cv:1,e:1,min:.5,ser:.5,dd:.5}],['Форма',10,{l10:2,fm:1}],['Уся історія',20,{pnlA:1,medA:1,g25A:1,pfA:1}]];
const QTSC={g25:[.35,.8],g35:[.2,.7],g50:[.1,.55],pos:[.8,1],mean:[20,50],med:[17,55],p25:[4,36],p75:[33,72],cv:[-1.15,-.5],pf:[2.2,3.9],pnl:[1.1,3.1],sh:[.4,1.6],e:[-.3,.6],l10:[.1,1],fm:[0,1],min:[-45,30],ser:[-3,0],dd:[-4,0]};
let QTM={all:null,key:'',m:null};
function qtMark(all,last,T,smin,smax,levSet){
  const key=[last,smin,smax,T.side,[...levSet].join(',')].join('|'); if(QTM.all===all&&QTM.key===key) return QTM.m;
  const by=new Map(), KS=['g25','g35','g50','pos','mean','m2','pnl','p2','loss','gain'], QS=['med','p25','p75'], H=new Float64Array(2001);
  for(let i=all.length-1;i>=0;i--){ const e=all[i]; // дані йдуть від нових до старих
    if(!(e.t<=last)||!(e.sp>=smin)||(smax>0&&e.sp>=smax)||(T.side!=='all'&&e.side!==T.side)||(levSet.size&&!levSet.has(String(e.lev)))||!Number.isFinite(e.rb)) continue;
    let a=by.get(e.coin); if(!a) by.set(e.coin,a=[]); a.push(e); }
  let ns=0,nw=0; const F=new Map();
  for(const [coin,a] of by){
    for(let i=1;i<a.length;i++) if(a[i].t<a[i-1].t){ a.sort((x,y)=>x.t-y.t); break; }
    const id=new Int32Array(a.length), cnt=[], cur={}; // серії
    a.forEach((e,i)=>{ const c=cur[e.side]; if(c&&e.t-c.t<=QT_SER){ c.t=e.t; id[i]=c.id; cnt[c.id]++; } else { cur[e.side]={t:e.t,id:cnt.length}; id[i]=cnt.length; cnt.push(1); } });
    const f={}; F.set(coin,f);
    for(const tag of ['','A']){
      let W=0; const z={}; for(const k of KS) z[k]=0; H.fill(0);
      for(let i=0;i<a.length;i++){ const e=a[i], age=(last-e.t)/DAY; if(!tag&&age>QT_HL*14) continue;
        const w=(tag?1:Math.pow(.5,age/QT_HL))/cnt[id[i]], x=Math.max(-100,Math.min(100,e.rb)), v=netPct(e); W+=w;
        if(!tag){ ns+=w*e.sp; nw+=w; }
        if(e.rb>=25) z.g25+=w; if(e.rb>=35) z.g35+=w; if(e.rb>=50) z.g50+=w; if(e.rb>=0) z.pos+=w;
        z.mean+=w*x; z.m2+=w*x*x; z.pnl+=w*v; z.p2+=w*v*v; if(v>=0) z.gain+=w*v; else z.loss-=w*v; H[Math.round((x+100)*10)]+=w; }
      { const q=[['p25',.25],['med',.5],['p75',.75]]; let c=0,k=0; for(let i=0;i<2001&&k<3;i++){ if(!H[i]) continue; c+=H[i]; while(k<3&&c>=q[k][1]*W-1e-12) f[q[k++][0]+tag]=i/10-100; } while(k<3) f[q[k++][0]+tag]=0; }
      f['W'+tag]=W; for(const k of KS) f[k+tag]=z[k]; }
    const l=a.slice(-10), l3=a.slice(-3); f.l10=l.filter(e=>e.rb>=25).length/l.length; f.fm=l3.filter(e=>e.rb>=QT_LO).length/l3.length;
    let mn=Infinity,s=0,ms=0,c=0,pk=0,dd=0; for(let i=a.length-1;i>=0&&a[i].t>=last-90*DAY;i--) f.i90=i; // останні 90 днів
    if(f.i90!=null) for(let i=f.i90;i<a.length;i++){ const e=a[i]; if(e.rb<mn) mn=e.rb; if(e.rb<0){ if(++s>ms) ms=s; } else s=0; c+=netPct(e); if(c>pk) pk=c; if(c-pk<dd) dd=c-pk; }
    f.min=mn<Infinity?Math.max(-100,mn):20; f.ser=-ms; f.ddv=dd; f.n=a.length; f.on=a.length>=3&&last-a[a.length-1].t<=60*DAY; }
  // ринок: монети з подіями за останні 60 днів
  const NM=nw?ns/nw/QT_SP:1, M={}, on=[...F.values()].filter(f=>f.on);
  for(const tag of ['','A']){ let W=0; for(const f of on) W+=f['W'+tag]; for(const k of KS){ let x=0; for(const f of on) x+=f[k+tag]; M[k+tag]=W?x/W:0; }
    for(const k of QS){ const v=on.map(f=>f[k+tag]).sort((a,b)=>a-b); M[k+tag]=v.length?v[v.length>>1]:0; } }
  const full=f=>{ const x={l10:f.l10,fm:f.fm,min:f.min,ser:f.ser,dd:f.ddv/NM};
    for(const tag of ['','A']){ const W=f['W'+tag], s=k=>(f[k+tag]+QT_K*M[k+tag])/(W+QT_K);
      for(const k of ['g25','g35','g50','pos','mean']) x[k+tag]=s(k); for(const k of QS) x[k+tag]=(f[k+tag]*W+QT_K*M[k+tag])/(W+QT_K);
      const p=s('pnl')/NM, sd=Math.sqrt(Math.max(0,s('m2')-s('mean')**2));
      x['pnl'+tag]=p; x['cv'+tag]=-Math.min(3,sd/Math.max(5,s('mean'))); x['pf'+tag]=Math.log((s('gain')/NM+.05)/(s('loss')/NM+.05));
      x['sh'+tag]=p/Math.sqrt(Math.max(.01,s('p2')/NM/NM-p*p)); x['e'+tag]=s('g25')-.5*(s('pos')-s('g25'))-3*(1-s('pos')); }
    let v=0,vw=0; const b=QTB.map(([,w,o])=>{ let t=0,tw=0; for(const k in o){ const [lo,hi]=QTSC[k]||QTSC[k.slice(0,-1)]; t+=o[k]*Math.max(0,Math.min(1,(x[k]-lo)/(hi-lo))); tw+=o[k]; } v+=w*t/tw; vw+=w; return 100*t/tw; });
    return {v:100*v/vw,b,w:f.W,n:f.n,x}; };
  const m=new Map(); for(const [coin,f] of F) m.set(coin,full(f));
  { const v=[]; for(const [coin,f] of F) if(f.on) v.push(m.get(coin).v); v.sort((a,b)=>a-b); m.mkt=v.length?v[v.length>>1]:50; }
  QTM={all,key,m}; return m; }
const qtMarkCls=v=>v>=65?'pos':v<45?'neg':'';
const qtMarkTip=(k,mkt)=>`Оцінка ${Math.round(k.v)} (звичайна монета зараз ${Math.round(mkt)})\n`+QTB.map(([t,w],i)=>`${t}: ${Math.round(k.b[i])} · вага ${w}%`).join('\n')+(k.w<3?'\nМало свіжих подій — свіжі блоки близькі до ринку':'');
const qtMarkLine=(k,mkt)=>`<div class="qtmk">Оцінка <b class="${qtMarkCls(k.v)}">${Math.round(k.v)}</b> <span class="muted">(звичайна монета ${Math.round(mkt)})</span> = `+QTB.map(([t,w],i)=>`<span>${t} <b class="${qtMarkCls(k.b[i])}">${Math.round(k.b[i])}</b> <span class="muted">×${w}%</span></span>`).join(' + ')+`</div>`;
function qtCalc(all,last){
  const T=qtS(), smin=+(T.smin[TAB]??spikeDef(TAB)), smax=+(T.smax[TAB]||0), rg=qtRange(T), from=rg?rg[0]:-Infinity, to=rg?rg[1]:Infinity;
  const levSet=new Set((T.lev[TAB]||[]).map(String)), by=new Map(); let s0=0,n0=0;
  for(const e of all){
    if(!(e.t>=from&&e.t<to)||!(e.sp>=smin)||(smax>0&&e.sp>=smax)||(T.side!=='all'&&e.side!==T.side)||(levSet.size&&!levSet.has(String(e.lev)))||!Number.isFinite(e.rb)) continue;
    const u=qtU(e.rb);
    let o=by.get(e.coin); if(!o) by.set(e.coin,o={s:0,es:[]}); o.s+=u; o.es.push(e); s0+=u; n0++;
  }
  const rows=[]; let few=0;
  for(const [coin,o] of by){
    if(o.es.length<QT_MIN){ few++; continue; }
    rows.push({coin,q:(o.s+QT_K*s0/n0)/(o.es.length+QT_K),m:metrics(o.es.map(e=>e.rb)),z:[r=>r<0,r=>r<QT_LO,r=>r>=QT_LO&&r<QT_OK,r=>r>=QT_OK&&r<QT_TOP,r=>r>=QT_TOP].map(f=>o.es.filter(e=>f(e.rb)).length),pnl:o.es.reduce((a,e)=>a+netPct(e),0),fm:qtForm(o.es),spm:o.es.reduce((a,e)=>a+e.sp,0)/o.es.length,
      L:o.es.filter(e=>e.side==='Long').length,S:o.es.filter(e=>e.side==='Short').length,lev:[...new Set(o.es.map(e=>e.lev).filter(Boolean))].sort((a,b)=>(+a||1e9)-(+b||1e9)).join(', ')});
  }
  const A=qtAllTime(all,T,smin,smax,levSet), M=qtMark(all,last,T,smin,smax,levSet); for(const r of rows){ r.v=qtScore(r.q); r.all=A.get(r.coin)||null; r.mark=M.get(r.coin); }
  return {rows,mkt:M.mkt,few,n0,from,to,smin,smax};
}
// «Форма»: останні простріли монети у вибірці (новіші праворуч). k — скільки з останніх QT_FN відкатились ≥ QT_LO%.
const QT_FN=3, QT_FS=5;
const fmTip=f=>`Останні ${f.a.length} відкатів (новіші праворуч). Добрих (≥${QT_LO}%) серед останніх ${f.n}: ${f.k}`;
const fmHtml=f=>`<b class="${f.k===f.n?'pos':f.k===0?'neg':''}">${f.k}/${f.n}</b> ${f.a.map((v,i)=>`<span class="fmc ${v<0?'n':v<QT_LO?'w':'g'}${i<f.a.length-QT_FN?' old':''}">${Math.round(v)}</span>`).join(' ')}`;
const fmCell=f=>`<td class="fm" title="${fmTip(f)}">${fmHtml(f)}</td>`;
function qtForm(es,sorted){ const a=(sorted?es:es.slice().sort((x,y)=>x.t-y.t)).slice(-QT_FS).map(e=>e.rb), l=a.slice(-QT_FN);
  return {a,k:l.filter(r=>r>=QT_LO).length,n:l.length,avg:l.reduce((s,r)=>s+r,0)/l.length}; }
function qtControls(all){
  const T=qtS(), box=document.getElementById('qtctl');
  const levs=[...new Set(all.map(e=>e.lev).filter(Boolean).map(String))].sort((a,b)=>(+a||1e9)-(+b||1e9));
  const sel=new Set((T.lev[TAB]||[]).map(String));
  const btn=(on,txt,act)=>`<button class="${on?'on':''}" data-a="${act}">${txt}</button>`;
  box.innerHTML=
   `<div class="ctl-row"><div class="ctl-sec">Дані</div>`+
    `<div class="grp"><label>Спайк</label><span class="muted">від</span><input type="number" data-n="smin" value="${T.smin[TAB]??spikeDef(TAB)}" step="0.5" min="0" style="width:64px"><span class="muted">до</span><input type="number" data-n="smax" value="${+T.smax[TAB]>0?T.smax[TAB]:''}" step="0.5" min="0" placeholder="∞" style="width:64px"><span class="muted">%</span></div>`+
    `<div class="grp qtper"><label>Період</label>${qtPers().map(([v,t])=>btn(T.per===v,t,'p:'+v)).join('')}`+
    `<button class="mqdt ${T.per==='custom'&&T.from?'set':''}" title="Вибрати період у календарі">${T.per==='custom'&&T.from?qtKUA(T.from)+' — '+(T.to?qtKUA(T.to):'…'):'<span class="ph">свій період</span>'}<svg viewBox="0 0 16 16" width="14" height="14"><rect x="2" y="3" width="12" height="11" rx="2" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M2 6.5h12M5.5 1.5v3M10.5 1.5v3" stroke="currentColor" stroke-width="1.4"/></svg></button></div></div>`+
   `<div class="ctl-row"><div class="ctl-sec">Фільтри</div>`+
    `<div class="grp"><label>Сторона</label>${SIDES.map(([v,t])=>btn(T.side===v,t,'s:'+v)).join('')}</div>`+
    `<div class="grp"><label>Плече</label>${btn(!sel.size,'Всі','l:')}${levs.map(k=>btn(sel.has(k),esc(k)+'x','l:'+esc(k))).join('')}</div></div>`+
   `<div class="ctl-row"><div class="ctl-sec">Показ</div>`+
    `<div class="grp"><label>Топ</label>${TOPS.map(([v,t])=>btn(+T.top===v,t,'t:'+v)).join('')}</div>`+
    `<div class="grp"><label>Мін. подій</label><input type="number" data-n="minN" value="${T.minN}" step="1" min="${QT_MIN}" style="width:64px"></div>`+
    `<div class="grp"><label>Монета</label><input type="text" data-n="q" value="${esc(T.q||'')}" placeholder="пошук" style="width:130px">${favBtn()}</div></div>`;
  box.querySelectorAll('button[data-a]').forEach(b=>b.onclick=()=>{
    const T=qtS(), [a,v]=b.dataset.a.split(/:(.*)/s);
    if(a==='s') T.side=v; else if(a==='t') T.top=+v; else if(a==='p'){ T.per=v; T.from=''; T.to=''; }
    else if(!v) T.lev[TAB]=[]; else { sel.has(v)?sel.delete(v):sel.add(v); T.lev[TAB]=[...sel]; }
    saveSettings(); if(TLARGS) renderQT(...TLARGS);
  });
  box.querySelectorAll('.mqdt').forEach(b=>b.onclick=ev=>{ ev.stopPropagation(); if(typeof manCal==='function') manCal(QT_CAL,b); });
  box.querySelectorAll('input[data-n]').forEach(inp=>inp.oninput=()=>{
    const T=qtS(), k=inp.dataset.n, f=parseFloat(String(inp.value).replace(',','.'));
    if(k==='q') T.q=inp.value; else if(k==='smax') T.smax[TAB]=Number.isFinite(f)?f:0;
    else if(!Number.isFinite(f)) return; else if(k==='smin') T.smin[TAB]=f; else T.minN=f;
    clearTimeout(qtDeb); qtDeb=setTimeout(()=>{ saveSettings(); if(TLARGS) renderQT(...TLARGS,true); },250);
  });
}
function renderQT(all,last,keepCtl){
  const T=qtS(), ae=document.activeElement, box=document.getElementById('qtctl');
  if(!keepCtl&&!(ae&&ae.tagName==='INPUT'&&box.contains(ae))) qtControls(all);
  const R=qtCalc(all,last), q=(T.q||'').trim().toUpperCase();
  // порядок, групи й вигляд — як у «Моїй таблиці»; набір колонок свій (кнопка ⚙ на цій сторінці)
  const offC=colOff('test'), mc=new Map(mainCols().map(c=>[c[0],c])), own=k=>{ const c=mc.get(k); return [[k,c[1],c[2]||'',COLGROUP[k]]]; };
  const cols=[['rank','#','','id'],['coin','Монета','l','id'],['qm','Оцінка','','id'],['q','Бал','','id'],['qa','Бал весь час','','id'],['fm','Форма','','id'],...own('lev'),...['n','spm','med','mean','cv'].flatMap(own),
    ['z0','<0%','','pct'],['z1','<'+QT_LO+'%','','pct'],['z2',QT_LO+'–'+QT_OK+'%','','pct'],['z3',QT_OK+'–'+(QT_TOP-1)+'%','','pct'],['z4',QT_TOP+'%+','','pct'],
    ...['min','pnl','pnla','L','S'].flatMap(own)].filter(c=>!offC.has(c[0]));
  if(!cols.some(c=>c[0]===QTSORT.k)) QTSORT={k:'q',d:-1};
  const kf={coin:r=>r.coin,q:r=>r.q,qa:r=>r.all?r.all.q:-99,qm:r=>r.mark.v,fm:r=>r.fm.k/r.fm.n*1000+r.fm.avg,n:r=>r.m.n,spm:r=>r.spm,med:r=>r.m.med,mean:r=>r.m.mean,cv:r=>r.m.cv??99,z0:r=>r.z[0]/r.m.n,z1:r=>r.z[1]/r.m.n,z2:r=>r.z[2]/r.m.n,z3:r=>r.z[3]/r.m.n,z4:r=>r.z[4]/r.m.n,
    min:r=>r.m.min,pnl:r=>r.pnl,pnla:r=>r.pnl/r.m.n,L:r=>r.L/r.m.n,S:r=>r.S/r.m.n}[QTSORT.k];
  const pc=(k,n)=>`<td>${Math.round(100*k/n)}%<span class="ct"> (${k})</span></td>`, pr=v=>`<td class="${v<0?'neg':'pos'}">${sg2(v)}%</td>`;
  const cell={rank:(r,i)=>`<td class="rk">${i+1}</td>`,coin:r=>`<td class="l">${favStar(r.coin)}<b>${esc(short(r.coin))}</b>${marksHtml(r.coin)}</td>`,q:r=>`<td title="Q ${sg2(r.q)}"><b>${Math.round(r.v)}</b></td>`,
    qa:r=>r.all?`<td title="За всю історію: Q ${sg2(r.all.q)}, подій ${r.all.n}"><b>${Math.round(r.all.v)}</b><span class="ct"> (${r.all.n})</span></td>`:'<td>—</td>',
    qm:r=>`<td class="${qtMarkCls(r.mark.v)}" title="${esc(qtMarkTip(r.mark,R.mkt))}"><b>${Math.round(r.mark.v)}</b></td>`,
    fm:r=>fmCell(r.fm),lev:r=>`<td class="lv">${esc(r.lev)}</td>`,
    n:r=>`<td>${r.m.n}</td>`,spm:r=>`<td>${p1(r.spm)}</td>`,med:r=>`<td>${p1(r.m.med)}</td>`,mean:r=>`<td>${p1(r.m.mean)}</td>`,cv:r=>`<td>${cvs(r.m.cv)}</td>`,
    z0:r=>hcell(r.z[0],r.m.n,r.z[0]?'neg':'',true),z1:r=>hcell(r.z[1],r.m.n,r.z[1]?'neg':'',true),z2:r=>pc(r.z[2],r.m.n),z3:r=>hcell(r.z[3],r.m.n),z4:r=>hcell(r.z[4],r.m.n),
    min:r=>`<td class="${r.m.min<0?'neg':'pos'}">${sg(r.m.min)}</td>`,pnl:r=>pr(r.pnl),pnla:r=>pr(r.pnl/r.m.n),L:r=>pc(r.L,r.m.n),S:r=>pc(r.S,r.m.n)};
  const spans=[]; cols.forEach((c,i)=>{ const l=spans[spans.length-1]; if(l&&l.g===c[3]) l.n++; else { spans.push({g:c[3],n:1}); c[4]=i>0; } });
  const gc=(c,html)=>c[4]?html.replace(/^<t([dh])/,'<t$1 data-g="1"'):html;
  const sorted=R.rows.filter(r=>r.m.n>=(+T.minN||0)&&favOk(r.coin)&&(!q||r.coin.toUpperCase().includes(q))).sort((a,b)=>{const x=kf(a),y=kf(b); return (x<y?-1:x>y?1:0)*QTSORT.d||b.q-a.q||(a.coin<b.coin?-1:1);});
  const view=+T.top>0?sorted.slice(0,+T.top):sorted;
  document.getElementById('qttitle').textContent=`Тестовий — якість монет · ${qtPerTxt(T)} (${view.length} з ${R.rows.length} монет)`;
  document.getElementById('qt').innerHTML=`<thead><tr class="cgrp">${spans.map((g,i)=>`<th colspan="${g.n}"${i?' data-g="1"':''} class="g-${g.g}">${esc(colGroupLabel(g.g))}</th>`).join('')}</tr>`+
    `<tr>${cols.map(c=>gc(c,`<th class="${c[2]} ${QTSORT.k===c[0]?'sorted':''}" data-k="${c[0]}">${c[1]}${QTSORT.k===c[0]?(QTSORT.d<0?' ↓':' ↑'):''}</th>`)).join('')}</tr></thead><tbody>`+
    (view.length?view.map((r,i)=>`<tr class="click" data-c="${esc(r.coin)}">${cols.map(c=>gc(c,cell[c[0]](r,i))).join('')}</tr>`).join(''):`<tr><td class="l" colspan="${cols.length}">${favEmpty()||'Немає монет за цими умовами'}</td></tr>`)+
    favOffRows({all,minN:Math.max(QT_MIN,+T.minN||0),shown:view.map(r=>r.coin),q,span:cols.length,
      tests:favTests({side:T.side,levs:(T.lev[TAB]||[]).map(String),smin:R.smin,smax:R.smax,from:R.from,to:R.to,per:'період '+qtPerTxt(T)}),
      late:coin=>{ const i=sorted.findIndex(r=>r.coin===coin); return i<0?'немає даних про відкат':`не в топ-${+T.top}: місце ${i+1} з ${sorted.length}`; }})+'</tbody>';
  document.querySelectorAll('#qt th[data-k]').forEach(th=>th.onclick=()=>{const k=th.dataset.k; if(k==='rank'||k==='lev') return; if(QTSORT.k===k) QTSORT.d=-QTSORT.d; else QTSORT={k,d:(k==='coin'||k==='cv'||k==='z0'||k==='z1')?1:-1}; renderQT(all,last,true);});
  document.querySelectorAll('#qt tr.click').forEach(tr=>tr.onclick=()=>coinModal(tr.dataset.c,{side:T.side,levs:(T.lev[TAB]||[]).map(String),smin:R.smin,smax:R.smax,mark:[(R.rows.find(r=>r.coin===tr.dataset.c)||{}).mark,R.mkt]}));
  document.getElementById('qtnote').innerHTML=`Період: ${qtPerTxt(T)} (${Number.isFinite(R.from)?fDT(R.from):'від початку даних'} — ${Number.isFinite(R.to)?fDT(R.to-60000):'зараз'}). Фільтри цієї сторінки окремі від «Моєї таблиці». Клік по монеті — детальна статистика. Подій: ${R.n0}; монет з менш ніж ${QT_MIN} подіями (без балу): ${R.few}.<br>`+
    `Бал 0–100 — якість відкатів монети, з іншими не порівнюється. Орієнтир: якщо монета завжди відкатується на 25% — бал 42, 30% — 57, 35% — 73, 40% — 88, від 50% — 100; мінуси сильно знижують. Шкала: Q ${sg2(QT_S0)} → 0, ${sg2(QT_S1)} → 100. Q = (Σ U + ${QT_K}·U₀) / (n + ${QT_K}); U = (V + (R − ${QT_LO})/${QT_HI-QT_LO}) / 2. V: мінус → −3; 0–${QT_LO}% → −1 (погано); ${QT_LO}–${QT_HI}% → плавно від 0 до +1 (${QT_LO}% — лише мінімум); від ${QT_HI}% → +1. R — відкат у межах −50…60%. «&lt;${QT_LO}%» включає і мінуси; «${QT_OK}–${QT_TOP-1}%» — від ${QT_OK}% до ${QT_TOP}% (не включно). U₀ — середнє U всіх подій: монети з малою кількістю подій підтягуються до нього.<br>`+
    `«Бал весь час» — той самий розрахунок за всю історію (фільтри спайку, сторони й плеча діють, період — ні); у дужках кількість подій.<br>`+
    `«Оцінка» — одна формула з усіх параметрів: ${QTB.map(([t,w])=>t.toLowerCase()+' '+w+'%').join(', ')}. Від вибраного періоду не залежить: свіжі події важать більше (вдвічі менше кожні ${QT_HL} день), історія — окремий блок. Звичайна монета зараз ${Math.round(R.mkt)}; від 65 — зелена, менше 45 — червона. Розклад по блоках — у підказці на цифрі й у вікні монети.<br>`+
    `«Форма» — останні ${QT_FS} відкатів монети у вибірці (новіші праворуч, ${QT_FN} останні яскравіші): зелений ≥${QT_LO}%, жовтий 0–${QT_LO}%, червоний — мінус. Число — скільки з останніх ${QT_FN} добрі. У бал не входить: це окрема колонка для порівняння, бо даних для надійної перевірки поки мало.`;
}

// ================= TopList (profit / hypLoss) =================
// Окремі параметри (S.tl), не залежать від фільтрів сторінки. Діє лише очистка (виключені монети, дата «з», вирізаний шматок).
const TLDEF={smin:4,smax:0,days:14,cal:null,side:'all',lev:{},minN:1,top:0,q:'',bigSpike:6,dedupMin:15,win:30,minCount:3,orSpike:6,minRatio:1.2,lossFloor:2};
let TLC=TLDEF;
function tlS(){ if(!S.tl||typeof S.tl!=='object') S.tl={}; for(const k in TLDEF) if(!(k in S.tl)) S.tl[k]=structuredClone(TLDEF[k]); TLC=S.tl; return TLC; }
let TLARGS=null;
const tlCalOn=T=>!!(T.cal&&T.cal.per==='custom'&&T.cal.from);
const tlCalTxt=T=>tlCalOn(T)?qtKUA(T.cal.from)+' — '+(T.cal.to?qtKUA(T.cal.to):'…'):'<span class="ph">з дати — по дату</span>';
const TL_CAL={q:()=>{ const T=tlS(); if(!T.cal) T.cal={per:'all',from:'',to:''}; return T.cal; },changed:()=>tlSave(),bar:()=>{ if(TLARGS) renderTL(...TLARGS); }};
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
  const span=all.length?Math.max(1,Math.ceil((mx-mn)/DAY)):60, tlCur=tlCalOn(T)?-1:periodCur(T.days,span);
  box.innerHTML=
   `<div class="ctl-row"><div class="ctl-sec">Дані</div>`+
    `<div class="grp"><label>Спайк</label><span class="muted">від</span>${num('smin',64,0.5)}<span class="muted">до</span>${num('smax',64,0.5)}<span class="muted">%</span></div>`+
    `<div class="grp"><label>Період</label>${periodSeg(tlCur,span,v=>`data-a="d:${v}"`,'data-n="days"')}`+
    `<button class="mqdt ${tlCalOn(T)?'set':''}" title="Свій період у календарі (клік по кнопці днів — скинути)">${tlCalTxt(T)}${PCAL_SVG}</button></div></div>`+
   `<div class="ctl-row"><div class="ctl-sec">Фільтри</div>`+
    `<div class="grp"><label>Сторона</label>${SIDES.map(([v,t])=>btn(T.side===v,t,'s:'+v)).join('')}</div>`+
    `<div class="grp"><label>Плече</label>${btn(!sel.size,'Всі','l:')}${levs.map(k=>btn(sel.has(k),k+'x','l:'+k,'подій за весь файл: '+cnt.get(k)+' · можна вибрати кілька')).join('')}</div></div>`+
   `<div class="ctl-row"><div class="ctl-sec">Показ</div>`+
    `<div class="grp"><label>Топ</label>${TOPS.map(([v,t])=>btn(+T.top===v,t,'t:'+v)).join('')}</div>`+
    `<div class="grp"><label>Мін. подій</label>${num('minN',64,1)}</div>`+
    `<div class="grp"><label>Монета</label><input type="text" data-n="q" value="${esc(T.q||'')}" placeholder="пошук" style="width:130px">${favBtn()}</div></div>`+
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
    if(a==='d'){ T.days=+v; T.cal=null; } else if(a==='s') T.side=v; else if(a==='t') T.top=+v;
    else if(a==='l'){ T.lev=T.lev||{}; if(!v) T.lev[TAB]=[]; else { const s2=new Set(sel); s2.has(v)?s2.delete(v):s2.add(v); T.lev[TAB]=[...s2]; } }
    else if(a==='reset'){ S.tl=structuredClone(TLDEF); }
    else if(a==='save'){ const nm=(box.querySelector('.tlpname').value||'').trim()||('Конфіг '+((S.tlPresets||[]).length+1));
      S.tlPresets=(S.tlPresets||[]).filter(p=>p.name!==nm); const cfg=structuredClone(T); delete cfg.q; S.tlPresets.push({name:nm,cfg}); toast('Збережено: '+nm); }
    else if(a==='p'){ const pr=(S.tlPresets||[])[+v]; if(pr){ const q=T.q; S.tl=Object.assign(structuredClone(TLDEF),structuredClone(pr.cfg),{q}); toast('Застосовано: '+pr.name); } }
    else if(a==='x'){ (S.tlPresets||[]).splice(+v,1); }
    tlSave();
  });
  const calB=box.querySelector('.mqdt'); calB.onclick=ev=>{ ev.stopPropagation(); if(typeof manCal==='function') manCal(TL_CAL,calB); };
  box.querySelectorAll('input[data-n]').forEach(inp=>inp.oninput=()=>{
    const T=tlS(), k=inp.dataset.n;
    if(k==='q') T.q=inp.value;
    else { const f=parseFloat(String(inp.value).replace(',','.')); if(k==='smax'||k==='orSpike') T[k]=Number.isFinite(f)?f:0; else if(Number.isFinite(f)) T[k]=f; else return;
      if(k==='days'&&T.cal){ T.cal=null; calB.classList.remove('set'); calB.innerHTML=tlCalTxt(T)+PCAL_SVG; } }
    tlLater();
  });
}
let TLSORT={k:'ratio',d:-1};
function tlCalc(all,last){
  const T=TLC, rg=tlCalOn(T)&&typeof manRange==='function'?manRange(T.cal):null, from=rg?rg[0]:+T.days>0?last-T.days*DAY:-Infinity, to=rg?rg[1]:Infinity;
  const levSet=new Set(((T.lev||{})[TAB]||[]).map(String));
  const ev=all.filter(e=>e.t>=from&&e.t<to&&e.sp>=+T.smin&&(!(+T.smax>0)||e.sp<+T.smax)&&(e.side==='Long'||e.side==='Short')&&(T.side==='all'||e.side===T.side)&&(!levSet.size||levSet.has(String(e.lev||'?')))).sort((a,b)=>a.t-b.t);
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
    const g=groups.get(key)||groups.set(key,{coin:e.coin,side:e.side,count:0,wins:0,profit:0,hl:0,maxSp:0,noLev:0,es:[]}).get(key);
    g.count++; g.es.push(e); if(isWin) g.wins++; g.profit+=profit; g.hl+=hl; if(e.sp>g.maxSp) g.maxSp=e.sp; if(!(lev>0)) g.noLev++;
  }
  const rows=[...groups.values()].map(g=>{
    const hlUsed=g.hl<TLC.lossFloor?TLC.lossFloor:g.hl;
    const ratio=g.profit/hlUsed;
    const ok=(g.count>=TLC.minCount||(+TLC.orSpike>0&&g.count>=1&&g.maxSp>+TLC.orSpike))&&ratio>=TLC.minRatio&&g.count>=Math.max(1,+T.minN||1);
    return Object.assign(g,{hlUsed,ratio,ok,m:metrics(g.es.map(e=>e.rb)),fm:qtForm(g.es),lev:[...new Set(g.es.map(e=>e.lev).filter(Boolean))].sort((a,b)=>(+a||1e9)-(+b||1e9)).join(', ')});
  });
  return {rows,used:ev.length-dup,dup,from,to,last};
}
function renderTL(all,last,keepCtl){
  TLARGS=[all,last]; tlS(); const ae=document.activeElement, box=document.getElementById('tlctl');
  if(!keepCtl&&!(box&&ae&&ae.tagName==='INPUT'&&box.contains(ae))) tlControls(all);
  const T=TLC; const R=tlCalc(all,last);
  const showAll=document.getElementById('tlall').checked;
  const q=(T.q||'').trim().toUpperCase();
  // набір колонок свій (кнопка ⚙ на цій сторінці)
  const offC=colOff('toplist'), mc=new Map(mainCols().map(c=>[c[0],c])), own=k=>{ const c=mc.get(k); return [[k,c[1],c[2]||'']]; };
  if(offC.has(TLSORT.k)||TLSORT.k==='ok'&&!showAll) TLSORT={k:'ratio',d:-1};
  const kf={coin:r=>r.coin,side:r=>r.side,count:r=>r.count,wins:r=>r.wins/r.count,maxSp:r=>r.maxSp,profit:r=>r.profit,hl:r=>r.hlUsed,ratio:r=>r.ratio,ok:r=>r.ok?1:0,neg:r=>r.m.neg/r.m.n,g0:r=>r.m.g0/r.m.n,g19:r=>r.m.g19/r.m.n,g35:r=>r.m.g35/r.m.n,g50:r=>r.m.g50/r.m.n,fm:r=>r.fm.k/r.fm.n*1000+r.fm.avg}[TLSORT.k];
  const sorted=R.rows.filter(r=>(showAll||r.ok)&&favOk(r.coin)&&(!q||r.coin.toUpperCase().includes(q)))
    .sort((a,b)=>{const x=kf(a),y=kf(b); return (x<y?-1:x>y?1:0)*TLSORT.d || b.ratio-a.ratio;});
  const topN=+T.top>0?+T.top:0; const view=topN?sorted.slice(0,topN):sorted;
  const okN=R.rows.filter(r=>r.ok).length;
  document.getElementById('tltitle').textContent=`TopList (profit / hypLoss) — показано ${view.length}${topN&&sorted.length>topN?' (топ '+topN+')':''}; пройшли ${okN} з ${R.rows.length} пар монета+сторона`;
  const f2=x=>x.toFixed(2).replace('.',',');
  const cols=[['#','#',''],['coin','Монета','l'],['side','Сторона','l'],...own('lev'),['count','Угод',''],['wins','Win ≥'+TLC.win+'%',''],['maxSp','Max спайк',''],['profit','Σ profit',''],['hl','Σ hypLoss',''],['ratio','Ratio',''],...['neg','g0','g19','g35','g50','fm'].flatMap(own)].filter(c=>!offC.has(c[0])).concat(showAll?[['ok','Пройшла','l']]:[]);
  const cell={'#':(r,i)=>i+1,coin:r=>`${favStar(r.coin)}<b>${esc(short(r.coin))}</b>${marksHtml(r.coin)}`,side:r=>sideTag(r.side),count:r=>r.count,wins:r=>`${Math.round(100*r.wins/r.count)}% (${r.wins})`,maxSp:r=>p1(r.maxSp),
    profit:r=>f2(r.profit),hl:r=>r.hl<TLC.lossFloor?`<span title="фактично ${f2(r.hl)}, підставлено ${TLC.lossFloor}">${f2(r.hlUsed)}*</span>`:f2(r.hlUsed),
    ratio:r=>`<span class="${r.ratio>=TLC.minRatio?'pos':'neg'}">${f2(r.ratio)}</span>`,ok:r=>r.ok?'<span class="st top">так</span>':'<span class="st bl">ні</span>',lev:r=>esc(r.lev)};
  const full={neg:r=>hcell(r.m.neg,r.m.n,r.m.neg?'neg':'',true),g0:r=>hcell(r.m.g0,r.m.n),g19:r=>hcell(r.m.g19,r.m.n),g35:r=>hcell(r.m.g35,r.m.n),g50:r=>hcell(r.m.g50,r.m.n),fm:r=>fmCell(r.fm)};
  document.getElementById('tl').innerHTML=`<thead><tr>${cols.map(([k,t,cl])=>`<th class="${cl} ${TLSORT.k===k?'sorted':''}" data-k="${k}">${t}${TLSORT.k===k?(TLSORT.d<0?' ↓':' ↑'):''}</th>`).join('')}</tr></thead><tbody>`+
    (view.length?view.map((r,i)=>`<tr class="click" data-c="${esc(r.coin)}" data-s="${r.side}"${r.ok?'':' style="opacity:.6"'}>${cols.map(([k,,cl])=>full[k]?full[k](r):`<td class="${cl}">${cell[k](r,i)}</td>`).join('')}</tr>`).join(''):`<tr><td class="l" colspan="${cols.length}">${favEmpty()||'Немає монет, що проходять умови'}</td></tr>`)+
    favOffRows({all,minN:1,shown:view.map(r=>r.coin),q,span:cols.length,
      tests:favTests({side:T.side,levs:((T.lev||{})[TAB]||[]).map(String),smin:+T.smin,smax:+T.smax,from:R.from,to:R.to,per:tlCalOn(T)?'свій період':`за ${+T.days} дн.`}),
      late:coin=>{ const i=sorted.findIndex(r=>r.coin===coin); if(i>=0) return `не в топ-${topN}: місце ${i+1} з ${sorted.length}`;
        const need=Math.max(1,+T.minN||1);
        return R.rows.filter(r=>r.coin===coin).map(r=>{ const w=[]; const byN=r.count>=TLC.minCount, bySp=+TLC.orSpike>0&&r.maxSp>+TLC.orSpike;
          if(!byN&&!bySp) w.push(`угод ${r.count}, треба від ${TLC.minCount}${+TLC.orSpike>0?` або спайк > ${String(TLC.orSpike).replace('.',',')}%`:''}`);
          if(r.count<need) w.push(`угод ${r.count}, «Мін. подій» ${need}`);
          if(!(r.ratio>=TLC.minRatio)) w.push(`ratio ${f2(r.ratio)}, треба від ${f2(+TLC.minRatio)}`);
          return r.side+': '+w.join(', '); }).join(' · ')||'не пройшла правила'; }})+'</tbody>';
  document.querySelectorAll('#tl th').forEach(th=>th.onclick=()=>{const k=th.dataset.k; if(k==='#'||k==='lev') return; if(TLSORT.k===k) TLSORT.d=-TLSORT.d; else TLSORT={k,d:(k==='coin'||k==='side'||k==='neg')?1:-1}; renderTL(all,last,true);});
  document.querySelectorAll('#tl tr.click').forEach(tr=>tr.onclick=()=>coinModal(tr.dataset.c,{side:tr.dataset.s||T.side,levs:((T.lev||{})[TAB]||[]).map(String),smin:+T.smin,smax:+T.smax||0}));
  // списки для бота
  const pick=s=>view.filter(r=>r.ok&&r.side===s).sort((a,b)=>b.ratio-a.ratio);
  const LL=[['Long',pick('Long')],['Short',pick('Short')]];
  document.getElementById('tllists').innerHTML=LL.map(([t,a],i)=>`<div class="list"><div class="head"><span class="st ${t==='Long'?'lg':'sh'}">TopList ${t} — ${a.length}</span><span><button data-i="${i}" data-u="1">Копіювати з USDT</button> <button data-i="${i}" data-u="0">без USDT</button></span></div><pre>${esc(a.length?a.map(r=>r.coin).join(','):'—')}</pre></div>`).join('');
  document.querySelectorAll('#tllists button').forEach(b=>b.onclick=()=>{const a=LL[+b.dataset.i][1]; copy(a.map(r=>b.dataset.u==='1'?r.coin:short(r.coin)).join(','));});
  const noLev=R.rows.reduce((s,r)=>s+r.noLev,0);
  document.getElementById('tlnote').innerHTML=`Параметри цієї таблиці окремі від фільтрів сторінки (зберігаються в браузері). Період: ${tlCalOn(T)?'свій, '+tlCalTxt(T)+'. ':(+T.days>0?T.days+' дн. ('+fDT(R.from)+' — '+fDT(R.last)+')':'весь період')+', відлік від останньої події у файлі. '}Клік по монеті — детальна статистика. `+
    `Подій взято: ${R.used}; пропущено як дублі (спайк &lt; ${TLC.bigSpike}%, та сама монета й сторона ближче ${TLC.dedupMin} хв до попередньої взятої): ${R.dup}${R.other?`; без сторони Long/Short: ${R.other}`:''}.`+
    (+T.smin<4?` <span class="warn">Спайк від ${T.smin}% — нижче 4%, для таких подій hypLoss рахується як для 4–5%.</span>`:'')+`<br>`+
    `profit = відкат ≥ ${TLC.win}% ? спайк × відкат/100 : 0. hypLoss: 4–5% → відкат ≥ 50% ? 0 : 1,5; 5–6% → 1,75; ≥6% → min(спайк − 4, 100/плече). Σ hypLoss &lt; ${TLC.lossFloor} → ${TLC.lossFloor} (позначено *). `+
    `Умова: ${+TLC.orSpike>0?`(угод ≥ ${TLC.minCount} або max спайк &gt; ${TLC.orSpike}%)`:`угод ≥ ${TLC.minCount}`} і ratio ≥ ${TLC.minRatio}.`+
    (noLev?`<br><span class="warn">Подій без плеча: ${noLev} — для них ліквідація не обмежує hypLoss (береться спайк − 4).</span>`:'');
}
document.getElementById('tlall').onchange=()=>{ if(TLARGS) renderTL(...TLARGS,true); };
document.getElementById('tlcopy').onclick=()=>{
  const ths=[...document.querySelectorAll('#tl thead th[data-k]')].map(th=>th.textContent.replace(/[↓↑]/g,'').trim());
  const trs=[...document.querySelectorAll('#tl tbody tr:not(.favoff)')];
  copy('| '+ths.join(' | ')+' |\n|'+ths.map(()=>'---').join('|')+'|\n'+trs.map(tr=>'| '+[...tr.children].map(td=>td.textContent.trim().replace(/^[★☆]/,'')).join(' | ')+' |').join('\n'));
};
function tbl(title,first,groups){
  let i=0;
  return `<div><h2>${title}</h2><div class="tw"><table><thead><tr><th>#</th><th class="l">${first}</th><th data-g="1">N</th><th>Медіана</th><th>CV</th><th data-g="1">${esc(lNeg())}</th><th>${lG0()}</th><th>${lGood()}</th><th>${lG35()}</th><th>${lG50()}</th><th data-g="1">Мін.</th><th>E</th></tr></thead><tbody>`+
    groups.filter(g=>g[1].length).map(([nm,es])=>{const m=metrics(es.map(e=>e.rb)); i++;
      return `<tr><td>${i}</td><td class="l">${nm==='Long'||nm==='Short'?sideTag(nm):esc(nm)}</td><td data-g="1">${m.n}</td><td>${p1(m.med)}</td><td>${cvs(m.cv)}</td>${hcell(m.neg,m.n,m.neg?'neg':'',true).replace('<td','<td data-g="1"')}${hcell(m.g0,m.n)}${hcell(m.g19,m.n)}${hcell(m.g35,m.n)}${hcell(m.g50,m.n)}<td data-g="1" class="${m.min<0?'neg':'pos'}">${sg(m.min)}</td><td class="${m.e<0?'neg':''}">${sg2(m.e)}</td></tr>`;}).join('')+'</tbody></table></div></div>';
}

// Вікно монети «Моєї таблиці»: події монети (типово за весь час), клік по заголовку — сортування, клік по даті — ця подія в «Ручному»
let EVSORT={k:'t',d:-1};
const levNum=e=>{ const v=parseFloat(String(e.lev??'').replace(',','.')); return v>0?v:null; };
// фільтри вікна: період, спайк від/до і «без проливів». При відкритті монети — весь час, решта зі сторінки
let MQ=null;
const mqNum=v=>{ const x=parseFloat(String(v??'').replace(/\s/g,'').replace(',','.')); return Number.isFinite(x)?x:null; };
// src — фільтри сторінки, з якої відкрито: {side,levs,smin,smax}; без нього — «Моя таблиця»
function coinModal(coin,src){
  const md=document.getElementById('modal'), box=document.getElementById('mbox');
  // оновлення даних при відкритому вікні: фільтри, поле вводу й місце прокрутки не чіпаємо
  if(MQ&&md.style.display==='flex'&&window._lastCoin===coin&&box.querySelector('.evtw')){ coinModalFill(coin,box.querySelector('.evtw').scrollTop); return; }
  const init=()=>({per:'all',from:'',to:'',smin:String(src?src.smin:LAST.smin).replace('.',','),smax:(src?src.smax:LAST.smax)>0?String(src?src.smax:LAST.smax).replace('.',','):'',noflush:!!S.noflush,alt:!!S.flalt,src});
  MQ=init(); window._lastCoin=coin; { const sd=src?src.side:S.side; DSUI.side=sd==='Long'||sd==='Short'?sd:'all'; }
  box.innerHTML=
    `<div style="display:flex;justify-content:space-between;align-items:center;gap:10px;margin-bottom:10px"><h2 id="mttl" style="font-size:18px;margin:0"></h2><button id="mclose">Закрити</button></div>`+
    `<div id="mmk"></div>`+
    `<div class="manq mbar"><div class="mqper" id="mbper"></div><div class="mqrow"><label>Спайк від</label><input id="mbmin" type="text" inputmode="decimal" placeholder="0"><label>до</label><input id="mbmax" type="text" inputmode="decimal" placeholder="∞"><span class="muted">%</span><button id="mbflush" title="Проливи лише в цьому вікні: classic або alternative"></button><button id="mbreset" title="Весь час, спайк і проливи зі сторінки">Скинути</button></div></div>`+
    `<div class="tw" id="msumw" style="margin-bottom:12px"><table id="cmsum"></table></div>`+
    `<div id="mdist"></div>`+
    `<div class="tw evtw"></div>`+
    `<div style="margin-top:12px"><button id="mcopy">Копіювати рядок монети (Markdown)</button></div>`;
  const g=id=>document.getElementById(id), fill=()=>coinModalFill(coin,0);
  const cal={q:()=>MQ,changed:()=>{ bar(); fill(); },bar:()=>bar()};
  const bar=()=>{ const cu=MQ.per==='custom'&&MQ.from;
    g('mbper').innerHTML=MAN_PER.map(([v,t,f])=>`<button data-per="${v}" class="${MQ.per===v?'on':''}" title="${v==='all'?'Весь час':'Останні '+f}">${t}</button>`).join('')+
      `<span class="mqsep"></span><button class="mqdt ${cu?'set':''}" title="Вибрати дати в календарі">${cu?manKUA(MQ.from)+' — '+(MQ.to?manKUA(MQ.to):'…'):'<span class="ph">з дати — по дату</span>'}</button>`;
    g('mbper').querySelectorAll('[data-per]').forEach(b=>b.onclick=()=>{ MQ.per=b.dataset.per; MQ.from=MQ.to=''; bar(); fill(); });
    g('mbper').querySelector('.mqdt').onclick=e=>{ e.stopPropagation(); manCal(cal,e.currentTarget); }; };
  const inputs=()=>{ g('mbmin').value=MQ.smin; g('mbmax').value=MQ.smax; };
  let deb=null; const typed=()=>{ MQ.smin=g('mbmin').value.trim(); MQ.smax=g('mbmax').value.trim(); clearTimeout(deb); deb=setTimeout(()=>{ if(window._lastCoin===coin) fill(); },250); };
  g('mbmin').oninput=g('mbmax').oninput=typed;
  g('mbreset').onclick=()=>{ clearTimeout(deb); MQ=init(); inputs(); bar(); fill(); };
  g('mbflush').onclick=e=>{ e.stopPropagation(); manFlushMenu(e.currentTarget,()=>MQ.noflush?(MQ.alt?'alt':'all'):'',m=>{ MQ.noflush=!!m; MQ.alt=m==='alt'; fill(); }); };
  inputs(); bar();
  md.style.display='flex'; md.scrollTop=0;
  g('mclose').onclick=()=>{md.style.display='none';window._lastCoin=null;};
  md.onclick=e=>{if(e.target===md){ md.style.display='none'; window._lastCoin=null; }};
  fill();
}
// перерахунок вікна за його фільтрами: заголовок, рядок монети, список подій
function coinModalFill(coin,keep){
  const box=document.getElementById('mbox'), smin=mqNum(MQ.smin)??0, smax=mqNum(MQ.smax)??0, rg=manRange(MQ);
  // сторона і плече — як на сторінці; період, спайк і проливи — свої
  const cf=parseDt(S.cutFrom), ct=parseDt(S.cutTo);
  const side=MQ.src?MQ.src.side:S.side, levSet=new Set((MQ.src?MQ.src.levs:((S.lev||{})[TAB]||[])).map(String));
  let es=CACHE[TAB].ev.filter(e=>e.coin===coin&&(!rg||e.t>=rg[0]&&e.t<rg[1])&&!(cf!=null&&ct!=null&&e.t>=cf&&e.t<=ct)&&e.sp>=smin&&(!(smax>0)||e.sp<smax)&&(side==='all'||e.side===side)&&(!levSet.size||levSet.has(String(e.lev))));
  let flOut=0; if(MQ.noflush){ manFlushes(); const n=es.length, kp=MQ.alt?manFlKeep(CACHE[TAB].ev):null; es=es.filter(e=>!manInFlush(e.t)||!!kp&&kp.has(e)); flOut=n-es.length; }
  { const b=document.getElementById('mbflush'); b.classList.toggle('on',MQ.noflush); b.textContent=flLabel(MQ.noflush?(MQ.alt?'alt':'all'):''); }
  const XS=xSel(), XALL=(CACHE[TAB].xcols||[]), XI=XS.map(c=>XALL.indexOf(c));
  const cols=[['t','Дата','l',e=>e.t],['side','Сторона','l',e=>e.side],['lev','Плече','',levNum],['sp','Спайк','',e=>e.sp],['rb','Відкат','',e=>e.rb],
    ...XS.map((c,i)=>['x:'+c.label,c.label,'',e=>e.x?e.x[XI[i]]:null])];
  const nil=v=>v==null||v===''||Number.isNaN(v);
  const draw=top=>{
    const col=cols.find(c=>c[0]===EVSORT.k)||cols[0], k=col[0], d=col[0]===EVSORT.k?EVSORT.d:-1, val=col[3];
    const rows=es.slice().sort((a,b)=>{ const x=val(a), y=val(b); if(nil(x)||nil(y)) return nil(x)-nil(y)||b.t-a.t;
      return (typeof x==='string'?x.localeCompare(String(y)):x-y)*d||b.t-a.t; });
    const tw=box.querySelector('.evtw');
    if(!es.length){ tw.innerHTML='<div class="muted" style="padding:18px;text-align:center">За цей період і спайк подій немає.</div>'; return; }
    tw.innerHTML=`<table class="evtbl"><thead><tr>${cols.map(([ck,t,cl])=>`<th class="${cl} ${ck===k?'sorted':''}" data-k="${esc(ck)}">${esc(t)}${ck===k?(d<0?' ↓':' ↑'):''}</th>`).join('')}</tr></thead><tbody>`+
      rows.map((e,i)=>`<tr><td class="l"><button class="evl" data-i="${i}" title="Відкрити цю подію в «Ручному»">${fDT(e.t)}</button></td><td class="l">${sideTag(e.side)}</td><td>${e.lev?esc(e.lev)+'x':'—'}</td><td>${p1(e.sp)}</td><td class="${e.rb<(+S.negT||0)?'neg':e.rb>=S.good?'pos':''}">${p1(e.rb)}</td>${XS.map((c,j)=>`<td>${fx(e.x?e.x[XI[j]]:null,c.pct)}</td>`).join('')}</tr>`).join('')+'</tbody></table>';
    tw.scrollTop=top;
    tw.querySelectorAll('th').forEach(th=>th.onclick=()=>{ const ck=th.dataset.k; EVSORT=ck===k?{k:ck,d:-d}:{k:ck,d:ck==='side'?1:-1}; draw(0); });
    tw.querySelectorAll('.evl').forEach(b=>b.onclick=()=>manGoEvent(rows[+b.dataset.i]));
  };
  const pl=(MAN_PER.find(p=>p[0]===MQ.per)||[])[2]||manKUA(MQ.from)+' — '+(MQ.to?manKUA(MQ.to):'…');
  const flt=[`спайки ${(smax>0?`${smin}–${smax}%`:`від ${smin}%`).replace(/\./g,',')}`,side!=='all'?side:'',levSet.size?'плече '+[...levSet].map(x=>x+'x').join(', '):'',pl,MQ.noflush?(MQ.alt?'пролив: alternative':'пролив: classic'):''].filter(Boolean).join(' · ');
  document.getElementById('mttl').innerHTML=`${esc(coin)} · ${esc(TAB)} · ${esc(flt)} <span class="muted" style="font-weight:400;font-size:13px">подій: ${es.length}${flOut?` · прибрано ${flOut}`:''}</span>`;
  document.getElementById('mmk').innerHTML=marksLine(coin)+(MQ.src&&MQ.src.mark&&MQ.src.mark[0]?qtMarkLine(...MQ.src.mark):''); dsFill(coin);
  // той самий рядок, що й у головній таблиці (ті самі видимі колонки)
  document.getElementById('msumw').style.display=es.length?'':'none';
  if(es.length){
    const t0=rg&&rg[0]>-Infinity?rg[0]:es.reduce((m,e)=>e.t<m?e.t:m,Infinity), t1=rg?Math.min(rg[1],LAST.last):LAST.last;
    const V=coinView(), sum=coinRow(coin,es,Math.max((t1-t0)/DAY,1/24)); sum.rank=1;
    document.getElementById('cmsum').innerHTML=V.head()+`<tbody><tr>${V.row(sum)}</tr></tbody>`;
  }
  draw(keep);
  document.getElementById('mcopy').onclick=()=>{
    if(!es.length){ toast('Немає подій'); return; }
    const m=metrics(es.map(e=>e.rb));
    const sd=s=>{const x=es.filter(e=>e.side===s);return x.length?`${Math.round(100*x.filter(e=>e.rb>=S.good).length/x.length)}% (${x.length})`:'—';};
    copy(`| # | Монета | N | Медіана | CV | ${lNeg()} | ${lG0()} | ${lGood()} | ${lG35()} | ${lG50()} | Мін. | E | Long | Short | Плече |\n|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|\n| 1 | ${short(coin)} | ${m.n} | ${p1(m.med)} | ${cvs(m.cv)} | ${P(m.neg,m.n)} | ${P(m.g0,m.n)} | ${P(m.g19,m.n)} | ${P(m.g35,m.n)} | ${P(m.g50,m.n)} | ${sg(m.min)} | ${sg2(m.e)} | ${sd('Long')} | ${sd('Short')} | ${[...new Set(es.map(e=>e.lev).filter(Boolean))].join(', ')} |`);
  };
}

// чистий % профіту позиції від ролбеку: позиція проти спайку, без плеча на розмір (умовно $100)
// ролбек ≥0 → спайк×ролбек/100; ролбек <0 → −спайк×|ролбек|/100, але не більше ліквідації 100/плече
const LEVN=new Map(); // плече-рядок → число
function netPct(e){ let lev=LEVN.get(e.lev); if(lev===undefined) LEVN.set(e.lev,lev=parseFloat(String(e.lev).replace(',','.'))); const v=e.sp*e.rb/100; if(v>=0) return v; return lev>0?Math.max(v,-100/lev):v; }
function mainCols(){
  // [ключ, назва, клас, завжди видима]
  // 5-й елемент true — нова колонка, прихована за замовчуванням (вмикається в панелі колонок)
  return [['rank','#','',true],['coin','Монета','l',true],['lev','Плече'],['ds','Зони 1 / 2 / 3, %'],['n','N'],['freq','Подій/добу','',false,true],['spm','Сер. спайк','',false,true],['med','Медіана'],['mean','Середнє','',false,true],['p25','P25','',false,true],['p75','P75','',false,true],['max','Макс.','',false,true],['cv','CV'],['neg',lNeg()],['g0',lG0()],['g19',lGood()],['g35',lG35()],['g50',lG50()],['wil','Надійна '+lGood(),'',false,true],['rec','Останні 10','',false,true],['fm','Форма'],['min','Мін.'],['e','E'],['pnl','Профіт Σ'],['pnla','Профіт сер.'],['pf','PF','',false,true],['sh','Sharpe','',false,true],['dd','Просадка','',false,true],['ser','Серія мінусів','',false,true],['L','Long %','cL'],['S','Short %','cS']];
}
// «Додаткові параметри» в панелі колонок: приховані за замовчуванням
const COL_EXT=new Set(['ds','freq','spm','med','mean','p25','p75','max','cv','wil','rec','min','e','pnl','pnla','pf','sh','dd','ser']);
// видимість колонки: старі — видимі, якщо не в S.hideCols; нові (opt) — лише якщо в S.showCols
function colVis(c){ return c[3]||(c[4]?(S.showCols||[]).includes(c[0]):!(S.hideCols||[]).includes(c[0])); }
// У кожної таблиці свій набір колонок. «Моя таблиця» (і рядок у вікні монети) — S.hideCols/S.showCols; TopList і «Тестовий» —
// список прихованих S.colP[сторінка]. Спершу він повторює «Мою таблицю», як було, поки вибір був спільний.
const COL_PAGES={toplist:['TopList',()=>[['lev'],['count','Угод'],['wins','Win ≥'+TLC.win+'%'],['maxSp','Max спайк'],['profit','Σ profit'],['hl','Σ hypLoss'],['ratio','Ratio'],['neg'],['g0'],['g19'],['g35'],['g50'],['fm']]],
  test:['Тестовий',()=>[['qm','Оцінка'],['q','Бал'],['qa','Бал весь час'],['fm'],['lev'],['n'],['spm'],['med'],['mean'],['cv'],['z0','<0%'],['z1','<'+QT_LO+'%'],['z2',QT_LO+'–'+QT_OK+'%'],['z3',QT_OK+'–'+(QT_TOP-1)+'%'],['z4',QT_TOP+'%+'],['min'],['pnl'],['pnla'],['L'],['S']]]};
function colOff(p){ S.colP=S.colP||{};
  if(!Array.isArray(S.colP[p])){ const mc=new Map(mainCols().map(c=>[c[0],c])); S.colP[p]=COL_PAGES[p][1]().filter(([k,t])=>!t&&!colVis(mc.get(k))).map(c=>c[0]); }
  return new Set(S.colP[p]); }
const colPage=()=>Object.keys(COL_PAGES).find(p=>document.getElementById('pg-'+p).style.display!=='none')||'table';
function buildColPanel(){
  const box=document.getElementById('colpanel'); if(!box||!CACHE[TAB]) return;
  const pg=colPage(), own=COL_PAGES[pg], mc=mainCols(), off0=own?colOff(pg):null;
  // [ключ, назва, увімкнена]
  const cols=own?own[1]().map(([k,t])=>[k,t||mc.find(c=>c[0]===k)[1],!off0.has(k)]):mc.filter(c=>!c[3]).map(c=>[c[0],c[1],colVis(c)]);
  const set=off=>{ const o=new Set(off);
    if(own) S.colP[pg]=[...o];
    else { for(const p in COL_PAGES) colOff(p); // решта таблиць не мають змінитись разом із цією
      const opt=mc.filter(c=>c[4]).map(c=>c[0]); S.hideCols=[...o].filter(k=>!opt.includes(k)); S.showCols=opt.filter(k=>!o.has(k)); }
    saveSettings(); render(); buildColPanel(); };
  const ext=cols.filter(c=>COL_EXT.has(c[0])), base=cols.filter(c=>!COL_EXT.has(c[0]));
  const list=a=>a.map(c=>`<label class="xchk"><input type="checkbox" data-k="${c[0]}" ${c[2]?'checked':''}> ${esc(c[1])}</label>`).join('');
  const g=id=>box.querySelector('#'+id), off=a=>a.filter(c=>!c[2]).map(c=>c[0]), keys=a=>a.map(c=>c[0]);
  g('cp-title').textContent='Колонки: '+(own?own[0]:'Моя таблиця');
  g('cp-main').innerHTML=list(base); g('cp-ext').innerHTML=list(ext); g('cp-exth').style.display=ext.length?'':'none';
  g('cp-count').textContent=`${cols.filter(c=>c[2]).length} з ${cols.length} увімкнено · лише для цієї таблиці`;
  box.querySelectorAll('.cp-list input').forEach(inp=>inp.onchange=()=>set([...box.querySelectorAll('.cp-list input:not(:checked)')].map(i=>i.dataset.k)));
  // «Всі» / «Жодної» — лише для свого списку, інший не чіпають
  g('cp-main-all').onclick=()=>set(off(ext));
  g('cp-main-none').onclick=()=>set([...keys(base),...off(ext)]);
  g('cp-ext-all').onclick=()=>set(off(base));
  g('cp-ext-none').onclick=()=>set([...off(base),...keys(ext)]);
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
function coinThs(){ const t=document.getElementById('coins'); return t&&t.tHead&&t.tHead.rows.length?[...t.tHead.rows[t.tHead.rows.length-1].cells]:[]; }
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
// підсвітка часток кольором (вмикається/вимикається, пам'ятається в браузері)
function paintHeatBtn(){ const b=document.getElementById('heatbtn'); if(b){ b.classList.toggle('on',HEAT); b.textContent=HEAT?'Підсвітка: увімк.':'Підсвітка: вимк.'; } }
document.getElementById('heatbtn').onclick=()=>{ HEAT=!HEAT; try{ localStorage.setItem(HEAT_KEY,HEAT?'1':'0'); }catch(e){} paintHeatBtn(); render(); if(document.getElementById('modal').style.display==='flex'&&window._lastCoin) coinModal(window._lastCoin); };
paintHeatBtn();
// Ctrl + коліщатко над таблицею: масштаб таблиці (а не всієї сторінки)
addEventListener('wheel',e=>{ if(!(e.ctrlKey||e.metaKey)||!e.target.closest||!e.target.closest('#coins')) return; e.preventDefault(); setTZ(TZ+(e.deltaY<0?0.1:-0.1)); },{passive:false});
applyTZ();

function copyMarkdown(){
  const trs=[...document.querySelectorAll('#coins tbody tr:not(.favoff)')];
  const ths=[...document.querySelectorAll('#coins thead th[data-k]')].map(th=>th.textContent.replace(/[↓↑]/g,'').trim());
  const head='| '+ths.join(' | ')+' |\n|'+ths.map(()=>'---').join('|')+'|';
  copy(head+'\n'+trs.map(tr=>'| '+[...tr.children].map(td=>td.textContent.trim().replace(/^[★☆]/,'').replace(/\s*мало$/,' (мало)')).join(' | ')+' |').join('\n'));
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
  syncSlider(); favPaint();
  buttons('sides',SIDES,S.side,v=>{S.side=v;saveSettings();syncControls();render();});
  buttons('tops',TOPS,S.top,v=>{S.top=v;saveSettings();syncControls();render();});
  paintFlushBtn();
}
function paintFlushBtn(){ if(typeof mkPaintBtn==='function') mkPaintBtn(); if(typeof ipPaintBtn==='function') ipPaintBtn();
  const b=document.getElementById('gflush'); if(b){ b.classList.toggle('on',!!S.noflush); b.textContent=flLabel(flMode()); } }
// два типи, вибір у меню кнопки (manFlushMenu), увімкнено не більше одного: 'all' (classic) — прибрати весь пролив;
// 'alt' (alternative) — лишити першу подію й нові максимуми спайку (manFlKeep у manual.js)
const flLabel=m=>'Flush dump: '+(m==='alt'?'alternative':m?'classic':'off')+' ▾';
function flMode(){ return S.noflush?(S.flalt?'alt':'all'):''; }
function setFlush(m){ S.noflush=!!m; S.flalt=m==='alt'; saveSettings(); paintFlushBtn(); render(); toast(m==='alt'?'Проливи: alternative на всіх сторінках':m?'Проливи: classic на всіх сторінках':'Проливи знову враховано'); }
document.getElementById('gflush').onclick=e=>{ e.stopPropagation(); if(typeof manFlushMenu==='function') manFlushMenu(e.currentTarget,flMode,setFlush); };
{ const b=document.getElementById('mkbtn'); if(b){ b.onclick=e=>{ e.stopPropagation(); mkMenu(b); }; mkPaintBtn(); } }
{ const b=document.getElementById('gonebtn'); if(b) b.onclick=mkGoneToggle; }
{ const b=document.getElementById('ipbtn'); if(b){ b.onclick=e=>{ e.stopPropagation(); ipMenu(b); }; ipPaintBtn(); } }
function buildSettings(){
  const box=document.getElementById('settings');
  const GR=[['Пороги колонок',['negT','g0T','good','g35T','g50T']],['E (умовне)',['k','m']]];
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
async function openBuffer(buf,name,silent,snap){
  if(!silent) document.getElementById('fname').textContent='Відкриваю '+name+'...';
  const zsig=zipSig(buf);
  const book=await openBookW(buf,zsig);
  if(snap){ book.snapKey=snap; book.snapMeta={sig:zsig,name}; }
  await useBook(book,name);
}
async function useBook(book,name){
  const names=book.sheets.map(s=>s.name);
  const tabs=names.filter(n=>/events$/i.test(n.trim())&&!/^arhiv/i.test(n));
  if(!tabs.length) throw new Error('У файлі немає аркушів *Events. Аркуші: '+names.join(', '));
  tabs.sort((a,b)=>(isMain(b)-isMain(a)));
  if(BOOK&&BOOK!==book&&BOOK.close) BOOK.close();
  BOOK=book; FILE=name; CACHE={}; TABS=tabs;
  document.getElementById('fname').textContent=name;
  document.getElementById('empty').style.display='none'; document.getElementById('app').style.display='';
  const modalOpen=document.getElementById('modal').style.display==='flex';
  await selectTab(TABS.includes(TAB)?TAB:TABS[0]);
  if(modalOpen&&LAST&&window._lastCoin) coinModal(window._lastCoin);
  if(book.tabCols) finishBook(book,book.snapKey,book.snapMeta);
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
function setLive(txt,bad){ const h=bad?'<span class="neg">'+esc(txt)+'</span>':esc(txt); document.getElementById('livest').innerHTML=h;
  // верхня панель прихована, тож стан оновлення дублюється праворуч від «Моя таблиця / TopList»
  const s2=document.getElementById('livest2'); if(s2){ s2.innerHTML=h; s2.classList.toggle('busy',/оновлюю|качаю|показано збережене/.test(txt)); } }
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
  if(SRC&&SRC.type==='hist'){ if(SRC.base) histLive(SRC,manual); return; } // сама історія не змінюється, лише свіжі події
  if(!SRC||busy){ if(busy&&manual) PENDING=true; return; } busy=true; const MY=SRC;
  setLive('оновлюю...');
  // дані з колектора; якщо їх нема — пробуємо раз на 10 хв, а поки що запасне джерело
  let pubErr='';
  if(MY.type==='pub'){
    if(!(MY.pubFail&&Date.now()-MY.pubFail<600000)){
      try{ await refreshServer(MY); MY.pubFail=0; busy=false; if(PENDING){ PENDING=false; refreshNow(true); } return; }
      catch(e){ MY.pubFail=Date.now(); pubErr=/HTTP 404/.test(e.message)?'дані з колектора ще не викладені (spikes/publish.mjs на ПК)':'дані з колектора: '+e.message;
        console.warn('Moon Stats:',pubErr,e); if(SRC!==MY){ busy=false; if(PENDING){ PENDING=false; refreshNow(true); } return; } }
    } else pubErr='дані з колектора ще не викладені';
    if(BOOK&&BOOK.pub){ setLive('показано попередні дані · '+pubErr); busy=false; return; }
    if(!MY.url){ const m=pubErr+'. Запасного джерела для '+EXN[MY.ex]+' немає.'; setLive(m,true); document.getElementById('empty').textContent=m; busy=false; return; }
  }
  if(MY.type==='srv'&&!srvDead()){
    try{ await refreshServer(MY); busy=false; if(PENDING){ PENDING=false; refreshNow(true); } return; }
    catch(e){
      // гілки з готовими даними немає (404) — до кінця сесії не смикаємо сервер щохвилини
      if(/HTTP 404/.test(e.message)) try{ sessionStorage.setItem('moonstats_srv_dead','1'); }catch(_){}
      else console.warn('Moon Stats: готових даних з сервера немає, качаю таблицю напряму:',e);
      if(SRC!==MY){ busy=false; if(PENDING){ PENDING=false; refreshNow(true); } return; } setLive('качаю таблицю...'); }
  }
  if(MY.type==='spike'||(MY.type==='pub'&&MY.spike)){
    try{ await refreshSpike(MY); }
    catch(e){ if(SRC===MY){ e.message=(pubErr?pubErr+'; запасне джерело: ':'')+e.message; setLive('Помилка: '+e.message,true); if(!BOOK) document.getElementById('fname').innerHTML='<span class="neg">'+esc(e.message)+'</span>'; } }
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
    if(MY.type!=='handle') name=EXN[MY.ex||EXCH]+' · '+name;
    // таблиця не змінилась (ті самі CRC аркушів) — нічого не перераховуємо
    const zs=zipSig(buf);
    if(zs&&BOOK&&BOOK.zsig===zs&&FILE===name){ setLive('без змін, перевірено о '+hm()+' · остання подія '+(LAST?fDT(LAST.last):'—')); busy=false; if(PENDING){PENDING=false; refreshNow(true);} return; }
    await openBuffer(buf,name,true,MY.type!=='handle'?snapKey(MY.ex||EXCH,'xlsx',MY.url):null);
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
// CSV: поля вирізаються цілими шматками (indexOf), а не по одному символу — у рази швидше на 300k рядків
function parseCsv(txt){
  const rows=[], N=txt.length; let row=[], i=0;
  while(i<N){
    let f;
    if(txt.charCodeAt(i)===34){ // поле в лапках
      f=''; let j=i+1;
      for(;;){ const k=txt.indexOf('"',j); if(k<0){ f+=txt.slice(j); i=N; break; }
        if(txt.charCodeAt(k+1)===34){ f+=txt.slice(j,k+1); j=k+2; continue; }
        f+=txt.slice(j,k); i=k+1; break; }
      // як і раніше: символи після закриваючої лапки до коми/кінця рядка дописуються до поля
      let c=txt.indexOf(',',i), n=txt.indexOf('\n',i); if(c<0) c=N; if(n<0) n=N;
      const e=Math.min(c,n); if(e>i) f+=txt.slice(i,e).replace(/"/g,''); i=e;
    } else {
      let c=txt.indexOf(',',i), n=txt.indexOf('\n',i); if(c<0) c=N; if(n<0) n=N;
      const e=Math.min(c,n); f=txt.slice(i,e); i=e;
    }
    if(i>=N){ row.push(f); rows.push(row); break; }
    if(txt.charCodeAt(i)===44){ row.push(f); i++; if(i>=N){ row.push(''); rows.push(row); } }
    else { row.push(f.endsWith('\r')?f.slice(0,-1):f); rows.push(row); row=[]; i++; }
  }
  return rows;
}
function rowsToSpikeCols(rows){
  const h=(rows[0]||[]).map(c=>String(c||'').trim().toLowerCase());
  const f=p=>h.findIndex(x=>x&&x.startsWith(p));
  const ci={d:f('date'),ty:f('type'),c:f('coin'),l:f('leverage'),s:f('side'),sp:f('spike'),rb:f('rollback')};
  for(const [k,n] of [['d','Date'],['ty','Type'],['c','Coin'],['s','Side'],['sp','SpikePercent'],['rb','RollbackPercent']]) if(ci[k]<0) throw new Error('у таблиці MoonSpikeStats немає колонки '+n);
  const by=Object.create(null), bad={}; for(const [,ty] of SPIKE_TABS){ by[ty]=makeCols(0); bad[ty]=0; }
  const SD=memo(normSide), LV=memo(normLev), CO=memo(s=>s.trim()), TY=memo(s=>s.trim());
  for(let i=1;i<rows.length;i++){
    const r=rows[i]; const coin=CO(String(r[ci.c]??'')); if(!coin) continue;
    const ty=TY(String(r[ci.ty]??'')); const B=by[ty]; if(!B) continue;
    const t=parseDt(r[ci.d]), sp=parsePct(r[ci.sp]), rb=parsePct(r[ci.rb]);
    if(t==null||sp==null||rb==null){ bad[ty]++; continue; }
    B.push(t,coin,SD(String(r[ci.s]??'')),ci.l>=0?LV(String(r[ci.l]??'')):'',sp,rb,[]);
  }
  const out={}; for(const [name,ty] of SPIKE_TABS) out[name]=by[ty].done(bad[ty]); return out;
}
function spikeBookFromCols(cols,sig){
  return {server:true,spike:true,sig,cols,sheets:SPIKE_TABS.map(([n])=>({name:n})),
    loadTab:async name=>colsToTab(cols[name])};
}
function spikeBook(rows,sig){ return spikeBookFromCols(rowsToSpikeCols(rows),sig); }

// ---------- Фоновий потік: завантаження й розбір CSV/XLSX не блокують сторінку ----------
// Той самий код (функції вище) збирається в Blob-worker; якщо Worker недоступний — працює тут же.
let WK=null, WKN=0; const WKP=new Map();
function wkSrc(){
  const fns=[inflateRaw,readZip,unesc,attr,openBook,parseDtFast,parseDt,parsePct,parseX,parseCsv,makeCols,fixCoins,colsBuffers,normSide,normLev,memo,rowsToTabCols,rowsToSpikeCols,spikeFetchText];
  return `"use strict";const DAY=${DAY};const ENT=${JSON.stringify(ENT)};const ATTR_RE={};const d2=${d2};const SPIKE_TABS=${JSON.stringify(SPIKE_TABS)};\n`+
    fns.map(String).join('\n')+`
const BOOKS=new Map();
onmessage=async e=>{ const {id,op}=e.data; const post=(o,tr)=>postMessage(Object.assign({id},o),tr||[]);
  try{
    if(op==='csv'){ const txt=await spikeFetchText(e.data.url); const sig=txt.length+':'+txt.slice(0,300);
      if(sig===e.data.sig){ post({same:true,sig}); return; }
      const cols=rowsToSpikeCols(parseCsv(txt)); post({sig,cols},Object.values(cols).flatMap(colsBuffers)); }
    else if(op==='xlsx'){ const b=await openBook(e.data.buf); BOOKS.set(e.data.book,b); post({sheets:b.sheets}); }
    else if(op==='tab'){ const b=BOOKS.get(e.data.book); if(!b) throw new Error('книга вже закрита'); const C=rowsToTabCols(await b.readSheet(e.data.name),e.data.name); post({cols:C},colsBuffers(C)); }
    else if(op==='drop'){ BOOKS.delete(e.data.book); }
  }catch(err){ post({err:String(err&&err.message||err)}); } };`;
}
function wk(){
  if(WK!==null) return WK;
  try{ const u=URL.createObjectURL(new Blob([wkSrc()],{type:'text/javascript'})); WK=new Worker(u);
    WK.onmessage=e=>{ const p=WKP.get(e.data.id); if(!p) return; WKP.delete(e.data.id); e.data.err?p[1](new Error(e.data.err)):p[0](e.data); };
    WK.onerror=e=>{ console.warn('Moon Stats: фоновий потік недоступний, рахую на сторінці',e); for(const [,p] of WKP) p[1](new Error('worker')); WKP.clear(); WK=false; };
  }catch(e){ WK=false; }
  return WK;
}
function wcall(msg,tr){ const w=wk(); if(!w) return null; const id=++WKN; return new Promise((res,rej)=>{ WKP.set(id,[res,rej]); w.postMessage(Object.assign({id},msg),tr||[]); }); }
async function spikeFetchText(url){
  let r;
  try{ r=await fetch(url+(url.includes('?')?'&':'?')+'_t='+Date.now(),{cache:'no-store',signal:AbortSignal.timeout(240000)}); }
  catch(e){ if(e.name==='TimeoutError') throw new Error('Google-таблиця не відповідає'); throw new Error('не вдалося завантажити MoonSpikeStats. Відкрий доступ до таблиці: Поділитися → «Усі, хто має посилання» → Читач (або опублікуй її в Інтернеті).'); }
  if(!r.ok) throw new Error('Google відповів '+r.status+'. Перевір доступ до таблиці MoonSpikeStats за посиланням.');
  const txt=await r.text();
  if(/^\s*<(!doctype|html)/i.test(txt)) throw new Error('замість таблиці прийшла сторінка входу Google. Відкрий доступ: Поділитися → «Усі, хто має посилання» → Читач.');
  return txt;
}
// CSV MoonSpikeStats → колонки (у фоні). Повертає {same:true}, якщо дані не змінились.
async function spikeCols(url,prevSig){
  const p=wcall({op:'csv',url,sig:prevSig});
  if(p){ try{ return await p; }catch(e){ if(e.message!=='worker') throw e; } }
  const txt=await spikeFetchText(url); const sig=txt.length+':'+txt.slice(0,300);
  if(sig===prevSig) return {same:true,sig};
  await new Promise(r=>setTimeout(r,0));
  return {sig,cols:rowsToSpikeCols(parseCsv(txt))};
}
// .xlsx → книга, аркуші якої розбираються у фоні
let BOOKN=0;
async function openBookW(buf,zsig){
  const id=++BOOKN, p=wcall({op:'xlsx',buf,book:id},[buf]);
  if(p){ try{ const r=await p;
      return {sheets:r.sheets,zsig,tabCols:name=>wcall({op:'tab',book:id,name}).then(x=>x.cols),close:()=>wcall({op:'drop',book:id})}; }
    catch(e){ if(e.message!=='worker') throw e; throw new Error('фоновий потік зупинився, онови сторінку'); } }
  const b=await openBook(buf);
  return {sheets:b.sheets,zsig,readSheet:b.readSheet,tabCols:async name=>rowsToTabCols(await b.readSheet(name),name)};
}
// «відбиток» .xlsx без розпаковки: імена + CRC32 + розміри файлів з центрального каталогу zip
function zipSig(buf){
  try{ const d=new DataView(buf), n=buf.byteLength; let e=-1;
    for(let i=n-22;i>=Math.max(0,n-22-65535);i--){ if(d.getUint32(i,true)===0x06054b50){e=i;break;} }
    if(e<0) return null; const cnt=d.getUint16(e+10,true); let p=d.getUint32(e+16,true); const u8=new Uint8Array(buf), dec=new TextDecoder(); let s='';
    for(let k=0;k<cnt;k++){ if(d.getUint32(p,true)!==0x02014b50) return null;
      const nl=d.getUint16(p+28,true), xl=d.getUint16(p+30,true), cl=d.getUint16(p+32,true); const nm=dec.decode(u8.subarray(p+46,p+46+nl));
      if(!/^docprops\//i.test(nm)) s+=nm+':'+d.getUint32(p+16,true).toString(16)+':'+d.getUint32(p+24,true)+';';
      p+=46+nl+xl+cl; }
    return s; }catch(e){ return null; }
}

// ---------- Кеш у браузері: останні дані біржі, зашифровані ключем сайту ----------
// Відкриття сайту/перемикання біржі показує їх одразу, а свіжі дані підтягуються у фоні.
const SNAP_CACHE='moonstats-snap-v1';
const snapKey=(ex,kind,url)=>{ let h=0; for(const ch of String(url||'')) h=(h*31+ch.charCodeAt(0))|0; return 'https://moonstats.local/snap/'+ex+'/'+kind+'/'+(h>>>0).toString(36); };
function packCols(meta,tabs){
  const head={meta,tabs:[]}, bufs=[]; let off=0;
  for(const [name,C] of Object.entries(tabs)){
    const parts=[['t',C.t],['sp',C.sp],['rb',C.rb],['c',C.c],['s',C.s],['l',C.l],...C.x.map((a,j)=>['x'+j,a])].map(([k,a])=>{ const pad=(8-off%8)%8; off+=pad; if(pad) bufs.push(new Uint8Array(pad)); const r={k,o:off,n:a.length,ty:a.constructor.name}; bufs.push(new Uint8Array(a.buffer,a.byteOffset,a.byteLength)); off+=a.byteLength; return r; });
    head.tabs.push({name,n:C.n,bad:C.bad,xcols:C.xcols,coins:C.coins,sides:C.sides,levs:C.levs,nx:C.x.length,parts});
  }
  const hj=te.encode(JSON.stringify(head)), out=new Uint8Array(4+hj.length+((8-(4+hj.length)%8)%8)+off);
  new DataView(out.buffer).setUint32(0,hj.length,true); out.set(hj,4); let p=out.length-off; for(const b of bufs){ out.set(b,p); p+=b.length; }
  return out;
}
function unpackCols(u8){
  const hl=new DataView(u8.buffer,u8.byteOffset).getUint32(0,true); const head=JSON.parse(td.decode(u8.subarray(4,4+hl)));
  const base=4+hl+((8-(4+hl)%8)%8), T={Float64Array,Uint32Array,Uint16Array}; const tabs={};
  for(const t of head.tabs){ const P={}; for(const p of t.parts){ const Ty=T[p.ty]; P[p.k]=new Ty(u8.buffer.slice(u8.byteOffset+base+p.o,u8.byteOffset+base+p.o+p.n*Ty.BYTES_PER_ELEMENT)); }
    tabs[t.name]={n:t.n,bad:t.bad,xcols:t.xcols,coins:t.coins,sides:t.sides,levs:t.levs,t:P.t,sp:P.sp,rb:P.rb,c:P.c,s:P.s,l:P.l,x:Array.from({length:t.nx},(_,j)=>P['x'+j])}; }
  return {meta:head.meta,tabs};
}
async function snapSave(key,meta,tabs){
  if(!KEY||typeof caches==='undefined') return;
  try{ const raw=packCols(meta,tabs);
    const gz=new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer());
    const iv=crypto.getRandomValues(new Uint8Array(12)); const ct=new Uint8Array(await crypto.subtle.encrypt({name:'AES-GCM',iv},KEY,gz));
    const out=new Uint8Array(15+ct.length); out.set([77,83,49]); out.set(iv,3); out.set(ct,15);
    await (await caches.open(SNAP_CACHE)).put(key,new Response(out));
  }catch(e){ console.warn('Moon Stats: не вдалося зберегти кеш',e); }
}
async function snapLoad(key){
  if(!KEY||typeof caches==='undefined') return null;
  try{ const hit=await (await caches.open(SNAP_CACHE)).match(key); if(!hit) return null;
    return unpackCols(await unseal(new Uint8Array(await hit.arrayBuffer()))); }catch(e){ return null; }
}
// книга з готових колонок (кеш або фоновий розбір усіх аркушів)
function colsBook(tabs,extra){ return Object.assign({server:true,cols:tabs,sheets:Object.keys(tabs).map(name=>({name})),loadTab:async name=>colsToTab(tabs[name])},extra||{}); }
// після показу першого аркуша — у фоні розбираємо решту і кладемо все в кеш
async function finishBook(book,key,meta){
  if(!book||!book.tabCols) return;
  try{ const names=book.sheets.map(s=>s.name).filter(n=>TABS.includes(n));
    for(const n of names){ if(BOOK!==book) return; if(!(book.cols&&book.cols[n])){ const C=await book.tabCols(n); (book.cols||(book.cols={}))[n]=C; } }
    if(BOOK!==book) return;
    for(const n of names){ if(!CACHE[n]) CACHE[n]=colsToTab(book.cols[n]); }
    if(key) snapSave(key,meta,Object.fromEntries(names.map(n=>[n,book.cols[n]])));
  }catch(e){ console.warn('Moon Stats: фоновий розбір аркушів',e); }
}
async function refreshSpike(MY){
  const url=spikeCsvUrl(MY.url,MY.ex);
  if(!url) throw new Error('це не схоже на посилання Google-таблиці');
  const same=BOOK&&BOOK.spike&&FILE.startsWith(EXN[MY.ex]);
  // завантаження і розбір — у фоновому потоці, сторінка не зависає
  const R=await spikeCols(url,same?BOOK.sig:null);
  if(SRC!==MY) return;
  if(R.same){ setLive('без змін, перевірено о '+hm()+' · остання подія '+(LAST?fDT(LAST.last):'—')); return; }
  const name=EXN[MY.ex]+' · MoonSpikeStats';
  await useBook(spikeBookFromCols(R.cols,R.sig),name);
  setLive('оновлено о '+hm()+' · остання подія '+(LAST?fDT(LAST.last):'—'));
  snapSave(snapKey(MY.ex,'spike',MY.url),{sig:R.sig,name},R.cols);
}
function srvDead(){ try{ return sessionStorage.getItem('moonstats_srv_dead')==='1'; }catch(e){ return false; } }
// показати дані біржі з кешу браузера (якщо є), поки качаються свіжі
async function showSnap(MY,kind){
  const key=snapKey(MY.ex,kind,MY.url); const s=await snapLoad(key);
  if(!s||SRC!==MY||BOOK) return false;
  const book=colsBook(s.tabs,kind==='spike'?{spike:true,sig:s.meta.sig}:{zsig:s.meta.sig});
  await useBook(book,s.meta.name);
  setLive('показано збережене · оновлюю...');
  return true;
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
  fixCoins(H.coins,ci,li,H.levs);
  const cu=H.coins.map(c=>c.toUpperCase());
  const ev=new Array(H.n); let t=0;
  for(let i=0;i<H.n;i++){ t+=td_[i]; const x=new Array(X.length); for(let j=0;j<X.length;j++) x[j]=X[j][i];
    ev[i]={t:t*1000,coin:H.coins[ci[i]],cu:cu[ci[i]],side:H.sides[si[i]],lev:(parseFloat(String(H.levs[li[i]]??'').replace(',','.'))>0?H.levs[li[i]]:''),sp:sp[i],rb:rb[i],x}; }
  return {ev,bad:H.bad,xcols:H.xcols};
}
// MoonSpikeStats з колектора: ПК (spikes/publish.mjs) щохвилини викладає зашифровані дані в гілку spike-data.
// Аркуш = частини «base» (до сьогодні, у кеші браузера) + «day» (сьогодні, маленька).
const SPIKE_BASE='https://raw.githubusercontent.com/mysakmarco/stats/spike-data/';
const idxKey=(base,ex)=>'moonstats_idx_'+(base===SPIKE_BASE?'pub_':'')+ex;
async function openServer(idx,ex,base){
  base=base||DATA_BASE;
  const sig=idx.tabs.map(t=>t.h).join(',');
  const part=async(file,h)=>decodeTab(await unseal(await cachedBin(base+ex+'/'+file+'?h='+h)));
  const book={server:true,pub:base===SPIKE_BASE,sig,sheets:idx.tabs.map(t=>({name:t.name})),
    loadTab:async name=>{ const t=idx.tabs.find(x=>x.name===name);
      if(!t.parts) return part(t.file,t.h);
      const ps=await Promise.all(t.parts.map(p=>part(p.file,p.h))); // day, base → нові зверху
      const order=[...ps.keys()].sort((a,b)=>(t.parts[a].file.includes('.day.')?0:1)-(t.parts[b].file.includes('.day.')?0:1));
      return {ev:[].concat(...order.map(i=>ps[i].ev)),bad:ps.reduce((s,p)=>s+(p.bad||0),0),xcols:ps[0]?ps[0].xcols:[]}; }};
  await useBook(book,EXN[ex]+(base===SPIKE_BASE?' · MoonSpikeStats':' · дані з сервера'));
}
async function refreshServer(MY){
  const base=MY.base||DATA_BASE;
  const idx=JSON.parse(td.decode(await unseal(await fetchBin(base+MY.ex+'/index.bin?_t='+Date.now()))));
  if(SRC!==MY) return;
  const ch=idx.changed?' · дані змінились о '+new Date(idx.changed).toLocaleTimeString('uk-UA',{hour:'2-digit',minute:'2-digit'}):'';
  if(BOOK&&BOOK.server&&BOOK.sig===idx.tabs.map(t=>t.h).join(',')){ setLive('без змін, перевірено о '+hm()+ch+' · остання подія '+(LAST?fDT(LAST.last):'—')); return; }
  try{ localStorage.setItem(idxKey(base,MY.ex),JSON.stringify(idx)); }catch(e){}
  await openServer(idx,MY.ex,base);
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
const SPANM=new WeakMap();
function tabSpanDays(){ const c=CACHE[TAB]; if(!c||!c.ev.length) return 60; let v=SPANM.get(c); if(v===undefined) SPANM.set(c,v=tabSpan0(c)); return v; }
function tabSpan0(c){ let mn=Infinity,mx=-Infinity; for(const e of c.ev){ if(e.t<mn) mn=e.t; if(e.t>mx) mx=e.t; } return Math.max(1,Math.ceil((mx-mn)/DAY)); }
const DTICKS=[1,3,7,10,14,21,30,45,60,90];
function dTicks(span){ return DTICKS.filter(d=>d<span).concat([span+1]); } // span+1 = «Все»
// період: кнопки-пресети + «свої N дн.» (замість повзунка). Кнопки, довші за наявні дані, не показуються.
const PDAYS=[1,3,7,10,14,30,60,90,180,365];
const periodCur=(d,span)=>(+d>0&&+d<=span)?+d:0;
function periodSeg(cur,span,btnAttr,inpAttr){
  const opts=PDAYS.filter(v=>v<span).concat([0]), custom=cur>0&&!opts.includes(cur);
  return `<span class="seg">${opts.map(v=>`<button ${btnAttr(v)} class="${v===cur?'on':''}"${v?'':` title="весь період: ${span} дн."`}>${v?v+'д':'Все'}</button>`).join('')}</span>`+
    `<input type="number" min="1" step="1" ${inpAttr} class="pcust${custom?' on':''}" placeholder="свої" value="${custom?cur:''}" title="свій період у днях"><span class="muted">дн.</span>`;
}
const pcalOn=()=>!!(S.pcal&&S.pcal.per==='custom'&&S.pcal.from);
const PCAL_SVG='<svg viewBox="0 0 16 16" width="14" height="14"><rect x="2" y="3" width="12" height="11" rx="2" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M2 6.5h12M5.5 1.5v3M10.5 1.5v3" stroke="currentColor" stroke-width="1.4"/></svg>';
function syncSlider(){
  const box=document.getElementById('pbox'); if(!box) return;
  const span=tabSpanDays(), on=pcalOn(), cur=on?-1:periodCur(S.days,span);
  box.innerHTML=periodSeg(cur,span,v=>`data-d="${v}"`,'id="pdays"')+
    `<button class="mqdt pcal ${on?'set':''}" title="Свій період у календарі (клік по кнопці днів — скинути)">${on?manKUA(S.pcal.from)+' — '+(S.pcal.to?manKUA(S.pcal.to):'…'):'<span class="ph">з дати — по дату</span>'}${PCAL_SVG}</button>`;
  box.querySelector('.pcal').onclick=e=>{ e.stopPropagation(); if(!S.pcal) S.pcal={per:'all',from:'',to:''};
    manCal({q:()=>S.pcal,changed:()=>{ saveSettings(); syncSlider(); render(); },bar:()=>syncSlider()},e.currentTarget); };
  box.querySelectorAll('button[data-d]').forEach(b=>b.onclick=()=>{ S.days=+b.dataset.d; S.pcal=null; saveSettings(); syncSlider(); render(); });
  const inp=box.querySelector('#pdays');
  inp.oninput=()=>later(()=>{ const v=parseInt(inp.value,10); if(v>=1){ S.days=v; if(pcalOn()){ S.pcal=null; saveSettings(); render(); syncSlider(); return; } saveSettings(); render(); box.querySelectorAll('button[data-d]').forEach(b=>b.classList.toggle('on',+b.dataset.d===periodCur(v,span))); inp.classList.toggle('on',!PDAYS.includes(v)); } });
  inp.onchange=()=>syncSlider();
}
document.getElementById('minn').oninput=e=>later(()=>{const v=parseInt(e.target.value,10); if(v>=1){S.minN=v;saveSettings();render();}});
document.getElementById('coinq').oninput=()=>later(render);
document.getElementById('copymd').onclick=copyMarkdown;
document.getElementById('reset').onclick=()=>{const keep=S.tlPresets; S=structuredClone(DEF); if(keep) S.tlPresets=keep;saveSettings();buildSettings();syncControls();render();};
document.addEventListener('keydown',e=>{if(e.key==='Escape'){ document.getElementById('modal').style.display='none'; window._lastCoin=null; }});
if(typeof DecompressionStream==='undefined'){ document.getElementById('empty').innerHTML='<span class="neg">Цей браузер застарий: потрібен Chrome, Edge або Firefox свіжої версії.</span>'; }


// ================= Відкритий вхід: пароля немає, дані — з таблиці MoonSpikeStats =================
const SPIKE_URL='https://docs.google.com/spreadsheets/d/1aEtmeordwiM-h3FcFROvfYQ6mD8wkRDxL9WYj4HbH94/edit';
let VAULT={settings:null,urls:{}}, KEY=null; // KEY — випадковий ключ цього браузера, лише для локального кешу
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
  HY=histUse(ex);
  histPaint(); wlPaint();
  if(HIDX===null) return; // список архіву ще качається, після нього start() відкриє біржу
  if(!KEY) return;
  if(changed||first){
    stopLive(); BOOK=null; CACHE={}; LAST=null;
    document.getElementById('app').style.display='none'; document.getElementById('empty').style.display='';
    document.getElementById('fname').textContent='';
  }
  if(HY){
    document.getElementById('gsex').style.display='none'; document.getElementById('gsbox').style.display='none';
    document.getElementById('empty').textContent='Завантажую всю історію '+EXN[ex]+'...';
    const my=SRC={type:'hist',ex};
    histLoad(my).catch(e=>{ console.warn('Moon Stats: історія',e); if(SRC===my){ HFAIL[ex]=1; setExchange(ex,true); } }); return; // архів не завантажився — дані з таблиці
  }
  if(VAULT.urls.spike){
    document.getElementById('gsex').style.display='none'; document.getElementById('gsbox').style.display='none';
    document.getElementById('empty').textContent='Завантажую '+EXN[ex]+' з MoonSpikeStats...';
    const my=SRC={type:'spike',ex,url:VAULT.urls.spike}; startLive();
    showSnap(my,'spike').catch(()=>{}).then(()=>{ if(SRC===my) refreshNow(true); }); return;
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
  if(cached&&cached.tabs&&!srvDead()) openServer(cached,ex).catch(()=>{}).then(()=>{ if(SRC===my) refreshNow(true); });
  else showSnap(my,'xlsx').catch(()=>{}).then(()=>{ if(SRC===my) refreshNow(true); });
}
document.querySelectorAll('#exbar button').forEach(b=>b.onclick=()=>{ if(b.dataset.ex!==EXCH) setExchange(b.dataset.ex); });
paintEx();
const te=new TextEncoder(), td=new TextDecoder();
const b64=u=>btoa(String.fromCharCode(...u));
const unb64=s=>Uint8Array.from(atob(s),c=>c.charCodeAt(0));
async function seal(key,obj){ const iv=crypto.getRandomValues(new Uint8Array(12)); const ct=new Uint8Array(await crypto.subtle.encrypt({name:'AES-GCM',iv},key,te.encode(JSON.stringify(obj)))); return {iv:b64(iv),ct:b64(ct)}; }
async function open_(key,box){ const pt=await crypto.subtle.decrypt({name:'AES-GCM',iv:unb64(box.iv)},key,unb64(box.ct)); return JSON.parse(td.decode(pt)); }
function persist(){ try{ localStorage.setItem('moonstats_site',JSON.stringify(VAULT.settings)); }catch(e){} }
const KEYSTORE='moonstats_site_key', CACHEKEY='moonstats_cache_key';
// ---------- Журнал відвідувань (приватна таблиця власника) ----------
// Ім'я береться з іменного посилання …/stats/#u=Ім'я (запам'ятовується в браузері), інакше — постійний номер гостя.
const VISITS={u:'https://script.google.com/macros/s/AKfycbxYA1jymbUHraY-zlBQn3eqhJ4fYccIBE_OjX2OuMnpAO2t2PjKJhPzQ8v5kOqHRmes/exec',k:'lTHqy_LrVFFdhD5yg5SDzsmw'}, NAMEKEY='moonstats_name';
function visitor(){
  try{
    const m=/[#&]u=([^&]+)/.exec(location.hash);
    if(m){ let n=m[1]; try{ n=decodeURIComponent(n); }catch(e){} n=n.trim().slice(0,40); if(n) localStorage.setItem(NAMEKEY,n); history.replaceState(null,'',location.pathname+location.search); }
    let n=localStorage.getItem(NAMEKEY);
    if(!n){ n='Гість-'+Math.random().toString(36).slice(2,6); localStorage.setItem(NAMEKEY,n); }
    return n;
  }catch(e){ return 'Гість'; }
}
function tabId(){ try{ let t=sessionStorage.getItem('moonstats_tab'); if(!t){ t=Math.random().toString(36).slice(2,10); sessionStorage.setItem('moonstats_tab',t); } return t; }catch(e){ return 'x'; } }
function device(){
  const ua=navigator.userAgent;
  const os=/Android/i.test(ua)?'Android':/iPhone|iPad|iPod/i.test(ua)?'iOS':/Windows/i.test(ua)?'Windows':/Mac OS X/i.test(ua)?'Mac':/Linux/i.test(ua)?'Linux':'?';
  const mob=/Mobi|Android|iPhone|iPad/i.test(ua)?'телефон':'ПК';
  const m=ua.match(/(Edg|OPR|YaBrowser|Firefox|Chrome|Version)\/(\d+)/);
  const br=m?(({Edg:'Edge',OPR:'Opera',YaBrowser:'Yandex',Version:'Safari'})[m[1]]||m[1])+' '+m[2]:'?';
  let tz=''; try{ tz=Intl.DateTimeFormat().resolvedOptions().timeZone||''; }catch(e){}
  return {d:mob+', '+os+(tz?', '+tz:''), b:br, s:screen.width+'x'+screen.height};
}
function ping(ev){
  if(location.hostname!=='mysakmarco.github.io') return;
  try{ fetch(VISITS.u+'?'+new URLSearchParams({k:VISITS.k,n:visitor(),e:ev,i:tabId(),...device()}),{mode:'no-cors',cache:'no-store'}).catch(()=>{}); }catch(e){}
}
function logVisit(){
  let first=true; try{ first=!sessionStorage.getItem('moonstats_logged'); sessionStorage.setItem('moonstats_logged','1'); }catch(e){}
  ping(first?'вхід':'онлайн');
  setInterval(()=>{ if(document.visibilityState==='visible') ping('онлайн'); },4*60000);
}
async function start(){
  try{ localStorage.removeItem(KEYSTORE); sessionStorage.removeItem(KEYSTORE); }catch(e){}
  let k=null; try{ k=localStorage.getItem(CACHEKEY); }catch(e){}
  try{ if(!k){ k=b64(crypto.getRandomValues(new Uint8Array(32))); localStorage.setItem(CACHEKEY,k); } }catch(e){}
  KEY=await crypto.subtle.importKey('raw',unb64(k),{name:'AES-GCM'},true,['encrypt','decrypt']);
  VAULT.urls={spike:SPIKE_URL};
  try{ VAULT.settings=JSON.parse(localStorage.getItem('moonstats_site')||'null'); }catch(e){ VAULT.settings=null; }
  document.getElementById('shell').style.display='';
  S=loadSettings(); buildSettings(); logVisit(); histPaint();
  document.getElementById('empty').textContent='Завантажую всю історію '+EXN[EXCH]+'...';
  await histInit(); setExchange(EXCH,true);
}
start();
