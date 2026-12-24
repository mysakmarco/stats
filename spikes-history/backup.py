# Звірка рядків MoonSpikeStats з архівом data/ перед чисткою таблиці і копія цих рядків у backup/ (csv.gz).
# python3 backup.py <остання дата, дд.мм.рррр> <біржа,біржа>
import sys,csv,gzip,json,struct,array,io,os,urllib.request,datetime,time,collections
U='https://docs.google.com/spreadsheets/d/1aEtmeordwiM-h3FcFROvfYQ6mD8wkRDxL9WYj4HbH94/export?format=csv&gid='
GID={'binance':0,'bybit':1,'okx':2,'bitget':3,'gate':4,'htx':5,'hyperliquid':6}; TAB={'Events':'Events','BigCoins':'BigCoin_Events','TradFi':'TradFi_Events'}
UTC=datetime.timezone.utc; cut=datetime.datetime.strptime(sys.argv[1],'%d.%m.%Y').replace(tzinfo=UTC).timestamp()+86400
def sec(s):
    d,h=s.split(' '); a=d.split('.'); b=h.split(':'); return int(datetime.datetime(int(a[2]),int(a[1]),int(a[0]),*map(int,b),tzinfo=UTC).timestamp())
def load(f):
    u=gzip.open(f).read(); hl=struct.unpack('<I',u[:4])[0]; H=json.loads(u[4:4+hl]); n=H['n']; p=4+hl; o=[]
    for t,m in (('I',4),('I',4),('i',4),('H',2),('B',1),('B',1)): a=array.array(t); a.frombytes(u[p:p+n*m]); p+=n*m; o.append(a)
    dt,sp,rb,c,l,s=o; t=H['t0']; R=[]
    for i in range(n): t-=dt[i]; R.append((t,H['coins'][c[i]],s[i],sp[i],rb[i]))
    return R
pc=lambda x:round(float(x.replace('%','').replace(',','.'))*100)
os.makedirs('../backup',exist_ok=True)
for ex in sys.argv[2].split(','):
    for a in range(6):
        try: txt=urllib.request.urlopen(U+str(GID[ex]),timeout=280).read().decode(); break
        except Exception as e: print(ex,'спроба',a,e,flush=True); time.sleep(20)
    rows=list(csv.reader(io.StringIO(txt))); assert rows[0][:3]==['Date','Type','Coin'],rows[0]
    A={}; 
    for y in ('2026',):
        for ty,tab in TAB.items():
            f=f'../data/{ex}/{y}-{tab}.bin'
            for r in (load(f) if os.path.exists(f) else []): A.setdefault((ty,r[1],r[2]),{}).setdefault(r[0],[]).append((r[3],r[4]))
    st=collections.Counter(); miss=[]; old=[]; lastnew=0; T=[]
    for i,r in enumerate(rows[1:],2):
        if not r[0]: continue
        t=sec(r[0]); T.append(t)
        if t>=cut: lastnew=i; continue
        old.append((i,r)); st['усього',r[1]]+=1
        d=A.get((r[1],r[2].strip(),1 if r[4]=='Short' else 0),{}); v=(pc(r[5]),pc(r[6]))
        if v in d.get(t,[]): st['збіг повний',r[1]]+=1
        elif t in d: st['інші відсотки',r[1]]+=1
        elif any(k in d for k in (t-1,t+1,t-2,t+2)): st['сусідня секунда',r[1]]+=1
        else: st['немає',r[1]]+=1; miss.append((i,r))
    n=len(old); g=collections.Counter()
    for (k,ty),c in st.items(): g[k]+=c
    first=old[0][0] if old else None; tail=[i for i,r in old if i>lastnew]
    print(f'{ex}: рядків {len(rows)-1}, до {sys.argv[1]} включно {n}; ',dict(g),f'| перший старий рядок {first}, останній новіший рядок {lastnew}, суцільний хвіст старих з рядка {tail[0] if tail else None} ({len(tail)})',flush=True)
    print('   немає в архіві за типом:',{ty:c for (k,ty),c in st.items() if k=='немає'},'приклади',[m[1] for m in miss[::max(1,len(miss)//6)][:6]],flush=True)
    f=f'../backup/{ex}-до-{sys.argv[1]}.csv.gz'.replace('-до-','-to-')
    with gzip.open(f,'wt',compresslevel=9) as o: w=csv.writer(o); w.writerow(rows[0]); w.writerows(r for i,r in old)
    chk=sum(1 for _ in gzip.open(f,'rt'))-1; print('   копія',f,os.path.getsize(f),'байт, рядків',chk,'OK' if chk==n else 'НЕ ЗБІГЛОСЬ',flush=True)
