// Package project mencari file yang dipakai satu dokumen LaTeX: bab, daftar
// pustaka, gambar, serta kelas dan paket buatan sendiri.
package project

import (
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"
	"sort"
	"strings"
)

const (
	maxFiles    = 500
	maxReadSize = 5 << 20
	maxMains    = 100 // calon dokumen utama yang dibaca per folder
)

// Buffer adalah isi file yang sedang dibuka di editor dan belum disimpan.
type Buffer struct {
	Path    string `json:"path"`
	Content string `json:"content"`
}

// File adalah satu file yang dipanggil dokumen. Name relatif terhadap folder
// dokumen utama, dengan garis miring biasa.
type File struct {
	Name     string `json:"name"`
	Path     string `json:"path"`
	Editable bool   `json:"editable"`
	Exists   bool   `json:"exists"`
	// Outside berarti di luar folder dokumen utama: perubahannya baru ikut
	// pratinjau sesudah disimpan.
	Outside bool `json:"outside"`
}

var (
	commandRe  = regexp.MustCompile(`\\(input|include|subfile|bibliography|addbibresource|includegraphics|usepackage|RequirePackage|documentclass|LoadClass)\s*\*?\s*(?:\[[^\]]*\])?\s*\{([^{}]*)\}`)
	bareRe     = regexp.MustCompile(`\\input\s+([^\s\\{}]+)`)
	graphicsRe = regexp.MustCompile(`\\graphicspath\s*\{((?:\s*\{[^{}]*\})+)\s*\}`)
	groupRe    = regexp.MustCompile(`\{([^{}]*)\}`)
	verbatimRe = regexp.MustCompile(`(?s)\\begin\{(verbatim|lstlisting|comment)\}.*?\\end\{(?:verbatim|lstlisting|comment)\}`)
	classRe    = regexp.MustCompile(`\\documentclass\s*(?:\[([^\]]*)\])?\s*\{([^{}]*)\}`)
	rootRe     = regexp.MustCompile(`(?im)^\s*%\s*!\s*TEX\s+root\s*=\s*(.+?)\s*$`)

	imageExts = []string{".pdf", ".png", ".jpg", ".jpeg", ".eps"}
)

// clean membuang komentar, contoh kode, dan apa pun sesudah \end{document}.
func clean(source string) string {
	lines := strings.Split(source, "\n")
	for i, line := range lines {
		for j := 0; j < len(line); j++ {
			if line[j] == '\\' {
				j++ // \% bukan komentar
			} else if line[j] == '%' {
				lines[i] = line[:j]
				break
			}
		}
	}
	text := verbatimRe.ReplaceAllString(strings.Join(lines, "\n"), "")
	text, _, _ = strings.Cut(text, `\end{document}`)
	return text
}

func key(path string) string {
	path = filepath.Clean(path)
	if runtime.GOOS == "windows" {
		path = strings.ToLower(path)
	}
	return path
}

// Same melaporkan apakah dua path menunjuk nama file yang sama.
func Same(a, b string) bool { return key(a) == key(b) }

type scanner struct {
	dir     string
	buffers map[string]string
	seen    map[string]bool
	images  []string // folder dari \graphicspath
	files   []File
}

// References mendaftar file yang dipanggil source, berurutan menurut
// pemanggilannya, termasuk yang dipanggil dari dalam bab. mainPath kosong
// berarti dokumennya belum punya folder, jadi tidak ada yang dicari di disk.
func References(mainPath, source string, buffers []Buffer) []File {
	s := &scanner{buffers: map[string]string{}, seen: map[string]bool{}, images: []string{""}, files: []File{}}
	if mainPath != "" {
		s.dir = filepath.Dir(mainPath)
		s.seen[key(mainPath)] = true
	}
	for _, b := range buffers {
		s.buffers[key(b.Path)] = b.Content
	}
	s.scan(source)
	return s.files
}

func (s *scanner) scan(source string) {
	text := clean(source)
	for _, m := range graphicsRe.FindAllStringSubmatch(text, -1) {
		for _, g := range groupRe.FindAllStringSubmatch(m[1], -1) {
			s.images = append(s.images, strings.TrimSpace(g[1]))
		}
	}
	type call struct {
		at            int
		command, name string
	}
	var calls []call
	for _, m := range commandRe.FindAllStringSubmatchIndex(text, -1) {
		calls = append(calls, call{m[0], text[m[2]:m[3]], text[m[4]:m[5]]})
	}
	for _, m := range bareRe.FindAllStringSubmatchIndex(text, -1) {
		calls = append(calls, call{m[0], "input", text[m[2]:m[3]]})
	}
	sort.SliceStable(calls, func(i, j int) bool { return calls[i].at < calls[j].at })
	for _, c := range calls {
		names := []string{c.name}
		switch c.command {
		case "bibliography", "usepackage", "RequirePackage":
			names = strings.Split(c.name, ",")
		}
		for _, name := range names {
			s.add(c.command, strings.Trim(strings.TrimSpace(name), `"`))
		}
	}
}

