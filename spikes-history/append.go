package main

// spikes append <data> [папка з csv для тесту]
// Дописує в архів сайту нові спайки з таблиці MoonSpikeStats (аркуш біржі як CSV).
// Беремо лише рядки, старші за 14 днів: пропуски колектора дозаписуються із затримкою. Свіжіші сайт бере з таблиці сам.

import (
	"bytes"
	"compress/gzip"
	"crypto/sha1"
	"encoding/binary"
	"encoding/csv"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"os"
	"sort"
	"strconv"
	"strings"
	"time"
)

const spikeSheet = "https://docs.google.com/spreadsheets/d/1aEtmeordwiM-h3FcFROvfYQ6mD8wkRDxL9WYj4HbH94/export?format=csv&gid="

var sheetGid = map[string]int{"binance": 0, "bybit": 1, "okx": 2, "bitget": 3, "gate": 4, "htx": 5, "hyperliquid": 6}
var typeTab = map[string]string{"Events": "Events", "BigCoins": "BigCoin_Events", "TradFi": "TradFi_Events"}

type arow struct {
	k         int64 // київський час, секунди (як читає сайт)
	coin, lev string
	sp, rb    int32 // соті частки відсотка
	short     bool
}
type tabInfo struct {
	N    int    `json:"n"`
	B    int    `json:"b"`
	H    string `json:"h"`
	From int64  `json:"from"`
	To   int64  `json:"to"`
}
type histIndex struct {
	V    int                                       `json:"v"`
	Ex   map[string]map[string]map[string]*tabInfo `json:"ex"`
	Note map[string]string                         `json:"note"`
	End  map[string]int64                          `json:"end"` // до цього моменту архів повний; новіше — з таблиці
}

func readBin(b []byte) []arow {
	g, e := gzip.NewReader(bytes.NewReader(b))
	if e != nil {
		panic(e)
	}
	u, e := io.ReadAll(g)
	if e != nil {
		panic(e)
	}
	hl := int(binary.LittleEndian.Uint32(u))
	var h struct {
		N     int
		T0    int64
		Coins []string
		Levs  []string
	}
	if e := json.Unmarshal(u[4:4+hl], &h); e != nil {
		panic(e)
	}
	n, p := h.N, u[4+hl:]
	if len(p) != n*16 {
		panic(fmt.Sprint("розмір файлу не сходиться: ", len(p), " проти ", n*16))
	}
	u32 := func(off, i int) uint32 { return binary.LittleEndian.Uint32(p[off+4*i:]) }
	out := make([]arow, n)
	t := h.T0
	for i := range out {
		t -= int64(u32(0, i))
		out[i] = arow{t, h.Coins[binary.LittleEndian.Uint16(p[12*n+2*i:])], h.Levs[p[14*n+i]], int32(u32(4*n, i)), int32(u32(8*n, i)), p[15*n+i] == 1}
	}
	return out
}

func writeBin(v []arow) []byte {
	cm, lm := map[string]int{}, map[string]int{}
	cs, ls := []string{}, []string{}
	id := func(m map[string]int, a *[]string, x string) int {
		i, ok := m[x]
		if !ok {
			i = len(*a)
			*a = append(*a, x)
			m[x] = i
		}
		return i
	}
	n := len(v)
	dt, sp, rb, c, l, s := make([]uint32, n), make([]uint32, n), make([]int32, n), make([]uint16, n), make([]uint8, n), make([]uint8, n)
	prev := v[0].k
	for i, r := range v {
		dt[i], prev = uint32(prev-r.k), r.k
		sp[i], rb[i] = uint32(r.sp), r.rb
		c[i], l[i] = uint16(id(cm, &cs, r.coin)), uint8(id(lm, &ls, r.lev))
		if r.short {
			s[i] = 1
		}
	}
	if len(cs) > 65535 || len(ls) > 255 {
		panic("забагато монет або плечей для формату")
	}
	h, _ := json.Marshal(map[string]any{"n": n, "t0": v[0].k, "coins": cs, "levs": ls})
	var o bytes.Buffer
	g, _ := gzip.NewWriterLevel(&o, 9)
	binary.Write(g, binary.LittleEndian, uint32(len(h)))
	g.Write(h)
	for _, a := range []any{dt, sp, rb, c, l, s} {
		binary.Write(g, binary.LittleEndian, a)
	}
	g.Close()
	return o.Bytes()
}

func pct(s string) (int32, bool) {
	s = strings.NewReplacer("%", "", ",", ".", " ", "", "\u00a0", "", "−", "-").Replace(s)
	f, e := strconv.ParseFloat(s, 64)
	return int32(math.Round(f * 100)), e == nil
}

