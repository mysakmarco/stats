package main

// Шлях ціни після різкого руху: для кожної монети й дня зі списку pathdays.csv читаємо угоди Binance
// і записуємо, що було з ціною 5 хв після відхилення від опорної ціни на 3.5%.
// Опорна ціна: режим 0 — іде за ціною (зсув від 0.5% довше 1 с), режим 1 — оновлюється раз на 30 с.

import (
	"bufio"
	"compress/gzip"
	"encoding/binary"
	"fmt"
	"os"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

const (
	hitDev  = 0.035
	nBkt    = 150
	pathEnd = 300000
)

func bktOf(ms int64) int {
	switch {
	case ms < 2000:
		return int(ms / 100)
	case ms < 10000:
		return 20 + int((ms-2000)/250)
	case ms < 60000:
		return 52 + int((ms-10000)/1000)
	case ms < pathEnd:
		return 102 + int((ms-60000)/5000)
	}
	return nBkt
}

type pathRec struct {
	T0    int64
	R     float64
	V60   float32
	VDay  float32
	Row   uint32
	Age   uint16 // мс від встановлення опорної ціни
	Valid uint16 // скільки кошиків до кінця файлу
	Mode  uint8
	Side  int8 // +1 — ціна пішла вниз (ліміт на Long), −1 — вгору
	Pad   uint16
	V     [17]float32 // обсяг у $ на глибині від 4..20% за перші 10 с
	B     [nBkt * 3]int16
}
type liveRec struct {
	pathRec
	cur  int
	last int16
}
type refMode struct {
	r            float64
	set, since   int64
	block, nextR int64
}
type pather struct {
	row  uint32
	t    int64
	vday float64
	vs   [60]float64
	vi   int64
	m    [2]refMode
	act  []*liveRec
	out  []*liveRec
}

func bp(x float64) int16 {
	v := x * 10000
	if v > 32000 {
		v = 32000
	}
	if v < -32000 {
		v = -32000
	}
	if v < 0 {
		return int16(v - .5)
	}
	return int16(v + .5)
}
func (l *liveRec) to(b int) { // порожні кошики тримають останню ціну
	for l.cur < b && l.cur < nBkt-1 {
		l.cur++
		l.B[l.cur*3], l.B[l.cur*3+1], l.B[l.cur*3+2] = l.last, l.last, l.last
	}
}
func (s *pather) trade(t int64, p, q float64) {
	if t < s.t {
		t = s.t
	}
	s.t = t
	sec := t / 1000
	if sec != s.vi {
		if sec-s.vi >= 60 {
			s.vs = [60]float64{}
		} else {
			for i := s.vi + 1; i <= sec; i++ {
				s.vs[i%60] = 0
			}
		}
		s.vi = sec
	}
	// відкриті шляхи
	k := 0
	for _, l := range s.act {
		ms := t - l.T0
		b := bktOf(ms)
		if b >= nBkt {
			l.to(nBkt - 1)
			l.Valid = nBkt
			s.out = append(s.out, l)
			continue
		}
		s.act[k] = l
		k++
		if b != l.cur {
			l.to(b)
			l.B[b*3], l.B[b*3+1] = 32001, -32001
		}
		l.put(p, q, ms)
	}
	s.act = s.act[:k]
	for i := range s.m {
		m := &s.m[i]
		if t < m.block {
			continue
		}
		if m.r == 0 {
			m.r, m.set, m.since, m.nextR = p, t, 0, t+30000
			continue
		}
		d := p/m.r - 1
		if d >= hitDev || d <= -hitDev {
			l := &liveRec{}
			l.T0, l.R, l.Row, l.Mode, l.Side, l.VDay = t, m.r, s.row, uint8(i), 1, float32(s.vday)
			if d > 0 {
				l.Side = -1
			}
			var v float64
			for _, x := range s.vs {
				v += x
			}
			l.V60 = float32(v)
			if a := t - m.set; a < 65535 {
				l.Age = uint16(a)
			} else {
				l.Age = 65535
			}
			l.B[0], l.B[1] = 32001, -32001
			l.put(p, q, 0)
			s.act = append(s.act, l)
			*m = refMode{block: t + 5000}
			continue
		}
		if i == 0 {
			if d >= .005 || d <= -.005 {
				if m.since == 0 {
					m.since = t
				} else if t-m.since >= 1000 {
					m.r, m.set, m.since = p, t, 0
				}
			} else {
				m.since = 0
			}
		} else if t >= m.nextR {
			m.r, m.set, m.nextR = p, t, t+30000
		}
	}
	s.vs[sec%60] += p * q
	s.vday += p * q
}
func (l *liveRec) put(p, q float64, ms int64) {
	d := p/l.R - 1
	x := bp(d)
	i := l.cur * 3
	if x < l.B[i] {
		l.B[i] = x
	}
	if x > l.B[i+1] {
		l.B[i+1] = x
	}
	l.B[i+2] = x
	l.last = x
	if ms < 10000 {
		if dep := -d * float64(l.Side) * 100; dep >= 4 {
			for j := 0; j < 17 && dep >= float64(4+j); j++ {
				l.V[j] += float32(p * q)
			}
		}
	}
}
func (s *pather) end() []*liveRec {
	for _, l := range s.act {
		l.Valid = uint16(l.cur + 1)
		l.to(nBkt - 1)
		s.out = append(s.out, l)
	}
	return s.out
}

func paths(shard, of, workers int) {
	b, e := os.ReadFile("pathdays.csv")
	if e != nil {
		panic(e)
	}
	ls := strings.Split(strings.TrimSpace(string(b)), "\n")
	var ids []int
	for i := range ls {
		if i%of == shard {
			ids = append(ids, i)
		}
	}
	os.MkdirAll("out", 0o755)
	f, _ := os.Create(fmt.Sprintf("out/paths-%d.bin.gz", shard))
	g, _ := gzip.NewWriterLevel(f, 9)
	w := bufio.NewWriterSize(g, 1<<20)
	var mu sync.Mutex
	var recs, trades, miss, bad int64
	t0 := time.Now()
	pool(len(ids), workers, func(k int) {
		p := strings.Split(ls[ids[k]], ",")
		u := "https://data.binance.vision/data/futures/um/daily/aggTrades/" + p[0] + "/" + p[0] + "-aggTrades-" + p[1] + ".zip"
		var e error
		for a := 0; a < 5; a++ {
			s := &pather{row: uint32(ids[k])}
			var n int64
			if e = lines(u, func(l []byte) {
				t := pi(field(l, 5))
				px := pf(field(l, 1))
				if t <= 0 || px <= 0 {
					return
				}
				n++
				s.trade(t, px, pf(field(l, 2)))
			}); e == errMissing {
				atomic.AddInt64(&miss, 1)
				return
			}
			if e == nil {
				o := s.end()
				mu.Lock()
				for _, r := range o {
					binary.Write(w, binary.LittleEndian, &r.pathRec)
				}
				mu.Unlock()
				atomic.AddInt64(&recs, int64(len(o)))
				if x := atomic.AddInt64(&trades, n); k%200 == 0 {
					fmt.Println(k, "/", len(ids), "угод", x/1e6, "млн", time.Since(t0).Round(time.Second))
				}
				return
			}
			time.Sleep(time.Duration(a+1) * 2 * time.Second)
		}
		atomic.AddInt64(&bad, 1)
		fmt.Println("ПОМИЛКА", ls[ids[k]], e)
	})
	w.Flush()
	g.Close()
	f.Close()
	fmt.Println("готово: файлів", len(ids), "шляхів", recs, "угод", trades, "немає", miss, "помилок", bad, time.Since(t0).Round(time.Second))
}
