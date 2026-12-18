// ---- «Inplay»: прибрати монети, які часто ходили лише короткий період (inplay-сесія), а після нього майже не ходять.
// Для кожної монети шукаємо найщільніше вікно ipW днів (найбільше подій). Монета — inplay, якщо:
//   у вікні ≥ ipMin подій і ≥ ipShare% усіх її подій; після вікна ≤ ipAfter подій;
//   від кінця вікна до останньої події у файлі минуло ≥ ipQuiet днів (інакше сесія може ще тривати — монету лишаємо).
// Рахується по подіях вкладки після очистки (дата, виключення, вирізаний шматок), до фільтрів сторінки (період, спайк, сторона).
const IP_DEF={ipW:3,ipShare:60,ipMin:6,ipAfter:2,ipQuiet:3};
const ipP=k=>{ const v=typeof S!=='undefined'&&S&&S[k]!=null&&S[k]!==''?+S[k]:IP_DEF[k]; return v===v?v:IP_DEF[k]; };
let IP_C={ref:null,key:'',set:new Map()};
// ev — події вкладки (масив {t,coin}); повертає Map coin → {n,inW,after,from,to}
function ipFind(ev){
  const key=['ipW','ipShare','ipMin','ipAfter','ipQuiet'].map(ipP).join('|');
  if(IP_C.ref===ev&&IP_C.key===key) return IP_C.set;
  const W=ipP('ipW')*DAY, SH=ipP('ipShare')/100, MIN=ipP('ipMin'), AF=ipP('ipAfter'), Q=ipP('ipQuiet')*DAY;
  let last=-Infinity; const by=new Map();
  for(const e of ev){ if(e.t>last) last=e.t; let a=by.get(e.coin); if(!a) by.set(e.coin,a=[]); a.push(e.t); }
  const out=new Map();
  for(const [coin,a] of by){ const n=a.length; if(n<MIN) continue; a.sort((x,y)=>x-y);
    let best=0,bi=0,bj=0; for(let i=0,j=0;j<n;j++){ while(a[j]-a[i]>W) i++; if(j-i+1>best){ best=j-i+1; bi=i; bj=j; } }
    const after=n-1-bj;
    if(best>=MIN&&best/n>=SH&&after<=AF&&last-a[bj]>=Q) out.set(coin,{n,inW:best,after,from:a[bi],to:a[bj]});
  }
  IP_C={ref:ev,key,set:out}; return out;
}
function ipPaintBtn(){ const b=document.getElementById('ipbtn'); if(!b) return; const on=!!(typeof S!=='undefined'&&S&&S.noinplay);
  b.classList.toggle('on',on); b.textContent=on?'✓ Без inplay ▾':'Inplay: враховано ▾'; }
function ipMenu(anchor){
  let m=document.getElementById('ipmenu'); if(m){ m.remove(); return; }
  m=document.createElement('div'); m.id='ipmenu';
  const num=(k,t,st)=>`<label class="ipn"><span>${t}</span><input type="number" min="0" step="${st||1}" data-k="${k}" value="${ipP(k)}"></label>`;
  const list=()=>{ const raw=typeof TAB!=='undefined'&&TAB&&typeof ipBase==='function'?ipBase(TAB):null;
    if(!raw) return '<div class="muted fhint">Немає даних вкладки</div>';
    const f=ipFind(raw), rows=[...f].sort((x,y)=>y[1].inW-x[1].inW);
    if(!rows.length) return `<div class="muted fhint">На вкладці ${esc(TAB)} inplay-монет не знайдено</div>`;
    return `<div class="muted fhint">Знайдено на ${esc(TAB)}: ${rows.length}</div><div class="iplist">`+rows.map(([c,r])=>
      `<div><b>${esc(short(c))}</b> <span class="muted">${r.inW} з ${r.n} под. за ${fD(r.from)}–${fD(r.to)} · після: ${r.after}</span></div>`).join('')+'</div>'; };
  const fill=()=>{ m.innerHTML=`<div class="ft">Inplay-монети</div>`+
    `<label><input type="checkbox" data-k="on"${S.noinplay?' checked':''}>Прибрати inplay-монети з розрахунків</label>`+
    num('ipW','Вікно сесії, днів',0.5)+num('ipShare','Подій у вікні, % від усіх монети ≥')+num('ipMin','Подій у вікні ≥')+
    num('ipAfter','Подій після сесії ≤')+num('ipQuiet','Тиша після сесії, днів ≥',0.5)+
    `<div class="muted fhint">Монета ходила часто лише короткий період, а після нього — 1–2 події або нічого. Сесія, що ще триває (тиша менша за поріг), не прибирається. Діє на всіх сторінках.</div>`+list(); };
  fill(); document.body.appendChild(m);
  const r=anchor.getBoundingClientRect(); m.style.top=(r.bottom+6)+'px'; m.style.left=Math.max(6,Math.min(r.left,innerWidth-m.offsetWidth-6))+'px';
  m.onchange=e=>{ const k=e.target.dataset.k; if(!k) return;
    if(k==='on'){ S.noinplay=e.target.checked; toast(S.noinplay?'Inplay-монети прибрано на всіх сторінках':'Inplay-монети знову враховано'); }
    else { const v=+String(e.target.value).replace(',','.'); S[k]=v>=0?v:IP_DEF[k]; }
    saveSettings(); ipPaintBtn(); render(); const st=m.scrollTop; fill(); m.scrollTop=st; };
  setTimeout(()=>document.addEventListener('mousedown',function f(e){ if(!m.contains(e.target)&&!e.target.closest('#ipbtn')){ m.remove(); document.removeEventListener('mousedown',f); } }),0);
}
