import gzip,glob,collections,datetime,sys
ex0=sys.argv[1]; lo,hi=[int(datetime.datetime.fromisoformat(x+'T00:00:00+00:00').timestamp()*1000) for x in sys.argv[2:4]]
D=lambda t:datetime.datetime.fromtimestamp(t/1000,datetime.UTC)
new=collections.defaultdict(set); nd=collections.defaultdict(collections.Counter)
for f in glob.glob('/tmp/cur/*.csv.gz'):
    for l in gzip.open(f,'rt'):
        ex,i,ty,t,sd,sp,rb=l.split(','); t=int(t)
        if ex==ex0 and lo<=t<hi:
            c=(i.replace('-USDT-SWAP','')+'USDT') if ex=='okx' else i.replace('_',''); new[c,D(t).month].add(t)
ref=collections.defaultdict(set)
for l in open(f'/mnt/user-data/uploads/MoonStats/stats-main/spikes/backfill/{ex0}.csv'):
    p=l.strip().split(','); t=int(p[7])
    if lo<=t<hi: ref[p[1],D(t).month].add(t)
whole=part=wr=pr=0; bad=[]
for k,v in ref.items():
    m=v-new.get(k,set())
    if not m: continue
    if k not in new: whole+=1; wr+=len(m)
    else: part+=1; pr+=len(m); bad.append((len(m),len(v),k,sorted({D(t).day for t in m})[:12]))
print('монето-місяців всього',len(ref),'відсутні цілком',whole,wr,'рядків; частково',part,pr,'рядків')
for b in sorted(bad,reverse=True)[:15]: print(b)
