// Історія спайків з публічних архівів бірж.
//
//	spikes plan  <from> <to> <shards>   → plan/tasks.json (дати YYYY-MM-DD, to не включно)
//	spikes run   <shard> <workers>      → out/shard-N.csv.gz
package main

import (
	"bufio"
	"bytes"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math/rand"
	"net/http"
	"os"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"compress/flate"
	"compress/gzip"
)

const dayMs = 86400000

type Task struct {
	Ex, ID string
	U      []string // файли; для bitget: дні, решта: повні адреси
	Sz     int64
}
type Plan struct {
	From, To int64
	Shards   [][]Task
}
type Types struct {
	Ids  map[string]map[string]string `json:"ids"`
	Base map[string]string            `json:"base"`
}

var types Types
var k1000 = regexp.MustCompile(`^1000+([A-Z])`)

func normBase(s string) string {
	return k1000.ReplaceAllString(strings.TrimSuffix(strings.ToUpper(s), "USDT"), "$1")
}
func baseOf(ex, id string) string {
	switch ex {
	case "okx":
		return strings.TrimSuffix(id, "-USDT-SWAP")
	case "gate":
		return strings.TrimSuffix(id, "_USDT")
	}
	return strings.TrimSuffix(id, "USDT")
}
func typeOf(ex, id string) string {
	if t, ok := types.Ids[ex][id]; ok {
		return t
	}
	if t, ok := types.Base[normBase(baseOf(ex, id))]; ok {
		return t
	}
	return "E"
}

var hc = &http.Client{Timeout: 40 * time.Minute, Transport: &http.Transport{MaxIdleConnsPerHost: 200, MaxConnsPerHost: 200, IdleConnTimeout: 60 * time.Second, ResponseHeaderTimeout: 60 * time.Second, TLSHandshakeTimeout: 20 * time.Second}}

var errMissing = errors.New("missing")

// не частіше 45 запитів/с до OKX: при більшому темпі їхній сервер відмовляє (403)
var okxTick = time.NewTicker(time.Second / time.Duration(okxRps()))

func okxRps() int {
	if v, _ := strconv.Atoi(os.Getenv("OKXRPS")); v > 0 {
		return v
	}
	return 45
}

func open(method, u string) (*http.Response, error) {
	for a := 0; ; a++ {
		if strings.Contains(u, "static.okx.com") {
			<-okxTick.C
		}
		req, _ := http.NewRequest(method, u, nil)
		req.Header.Set("Accept-Encoding", "identity")
		r, e := hc.Do(req)
		if e == nil {
			if r.StatusCode == 200 {
				return r, nil
			}
			io.Copy(io.Discard, io.LimitReader(r.Body, 4096))
			r.Body.Close()
			if r.StatusCode == 404 || (r.StatusCode == 403 && strings.Contains(u, "bitgetimg")) {
				return nil, errMissing
			}
			e = fmt.Errorf("HTTP %d %s", r.StatusCode, u)
		}
		if a >= 6 {
			return nil, e
		}
		w := time.Duration(a+1) * 2 * time.Second
		if strings.Contains(e.Error(), "HTTP 403") || strings.Contains(e.Error(), "HTTP 429") {
			w *= 15
		}
		time.Sleep(w)
	}
}
func size(u string) int64 {
	r, e := open("HEAD", u)
	if e != nil {
		if e != errMissing {
			fmt.Println("HEAD", e)
			atomic.AddInt64(&headErr, 1)
		}
		return 0
	}
	r.Body.Close()
	if r.ContentLength > 0 {
		return r.ContentLength
	}
	return 1
}

var headErr int64

func body(u string) string {
	r, e := open("GET", u)
	if e != nil {
		panic(fmt.Sprint(e, " ", u))
	}
	defer r.Body.Close()
	b, e := io.ReadAll(r.Body)
	if e != nil {
		panic(e)
	}
	return string(b)
}
func pool(n, w int, f func(int)) {
	var i int64 = -1
	var wg sync.WaitGroup
	for k := 0; k < w; k++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for {
				j := int(atomic.AddInt64(&i, 1))
				if j >= n {
					return
				}
				f(j)
			}
		}()
	}
	wg.Wait()
}
func ymd(t int64) string { return time.UnixMilli(t).UTC().Format("2006-01-02") }
func pd(s string) int64 {
	t, e := time.Parse("2006-01-02", s)
	if e != nil {
		panic(e)
	}
	return t.UnixMilli()
}

