// Moon Stats: 3 зони лімітів — власний розрахунок кожної монети (вікно монети і колонка «Зони»).
// Зона 1: 4–7%, найменша сума; зона 2: 8–11%, середня; зона 3: від 11% без верхньої межі, найбільша.
// Ліміт на d% від ціни до спайка спрацьовує, якщо спайк ≥ d+0,05%. Усе, що спрацювало, закривається разом:
// вихід забирає 70% руху від піка відкату до середньої ціни входу; витрати 0,17%; без стопа.
// Повтори тієї самої монети й сторони з паузою до 60 с — одна серія, одне спрацювання. Проливи не рахуються.
// Серія береться в розрахунок, лише якщо попередній відкат монети ≥ 25% — після слабкого відкату не ставимо.
// Спайк Long у таблиці рахується від дна, тому переводимо: S/(1+S/100).
const DS={take:.7,cost:.17,over:.05,gap:60000,win:90,last:15,minN:5,maxSp:60,skipR:25,sum:[100,200,300]};
const DS_Z=[[4,7],[8,11],[11]];
// Драбинки, з яких монета обирає свою, від ближчої до дальшої. Відступи близько 3–4%. Остання — базова, коли своїх угод мало.
const DS_ALT=[[4,8,12],[4.5,8,12],[5,8,12],[5.5,8.5,12.5],[6,9,13],[6.5,9.5,13.5],[7,10,14]], DS_BASE=DS_ALT.length-1;
const dsN=x=>String(x).replace('.',',');
const dsSp=e=>e.side==='Long'?e.sp/(1+e.sp/100):e.sp;
// серії за часом; pr — відкат попередньої серії монети (будь-яка сторона), null — її ще не було
function dsEpisodes(ev){
  const by=new Map(), out=[];
  for(const e of ev){ if(!(e.sp>0&&e.sp<DS.maxSp)||(e.side!=='Long'&&e.side!=='Short')) continue; const k=e.coin+'|'+e.side; let a=by.get(k); if(!a) by.set(k,a=[]); a.push(e); }
  for(const a of by.values()){ a.sort((x,y)=>x.t-y.t); let cur=null,last=-Infinity;
    for(const e of a){ if(!cur||e.t-last>DS.gap){ cur={coin:e.coin,side:e.side,t:e.t,h:[],pr:null}; out.push(cur); } cur.h.push([dsSp(e),e.rb]); last=e.t; } }
  out.sort((a,b)=>a.t-b.t); const prev=new Map();
  for(const p of out){ const v=prev.get(p.coin); if(v!==undefined) p.pr=v; prev.set(p.coin,p.h[p.h.length-1][1]); }
  return out;
}
// серія × набір: {usd, cap, legs:[% по кожній зоні або null]}; null — не дійшло навіть до зони 1
function dsHit(ep,L,W){
  for(const [s,r] of ep.h){ if(s<L[0]+DS.over) continue;
    let w=0,a=0; for(let i=0;i<3;i++) if(s>=L[i]+DS.over){ w+=W[i]; a+=W[i]*L[i]; }
    const end=s*(1-r/100), b=a/w-end, exit=b>0?end+b*(1-DS.take):end;
    let usd=0; const legs=L.map((d,i)=>{ if(s<d+DS.over) return null; const g=d-exit-DS.cost; usd+=W[i]*g/100; return g; });
    return {usd,cap:w,legs}; }
  return null;
}
// те саме, лише сума в $ — без зайвих об'єктів, бо рахується мільйони разів
function dsUsd(ep,L,W){
  const h=ep.h, o=DS.over; for(let j=0;j<h.length;j++){ const s=h[j][0]; if(s<L[0]+o) continue;
    let w=W[0],a=W[0]*L[0]; if(s>=L[1]+o){ w+=W[1]; a+=W[1]*L[1]; if(s>=L[2]+o){ w+=W[2]; a+=W[2]*L[2]; } }
    const b=a/w-s*(1-h[j][1]/100); return w*((b>0?b*DS.take:b)-DS.cost)/100; }
  return 0;
}
function dsStat(eps,L,W){
  const z=L.map(()=>({n:0,win:0,sum:0,usd:0})); let n=0,win=0,usd=0,cap=0,min=0;
  for(const ep of eps){ const h=dsHit(ep,L,W); if(!h) continue; n++; usd+=h.usd; cap+=h.cap; if(h.usd>0) win++; if(h.usd<min) min=h.usd;
    h.legs.forEach((g,i)=>{ if(g===null) return; z[i].n++; z[i].sum+=g; z[i].usd+=W[i]*g/100; if(g>0) z[i].win++; }); }
  return {L,eps:eps.length,n,win,usd,cap,min,z,pct:cap?usd/cap*100:null};
}
// Драбинка монети: та, що дала на ній найбільше $ за останні DS.win днів, але не менше ніж за останні DS.last спайків від 4%. Ближча за базову потребує від DS.minN спрацювань і плюса.
function dsBest(eps,now,W){
  const h=eps.filter(p=>dsHit(p,DS_ALT[0],W)); let i0=h.length; while(i0>0&&h[i0-1].t>=now-DS.win*864e5) i0--;
  const a=h.slice(Math.min(i0,Math.max(0,h.length-DS.last))), st=DS_ALT.map(L=>dsStat(a,L,W)); let b=DS_BASE;
  for(let i=0;i<DS_BASE;i++) if(st[i].n>=DS.minN&&st[i].usd>0&&st[i].usd>st[b].usd) b=i;
  return {i:b,L:DS_ALT[b],st,n:a.length,from:a.length?a[0].t:0};
}
if(typeof module!=='undefined') module.exports={DS,DS_ALT,dsEpisodes,dsHit,dsUsd,dsStat,dsBest};

