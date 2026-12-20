package main

import (
	"bytes"
	"testing"
)

// Garante o invariante central do patch: toda variante antiga tem
// exatamente o tamanho do novo trecho (troca in-place no asar).
func TestPatchLengths(t *testing.T) {
	for _, p := range patches() {
		ok := false
		for _, v := range p.old {
			if len(v) == len(p.new) {
				ok = true
			}
		}
		if !ok {
			t.Errorf("%s: nenhuma variante tem %d bytes", p.label, len(p.new))
		}
	}
}

// O locator estrutural precisa achar exatamente o teste de plataforma
// dentro de um renderer sintético com a forma real do bundle.
func TestStructuralLocator(t *testing.T) {
	bt := "\x60"
	sample := "x=N(()=>q.platform===" + bt + "desktop" + bt + "&&q.os===" + bt + "macos" + bt + ")," +
		"a=N(()=>t.platform===" + bt + "desktop" + bt + "&&t.os===" + bt + "windows" + bt + "))" +
		"z=1;render(`settings-window`)"
	var p patch
	for _, cand := range patches() {
		if cand.locator != nil {
			p = cand
		}
	}
	s, ok := findSite([]byte(sample), p)
	if !ok {
		t.Fatal("locator não encontrou o trecho")
	}
	if string(s.current) != "==="+bt+"windows"+bt {
		t.Errorf("grupo= %q, esperado ===`windows`", s.current)
	}
	if len(s.current) != len(s.target) {
		t.Errorf("tamanhos diferem: %d != %d", len(s.current), len(s.target))
	}
	// Estado já patcheado: o alvo inverte (idempotência/revert).
	patchedSample := bytes.Replace([]byte(sample), s.current, p.new, 1)
	s2, ok := findSite(patchedSample, p)
	if !ok || !isPatched(s2.current, p.new) {
		t.Errorf("estado patcheado não reconhecido: ok=%v", ok)
	}
}

func TestLiteralVariants(t *testing.T) {
	ps := patches()
	p := ps[0] // frameless, literal simples
	data := []byte("aa" + string(p.old[0]) + "bb")
	s, ok := findSite(data, p)
	if !ok {
		t.Fatal("variante literal não encontrada")
	}
	if s.offset != 2 {
		t.Errorf("offset=%d, esperado 2", s.offset)
	}
}