// місяці [from,to): повністю всередині → "m", частково → окремі дні
type mon struct {
	k    string
	full bool
	days []int64
}

func months(from, to int64) (out []mon) {
	for t := time.UnixMilli(from).UTC(); t.UnixMilli() < to; {
		ms := time.Date(t.Year(), t.Month(), 1, 0, 0, 0, 0, time.UTC)
		me := ms.AddDate(0, 1, 0)
		m := mon{k: ms.Format("2006-01"), full: ms.UnixMilli() >= from && me.UnixMilli() <= to}
		for d := ms.UnixMilli(); d < me.UnixMilli(); d += dayMs {
			if d >= from && d < to {
				m.days = append(m.days, d)
			}
		}
		out = append(out, m)
		t = me
	}
	return
}

const s3 = "https://s3-ap-northeast-1.amazonaws.com/data.binance.vision?"

var reKey = regexp.MustCompile(`(?s)<Key>([^<]+\.zip)</Key>.*?<Size>(\d+)</Size>`)

func s3list(prefix, marker string) map[string]int64 {
	out := map[string]int64{}
	for {
		x := body(s3 + "prefix=" + prefix + "&marker=" + marker)
		for _, m := range reKey.FindAllStringSubmatch(x, -1) {
			n, _ := strconv.ParseInt(m[2], 10, 64)
			out[m[1]] = n
		}
		ks := regexp.MustCompile(`<Key>([^<]+)</Key>`).FindAllStringSubmatch(x, -1)
		if !strings.Contains(x, "<IsTruncated>true") || len(ks) == 0 {
			return out
		}
		marker = ks[len(ks)-1][1]
	}
}

