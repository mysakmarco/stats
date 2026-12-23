package main

import "strconv"

// HookAnalyzer 1:1 з collector.mjs: свічки 255 мс, постріл = prev2+prev, rollback = cur.
const bucketMs = 255
const signalDelayMs = 1000
const minRealMove = 30.0

type bkt struct {
	i          int64
	o, h, l, c float64
	flat, ok   bool
}
type pend struct {
	time            int64
	delta, rollback float64
	isPump          bool
}
type det struct {
	t      int64
	short  bool
	sp, rb float64
}
type Sym struct {
	thr              float64
	lastTime, curIdx int64
	cur, prev, prev2 bkt
	p                pend
	hasP             bool
	lastSignal       int64
	out              []det
	n, skipped       int64
}

func nb(i int64, p float64) bkt { return bkt{i: i, o: p, h: p, l: p, c: p, ok: true} }

func (s *Sym) trade(price float64, t int64) {
	if !(price > 0) {
		return
	}
	s.n++
	if s.lastTime == 0 {
		s.curIdx = t / bucketMs
		s.cur = nb(s.curIdx, price)
		s.prev.ok, s.prev2.ok = false, false
		s.lastTime = t
		return
	}
	if t < s.lastTime {
		s.skipped++
		return
	}
	idx := t / bucketMs
	if idx == s.curIdx {
		if price > s.cur.h {
			s.cur.h = price
		}
		if price < s.cur.l {
			s.cur.l = price
		}
		s.cur.c = price
	} else if idx == s.curIdx+1 {
		s.consider(t)
		s.prev2, s.prev = s.prev, s.cur
		s.cur = nb(idx, price)
		s.curIdx = idx
	} else {
		last := s.cur
		end := (last.i + 1) * bucketMs
		s.consider(end)
		s.prev2, s.prev = s.prev, last
		s.cur = nb(last.i+1, price)
		s.consider(end)
		s.emit()
		s.prev2.ok = false
		s.prev = nb(idx-1, last.c)
		s.prev.flat = true
		s.cur = nb(idx, price)
		s.curIdx = idx
	}
	s.lastTime = t
}

func (s *Sym) hiLo() (float64, float64) {
	h, l := s.prev.h, s.prev.l
	if s.prev2.h > h {
		h = s.prev2.h
	}
	if s.prev2.l < l {
		l = s.prev2.l
	}
	return h, l
}

func (s *Sym) consider(t int64) {
	d, r, ok := s.check()
	if !ok && !s.hasP {
		return
	}
	if s.hasP {
		if ok && d > s.p.delta {
			h, l := s.hiLo()
			if (h-s.prev2.o >= s.prev2.o-l) == s.p.isPump {
				s.fill(d, r)
				return
			}
		}
		s.emit()
	}
	if ok && t-s.lastSignal > signalDelayMs {
		s.p.time = t
		s.hasP = true
		s.fill(d, r)
	}
}

func (s *Sym) fill(d, r float64) {
	s.p.delta, s.p.rollback = d, r
	h, l := s.hiLo()
	b := s.prev2.o
	peak := l
	if h-b >= b-l {
		peak = h
	}
	s.p.isPump = peak > b
}

func (s *Sym) emit() {
	if !s.hasP {
		return
	}
	s.hasP = false
	s.lastSignal = s.p.time
	s.out = append(s.out, det{s.p.time, s.p.isPump, s.p.delta / 100, s.p.rollback / 100})
}

func (s *Sym) check() (float64, float64, bool) {
	if !s.prev.ok || !s.prev2.ok || s.prev.i != s.cur.i-1 || s.prev2.i != s.cur.i-2 {
		return 0, 0, false
	}
	h, l := s.hiLo()
	rg := h - l
	if rg <= 0 {
		return 0, 0, false
	}
	d := rg / l * 100
	if d < s.thr {
		return 0, 0, false
	}
	if s.prev2.flat || s.prev.flat {
		if s.prev2.flat && s.prev.flat {
			return 0, 0, false
		}
		real := &s.prev2
		if s.prev2.flat {
			real = &s.prev
		}
		if (real.h-real.l)/rg*100 < minRealMove {
			return 0, 0, false
		}
	}
	o, c := s.prev2.o, s.cur.c
	if h-o >= o-l {
		return d, (h - c) / rg * 100, true
	}
	return d, (c - l) / rg * 100, true
}

var p10 = [...]float64{1, 1e1, 1e2, 1e3, 1e4, 1e5, 1e6, 1e7, 1e8, 1e9, 1e10, 1e11, 1e12, 1e13, 1e14, 1e15, 1e16, 1e17, 1e18, 1e19, 1e20, 1e21, 1e22}

// точний швидкий розбір числа (мантиса < 2^53), інакше strconv
func pf(b []byte) float64 {
	var m uint64
	dig, frac, dot := 0, 0, false
	for _, c := range b {
		if c == '.' && !dot {
			dot = true
			continue
		}
		if c < '0' || c > '9' {
			f, e := strconv.ParseFloat(string(b), 64)
			if e != nil {
				return -1
			}
			return f
		}
		m = m*10 + uint64(c-'0')
		if m > 0 {
			dig++
		}
		if dot {
			frac++
		}
	}
	if dig > 15 || frac > 22 || len(b) == 0 {
		f, e := strconv.ParseFloat(string(b), 64)
		if e != nil {
			return -1
		}
		return f
	}
	return float64(m) / p10[frac]
}
