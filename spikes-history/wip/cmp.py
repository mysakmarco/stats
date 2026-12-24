import gzip,glob,collections,sys,datetime
A,B=sys.argv[1:3]; ms=lambda s:int(datetime.datetime.fromisoformat(s+"T00:00:00+00:00").timestamp()*1000)
A,B=ms(A),ms(B)
new=collections.defaultdict(dict)
for f in glob.glob('/tmp/cur/*.csv.gz'):
    for l in gzip.open(f,'rt'):
        ex,i,ty,t,sd,sp,rb=l.strip().split(','); t=int(t)
        coin=(i.replace('-USDT-SWAP','')+'USDT') if ex=='okx' else i.replace('_','')
        if A<=t<B: new[ex][(coin,t)]=(sd,float(sp),float(rb),ty)
for ex in ['binance','bybit','okx','gate','bitget']:
    ref={}
    for l in open(f'/mnt/user-data/uploads/MoonStats/stats-main/spikes/backfill/{ex}.csv'):
        d,c,lev,s,sp,rb,ty,t=l.strip().split(','); t=int(t)
        if A<=t<B: ref[(c,t)]=(s[0],float(sp),float(rb),ty[0])
    n=new[ex]; both=ref.keys()&n.keys(); same=sum(ref[k][0]==n[k][0] and abs(ref[k][1]-n[k][1])<2e-6 and abs(ref[k][2]-n[k][2])<2e-6 for k in both)
    rc={k[0] for k in ref}; miss=[k for k in ref if k not in n]; ext=[k for k in n if k not in ref]
    ext1=[k for k in ext if k[0] in rc]
    print(ex,'еталон',len(ref),'нові',len(n),'спільні',len(both),'повністю однакові',same,'| нема в нових',len(miss),'| зайві',len(ext),'з них по монетах еталона',len(ext1))
    print('   miss по монетах',collections.Counter(k[0] for k in miss).most_common(6),'по типу',collections.Counter(ref[k][3] for k in miss)); print('   ext',collections.Counter(k[0] for k in ext).most_common(6), collections.Counter(n[k][3] for k in ext))
    byday=lambda ks:collections.Counter(datetime.datetime.utcfromtimestamp(k[1]/1000).strftime('%d') for k in ks)
    print('   дні miss',sorted(byday(miss).items()),'еталон',sorted(byday(ref).items()))
    nc=collections.Counter(k[0] for k in n); print('   монети повністю відсутні',[(c,v) for c,v in collections.Counter(k[0] for k in miss).items() if c not in nc][:8])
    d1=[(k,ref[k],n[k]) for k in both if abs(ref[k][1]-n[k][1])>=2e-6 or abs(ref[k][2]-n[k][2])>=2e-6 or ref[k][0]!=n[k][0]][:3]; print('   різні',d1)
    m=sorted(miss)[:6]; print('  ',[(k,ref[k], [ (q[1]-k[1],n[q]) for q in n if q[0]==k[0] and abs(q[1]-k[1])<3000]) for k in m])
    if ex=='gate':
        rcn=collections.Counter(k[0] for k in ref); e=collections.Counter(k[0] for k in ext1)
        print('   GATE',[(c,v,'ref',rcn[c],'new',nc[c]) for c,v in e.most_common(14)])