func plan(from, to int64, shards int, want map[string]bool) {
	var mu sync.Mutex
	var tasks []Task
	add := func(t Task) {
		if len(t.U) > 0 {
			mu.Lock()
			tasks = append(tasks, t)
			mu.Unlock()
		}
	}
	ms := months(from, to)
	// Binance
	var bin []string
	mk := ""
	for {
		x := body(s3 + "delimiter=/&prefix=data/futures/um/daily/aggTrades/&marker=" + mk)
		for _, m := range regexp.MustCompile(`<CommonPrefixes><Prefix>data/futures/um/daily/aggTrades/([^/<]+)/`).FindAllStringSubmatch(x, -1) {
			if strings.HasSuffix(m[1], "USDT") {
				bin = append(bin, m[1])
			}
		}
		n := regexp.MustCompile(`<NextMarker>([^<]+)`).FindStringSubmatch(x)
		if n == nil {
			break
		}
		mk = n[1]
	}
	if want["binance"] {
		pool(len(bin), 40, func(i int) {
			s := bin[i]
			dp := "data/futures/um/daily/aggTrades/" + s + "/" + s + "-aggTrades-"
			mp := "data/futures/um/monthly/aggTrades/" + s + "/" + s + "-aggTrades-"
			dl := s3list("data/futures/um/daily/aggTrades/"+s+"/", dp+ymd(from-dayMs)+".zip.CHECKSUM")
			ml := s3list("data/futures/um/monthly/aggTrades/"+s+"/", "")
			for _, m := range ms {
				if z, ok := ml[mp+m.k+".zip"]; ok && m.full {
					add(Task{"binance", s, []string{"https://data.binance.vision/" + mp + m.k + ".zip"}, z})
					continue
				}
				t := Task{Ex: "binance", ID: s}
				for _, d := range m.days {
					if z, ok := dl[dp+ymd(d)+".zip"]; ok {
						t.U = append(t.U, "https://data.binance.vision/"+dp+ymd(d)+".zip")
						t.Sz += z
					}
				}
				add(t)
			}
		})
	}
	// Bybit
	var by []string
	for _, m := range regexp.MustCompile(`href="([^"/]+USDT)/"`).FindAllStringSubmatch(body("https://public.bybit.com/trading/"), -1) {
		by = append(by, m[1])
	}
	if want["bybit"] {
		re := regexp.MustCompile(`href="([^"]+?(\d{4}-\d\d-\d\d)\.csv\.gz)"`)
		a, b := ymd(from), ymd(to)
		pool(len(by), 16, func(i int) {
			g := map[string]*Task{}
			for _, m := range re.FindAllStringSubmatch(body("https://public.bybit.com/trading/"+by[i]+"/"), -1) {
				if m[2] < a || m[2] >= b {
					continue
				}
				k := m[2][:7]
				if g[k] == nil {
					g[k] = &Task{Ex: "bybit", ID: by[i]}
				}
				g[k].U = append(g[k].U, "https://public.bybit.com/trading/"+by[i]+"/"+m[1])
			}
			var z int64
			for _, t := range g { // розмір оцінюємо по одному файлу монети
				if z == 0 {
					z = size(t.U[len(t.U)/2])
				}
				t.Sz = z * int64(len(t.U))
				add(*t)
			}
		})
	}
	// усі назви монет з усіх бірж: так знаходимо і зняті з торгів
	set := map[string]bool{}
	put := func(b string) { set[b] = true; set[normBase(b)] = true }
	for _, s := range append(append([]string{}, bin...), by...) {
		put(strings.TrimSuffix(s, "USDT"))
	}
	for ex, m := range types.Ids {
		for id := range m {
			put(baseOf(ex, id))
		}
	}
	for off := 0; want["gate"]; off += 100 {
		var cs []struct{ Name string }
		if json.Unmarshal([]byte(body(fmt.Sprintf("https://api.gateio.ws/api/v4/futures/usdt/contracts_all?limit=100&offset=%d", off))), &cs) != nil || len(cs) == 0 {
			break
		}
		n := len(set)
		for _, c := range cs {
			put(strings.TrimSuffix(c.Name, "_USDT"))
		}
		if len(cs) < 100 || (n == len(set) && off > 5000) {
			break
		}
	}
	var bases []string
	for b := range set {
		if b != "" && !strings.ContainsAny(b, "_-/ ") {
			bases = append(bases, b)
		}
	}
	sort.Strings(bases)
	fmt.Println("назв монет:", len(bases))
	type q struct {
		b string
		m mon
	}
	var qs []q
	for _, b := range bases {
		for _, m := range ms {
			qs = append(qs, q{b, m})
		}
	}
	if want["okx"] { // архіви OKX: доба UTC+8, місячні файли теж
		const st = "https://static.okx.com/cdn/okex/traderecords/trades/"
		mu1 := func(b, k string) string {
			return st + "monthly/" + strings.ReplaceAll(k, "-", "") + "/" + b + "-USDT-SWAP-trades-" + k + ".zip"
		}
		oms := months(from, to+dayMs)
		alive := aliveNames(bases, oms, "okx", func(b string, m mon) int64 { return size(mu1(b, m.k)) })
		fmt.Println("okx: монет знайдено", len(alive))
		var oq []q
		for _, b := range alive {
			for _, m := range oms {
				oq = append(oq, q{b, m})
			}
		}
		pool(len(oq), 60, func(i int) {
			id, m := oq[i].b+"-USDT-SWAP", oq[i].m
			if m.full {
				u := mu1(oq[i].b, m.k)
				if m.k < ymd(to - 62*dayMs)[:7] { // старі місяці качаємо одразу, відсутні воркер пропустить
					add(Task{"okx", id, []string{u}, guess(oq[i].b, 15e6)})
					return
				}
				if z := size(u); z > 0 {
					add(Task{"okx", id, []string{u}, z})
					return
				}
				if m.k < ymd(to - 62*dayMs)[:7] {
					return
				}
			}
			t := Task{Ex: "okx", ID: id}
			for _, d := range m.days {
				u := st + "daily/" + strings.ReplaceAll(ymd(d), "-", "") + "/" + id + "-trades-" + ymd(d) + ".zip"
				if z := size(u); z > 0 {
					t.U = append(t.U, u)
					t.Sz += z
				}
			}
			add(t)
		})
	}
	if want["gate"] {
		gu := func(b, k string) string {
			k = strings.ReplaceAll(k, "-", "")
			return "https://download.gatedata.org/futures_usdt/trades/" + k + "/" + b + "_USDT-" + k + ".csv.gz"
		}
		alive := aliveNames(bases, ms, "gate", func(b string, m mon) int64 { return size(gu(b, m.k)) })
		fmt.Println("gate: монет знайдено", len(alive))
		for _, b := range alive {
			for _, m := range ms {
				add(Task{"gate", b + "_USDT", []string{gu(b, m.k)}, guess(b, 4e6)})
			}
		}
	}
	if want["bitget"] { // архів починається у квітні 2024, доба UTC+8
		bms := months(max(from, pd("2024-04-01")), max(to+dayMs, pd("2024-04-02")))
		probe := func(b string, m mon) (z int64) {
			n := len(m.days)
			for _, j := range []int{n - 1, n / 2, 0} {
				if z = size(bgURL(b+"USDT", m.days[j], 1)); z > 0 {
					return
				}
			}
			return
		}
		alive := aliveNames(bases, bms, "bitget", func(b string, m mon) int64 { return size(bgURL(b+"USDT", m.days[0], 1)) })
		fmt.Println("bitget: монет знайдено", len(alive))
		var bq []q
		for _, b := range alive {
			for _, m := range bms {
				bq = append(bq, q{b, m})
			}
		}
		pool(len(bq), 60, func(i int) {
			id, m := bq[i].b+"USDT", bq[i].m
			z := probe(bq[i].b, m)
			if z == 0 {
				return
			}
			t := Task{Ex: "bitget", ID: id, Sz: z * int64(len(m.days)) * 3 / 2}
			for _, d := range m.days {
				t.U = append(t.U, ymd(d))
			}
			add(t)
		})
	}
	st := map[string][3]int64{}
	names := map[string]map[string]bool{}
	for _, t := range tasks {
		x := st[t.Ex]
		x[0]++
		x[1] += int64(len(t.U))
		x[2] += t.Sz
		st[t.Ex] = x
		if names[t.Ex] == nil {
			names[t.Ex] = map[string]bool{}
		}
		names[t.Ex][t.ID] = true
	}
	for ex, x := range st {
		fmt.Printf("%s: монет %d, завдань %d, файлів %d, %.1f ГБ\n", ex, len(names[ex]), x[0], x[1], float64(x[2])/1e9)
	}
	fmt.Println("помилок HEAD:", headErr)
	w := func(t Task) int64 { return t.Sz + int64(len(t.U))*300000 }
	sort.Slice(tasks, func(i, j int) bool {
		a, b := w(tasks[i]), w(tasks[j])
		if a != b {
			return a > b
		}
		return tasks[i].Ex+tasks[i].ID+tasks[i].U[0] < tasks[j].Ex+tasks[j].ID+tasks[j].U[0]
	})
	p := Plan{from, to, make([][]Task, shards)}
	load := make([]int64, shards)
	for _, t := range tasks {
		k := 0
		for j := range load {
			if load[j] < load[k] {
				k = j
			}
		}
		load[k] += w(t)
		p.Shards[k] = append(p.Shards[k], t)
	}
	os.MkdirAll("plan", 0755)
	b, _ := json.Marshal(p)
	os.WriteFile("plan/tasks.json", b, 0644)
}