func appendLive(dir, local string) {
	var ix histIndex
	b, e := os.ReadFile(dir + "/index.json")
	if e != nil {
		panic(e)
	}
	if e := json.Unmarshal(b, &ix); e != nil {
		panic(e)
	}
	if ix.End == nil {
		ix.End = map[string]int64{}
	}
	kyiv, e := time.LoadLocation("Europe/Kyiv")
	if e != nil {
		panic(e)
	}
	now := time.Now().In(kyiv)
	_, off := now.Zone()
	cut := now.Unix() + int64(off) - 14*86400
	exs := []string{}
	for ex := range sheetGid {
		exs = append(exs, ex)
	}
	sort.Strings(exs)
	failed := 0
	for _, ex := range exs {
		end := ix.End[ex]
		for _, ts := range ix.Ex[ex] {
			for _, t := range ts {
				end = max(end, t.To)
			}
		}
		var txt string
		if local != "" {
			b, e := os.ReadFile(local + "/" + ex + ".csv")
			if e != nil {
				continue
			}
			txt = string(b)
		} else {
			r, e := open("GET", spikeSheet+strconv.Itoa(sheetGid[ex]))
			if e != nil {
				fmt.Println(ex, "таблиця недоступна:", e)
				failed++
				continue
			}
			b, e := io.ReadAll(r.Body)
			r.Body.Close()
			if e != nil {
				fmt.Println(ex, "обрив завантаження:", e)
				failed++
				continue
			}
			txt = string(b)
		}
		rd := csv.NewReader(strings.NewReader(txt))
		rd.FieldsPerRecord = -1
		rows, e := rd.ReadAll()
		if e != nil || len(rows) < 2 || len(rows[0]) < 7 || rows[0][0] != "Date" || rows[0][1] != "Type" || rows[0][2] != "Coin" {
			fmt.Println(ex, "це не CSV таблиці, пропускаю")
			failed++
			continue
		}
		add := map[string]map[string][]arow{} // рік → вкладка → рядки
		n, bad := 0, 0
		oldest := int64(math.MaxInt64)
		for _, r := range rows[1:] {
			if len(r) < 7 || r[0] == "" {
				continue
			}
			t, e := time.Parse("02.01.2006 15:04:05", r[0])
			if e != nil {
				t, e = time.Parse("02.01.2006 3:04:05", r[0])
			}
			sp, o1 := pct(r[5])
			rb, o2 := pct(r[6])
			tab := typeTab[r[1]]
			if e != nil || !o1 || !o2 || tab == "" || sp < 0 {
				bad++
				continue
			}
			k := t.Unix()
			oldest = min(oldest, k)
			if k <= end || k > cut {
				continue
			}
			y := strconv.Itoa(t.Year())
			if add[y] == nil {
				add[y] = map[string][]arow{}
			}
			lv := strings.TrimSpace(r[3])
			if f, e := strconv.ParseFloat(strings.Replace(lv, ",", ".", 1), 64); e != nil || f <= 0 {
				lv = ""
			}
			add[y][tab] = append(add[y][tab], arow{k, strings.TrimSpace(r[2]), lv, sp, rb, r[4] == "Short"})
			n++
		}
		if end > 0 && oldest > end {
			fmt.Printf("%s УВАГА: між архівом (%s) і таблицею (%s) є проміжок без даних\n", ex, time.Unix(end, 0).UTC().Format("02.01.2006 15:04"), time.Unix(oldest, 0).UTC().Format("02.01.2006 15:04"))
		}
		for y, tabs := range add {
			for tab, v := range tabs {
				if ix.Ex[ex] == nil {
					ix.Ex[ex] = map[string]map[string]*tabInfo{}
				}
				if ix.Ex[ex][y] == nil {
					ix.Ex[ex][y] = map[string]*tabInfo{}
				}
				f := fmt.Sprintf("%s/%s/%s-%s.bin", dir, ex, y, tab)
				if ix.Ex[ex][y][tab] != nil {
					b, e := os.ReadFile(f)
					if e != nil {
						panic(e)
					}
					v = append(v, readBin(b)...)
				}
				sort.SliceStable(v, func(i, j int) bool { return v[i].k > v[j].k })
				b := writeBin(v)
				os.MkdirAll(dir+"/"+ex, 0755)
				if e := os.WriteFile(f, b, 0644); e != nil {
					panic(e)
				}
				ix.Ex[ex][y][tab] = &tabInfo{len(v), len(b), fmt.Sprintf("%x", sha1.Sum(b))[:10], v[len(v)-1].k, v[0].k}
			}
		}
		ix.End[ex] = max(end, cut)
		fmt.Printf("%s: рядків у таблиці %d, дописано %d, нерозібраних %d\n", ex, len(rows)-1, n, bad)
	}
	if ix.Note == nil {
		ix.Note = map[string]string{}
	}
	for _, ex := range []string{"htx", "hyperliquid"} {
		first := int64(math.MaxInt64)
		for _, ts := range ix.Ex[ex] {
			for _, t := range ts {
				first = min(first, t.From)
			}
		}
		if first < math.MaxInt64 {
			ix.Note[ex] = "з " + time.Unix(first, 0).UTC().Format("02.01.2006") + " (архіву біржі немає, накопичуємо самі)"
		}
	}
	o, _ := json.Marshal(ix)
	os.WriteFile(dir+"/index.json", o, 0644)
	if failed > 0 {
		os.Exit(3)
	}
}
