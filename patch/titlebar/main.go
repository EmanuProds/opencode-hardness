// Command titlebar faz o OpenCode Desktop no Linux se comportar
// como no Windows: sem janela com frame nativo, com a barra do
// próprio app como única linha (titleBarOverlay do Chromium).
//
// É o porte em Go do patch Python de
// github.com/EmanuProds/opencode-desktop-titlebar (442 linhas),
// com a mesma semântica:
//
//   - 7 ajustes, todos trocas de mesmo tamanho em bytes dentro do
//     app.asar — nada se desloca, nenhum outro entry é afetado;
//   - se um snippet não é encontrado, aborta SEM tocar no arquivo;
//   - pós-condição: sintaxe do trecho do overlay validada com
//     `node --check`; sem node ou com erro de parse, sai com erro;
//   - modos apply (padrão), --check e --revert, com os mesmos
//     códigos de saída do Python (0 ok, 1 não encontrado/não
//     totalmente aplicado, 2 falha de patch/uso).
//
// Uso:
//
//	titlebar [--check|--revert]
//
// Variáveis de ambiente:
//
//	OPENCODE_ASAR_OVERRIDE  caminho direto do app.asar (testes)
//	OPENCODE_PATCH_HOME     base do diretório de estado
//	                        (padrão: $HOME do usuário real via
//	                        SUDO_USER — igual ao Python, que fixava
//	                        /home/emanuel)
package main

import (
	"bytes"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"os/user"
	"path/filepath"
	"regexp"
	"sort"
)

const (
	entryMain     = "out/main/index.js"
	rendererGlob  = "out/renderer/assets/main-*.js"
	stateDirName  = "opencode-desktop-titlebar"
	titlebarPatch = "titlebar"
)

// bt é o acento grave do JS minificado (`windows`, `win32`...).
const bt = "\x60"

// titlebarControls localiza, no renderer, exatamente o memo que liga
// o layout de janela do Windows (largura reservada aos controles,
// min-height 44px do overlay, margin-right). A forma é estrutural:
// o minificador renomeia identificadores a cada build, então a regex
// ancora no memo irmão `macos` à esquerda e no registro
// `settings-window` à direita. O grupo 1 isola os 12 bytes do teste
// de plataforma (`===`windows“ / `[1] ===`i`  `), mantendo a troca
// de tamanho fixo. 0 ou >1 matches = não encontrado (aborta seguro).
var titlebarControls = regexp.MustCompile(
	"[A-Za-z_$][\\w$]*=N\\(\\(\\)=>[A-Za-z_$][\\w$]*\\.platform===" + bt + "desktop" + bt + "&&" +
		"[A-Za-z_$][\\w$]*\\.os===" + bt + "macos" + bt + "\\)," +
		"[A-Za-z_$][\\w$]*=N\\(\\(\\)=>[A-Za-z_$][\\w$]*\\.platform===" + bt + "desktop" + bt + "&&" +
		"[A-Za-z_$][\\w$]*\\.os(===" + bt + "windows" + bt + "|\\[1\\] ===" + bt + "i" + bt + "  )\\)" +
		".{0,400}?settings-window",
)

type patch struct {
	label   string
	file    string
	old     [][]byte // variantes aceitas (original e estados intermediários)
	new     []byte
	locator *regexp.Regexp // nil = busca literal
}

func b(s string) []byte { return []byte(s) }