func guess(b string, z int64) int64 {
	if b == "BTC" || b == "ETH" {
		return z * 20
	}
	return z
}

// назви, які хоч раз є в архіві (кожен 2-й місяць) або торгуються зараз
func aliveNames(bases []string, ms []mon, ex string, f func(string, mon) int64) (out []string) {
	set := map[string]bool{}
	for id := range types.Ids[ex] {
		set[baseOf(ex, id)] = true
	}
	var mu sync.Mutex
	pool(len(bases), 40, func(i int) {
		b := bases[i]
		mu.Lock()
		k := set[b]
		mu.Unlock()
		if k {
			return
		}
		for j := len(ms) - 1; j >= 0; j -= 2 {
			if f(b, ms[j]) > 0 {
				mu.Lock()
				set[b] = true
				mu.Unlock()
				return
			}
		}
	})
	for b := range set {
		out = append(out, b)
	}
	sort.Strings(out)
	return
}

func bgURL(id string, d int64, n int) string {
	return fmt.Sprintf("https://img.bitgetimg.com/online/trades/UMCBL/%s/%s_%03d.zip", id, strings.ReplaceAll(ymd(d), "-", ""), n)
}

// ---------- читання ----------
type cnt struct {
	r io.Reader
	n *int64
}

func (c cnt) Read(b []byte) (int, error) {
	n, e := c.r.Read(b)
	atomic.AddInt64(c.n, int64(n))
	return n, e
}

