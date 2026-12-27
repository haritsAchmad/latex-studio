package project

import (
	"os"
	"path/filepath"
	"reflect"
	"testing"
	"time"
)

func write(t *testing.T, dir string, files map[string]string) {
	t.Helper()
	for name, content := range files {
		p := filepath.Join(dir, name)
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
	}
}

func names(files []File) (list []string) {
	for _, f := range files {
		n := f.Name
		if !f.Exists {
			n = "?" + n
		}
		if !f.Editable {
			n = "gambar:" + n
		}
		if f.Outside {
			n = "luar:" + n
		}
		list = append(list, n)
	}
	return list
}

func TestReferences(t *testing.T) {
	root := t.TempDir()
	dir := filepath.Join(root, "skripsi")
	write(t, dir, map[string]string{
		"bab/satu.tex":  `Satu \input{bab/rinci} \input{main} \includegraphics[width=\textwidth]{logo}`,
		"bab/rinci.tex": `lingkaran \input{bab/satu}`,
		"dua.tex":       "x", "pustaka.bib": `@book{a, title={\input{jangan}}}`,
		"gambar/logo.png": "x", "gambar/foto.jpg": "x", "kampus.sty": "x", "bab.v2.tex": "x", "polos.tex": "x", "data.txt": "x",
	})
	write(t, root, map[string]string{"bersama.tex": "x"})
	source := `\documentclass{article}
\usepackage[utf8]{inputenc, kampus}
\graphicspath{{gambar/}{lain/}}
\begin{document}
\input {bab/satu} % \input{komentar}
100\% \include{dua} \input polos
\includegraphics{foto.jpg} \includegraphics*{hilang}
\input{\namabab} \input{//server/bagi/x} \input{bab/tiga} \input{bab.v2} \input{data.txt}
\begin{verbatim}
\input{contoh}
\end{verbatim}
\bibliography{pustaka,kedua} \input{../bersama}
\end{document}
\input{sesudah}`
	want := []string{"kampus.sty", "bab/satu.tex", "bab/rinci.tex", "gambar:gambar/logo.png", "dua.tex", "polos.tex", "gambar:gambar/foto.jpg", "gambar:?hilang", "?bab/tiga.tex", "bab.v2.tex", "data.txt", "pustaka.bib", "?kedua.bib", "luar:../bersama.tex"}
	main := filepath.Join(dir, "main.tex")
	if got := names(References(main, source, nil)); !reflect.DeepEqual(got, want) {
		t.Errorf("dapat %q\nmau   %q", got, want)
	}

	// Isi yang belum disimpan didahulukan, termasuk untuk file yang belum ada.
	got := names(References(main, `\input{bab/satu}\input{baru}`, []Buffer{{filepath.Join(dir, "bab", "satu.tex"), `\input{dua}`}, {filepath.Join(dir, "baru.tex"), `\input{polos}`}}))
	if want := []string{"bab/satu.tex", "dua.tex", "?baru.tex", "polos.tex"}; !reflect.DeepEqual(got, want) {
		t.Errorf("dengan buffer: dapat %q, mau %q", got, want)
	}

	// Belum disimpan: tidak ada folder untuk dicari.
	if got := names(References("", `\input{bab/satu}\input{bab/satu}\usepackage{amsmath}`, nil)); !reflect.DeepEqual(got, []string{"?bab/satu.tex"}) {
		t.Errorf("tanpa path: %q", got)
	}
	if References(main, "polos", nil) == nil {
		t.Error("hasil kosong harus slice, bukan nil (jadi null di frontend)")
	}
}

func TestFindMain(t *testing.T) {
	dir := t.TempDir()
	write(t, dir, map[string]string{
		"utama.tex":      `\documentclass{book}\begin{document}\input{bab/satu}\end{document}`,
		"lama.tex":       `\documentclass{book}\begin{document}\input{bab/satu}\end{document}`,
		"lain.tex":       `\documentclass{book}\begin{document}x\end{document}`,
		"bab/satu.tex":   `\input{bab/dalam/rinci}`,
		"bab/lepas.tex":  "tidak dipanggil siapa pun",
		"bab/tunjuk.tex": "% !TeX root = ../lain\nisi",
		"bab/sub.tex":    `\documentclass[../lain.tex]{subfiles}`,

		"bab/dalam/rinci.tex": "x",
	})
	past := time.Now().Add(-time.Hour)
	if err := os.Chtimes(filepath.Join(dir, "lama.tex"), past, past); err != nil {
		t.Fatal(err)
	}
	for file, want := range map[string]string{
		"utama.tex": "utama.tex", "bab/satu.tex": "utama.tex", "bab/dalam/rinci.tex": "utama.tex",
		"bab/lepas.tex": "bab/lepas.tex", "bab/tunjuk.tex": "lain.tex", "bab/sub.tex": "lain.tex",
	} {
		p := filepath.Join(dir, file)
		content, _ := read(p)
		if got := FindMain(p, content); !Same(got, filepath.Join(dir, want)) {
			t.Errorf("%s: dapat %s, mau %s", file, got, want)
		}
	}
}