// patches é a tabela dos 6 ajustes. O antigo patch de symbolColor foi
// removido por decisão do usuário (cor congelada no tema de abertura
// é o comportamento de fábrica; não reintroduzir sem aprovação).
func patches() []patch {
	return []patch{
		{
			"titlebar: frameless window",
			entryMain,
			[][]byte{b("process.platform===" + bt + "win32" + bt + "&&(n.frame=!1")},
			b("process.platform[1] ===" + bt + "i" + bt + "&&(n.frame=!1"),
			nil,
		},
		{
			"titlebar: area reserved for the controls",
			rendererGlob,
			[][]byte{b("===" + bt + "windows" + bt)},
			b("[1] ===" + bt + "i" + bt + "  "),
			titlebarControls,
		},
		{
			"titlebar: compact safe area (Linux=Windows)",
			rendererGlob,
			[][]byte{
				b("t.platform===" + bt + "desktop" + bt + "&&t.os===" + bt + "windows" + bt + "?" + bt + "1px" + bt + ":" + bt + "8px" + bt),
				b("t.platform===" + bt + "desktop" + bt + "&&t.os[1] ===" + bt + "i" + bt + "  ?" + bt + "1px" + bt + ":" + bt + "8px" + bt),
				b("t.platform===" + bt + "desktop" + bt + "&&t.os[1] ===" + bt + "i" + bt + "  ?" + bt + "4px" + bt + ":" + bt + "8px" + bt),
			},
			b("t.platform===" + bt + "desktop" + bt + "&&t.os[1] ===" + bt + "i" + bt + "  ?" + bt + "8px" + bt + ":" + bt + "8px" + bt),
			nil,
		},
		{
			"titlebar: compact top padding (Linux=Windows)",
			rendererGlob,
			[][]byte{
				b("var a=c()?" + bt + "1px" + bt + ":" + bt + "8px" + bt + ",s=d()?" + bt + "10px" + bt + ":" + bt + "12px" + bt),
				b("var a=c()?" + bt + "4px" + bt + ":" + bt + "8px" + bt + ",s=d()?" + bt + "10px" + bt + ":" + bt + "12px" + bt),
			},
			b("var a=c()?" + bt + "8px" + bt + ":" + bt + "8px" + bt + ",s=d()?" + bt + "10px" + bt + ":" + bt + "12px" + bt),
			nil,
		},
		{
			"titlebar: 44px overlay height (Linux=Windows)",
			rendererGlob,
			[][]byte{b("e.platform.os===" + bt + "windows" + bt + "?" + bt + "max(36px")},
			b("e.platform.os[1] ===" + bt + "i" + bt + "  ?" + bt + "max(36px"),
			nil,
		},
		{
			"titlebar: compact padding-block-start (Linux=Windows)",
			rendererGlob,
			[][]byte{
				b("e.platform.os===" + bt + "windows" + bt + "?1:8"),
				b("e.platform.os[1] ===" + bt + "i" + bt + "  ?1:8"),
				b("e.platform.os[1] ===" + bt + "i" + bt + "  ?4:8"),
			},
			b("e.platform.os[1] ===" + bt + "i" + bt + "  ?8:8"),
			nil,
		},
		{
			// Oculta o botão de update embutido: a lista de ids do
			// registry `titlebar-item` (RR) é esvaziada via slice(0,0)
			// com padding de espaços p/ manter o mesmo tamanho. Esse
			// registry só carrega o item de update (variantes web e
			// desktop), então nada mais some da titlebar. Updates do
			// app chegam pelo rebuild da distro, não pelo botão.
			"titlebar: hide update button (empty titlebar items)",
			rendererGlob,
			[][]byte{b("ids:N(()=>t().map(e=>e.id),void 0,{equals:")},
			b("ids:N(()=>t().slice(0,0)  ,void 0,{equals:"),
			nil,
		},
	}
}

// --- localização do app.asar ---