var got int64

func lines(u string, f func([]byte)) error {
	r, e := open("GET", u)
	if e != nil {
		return e
	}
	defer r.Body.Close()
	br := bufio.NewReaderSize(cnt{r.Body, &got}, 1<<18)
	var src io.Reader
	if strings.Contains(u, ".gz") {
		g, e := gzip.NewReader(br)
		if e != nil {
			return e
		}
		src = g
	} else { // перший файл у zip — потоком
		h := make([]byte, 30)
		if _, e := io.ReadFull(br, h); e != nil {
			return e
		}
		if binary.LittleEndian.Uint32(h) != 0x04034b50 {
			return errors.New("не zip " + u)
		}
		if _, e := io.CopyN(io.Discard, br, int64(binary.LittleEndian.Uint16(h[26:]))+int64(binary.LittleEndian.Uint16(h[28:]))); e != nil {
			return e
		}
		switch binary.LittleEndian.Uint16(h[8:]) {
		case 8:
			src = flate.NewReader(br)
		case 0:
			src = io.LimitReader(br, int64(binary.LittleEndian.Uint32(h[18:])))
		default:
			return errors.New("метод zip " + u)
		}
	}
	lr := bufio.NewReaderSize(src, 1<<18)
	for {
		l, e := lr.ReadSlice('\n')
		if len(l) > 0 {
			l = bytes.TrimRight(l, "\r\n")
			if len(l) > 0 {
				f(l)
			}
		}
		if e == io.EOF {
			return nil
		}
		if e != nil {
			return e
		}
	}
}
func field(l []byte, n int) []byte {
	for ; n > 0; n-- {
		i := bytes.IndexByte(l, ',')
		if i < 0 {
			return nil
		}
		l = l[i+1:]
	}
	if i := bytes.IndexByte(l, ','); i >= 0 {
		return l[:i]
	}
	return l
}
func pi(b []byte) int64 {
	if len(b) == 0 {
		return 0
	}
	var v int64
	for _, c := range b {
		if c < '0' || c > '9' {
			return 0
		}
		v = v*10 + int64(c-'0')
	}
	return v
}

type tick struct {
	t int64
	p float64
}

func secs(b []byte) int64 {
	x := pf(b)
	if x <= 0 {
		return 0
	}
	return int64(x*1000 + 0.5)
}

var bigMu sync.Mutex

var gateDrop int64

type candles map[int64][2]float64

func gateCandles(u string) (candles, error) {
	k := candles{}
	e := lines(strings.Replace(u, "/trades/", "/candlesticks_1m/", 1), func(l []byte) {
		if ts := pi(field(l, 0)); ts > 0 {
			k[ts/60] = [2]float64{pf(field(l, 3)), pf(field(l, 4))}
		}
	})
	if e == errMissing { // угод без свічок не буває; якщо файлу угод немає, про це скаже читання угод
		return k, nil
	}
	return k, e
}
func (k candles) ok(ts int64, p float64) bool {
	in := func(m int64) bool {
		c, ok := k[m]
		return ok && p <= c[0]*(1+1e-9) && p >= c[1]*(1-1e-9)
	}
	return in(ts/60000) || in((ts-2000)/60000) || in((ts+2000)/60000)
}

// перша угода кожної монети в архіві (час лістингу)
var firstMu sync.Mutex
var first = map[string]int64{}

func seen(ex, id string, t int64) {
	firstMu.Lock()
	if x, ok := first[ex+","+id]; !ok || t < x {
		first[ex+","+id] = t
	}
	firstMu.Unlock()
}

var errStop = errors.New("досить")

