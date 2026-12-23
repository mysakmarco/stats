// Moon Stats: дистанції лімітів — власний розрахунок кожної монети (вікно монети і колонка «Дист.»).
// Модель: ліміт на d% від ціни до спайка спрацьовує, якщо спайк ≥ d+0,05%; вихід забирає 70% руху відкату; витрати 0,17%; без стопа.
// Повтори тієї самої монети й сторони з паузою до 60 с — одна серія: одне спрацювання на серію. Проливи не рахуються.
// Спайк Long у сканері рахується від дна, тому переводимо: S/(1+S/100).
const DS={take:.7,cost:.17,over:.05,gap:60000,K:300,minFill:5,maxSp:60,skipR:25};
const DS_BIG=[[4],[5],[6],[7],[8],[10],[12],[13],[4.5,8,13],[6,10,14],[8,12],[8,12,16],[10,15]];
const DS_SMALL=[[.6],[.8],[1],[1.2],[1.35],[1.5],[2],[2.5],[3],[4]];
const dsName=L=>L.map(x=>String(x).replace('.',',')).join('/')+'%';
const dsSp=e=>e.side==='Long'?e.sp/(1+e.sp/100):e.sp;
// серії: масиви подій [спайк, відкат, час] однієї монети й сторони
function dsEpisodes(ev){
  const by=new Map(), out=[];
  for(const e of ev){ if(!(e.sp>0&&e.sp<DS.maxSp)||(e.side!=='Long'&&e.side!=='Short')) continue; const k=e.coin+'|'+e.side; let a=by.get(k); if(!a) by.set(k,a=[]); a.push(e); }
  for(const a of by.values()){ a.sort((x,y)=>x.t-y.t); let cur=null,last=-Infinity;
    for(const e of a){ if(!cur||e.t-last>DS.gap){ cur={coin:e.coin,side:e.side,t:e.t,h:[]}; out.push(cur); } cur.h.push([dsSp(e),e.rb]); last=e.t; } }
  return out;
}
// результат однієї серії для набору лімітів, % від усього капіталу набору; null — жоден ліміт не спрацював
function dsPnl(ep,L){
  for(const [s,r] of ep.h){ if(s<L[0]+DS.over) continue;
    let n=0,sum=0; for(const d of L) if(s>=d+DS.over){ n++; sum+=d; }
    const best=sum/n-s*(1-r/100); return ((best>0?best*DS.take:best)-DS.cost)*n/L.length; }
  return null;
}
function dsStat(eps,L){ let n=0,sum=0,win=0,min=Infinity; for(const ep of eps){ const v=dsPnl(ep,L); if(v===null) continue; n++; sum+=v; if(v>0) win++; if(v<min) min=v; }
  return {L,eps:eps.length,n,sum,win,min:n?min:null,avg:n?sum/n:null,per:eps.length?sum/eps.length:0}; }
// ринок: середнє на серію для кожного набору — опора для монет, де своїх спайків мало
const dsMarket=(eps,sets)=>sets.map(L=>dsStat(eps,L));
function dsCoin(eps,mkt){
  const N=eps.length, rows=mkt.map(m=>{ const s=dsStat(eps,m.L); s.mkt=m; s.score=(s.sum+DS.K*m.per)/(N+DS.K); return s; });
  let best=null,own=null; for(const r of rows){ r.ok=r.score>0&&(r.mkt.per>0||r.n>=DS.minFill); if(r.ok&&(!best||r.score>best.score)) best=r; if(r.n>=DS.minFill&&(!own||r.per>own.per)) own=r; }
  return {N,rows,best,own:own&&own.avg>0?own:null,ownAny:own};
}
// ---------- дані вкладки: ринок рахується один раз, поки не зміняться дані, проливи чи фільтри ----------
let DSC={key:'',ref:null}, DSUI={side:'',open:true};
const dsSets=tab=>tab==='Events'?DS_BIG:DS_SMALL;
function dsData(rg){
  const ref=CACHE[TAB], fl=manFlushes(), key=[TAB,EXCH,S.cutFrom,S.cutTo,S.exclude,rg?rg.join('-'):'all',fl.length,fl.length?fl[0].a+'-'+fl[fl.length-1].b:''].join('|');
  if(DSC.ref===ref&&DSC.key===key) return DSC;
  const cf=parseDt(S.cutFrom), ct=parseDt(S.cutTo), ex=new Set(S.exclude.split(',').map(x=>x.trim().toUpperCase()).filter(Boolean).flatMap(x=>[x,x+'USDT']));
  const ev=ref.ev.filter(e=>!(rg&&!(e.t>=rg[0]&&e.t<rg[1]))&&!(cf!=null&&ct!=null&&e.t>=cf&&e.t<=ct)&&!manInFlush(e.t)&&!ex.has(e.cu));
  const eps=dsEpisodes(ev), sets=dsSets(TAB), by=new Map(), last=new Map();
  for(const p of eps){ let a=by.get(p.coin); if(!a) by.set(p.coin,a=[]); a.push(p); }
  for(const e of ev){ const l=last.get(e.coin); if(!l||e.t>l.t) last.set(e.coin,e); }
  const sd=x=>x==='all'?eps:eps.filter(p=>p.side===x);
  let mn=Infinity,mx=-Infinity; for(const e of ev){ if(e.t<mn) mn=e.t; if(e.t>mx) mx=e.t; }
  DSC={key,ref,by,last,weeks:Math.max((mx-mn)/(7*DAY),1/7),mkt:{},coin:new Map(),
    market(x){ return this.mkt[x]||(this.mkt[x]=dsMarket(sd(x),sets)); },
    get(coin,x){ const k=coin+'|'+x; let r=this.coin.get(k); if(!r){ const a=by.get(coin)||[]; r=dsCoin(x==='all'?a:a.filter(p=>p.side===x),this.market(x)); this.coin.set(k,r); } return r; }};
  return DSC;
}
// колонка «Дист.»: завжди вся історія вкладки, сторона — як на сторінці
function dsRow(coin){ return dsData(null).get(coin,S.side); }
const dsSg=v=>v==null?'—':(v>0?'+':v<0?'−':'')+Math.abs(v).toFixed(2).replace('.',',')+'%';
const dsCls=v=>v==null?'':v<0?'neg':'pos';
function dsCell(coin){ const r=dsRow(coin), b=r.best;
  if(!b) return `<td class="muted" title="Жодна дистанція не дає плюса">—</td>`;
  return `<td title="Своя історія на цій дистанції: ${b.n} спрац.${b.n?', середнє '+dsSg(b.avg):''}. Клік по монеті — весь розрахунок">${dsName(b.L)}<span class="ct"> (${b.n})</span></td>`; }