func findAsar() (string, bool) {
	if override := os.Getenv("OPENCODE_ASAR_OVERRIDE"); override != "" {
		if fileExists(override) {
			return override, true
		}
	}
	// rpm primeiro (Fedora), pacman depois (portabilidade p/ dev).
	for _, q := range []struct {
		cmd  string
		pkgs []string
	}{
		{"rpm", []string{"opencode-desktop", "opencode"}},
		{"pacman", []string{"opencode-desktop-bin"}},
	} {
		for _, pkg := range q.pkgs {
			out, err := exec.Command(q.cmd, flagFor(q.cmd), pkg).Output()
			if err != nil {
				continue
			}
			for _, line := range splitLines(string(out)) {
				f := lastField(line)
				if f != "" && hasSuffix(f, "/app.asar") && fileExists(f) {
					return f, true
				}
			}
		}
	}
	for _, candidate := range []string{
		"/usr/lib/opencode-desktop/app.asar",
		"/usr/lib/opencode-desktop/resources/app.asar",
		"/opt/opencode-desktop/app.asar",
		"/opt/OpenCode/resources/app.asar",
		"/opt/OpenCode/app.asar",
	} {
		if fileExists(candidate) {
			return candidate, true
		}
	}
	return "", false
}

func flagFor(cmd string) string {
	if cmd == "rpm" {
		return "-ql"
	}
	return "-Ql"
}

func fileExists(p string) bool {
	fi, err := os.Stat(p)
	return err == nil && !fi.IsDir()
}

func splitLines(s string) []string {
	var out []string
	start := 0
	for i := 0; i < len(s); i++ {
		if s[i] == '\n' {
			out = append(out, s[start:i])
			start = i + 1
		}
	}
	if start < len(s) {
		out = append(out, s[start:])
	}
	return out
}

func lastField(line string) string {
	f := splitFields(line)
	if len(f) == 0 {
		return ""
	}
	return f[len(f)-1]
}

func splitFields(s string) []string {
	var out []string
	cur := ""
	for _, r := range s {
		if r == ' ' || r == '\t' || r == '\r' {
			if cur != "" {
				out = append(out, cur)
				cur = ""
			}
			continue
		}
		cur += string(r)
	}
	if cur != "" {
		out = append(out, cur)
	}
	return out
}

func hasSuffix(s, suf string) bool {
	return len(s) >= len(suf) && s[len(s)-len(suf):] == suf
}

// --- leitura/escrita do asar ---

type asarEntry struct {
	Offset string               `json:"offset"`
	Size   int64                `json:"size"`
	Files  map[string]asarEntry `json:"files"`
}

type flatEntry struct {
	path   string
	offset int64
	size   int64
}

func loadAsar(path string) (dataStart int64, flat []flatEntry, err error) {
	f, err := os.Open(path)
	if err != nil {
		return 0, nil, err
	}
	defer f.Close()
	prefix := make([]byte, 16)
	if _, err := f.Read(prefix); err != nil {
		return 0, nil, err
	}
	payloadSize := int64(binary.LittleEndian.Uint32(prefix[4:8]))
	jsonLen := int64(binary.LittleEndian.Uint32(prefix[12:16]))
	hdr := make([]byte, jsonLen)
	if _, err := f.Read(hdr); err != nil {
		return 0, nil, err
	}
	var header asarEntry
	if err := json.Unmarshal(hdr, &header); err != nil {
		return 0, nil, err
	}
	var walk func(node asarEntry, prefix string)
	walk = func(node asarEntry, prefix string) {
		for name, e := range node.Files {
			sub := prefix + "/" + name
			if len(e.Files) > 0 {
				walk(e, sub)
				continue
			}
			var off int64
			fmt.Sscan(e.Offset, &off)
			flat = append(flat, flatEntry{path: trimLeftSlash(sub), offset: off, size: e.Size})
		}
	}
	walk(header, "")
	return 16 + payloadSize, flat, nil
}

func trimLeftSlash(s string) string {
	for len(s) > 0 && s[0] == '/' {
		s = s[1:]
	}
	return s
}

func resolve(flat []flatEntry, pattern string) (flatEntry, error) {
	var hits []flatEntry
	for _, e := range flat {
		ok, _ := filepath.Match(pattern, e.path)
		if ok {
			hits = append(hits, e)
		}
	}
	if len(hits) != 1 {
		return flatEntry{}, fmt.Errorf("pattern %s matched %d entries, expected 1", pattern, len(hits))
	}
	return hits[0], nil
}