// spikes first: для кожної монети з плану — час першої угоди в найранішому файлі
func firstTrades(workers int) {
	b, e := os.ReadFile("plan/tasks.json")
	if e != nil {
		panic(e)
	}
	var p Plan
	if e := json.Unmarshal(b, &p); e != nil {
		panic(e)
	}
	by := map[string][]string{}
	date := regexp.MustCompile(`(20\d\d-\d\d(-\d\d)?)[^/]*$`)
	for _, sh := range p.Shards {
		for _, t := range sh {
			k := t.Ex + "," + t.ID
			by[k] = append(by[k], t.U...)
		}
	}
	keys := []string{}
	for k, u := range by {
		sort.Slice(u, func(i, j int) bool { return date.FindString(u[i]) < date.FindString(u[j]) })
		keys = append(keys, k)
	}
	pool(len(keys), workers, func(i int) {
		ex, id, _ := strings.Cut(keys[i], ",")
		for _, u := range by[keys[i]] {
			t := int64(0)
			full := u
			if ex == "bitget" {
				full = bgURL(id, pd(u), 1)
			}
			e := head1(full, func(l []byte) bool {
				switch ex {
				case "binance", "okx":
					t = pi(field(l, 5))
				case "bybit":
					if c := l[0]; c >= '0' && c <= '9' {
						t = secs(field(l, 0))
					}
				case "bitget":
					t = pi(field(l, 1))
				}
				return t > 0
			})
			if t > 0 {
				seen(ex, id, t)
				return
			}
			if e != nil && e != errMissing {
				fmt.Println("first", keys[i], e)
				return
			}
		}
	})
	writeFirst("out/first.csv")
}
func writeFirst(name string) {
	os.MkdirAll("out", 0755)
	ks := []string{}
	for k := range first {
		ks = append(ks, k)
	}
	sort.Strings(ks)
	var o strings.Builder
	for _, k := range ks {
		fmt.Fprintf(&o, "%s,%d\n", k, first[k])
	}
	os.WriteFile(name, []byte(o.String()), 0644)
}

// перші рядки файла, без завантаження решти
func head1(u string, f func([]byte) bool) (err error) {
	defer func() {
		if x := recover(); x == errStop {
			err = nil
		} else if x != nil {
			panic(x)
		}
	}()
	return lines(u, func(l []byte) {
		if f(l) {
			panic(errStop)
		}
	})
}

type stat struct{ files, trades, skipped, sorted, errs int64 }

func runTask(t Task, from, to int64, st *stat) ([]det, error) {
	thr := 0.5
	if typeOf(t.Ex, t.ID) == "E" {
		thr = 4
	}
	var out []det
	one := func(feed func(s *Sym) error) error {
		for a := 0; ; a++ {
			s := &Sym{thr: thr}
			e := feed(s)
			if e == errMissing {
				return nil
			}
			if e == nil {
				s.emit()
				atomic.AddInt64(&st.files, 1)
				atomic.AddInt64(&st.trades, s.n)
				atomic.AddInt64(&st.skipped, s.skipped)
				for _, d := range s.out {
					if d.t >= from && d.t < to {
						out = append(out, d)
					}
				}
				return nil
			}
			if a >= 5 {
				return e
			}
			time.Sleep(time.Duration(a+1) * 3 * time.Second)
		}
	}
	buf := func(s *Sym, v []tick) {
		if !sort.SliceIsSorted(v, func(i, j int) bool { return v[i].t < v[j].t }) {
			sort.SliceStable(v, func(i, j int) bool { return v[i].t < v[j].t })
			atomic.AddInt64(&st.sorted, 1)
		}
		if len(v) > 0 {
			seen(t.Ex, t.ID, v[0].t)
		}
		for _, x := range v {
			s.trade(x.p, x.t)
		}
	}
	// угоди у файлі не за часом → читаємо файл у пам'ять і сортуємо
	ordered := func(s *Sym, u string, parse func([]byte) (int64, float64)) error {
		e := lines(u, func(l []byte) {
			if ts, p := parse(l); ts > 0 {
				s.trade(p, ts)
			}
		})
		if e != nil || s.skipped == 0 {
			return e
		}
		sk, n := s.skipped, s.n
		bigMu.Lock()
		defer bigMu.Unlock()
		v := make([]tick, 0, n)
		if e := lines(u, func(l []byte) {
			if ts, p := parse(l); ts > 0 {
				v = append(v, tick{ts, p})
			}
		}); e != nil {
			return e
		}
		was := len(s.out)
		*s = Sym{thr: s.thr}
		buf(s, v)
		fmt.Printf("НЕ ПО ПОРЯДКУ %s пропуск %.2f%% спайків було %d стало %d\n", u[strings.LastIndex(u, "/")+1:], 100*float64(sk)/float64(n), was, len(s.out))
		return nil
	}
	for _, u := range t.U {
		u := u
		e := one(func(s *Sym) error {
			switch t.Ex {
			case "binance":
				return ordered(s, u, func(l []byte) (int64, float64) { return pi(field(l, 5)), pf(field(l, 1)) })
			case "bybit":
				return ordered(s, u, func(l []byte) (int64, float64) {
					if c := l[0]; c < '0' || c > '9' {
						return 0, 0
					}
					return secs(field(l, 0)), pf(field(l, 4))
				})
			case "okx":
				return ordered(s, u, func(l []byte) (int64, float64) { return pi(field(l, 5)), pf(field(l, 3)) })
			case "gate":
				// в архіві угод Gate є записи поза ринком (BTC по 0.1 чи 1 238 527), у свічках їх немає:
				// беремо лише угоди, ціна яких лежить у межах хвилинної свічки
				k, e := gateCandles(u)
				if e != nil {
					return e
				}
				var v []tick
				drop := int64(0)
				if e := lines(u, func(l []byte) {
					if c := l[0]; c < '0' || c > '9' {
						return
					}
					if ts := secs(field(l, 0)); ts > 0 {
						p := pf(field(l, 2))
						if !k.ok(ts, p) {
							drop++
							return
						}
						v = append(v, tick{ts, p})
					}
				}); e != nil {
					return e
				}
				atomic.AddInt64(&gateDrop, drop)
				buf(s, v)
			case "bitget":
				var v []tick
				for n := 1; n < 200; n++ { // частини по 100 000 угод; неповна частина — остання
					was := len(v)
					rows := 0
					e := lines(bgURL(t.ID, pd(u), n), func(l []byte) {
						ts := pi(field(l, 1))
						if ts == 0 {
							return
						}
						rows++
						if ts%1000 == 0 {
							ts = bgTime(pi(field(l, 0)), ts)
						}
						v = append(v, tick{ts, pf(field(l, 2))})
					})
					if e == errMissing {
						if n == 1 {
							return e
						}
						break
					}
					if e != nil {
						v = v[:was]
						return e
					}
					if rows < 100000 {
						break
					}
				}
				buf(s, v)
			}
			return nil
		})
		if e != nil {
			atomic.AddInt64(&st.errs, 1)
			fmt.Println("ПОМИЛКА", t.Ex, t.ID, u, e)
			return out, e
		}
	}
	return out, nil
}