// ---------- дані вкладки: ринок рахується один раз, поки не зміняться дані, проливи, суми чи період ----------
let DSC={key:'',ref:null}, DSUI={side:'all',open:false};
const DS_KEY='moonstats_zones';
let DSW=(()=>{ try{ const a=JSON.parse(localStorage.getItem(DS_KEY)||'null'); if(Array.isArray(a)&&a.length===3&&a.every(x=>x>0)) return a; }catch(e){} return DS.sum.slice(); })();
const dsOn=()=>TAB==='Events';
function dsData(rg){
  const ref=CACHE[TAB], fl=manFlushes(), key=[TAB,EXCH,S.cutFrom,S.cutTo,S.exclude,DSW.join('/'),rg?rg.join('-'):'all',fl.length,fl.length?fl[0].a+'-'+fl[fl.length-1].b:''].join('|');
  if(DSC.ref===ref&&DSC.key===key) return DSC;
  const cf=parseDt(S.cutFrom), ct=parseDt(S.cutTo), ex=new Set(S.exclude.split(',').map(x=>x.trim().toUpperCase()).filter(Boolean).flatMap(x=>[x,x+'USDT']));
  const ev=ref.ev.filter(e=>!(cf!=null&&ct!=null&&e.t>=cf&&e.t<=ct)&&!manInFlush(e.t)&&!ex.has(e.cu));
  const all=dsEpisodes(ev).filter(p=>p.pr>=DS.skipR), inR=p=>!rg||p.t>=rg[0]&&p.t<rg[1], by=new Map(), last=new Map(); // вибір драбинки — завжди за останні 90 днів, підсумки — за період вікна
  for(const p of all){ let a=by.get(p.coin); if(!a) by.set(p.coin,a=[]); a.push(p); }
  for(const e of ev){ const l=last.get(e.coin); if(!l||e.t>l.t) last.set(e.coin,e); }
  let mx=0; for(const e of ev) if(e.t>mx) mx=e.t;
  DSC={key,ref,last,coin:new Map(),
    get(coin,x){ const k=coin+'|'+x; let r=this.coin.get(k); if(!r){ const a=(by.get(coin)||[]).filter(p=>x==='all'||p.side===x), b=dsBest(a,mx,DSW); r=dsStat(a.filter(inR),b.L,DSW); r.b=b; this.coin.set(k,r); } return r; }};
  return DSC;
}
const ds$=v=>(v>0?'+':v<0?'−':'')+'$'+(Math.abs(v)>=100?Math.abs(v).toFixed(0):Math.abs(v).toFixed(2).replace('.',','));
const dsP=v=>v==null?'—':(v>0?'+':v<0?'−':'')+Math.abs(v).toFixed(2).replace('.',',')+'%';
const dsC=v=>v>0?'pos':v<0?'neg':'';
const dsRaz=n=>{ const a=n%10,b=n%100; return n+' '+(a>1&&a<5&&(b<12||b>14)?'рази':a===1&&b!==11?'раз':'разів'); };
// колонка «Зони»: уся історія вкладки, сторона — як на сторінці
const dsSide=()=>S.side==='Long'||S.side==='Short'?S.side:'all';
function dsCell(coin){ if(!dsOn()) return '<td class="muted">—</td>';
  const r=dsData(null).get(coin,dsSide());
  return `<td title="Зона 1 / 2 / 3, % від ціни. За історією монети: ${r.n?dsRaz(r.n)+' спрацювало, '+Math.round(100*r.win/r.n)+'% у плюс, разом '+ds$(r.usd):'ще не спрацьовувало'}">${r.L.map(dsN).join(' / ')}${r.n?` <span class="ct ${dsC(r.usd)}">${ds$(r.usd)}</span>`:''}</td>`; }