func readEntry(path string, dataStart int64, e flatEntry) ([]byte, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	buf := make([]byte, e.size)
	_, err = f.ReadAt(buf, dataStart+e.offset)
	return buf, err
}

func writeAt(path string, pos int64, payload []byte) error {
	f, err := os.OpenFile(path, os.O_RDWR, 0)
	if err != nil {
		return err
	}
	defer f.Close()
	if _, err := f.WriteAt(payload, pos); err != nil {
		return err
	}
	return f.Sync()
}

// --- localização dos pontos de troca ---

type site struct {
	offset  int
	current []byte
	target  []byte
}

// findSite espelha o Python: literal procura a primeira variante do
// tuple presente (ou o estado já patcheado p/ idempotência);
// estrutural exige exatamente 1 match da regex.
func findSite(data []byte, p patch) (site, bool) {
	if p.locator != nil {
		matches := p.locator.FindAllSubmatchIndex(data, -1)
		if len(matches) != 1 {
			return site{}, false
		}
		m := matches[0]
		cur := data[m[2]:m[3]]
		target := p.new
		if bytes.Equal(cur, p.new) {
			target = p.old[0]
		}
		return site{offset: m[2], current: cur, target: target}, true
	}
	for _, v := range p.old {
		if idx := bytes.Index(data, v); idx >= 0 {
			return site{offset: idx, current: v, target: p.new}, true
		}
	}
	if idx := bytes.Index(data, p.new); idx >= 0 {
		return site{offset: idx, current: p.new, target: p.old[0]}, true
	}
	return site{}, false
}

func isPatched(cur, new []byte) bool { return bytes.Equal(cur, new) }

// --- verificação de sintaxe (pós-condição) ---

func findNode() string {
	if p, err := exec.LookPath("node"); err == nil {
		return p
	}
	var cands []string
	for _, g := range []string{
		// Shim do mise em ~/.local/bin (caso de pkexec/sudo, PATH seco).
		"/home/*/.local/bin/node",
		"/home/*/.local/share/mise/installs/node/*/bin/node",
		"/root/.local/share/mise/installs/node/*/bin/node",
	} {
		m, _ := filepath.Glob(g)
		sort.Strings(m)
		cands = append(cands, m...)
	}
	cands = append(cands, "/usr/local/bin/node", "/usr/bin/node")
	for _, c := range cands {
		if fileExists(c) {
			return c
		}
	}
	return ""
}