func (s *scanner) add(command, name string) {
	name = strings.TrimSpace(name)
	// Nama dari makro tidak bisa ditebak. "//server/..." tidak pernah dicari,
	// supaya dokumen orang lain tidak membuat Windows menghubungi server itu.
	if name == "" || strings.ContainsAny(name, "\\#$\n\x00") || strings.HasPrefix(name, "//") || len(s.files) >= maxFiles {
		return
	}
	var candidates []string
	var wanted string
	ext := strings.ToLower(filepath.Ext(name))
	optional := false
	with := func(e string) string {
		if ext == e {
			return name
		}
		return name + e
	}
	switch command {
	case "bibliography":
		candidates = []string{with(".bib")}
	case "addbibresource":
		candidates = []string{name}
	case "usepackage", "RequirePackage":
		candidates, optional = []string{name + ".sty"}, true
	case "documentclass", "LoadClass":
		candidates, optional = []string{name + ".cls"}, true
	case "includegraphics":
		exts := []string{""}
		if !slices.Contains(imageExts, ext) {
			exts = append(slices.Clone(imageExts), "")
		}
		for _, dir := range s.images {
			for _, e := range exts {
				candidates = append(candidates, dir+name+e)
			}
		}
		wanted = name
	default: // input, include, subfile
		candidates = []string{with(".tex"), name}
		if ext != "" {
			wanted = name
		}
	}
	if wanted == "" {
		wanted = candidates[0]
	}

	found := File{Name: wanted}
	if s.dir != "" {
		found.Path = s.path(wanted)
		for _, c := range candidates {
			p := s.path(c)
			info, err := os.Stat(p)
			_, open := s.buffers[key(p)]
			onDisk := err == nil && info.Mode().IsRegular()
			if onDisk || open {
				found.Path, found.Exists = p, onDisk
				optional = false
				break
			}
		}
		if rel, err := filepath.Rel(s.dir, found.Path); err == nil {
			found.Name = filepath.ToSlash(rel)
			found.Outside = !filepath.IsLocal(rel)
		} else {
			found.Outside = true
		}
	}
	if optional {
		return // paket dan kelas bawaan LaTeX
	}
	id := key(found.Path)
	if found.Path == "" {
		id = found.Name
	}
	if s.seen[id] {
		return
	}
	s.seen[id] = true
	found.Editable = command != "includegraphics"
	s.files = append(s.files, found)
	if !found.Editable || strings.EqualFold(filepath.Ext(found.Path), ".bib") {
		return
	}
	if text, ok := s.buffers[id]; ok {
		s.scan(text)
	} else if found.Exists {
		if text, ok := read(found.Path); ok {
			s.scan(text)
		}
	}
}

func (s *scanner) path(name string) string {
	name = filepath.FromSlash(name)
	if filepath.IsAbs(name) {
		return filepath.Clean(name)
	}
	return filepath.Join(s.dir, name)
}

func read(path string) (string, bool) {
	info, err := os.Stat(path)
	if err != nil || !info.Mode().IsRegular() || info.Size() > maxReadSize {
		return "", false
	}
	data, err := os.ReadFile(path)
	return string(data), err == nil
}

// FindMain mencari dokumen utama untuk file yang dibuka. Bab tidak punya
// \documentclass, jadi yang dikompilasi adalah dokumen yang memanggilnya. Kalau
// tidak ketemu, file itu sendiri yang dianggap utama.
func FindMain(path, content string) string {
	beside := func(name string) string {
		name = strings.Trim(strings.TrimSpace(name), `"`)
		if name == "" || strings.HasPrefix(name, "//") || strings.HasPrefix(name, `\\`) {
			return ""
		}
		p := filepath.FromSlash(name)
		if !filepath.IsAbs(p) {
			p = filepath.Join(filepath.Dir(path), p)
		}
		for _, c := range []string{p, p + ".tex"} {
			if info, err := os.Stat(c); err == nil && info.Mode().IsRegular() && !Same(c, path) {
				return c
			}
		}
		return ""
	}
	if m := classRe.FindStringSubmatch(clean(content)); m != nil {
		if strings.TrimSpace(m[2]) == "subfiles" {
			if main := beside(m[1]); main != "" {
				return main
			}
		}
		return path
	}
	if m := rootRe.FindStringSubmatch(content); m != nil {
		if main := beside(m[1]); main != "" {
			return main
		}
	}
	dir := filepath.Dir(path)
	for level := 0; level < 3; level++ {
		if main := mainIn(dir, path); main != "" {
			return main
		}
		up := filepath.Dir(dir)
		if up == dir {
			break
		}
		dir = up
	}
	return path
}

// mainIn memilih dokumen utama di dir yang memanggil path; kalau ada beberapa,
// yang terakhir diubah.
func mainIn(dir, path string) string {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return ""
	}
	type candidate struct {
		path string
		time int64
	}
	var list []candidate
	for _, e := range entries {
		if !e.Type().IsRegular() || !strings.EqualFold(filepath.Ext(e.Name()), ".tex") {
			continue
		}
		if info, err := e.Info(); err == nil {
			list = append(list, candidate{filepath.Join(dir, e.Name()), info.ModTime().UnixNano()})
		}
	}
	sort.SliceStable(list, func(i, j int) bool { return list[i].time > list[j].time })
	if len(list) > maxMains {
		list = list[:maxMains]
	}
	for _, c := range list {
		text, ok := read(c.path)
		if !ok || Same(c.path, path) || !classRe.MatchString(clean(text)) {
			continue
		}
		for _, f := range References(c.path, text, nil) {
			if Same(f.Path, path) {
				return c.path
			}
		}
	}
	return ""
}
