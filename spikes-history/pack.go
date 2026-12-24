package main

// spikes pack <папка з csv.gz> <data для сайту> <папка xlsx> <маска років або ->

import (
	"archive/zip"
	"bufio"
	"bytes"
	"compress/flate"
	"compress/gzip"
	"crypto/sha1"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"time"
	_ "time/tzdata"
)

type row struct {
	t      int64 // мс UTC
	k      int64 // секунди київського часу, записані як UTC (так читає сайт)
	coin   int32
	sp, rb float64
	short  bool
	ty     byte
}

var exOrder = []string{"binance", "bybit", "okx", "bitget", "gate"}
var exName = map[string]string{"binance": "Binance", "bybit": "Bybit", "okx": "OKX", "bitget": "Bitget", "gate": "Gate"}
var tyTab = map[byte]string{'E': "Events", 'B': "BigCoin_Events", 'T': "TradFi_Events"}
var tyName = map[byte]string{'E': "Events", 'B': "BigCoins", 'T': "TradFi"}

func pack(in, site, xl string) {
	kyiv, e := time.LoadLocation("Europe/Kyiv")
	if e != nil {
		panic(e)
	}
	lev := map[string]map[string]int{}
	b, _ := os.ReadFile("lev.json")
	if e := json.Unmarshal(b, &lev); e != nil {
		panic(e)
	}
	start := time.Date(2022, 12, 30, 0, 0, 0, 0, kyiv).UnixMilli()
	// перші 10 хв після лістингу не беремо: стакан порожній, ціна стрибає в рази (KITE, ENSO…)
	listed := map[string]int64{}
	lb, e := os.ReadFile("listing.csv")
	if e != nil {
		panic(e)
	}
	for _, l := range strings.Fields(string(lb)) {
		p := strings.Split(l, ",")
		listed[p[0]+","+p[1]], _ = strconv.ParseInt(p[2], 10, 64)
	}
	cutN := map[string]int{}
	data := map[string]map[int][]row{}
	var coins []string
	cid := map[string]int32{}
	fs, _ := filepath.Glob(in + "/*.csv.gz")
	for _, f := range fs {
		h, _ := os.Open(f)
		g, e := gzip.NewReader(h)
		if e != nil {
			panic(e)
		}
		sc := bufio.NewScanner(g)
		for sc.Scan() {
			p := strings.Split(sc.Text(), ",")
			t, _ := strconv.ParseInt(p[3], 10, 64)
			if t < start {
				continue
			}
			if t0 := listed[p[0]+","+p[1]]; t0 > 0 && t < t0+10*60000 {
				cutN[p[0]]++
				continue
			}
			c := baseOf(p[0], p[1]) + "USDT"
			id, ok := cid[c]
			if !ok {
				id = int32(len(coins))
				coins = append(coins, c)
				cid[c] = id
			}
			lt := time.UnixMilli(t).In(kyiv)
			_, off := lt.Zone()
			sp, _ := strconv.ParseFloat(p[5], 64)
			rb, _ := strconv.ParseFloat(p[6], 64)
			y := lt.Year()
			if y == 2022 {
				y = 2023
			}
			if data[p[0]] == nil {
				data[p[0]] = map[int][]row{}
			}
			data[p[0]][y] = append(data[p[0]][y], row{t, t/1000 + int64(off), id, sp, rb, p[4] == "S", p[2][0]})
		}
		if e := sc.Err(); e != nil {
			panic(e)
		}
		h.Close()
	}
	fmt.Println("прибрано після лістингу:", cutN)
	idx := map[string]map[string]map[string]map[string]any{}
	years := map[int]bool{}
	for ex, ym := range data {
		for y, rs := range ym {
			years[y] = true
			sort.SliceStable(rs, func(i, j int) bool {
				if rs[i].t != rs[j].t {
					return rs[i].t > rs[j].t
				}
				return coins[rs[i].coin] < coins[rs[j].coin]
			})
			// однакові рядки (та сама монета й мс) лишаємо один раз
			w := 0
			seen := map[[2]int64]bool{}
			for _, r := range rs {
				k := [2]int64{r.t, int64(r.coin)}
				if seen[k] {
					continue
				}
				seen[k] = true
				rs[w] = r
				w++
			}
			if w != len(rs) {
				fmt.Println(ex, y, "дублів", len(rs)-w)
			}
			ym[y] = rs[:w]
			rs = rs[:w]
			for ty, tab := range tyTab {
				var v []row
				for _, r := range rs {
					if r.ty == ty {
						v = append(v, r)
					}
				}
				if len(v) == 0 {
					continue
				}
				sort.SliceStable(v, func(i, j int) bool { return v[i].k > v[j].k })
				bin := siteFile(v, coins, lev[ex])
				os.MkdirAll(site+"/"+ex, 0755)
				os.WriteFile(fmt.Sprintf("%s/%s/%d-%s.bin", site, ex, y, tab), bin, 0644)
				if idx[ex] == nil {
					idx[ex] = map[string]map[string]map[string]any{}
				}
				ys := strconv.Itoa(y)
				if idx[ex][ys] == nil {
					idx[ex][ys] = map[string]map[string]any{}
				}
				idx[ex][ys][tab] = map[string]any{"n": len(v), "b": len(bin), "h": fmt.Sprintf("%x", sha1.Sum(bin))[:10], "from": v[len(v)-1].k, "to": v[0].k}
			}
		}
	}
	j, _ := json.Marshal(map[string]any{"v": 1, "ex": idx, "note": map[string]string{"bitget": "з 17.04.2024, без 17.08–18.09.2026 (Bitget не дає цих даних)"}})
	os.WriteFile(site+"/index.json", j, 0644)
	if xl != "-" {
		os.MkdirAll(xl, 0755)
		for y := range years {
			for _, ex := range exOrder {
				if len(data[ex][y]) > 0 {
					yearBook(fmt.Sprintf("%s/%d_%s.xlsx", xl, y, exName[ex]), y, []string{ex}, data, coins, lev)
				}
			}
		}
	}
}