const dsKey=coin=>{ if(!dsOn()) return 0; const r=dsData(null).get(coin,dsSide()); return r.n?r.usd:-1e9; };
// блок у вікні монети
function dsFill(coin){
  const box=document.getElementById('mdist'); if(!box) return;
  if(!dsOn()){ box.innerHTML=''; return; }
  const D=dsData(manRange(MQ)), x=DSUI.side, r=D.get(coin,x), l=D.last.get(coin);
  const bad=l&&l.rb<DS.skipR;
  const NM=['найменша сума','середня сума','найбільша сума'];
  const zone=(z,i)=>`<div class="zc z${i+1}"><div class="zh">Зона ${i+1} <span class="muted">${DS_Z[i][1]?dsN(DS_Z[i][0])+'–'+dsN(DS_Z[i][1]):'від '+dsN(DS_Z[i][0])}%</span></div>`+
    `<div class="zd">${dsN(r.L[i])}%${i?` <span class="zgap">+${dsN(+(r.L[i]-r.L[i-1]).toFixed(1))}% від зони ${i}</span>`:''}</div><label class="zs">$<input type="text" inputmode="decimal" data-zi="${i}" value="${dsN(DSW[i])}" title="Сума ліміту в цій зоні"> <span class="muted">${NM[i]}</span></label>`+
    `<div class="zr">${z.n?`спрацювала ${dsRaz(z.n)}<br><b>${Math.round(100*z.win/z.n)}%</b> у плюс, разом <b class="${dsC(z.usd)}">${ds$(z.usd)}</b>`:'на цій монеті ще не спрацьовувала'}</div></div>`;
  const st=r.b.st, me=st[r.b.i], bs=st[DS_BASE], near=st[0], nm=L=>L.map(dsN).join(' / ');
  const per=r.b.n?`За останні ${r.b.n} ${r.b.n%10===1&&r.b.n%100!==11?'спайк':r.b.n%10>1&&r.b.n%10<5&&(r.b.n%100<12||r.b.n%100>14)?'спайки':'спайків'} (з ${fDT(r.b.from)})`:'';
  const why=!r.b.n?`Своїх спайків від 4% ще немає, тому стоїть базова ${nm(bs.L)}.`:
    r.b.i<DS_BASE?`${per} на цій монеті найбільше дала <b>${nm(me.L)}</b>: ${dsRaz(me.n)}, <b class="pos">${ds$(me.usd)}</b>. Дальша ${nm(bs.L)} дала ${ds$(bs.usd)}.`:
    near.n<DS.minN?`${per} даних замало, треба від ${DS.minN}. Тому стоїть базова ${nm(bs.L)}.`:
    `${per} ближчі ліміти заробили менше або були в мінусі: ${nm(near.L)} дала ${ds$(near.usd)}, ${nm(bs.L)} — ${ds$(bs.usd)}.`;
  const alt=(q,i)=>`<tr class="${i===r.b.i?'on':''}"><td class="l">${nm(q.L)}%</td><td>${q.n}</td><td>${q.n?Math.round(100*q.win/q.n)+'%':'—'}</td><td class="${dsC(q.usd)}">${ds$(q.usd)}</td><td class="${dsC(q.pct)}">${dsP(q.pct)}</td><td class="${dsC(q.min)}">${q.n?ds$(q.min):'—'}</td></tr>`;
  box.innerHTML=`<div class="dsh"><b>Куди ставити ліміти</b><span class="seg">${[['all','Обидві сторони'],['Long','Long'],['Short','Short']].map(([v,t])=>`<button data-ds="${v}" class="${v===x?'on':''}">${t}</button>`).join('')}</span></div>`+
    (l&&(!HY||SRC&&SRC.live)?`<div class="dst ${bad?'bad':'ok'}"><b>${bad?'Зараз краще пропустити':'Можна ставити'}</b> — останній відкат ${p1(l.rb)}, ${bad?'а треба від':'це не менше'} ${DS.skipR}% <span class="muted">(${fDT(l.t)})</span></div>`:'')+
    `<div class="zw">${why}</div>`+
    `<div class="zg">${r.z.map(zone).join('')}</div>`+
    `<div class="zt">${r.n?`Усі зони разом: <b>${dsRaz(r.n)}</b> спрацювало, <b>${Math.round(100*r.win/r.n)}%</b> у плюс, підсумок <b class="${dsC(r.usd)}">${ds$(r.usd)}</b> (${dsP(r.pct)} на вкладене), найгірша угода ${ds$(r.min)}`:'За цей період монета не доходила до зони 1.'}</div>`+
    `<details ${DSUI.open?'open':''}><summary>Ближчі й дальші драбинки на цих самих спайках</summary><div class="tw"><table class="zalt"><thead><tr><th class="l">Зони 1 / 2 / 3</th><th>Спрацювань</th><th>У плюс</th><th>Разом</th><th>На вкладене</th><th>Найгірша</th></tr></thead><tbody>${st.map(alt).join('')}</tbody></table></div><div class="muted dsn">Стоїть та, що дала найбільше $. Ближчій за 7 / 10 / 14 треба ще від ${DS.minN} спрацювань і плюс. Від періоду у вікні вибір не залежить.</div></details>`+
    `<div class="muted dsn">Вихід на 70% відкату, витрати 0,17%, без стопа. Враховано лише спайки після відкату від ${DS.skipR}%, без проливів. Повільні проходи ціни крізь ліміт у даних не видно, тому реальний результат буде нижчим.${EXCH==='binance'?'':' Модель перевірено лише на Binance.'}</div>`;
  box.querySelectorAll('[data-ds]').forEach(b=>b.onclick=()=>{ DSUI.side=b.dataset.ds; dsFill(coin); });
  box.querySelectorAll('[data-zi]').forEach(inp=>inp.onchange=()=>{ const v=mqNum(inp.value); if(!(v>0)){ inp.value=dsN(DSW[+inp.dataset.zi]); return; }
    DSW=DSW.slice(); DSW[+inp.dataset.zi]=v; try{ localStorage.setItem(DS_KEY,JSON.stringify(DSW)); }catch(e){}
    if(!(DSW[0]<DSW[1]&&DSW[1]<DSW[2])) toast('Суми мають рости від зони 1 до зони 3'); render(); dsFill(coin); });
  box.querySelector('details').ontoggle=e=>{ DSUI.open=e.target.open; };
}