// verifyMainSyntax descobre o nome do overlay a partir do uso no
// bundle, extrai a definição da função e roda `node --check` nos
// snippets candidatos. Sem node ou sem parse: não validado (falha).
func verifyMainSyntax(asarPath string, dataStart int64, flat []flatEntry) bool {
	entry, err := resolve(flat, entryMain)
	if err != nil {
		fmt.Printf("  [post] syntax: %v\n", err)
		return false
	}
	data, err := readEntry(asarPath, dataStart, entry)
	if err != nil {
		fmt.Printf("  [post] syntax: %v\n", err)
		return false
	}
	patched := b("process.platform[1] ===" + bt + "i" + bt + "&&(n.frame=!1")
	original := b("process.platform===" + bt + "win32" + bt + "&&(n.frame=!1")
	useIdx := bytes.Index(data, patched)
	if useIdx < 0 {
		useIdx = bytes.Index(data, original)
	}
	if useIdx < 0 {
		fmt.Println("  [post] syntax: main patch missing from the bundle - NOT validated")
		return false
	}
	marker := b("titleBarOverlay=")
	mi := bytes.Index(data[useIdx:], marker)
	if mi < 0 || mi > 300 {
		fmt.Println("  [post] syntax: overlay use outside the patch window - NOT validated")
		return false
	}
	markerIdx := useIdx + mi
	nameStart := markerIdx + len(marker)
	nameEnd := nameStart
	for nameEnd < len(data) && isIdentByte(data[nameEnd]) {
		nameEnd++
	}
	name := data[nameStart:nameEnd]
	if len(name) == 0 {
		fmt.Println("  [post] syntax: overlay name empty - NOT validated")
		return false
	}
	fnPrefix := append(b("function "), name...)
	fnPrefix = append(fnPrefix, '(')
	start := bytes.LastIndex(data[:useIdx], fnPrefix)
	if start < 0 {
		fmt.Printf("  [post] syntax: definition of %s not found - NOT validated\n", name)
		return false
	}
	var snippets [][]byte
	seen := map[string]bool{}
	add := func(s []byte) {
		key := string(s)
		if !seen[key] {
			seen[key] = true
			snippets = append(snippets, s)
		}
	}
	for _, delim := range []string{"}}var", "}}function", "}}const", "}}let"} {
		scan := start
		for k := 0; k < 4; k++ {
			i := bytes.Index(data[scan:], b(delim))
			if i < 0 {
				break
			}
			pos := scan + i
			if pos <= start {
				break
			}
			add(data[start : pos+2])
			scan = pos + 1
		}
	}
	if nxt := bytes.Index(data[start+10:], b("function ")); nxt > start {
		end := start + 10 + nxt
		add(bytes.TrimSpace(data[start:end]))
	}
	if len(snippets) == 0 {
		fmt.Println("  [post] syntax: function delimiter missing (bundle changed?) - NOT validated")
		return false
	}
	node := findNode()
	if node == "" {
		fmt.Println("  [post] syntax: node not found - NOT validated")
		return false
	}
	dir, err := os.MkdirTemp("", "titlebar-syntax-*")
	if err != nil {
		fmt.Printf("  [post] syntax: %v\n", err)
		return false
	}
	defer os.RemoveAll(dir)
	var lastErr string
	for k, snip := range snippets {
		tmp := filepath.Join(dir, fmt.Sprintf("overlay%d.mjs", k+1))
		if err := os.WriteFile(tmp, snip, 0o644); err != nil {
			continue
		}
		out, err := exec.Command(node, "--check", tmp).CombinedOutput()
		os.Remove(tmp)
		if err == nil {
			fmt.Println("  [post] overlay syntax: OK")
			return true
		}
		lastErr = string(out)
	}
	fmt.Println("  [post] overlay syntax: FAILED (parse) - patch NOT trustworthy")
	for _, ln := range lastLines(lastErr, 4) {
		fmt.Printf("        %s\n", ln)
	}
	return false
}