const dsKey=coin=>{ const b=dsRow(coin).best; return b?b.L[0]+b.L.length/100:-1; };
// блок у вікні монети
function dsFill(coin){
  const box=document.getElementById('mdist'); if(!box) return;
  const D=dsData(manRange(MQ)), x=DSUI.side||'all', r=D.get(coin,x), big=TAB==='Events';
  const lad=r.rows.filter(q=>q.L.length>1&&q.ok).reduce((a,q)=>!a||q.score>a.score?q:a,null), l=D.last.get(coin);
  const own=q=>q.n?`своїх спрацювань ${q.n}, середнє ${dsSg(q.avg)}`:'своїх спрацювань ще не було';
  const card=(v,t,sub,cls)=>`<div class="card"><div class="v ${cls||''}">${v}</div><div class="l">${t}<br><span class="muted">${sub}</span></div></div>`;
  const cards=[ r.best?card(dsName(r.best.L),'рекомендована дистанція',own(r.best)):card('не ставити','рекомендована дистанція','жодна дистанція не дає плюса','neg') ];
  if(big) cards.push(lad?card(dsName(lad.L),'найкраща драбинка, обсяги порівну',own(lad)):card('—','драбинка','жодна не дає плюса','muted'));
  cards.push(r.own?card(dsName(r.own.L),'найкраще лише за своєю історією',`${own(r.own)}${r.own.n<20?' · мало даних':''}`):card('—','найкраще лише за своєю історією',r.ownAny?'усі дистанції в мінусі':`менше ${DS.minFill} спрацювань`,'muted'));
  if(l&&big){ const bad=l.rb<DS.skipR, s=dsSp(l);
    cards.push(card(bad?'пропустити':'можна',`останній відкат ${p1(l.rb)}`,`${bad?'менше':'не менше'} ${DS.skipR}% · ${fDT(l.t)}`,bad?'neg':'pos'));
    cards.push(card(p1(s),`ліміт після такого спайка, ${l.side}`,'від поточної ціни, тримати до 60 с')); }
  const f=q=>`<tr class="${q===r.best?'dsb':''}"><td class="l">${dsName(q.L)}</td><td>${q.n}</td><td>${(q.n/D.weeks).toFixed(q.n/D.weeks<1?2:1).replace('.',',')}</td><td class="${dsCls(q.avg)}">${dsSg(q.avg)}</td><td>${q.n?Math.round(100*q.win/q.n)+'%':'—'}</td><td class="${dsCls(q.min)}">${dsSg(q.min)}</td><td data-g="1" class="${dsCls(q.mkt.avg)}">${dsSg(q.mkt.avg)}</td></tr>`;
  box.innerHTML=`<div class="dsh"><b>Дистанція лімітів</b><span class="seg">${[['all','Разом'],['Long','Long'],['Short','Short']].map(([v,t])=>`<button data-ds="${v}" class="${v===x?'on':''}">${t}</button>`).join('')}</span><span class="muted">серій спайків: ${r.N}</span></div>`+
    `<div class="cards mcards">${cards.join('')}</div>`+
    `<details ${DSUI.open?'open':''}><summary>Усі дистанції</summary><div class="tw"><table class="dst"><thead><tr><th class="l">Ліміти</th><th>Спрацювань</th><th>На тиждень</th><th>Середнє</th><th>У плюс</th><th>Найгірша</th><th data-g="1">Ринок, середнє</th></tr></thead><tbody>${r.rows.map(f).join('')}</tbody></table></div></details>`+
    `<div class="muted dsn">Період — з вікна, проливи прибрано завжди, фільтри спайка й плеча тут не діють. Середнє — % від усього обсягу лімітів після витрат ${String(DS.cost).replace('.',',')}%. Рекомендація зважує історію монети з ринком. Повільні проходи ціни крізь ліміт у даних не видно, тож реальний результат буде нижчим.${EXCH==='binance'&&big?'':' Модель перевірено лише на Binance Events.'}</div>`;
  box.querySelectorAll('[data-ds]').forEach(b=>b.onclick=()=>{ DSUI.side=b.dataset.ds; dsFill(coin); });
  box.querySelector('details').ontoggle=e=>{ DSUI.open=e.target.open; };
}
if(typeof module!=='undefined') module.exports={DS,DS_BIG,DS_SMALL,dsEpisodes,dsPnl,dsStat,dsMarket,dsCoin,dsName};