// Bitget в архіві округлює час до секунди; мілісекунди беремо з номера угоди (id >> 22 = мс від епохи Bitget)
var bgEpoch int64 = 1435725920677

func bgTime(id, ts int64) int64 {
	if bgEpoch == 0 {
		return ts
	}
	m := id>>22 + bgEpoch
	if m < ts {
		return ts
	}
	if m > ts+999 {
		return ts + 999
	}
	return m
}

func run(shard, workers int) {
	b, e := os.ReadFile("plan/tasks.json")
	if e != nil {
		panic(e)
	}
	var p Plan
	if e := json.Unmarshal(b, &p); e != nil {
		panic(e)
	}
	ts := p.Shards[shard]
	rand.New(rand.NewSource(int64(shard))).Shuffle(len(ts), func(i, j int) { ts[i], ts[j] = ts[j], ts[i] })
	os.MkdirAll("out", 0755)
	f, _ := os.Create(fmt.Sprintf("out/shard-%d.csv.gz", shard))
	g := gzip.NewWriter(f)
	var mu sync.Mutex
	st := map[string]*stat{"binance": {}, "bybit": {}, "okx": {}, "gate": {}, "bitget": {}}
	var failed []string
	var done int64
	t0 := time.Now()
	go func() {
		for range time.Tick(60 * time.Second) {
			fmt.Printf("%.0f хв: %d/%d, %.1f ГБ\n", time.Since(t0).Minutes(), atomic.LoadInt64(&done), len(ts), float64(atomic.LoadInt64(&got))/1e9)
		}
	}()
	pool(len(ts), workers, func(i int) {
		t := ts[i]
		if time.Since(t0) > 325*time.Minute {
			mu.Lock()
			failed = append(failed, "ЧАС "+t.Ex+" "+t.ID+" "+t.U[0])
			mu.Unlock()
			return
		}
		o, e := runTask(t, p.From, p.To, st[t.Ex])
		mu.Lock()
		defer mu.Unlock()
		if e != nil {
			failed = append(failed, t.Ex+" "+t.ID+" "+t.U[0])
		}
		ty := typeOf(t.Ex, t.ID)
		for _, d := range o {
			sd := "L"
			if d.short {
				sd = "S"
			}
			fmt.Fprintf(g, "%s,%s,%s,%d,%s,%.6f,%.6f\n", t.Ex, t.ID, ty, d.t, sd, d.sp, d.rb)
		}
		atomic.AddInt64(&done, 1)
	})
	g.Close()
	f.Close()
	lg, _ := os.Create(fmt.Sprintf("out/shard-%d.log", shard))
	fmt.Fprintf(lg, "shard %d: %.1f хв, %.1f ГБ\n", shard, time.Since(t0).Minutes(), float64(got)/1e9)
	for ex, s := range st {
		fmt.Fprintf(lg, "%s files=%d trades=%d skipped=%d sorted=%d errs=%d\n", ex, s.files, s.trades, s.skipped, s.sorted, s.errs)
	}
	fmt.Fprintf(lg, "gate: угод поза свічкою викинуто %d\n", gateDrop)
	writeFirst(fmt.Sprintf("out/first-%d.csv", shard))
	for _, x := range failed {
		fmt.Fprintln(lg, "FAILED", x)
	}
	lg.Close()
}

