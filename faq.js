// FAQ: значки на сайті й кольори монет у Google-таблиці MoonSpikeStats
const FAQ_HTML=`
<div style="display:flex;justify-content:space-between;align-items:center;gap:10px;margin-bottom:6px"><h2 style="font-size:18px;margin:0">FAQ</h2><button id="faqclose">Закрити</button></div>
<div class="faq">
<h3>Значки біля монет на сайті</h3>
<p><span class="mk y">${mkSvg('y')}</span> <b>жовтий</b> — зміна плеча на цій біржі, 2 тижні.<br>
<span class="mk r">${mkSvg('r')}</span> <b>червоний</b> — делістинг (від оголошення до кінця) або лістинг / релістинг (перші 2 тижні).</p>
<p class="muted">Дані беруться прямо з бірж і оновлюються самі кожні 10 хв. Наведи на значок — побачиш причину й дату.</p>

<h3>Кольори монет у Google-таблиці</h3>
<p>Назва монети в колонці C фарбується за листом <b>Alerts</b>. Червоний — небезпечно, жовтий — увага. Червоний перемагає жовтий.</p>
<div class="tw"><table class="faqt">
<tr><th>Подія</th><th>На цій біржі</th><th>На будь-якій іншій</th></tr>
<tr><td>Делістинг</td><td class="r">червоний, назавжди</td><td class="r">червоний, 2 тижні</td></tr>
<tr><td>Лістинг</td><td class="y">жовтий, 2 тижні</td><td class="r">червоний, 2 тижні</td></tr>
<tr><td>Релістинг</td><td class="r">червоний, 2 тижні</td><td class="r">червоний, 2 тижні</td></tr>
<tr><td>Зміна плеча</td><td class="r">червоний, 2 тижні</td><td class="y">жовтий, 2 тижні</td></tr>
</table></div>
<p class="muted">«Інша біржа» — будь-яка: Binance, Bybit, OKX, Bitget, Gate, HTX, Hyperliquid, а також Upbit, Bithumb, KuCoin, MEXC тощо. 2 тижні рахуються від дати в Alerts.</p>

<h3>Питання</h3>
<dl>
<dt>Чому монета червона?</dt><dd>Відфільтруй Alerts за монетою (колонка B) — там біржа, причина й дата.</dd>
<dt>Як додати подію?</dt><dd>Новий рядок в Alerts: A біржа, B монета (XXXUSDT), C причина, D дата. Решта рахується сама.</dd>
<dt>Що писати в «причину»?</dt><dd>Початок має бути одним із слів: <b>Делістинг</b>, <b>Лістинг</b>, <b>Релістинг</b>, <b>Плече</b>. Далі — що завгодно.</dd>
<dt>Як прибрати позначку?</dt><dd>Видали рядок в Alerts.</dd>
<dt>Як змінити 2 тижні?</dt><dd>Число днів у клітинці K1 листа Alerts.</dd>
<dt>Чому в рядку немає дати?</dt><dd>Дату не знайдено. Такий рядок фарбує монету лише на своїй біржі. Допиши дату в D — і він спрацює й на інших.</dd>
<dt>Чому Upbit і Bithumb як XXXUSDT, хоча там KRW?</dt><dd>Колір шукає монету за назвою, а в таблиці всі монети записані як XXXUSDT.</dd>
<dt>Можна сортувати Alerts?</dt><dd>Так. Тільки не пиши нічого вручну в колонки E–I — там формули.</dd>
<dt>Сайт і таблиця — одне й те саме?</dt><dd>Ні. Значки на сайті оновлюються самі. Alerts у таблиці — ручний список, сам не оновлюється.</dd>
</dl>
</div>`;
function faqOpen(){
  const md=document.getElementById('modal'), box=document.getElementById('mbox');
  window._lastCoin=null; box.innerHTML=FAQ_HTML; md.style.display='flex';
  document.getElementById('faqclose').onclick=()=>{ md.style.display='none'; };
  md.onclick=e=>{ if(e.target===md) md.style.display='none'; };
}
(()=>{ const b=document.getElementById('faqbtn'); if(b) b.onclick=faqOpen; })();
