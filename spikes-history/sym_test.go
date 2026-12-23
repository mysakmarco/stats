package main

import (
	"bufio"
	"fmt"
	"os"
	"strconv"
	"strings"
	"testing"
)

func TestRef(t *testing.T) {
	in, e := os.Open("/tmp/t/in.csv")
	if e != nil {
		t.Skip()
	}
	ref, e := os.ReadFile("/tmp/t/ref.csv")
	if e != nil {
		t.Skip()
	}
	s := Sym{thr: 0.5}
	sc := bufio.NewScanner(in)
	for sc.Scan() {
		f := strings.Split(sc.Text(), ",")
		ts, _ := strconv.ParseInt(f[0], 10, 64)
		s.trade(pf([]byte(f[1])), ts)
	}
	s.emit()
	var b strings.Builder
	for _, d := range s.out {
		side := "Long"
		if d.short {
			side = "Short"
		}
		fmt.Fprintf(&b, "%d,%s,%.6f,%.6f\n", d.t, side, d.sp, d.rb)
	}
	if b.String() != string(ref) {
		os.WriteFile("/tmp/t/go.csv", []byte(b.String()), 0644)
		t.Fatal("різниця з collector.mjs")
	}
	t.Log("збіг, детектів:", len(s.out))
}