func isIdentByte(c byte) bool {
	return c == '_' || c == '$' ||
		(c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9')
}

func lastLines(s string, n int) []string {
	ls := splitLines(s)
	if len(ls) > n {
		ls = ls[len(ls)-n:]
	}
	return ls
}

// --- estado (backups dos snippets originais) ---

func stateHome() string {
	if v := os.Getenv("OPENCODE_PATCH_HOME"); v != "" {
		return v
	}
	// Sob sudo, $HOME é /root, mas o estado pertence ao usuário real
	// (paridade com o Python, que fixava o home do usuário dono).
	if su := os.Getenv("SUDO_USER"); su != "" {
		if u, err := user.Lookup(su); err == nil && u.HomeDir != "" {
			return u.HomeDir
		}
		cand := "/home/" + su
		if fi, err := os.Stat(cand); err == nil && fi.IsDir() {
			return cand
		}
	}
	h, _ := os.UserHomeDir()
	return h
}

func main() {
	os.Exit(run(os.Args))
}

func run(args []string) int {
	mode := "apply"
	if len(args) > 1 {
		mode = args[1]
	}
	if mode != "apply" && mode != "--check" && mode != "--revert" {
		fmt.Fprintf(os.Stderr, "usage: %s [--check|--revert]\n", args[0])
		return 2
	}

	ps := patches()
	// Guarda de tamanho (paridade com o Python): nenhuma variante pode
	// quebrar o invariante de troca de mesmo tamanho em bytes.
	for _, p := range ps {
		ok := false
		for _, v := range p.old {
			if len(v) == len(p.new) {
				ok = true
			}
		}
		if !ok {
			fmt.Fprintf(os.Stderr, "%s: no old variant matches new length (%d)\n", p.label, len(p.new))
			return 2
		}
	}

	asarPath, found := findAsar()
	if !found {
		fmt.Fprintln(os.Stderr, "ERROR: app.asar not found")
		return 1
	}
	fmt.Printf("asar: %s\n", asarPath)
	dataStart, flat, err := loadAsar(asarPath)
	if err != nil {
		fmt.Fprintf(os.Stderr, "ERROR: %v\n", err)
		return 1
	}
	beforeInfo, _ := os.Stat(asarPath)
	var before int64
	if beforeInfo != nil {
		before = beforeInfo.Size()
	}

	stateDir := filepath.Join(stateHome(), ".local", "state", stateDirName)
	if err := os.MkdirAll(stateDir, 0o755); err != nil {
		fmt.Fprintf(os.Stderr, "ERROR: state dir: %v\n", err)
		return 1
	}

	states := map[string]string{}
	failures := 0
	for n, p := range ps {
		n++
		entry, err := resolve(flat, p.file)
		if err != nil {
			fmt.Printf("  [%d] %s: %v\n", n, p.label, err)
			failures++
			continue
		}
		base := dataStart + entry.offset
		data, err := readEntry(asarPath, dataStart, entry)
		if err != nil {
			fmt.Printf("  [%d] %s: %v\n", n, p.label, err)
			failures++
			continue
		}
		s, ok := findSite(data, p)
		if !ok {
			fmt.Printf("  [%d] %s: SNIPPET NOT FOUND (bundle changed) - nothing changed\n", n, p.label)
			states[p.label] = "unknown"
			failures++
			continue
		}
		state := "unpatched"
		if isPatched(s.current, p.new) {
			state = "patched"
		}
		states[p.label] = state

		if (mode == "apply" && state == "patched") || (mode == "--revert" && state == "unpatched") {
			fmt.Printf("  [%d] %s: %s (nothing to do)\n", n, p.label, state)
			continue
		}
		if mode == "--check" {
			fmt.Printf("  [%d] %s: %s\n", n, p.label, state)
			continue
		}

		backup := filepath.Join(stateDir, fmt.Sprintf("snippet%d.orig", n))
		if _, err := os.Stat(backup); os.IsNotExist(err) {
			_ = os.WriteFile(backup, s.current, 0o644)
		}
		if err := writeAt(asarPath, base+int64(s.offset), s.target); err != nil {
			fmt.Printf("  [%d] %s: WRITE ERROR (%v), reverted\n", n, p.label, err)
			_ = writeAt(asarPath, base+int64(s.offset), s.current)
			failures++
			continue
		}
		after, err := readEntry(asarPath, dataStart, entry)
		if err != nil {
			failures++
			continue
		}
		check, cok := findSite(after, p)
		newState := "unknown"
		if cok && isPatched(check.current, p.new) {
			newState = "patched"
		} else if cok {
			newState = "unpatched"
		}
		if newState == state {
			_ = writeAt(asarPath, base+int64(s.offset), s.current)
			fmt.Printf("  [%d] %s: WRITE ERROR, reverted\n", n, p.label)
			failures++
			continue
		}
		states[p.label] = newState
		fmt.Printf("  [%d] %s: %s -> %s\n", n, p.label, state, newState)
	}

	var after int64
	if info, err := os.Stat(asarPath); err == nil {
		after = info.Size()
	}
	fmt.Printf("asar size: %d -> %d (%+d)\n", before, after, after-before)

	if failures == 0 && mode != "--check" {
		if !verifyMainSyntax(asarPath, dataStart, flat) {
			failures++
		}
	}
	if failures > 0 {
		return 2
	}
	if mode == "--check" {
		for _, s := range states {
			if s != "patched" {
				return 1
			}
		}
		return 0
	}
	return 0
}