// перевірка Bitget: чи дає номер угоди точний час (порівняння з API)
func bgcheck() {
	for _, s := range []string{"BTCUSDT", "DOGEUSDT", "ENAUSDT"} {
		var r struct {
			Data []struct{ TradeId, Ts string }
		}
		json.Unmarshal([]byte(body("https://api.bitget.com/api/v2/mix/market/fills-history?symbol="+s+"&productType=USDT-FUTURES&limit=1000")), &r)
		var d []int64
		for _, x := range r.Data {
			id, _ := strconv.ParseInt(x.TradeId, 10, 64)
			ts, _ := strconv.ParseInt(x.Ts, 10, 64)
			d = append(d, ts-id>>22)
		}
		if len(d) == 0 {
			fmt.Println("bgcheck", s, "порожньо")
			continue
		}
		sort.Slice(d, func(i, j int) bool { return d[i] < d[j] })
		fmt.Println("bgcheck API", s, len(d), "min", d[0], "p5", d[len(d)/20], "med", d[len(d)/2], "p95", d[len(d)*19/20], "max", d[len(d)-1])
	}
	for _, day := range []string{"2024-04-25", "2025-01-10", "2025-11-20", "2026-08-01"} {
		var lo, hi []int64
		frac := 0
		e := lines(bgURL("DOGEUSDT", pd(day), 1), func(l []byte) {
			id, ts := pi(field(l, 0)), pi(field(l, 1))
			if ts > 0 {
				if ts%1000 != 0 {
					frac++
				}
				x := ts - id>>22
				lo = append(lo, x)
				hi = append(hi, x+999)
			}
		})
		if len(lo) == 0 {
			fmt.Println("bgcheck", day, e)
			continue
		}
		sort.Slice(lo, func(i, j int) bool { return lo[i] < lo[j] })
		n := len(lo)
		fmt.Println("bgcheck архів", day, "угод", n, "з мс", frac, "ts-id>>22: min", lo[0], "p1", lo[n/100], "med", lo[n/2], "p99", lo[n*99/100], "max", lo[n-1])
	}
}

func main() {
	b, e := os.ReadFile("types.json")
	if e != nil {
		panic(e)
	}
	if e := json.Unmarshal(b, &types); e != nil {
		panic(e)
	}
	a := os.Args
	n := func(i int) int { v, _ := strconv.Atoi(a[i]); return v }
	switch a[1] {
	case "plan":
		want := map[string]bool{}
		for _, x := range strings.Split(a[5], ",") {
			want[x] = true
		}
		if want["bitget"] {
			bgcheck()
		}
		plan(pd(a[2]), pd(a[3]), n(4), want)
	case "run":
		run(n(2), n(3))
	case "append":
		l := ""
		if len(a) > 3 {
			l = a[3]
		}
		appendLive(a[2], l)
	case "first":
		firstTrades(n(2))
	case "pack":
		pack(a[2], a[3], a[4])
	case "bgcheck":
		bgcheck()
	case "paths":
		paths(n(2), n(3), n(4))
	}
}