func siteFile(v []row, coins []string, lev map[string]int) []byte {
	cm, lm := map[int32]int{}, map[string]int{}
	var cs, ls []string
	n := len(v)
	dt, sp, rb, c, l, s := make([]uint32, n), make([]uint32, n), make([]int32, n), make([]uint16, n), make([]uint8, n), make([]uint8, n)
	prev := v[0].k
	for i, r := range v {
		dt[i] = uint32(prev - r.k)
		prev = r.k
		sp[i] = uint32(math.Round(r.sp * 10000))
		rb[i] = int32(math.Round(r.rb * 10000))
		a, ok := cm[r.coin]
		if !ok {
			a = len(cs)
			cs = append(cs, coins[r.coin])
			cm[r.coin] = a
		}
		c[i] = uint16(a)
		x := ""
		if q := lev[coins[r.coin]]; q > 0 {
			x = strconv.Itoa(q)
		}
		a, ok = lm[x]
		if !ok {
			a = len(ls)
			ls = append(ls, x)
			lm[x] = a
		}
		l[i] = uint8(a)
		if r.short {
			s[i] = 1
		}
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

// xlsx як у MoonSpikeStats: аркуш на біржу; BigCoins/TradFi від 1%
func yearBook(path string, y int, exs []string, data map[string]map[int][]row, coins []string, lev map[string]map[string]int) {
	f, _ := os.Create(path)
	defer f.Close()
	z := zip.NewWriter(f)
	defer z.Close()
	z.RegisterCompressor(zip.Deflate, func(w io.Writer) (io.WriteCloser, error) { return flate.NewWriter(w, flate.BestCompression) })
	put := func(n, s string) { w, _ := z.Create(n); w.Write([]byte(s)) }
	ss := []string{"Date", "Type", "Coin", "Leverage", "Side", "SpikePercent", "RollbackPercent(%)", "Events", "BigCoins", "TradFi", "Long", "Short"}
	sm := map[string]int{}
	for i, x := range ss {
		sm[x] = i
	}
	id := func(x string) int {
		i, ok := sm[x]
		if !ok {
			i = len(ss)
			ss = append(ss, x)
			sm[x] = i
		}
		return i
	}
	const ns = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` + "\n"
	const mn = `xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"`
	var sheets, rels, ct string
	n, total := 0, 0
	for _, ex := range exs {
		rs := data[ex][y]
		var v []row
		for _, r := range rs {
			if r.ty == 'E' || r.sp >= 0.01 {
				v = append(v, r)
			}
		}
		if len(v) == 0 {
			continue
		}
		n++
		total += len(v)
		w, _ := z.Create(fmt.Sprintf("xl/worksheets/sheet%d.xml", n))
		b := bufio.NewWriterSize(w, 1<<20)
		fmt.Fprintf(b, `%s<worksheet %s><dimension ref="A1:G%d"/><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols><col min="1" max="1" width="20" customWidth="1"/><col min="2" max="2" width="11" customWidth="1"/><col min="3" max="3" width="22" customWidth="1"/><col min="4" max="7" width="15" customWidth="1"/></cols><sheetData><row r="1">`, ns, mn, len(v)+1)
		for i := 0; i < 7; i++ {
			fmt.Fprintf(b, `<c r="%c1" s="3" t="s"><v>%d</v></c>`, 'A'+i, i)
		}
		b.WriteString("</row>")
		num := func(x float64, d int) string {
			o := strconv.FormatFloat(x, 'f', d, 64)
			if strings.Contains(o, ".") {
				o = strings.TrimRight(strings.TrimRight(o, "0"), ".")
			}
			return o
		}
		for _, r := range v { // без адрес комірок (r="…"): вони необов'язкові, а файл у рази менший
			side := 10
			if r.short {
				side = 11
			}
			lv := "<c/>"
			if q := lev[ex][coins[r.coin]]; q > 0 {
				lv = "<c><v>" + strconv.Itoa(q) + "</v></c>"
			}
			fmt.Fprintf(b, `<row><c s="1"><v>%s</v></c><c t="s"><v>%d</v></c><c t="s"><v>%d</v></c>%s<c t="s"><v>%d</v></c><c s="2"><v>%s</v></c><c s="2"><v>%s</v></c></row>`,
				num(float64(r.k)/86400+25569, 6), sm[tyName[r.ty]], id(coins[r.coin]), lv, side, num(r.sp, 4), num(r.rb, 4))
		}
		b.WriteString("</sheetData></worksheet>")
		b.Flush()
		sheets += fmt.Sprintf(`<sheet name="%s" sheetId="%d" r:id="rId%d"/>`, exName[ex], n, n)
		rels += fmt.Sprintf(`<Relationship Id="rId%d" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet%d.xml"/>`, n, n)
		ct += fmt.Sprintf(`<Override PartName="/xl/worksheets/sheet%d.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`, n)
	}
	var sb strings.Builder
	esc := strings.NewReplacer("&", "&amp;", "<", "&lt;", ">", "&gt;")
	fmt.Fprintf(&sb, `%s<sst %s uniqueCount="%d">`, ns, mn, len(ss))
	for _, x := range ss {
		sb.WriteString("<si><t>" + esc.Replace(x) + "</t></si>")
	}
	sb.WriteString("</sst>")
	put("xl/sharedStrings.xml", sb.String())
	put("xl/styles.xml", ns+`<styleSheet `+mn+`><numFmts count="1"><numFmt numFmtId="164" formatCode="dd.mm.yyyy hh:mm:ss"/></numFmts><fonts count="2"><font><sz val="10"/><name val="Arial"/></font><font><b/><sz val="10"/><name val="Arial"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="4"><xf/><xf numFmtId="164" applyNumberFormat="1"/><xf numFmtId="10" applyNumberFormat="1"/><xf fontId="1" applyFont="1"/></cellXfs></styleSheet>`)
	put("xl/workbook.xml", ns+`<workbook `+mn+` xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>`+sheets+`</sheets></workbook>`)
	put("xl/_rels/workbook.xml.rels", ns+`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`+rels+`<Relationship Id="rIdS" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/><Relationship Id="rIdT" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/></Relationships>`)
	put("_rels/.rels", ns+`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`)
	put("[Content_Types].xml", ns+`<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/><Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>`+ct+`</Types>`)
	fmt.Println(path, "рядків", total)
}
