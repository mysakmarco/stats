package main

import "testing"

func TestPaths(t *testing.T) {
	s := &pather{}
	s.trade(1000, 100, 1)
	s.trade(50000, 100.1, 1)
	s.trade(50100, 98, 1) // −2.1%
	s.trade(50200, 96, 2) // −4.1% → обидва режими
	s.trade(50250, 90, 1) // −10%
	s.trade(50700, 95, 1)
	s.trade(52600, 97, 1)
	s.trade(56000, 97, 1)
	s.trade(400000, 97, 1)
	o := s.end()
	if len(o) != 2 {
		t.Fatal(len(o))
	}
	a := o[0]
	if a.Mode != 0 || a.Side != 1 || a.B[0] != -1000 && a.B[0] != -1009 {
		t.Fatal(a.Mode, a.Side, a.B[:9])
	}
	t.Log(a.R, a.B[:18], a.B[18*3:26*3], a.V, a.Valid, a.V60)
	// повільний дрейф: режим 0 іде за ціною й не спрацьовує, режим 1 спрацьовує
	s = &pather{}
	p := 100.0
	for i := int64(0); i < 40; i++ {
		s.trade(1000+i*500, p, 1)
		p *= .998
	}
	o = s.end()
	for _, r := range o {
		if r.Mode == 0 {
			t.Fatal("режим 0 на дрейфі")
		}
	}
	if len(o) != 1 {
		t.Fatal(len(o))
	}
}
