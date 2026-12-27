import './style.css'
import {EditorView, basicSetup} from 'codemirror'
import {EditorState, Text} from '@codemirror/state'
import {HighlightStyle, StreamLanguage, syntaxHighlighting} from '@codemirror/language'
import {tags} from '@lezer/highlight'
import {stex} from '@codemirror/legacy-modes/mode/stex'
import {Compile, EnsureEngine, ExportPDF, OpenDocument, ProjectFiles, ReadDocument, SaveDocument, SaveDocumentAs, SetUnsaved} from '../wailsjs/go/main/App'
import {EventsOn} from '../wailsjs/runtime/runtime'

const DEBOUNCE_MS = 900

// LATEX_COMMANDS adalah daftar perintah LaTeX umum untuk autocomplete --
// SENGAJA daftar statis pendek yang mencakup skenario paling sering
// (struktur dokumen, formatting teks, matematika dasar, referensi/
// bibliografi), BUKAN daftar lengkap semua perintah LaTeX/paket (yang
// jumlahnya ribuan dan bergantung paket mana yang di-\usepackage --
// autocomplete yang sadar-paket butuh parsing \usepackage dokumen dan
// database perintah per paket, di luar cakupan increment ini).
const LATEX_COMMANDS = [
    '\\begin', '\\end',
    '\\documentclass', '\\usepackage',
    '\\title', '\\author', '\\date', '\\maketitle',
    '\\section', '\\subsection', '\\subsubsection', '\\chapter', '\\part', '\\paragraph',
    '\\textbf', '\\textit', '\\texttt', '\\emph', '\\underline',
    '\\item', '\\label', '\\ref', '\\pageref', '\\cite', '\\footnote',
    '\\includegraphics', '\\caption',
    '\\input', '\\include', '\\bibliography', '\\bibliographystyle',
    '\\newpage', '\\clearpage', '\\newline',
    '\\frac', '\\sqrt', '\\sum', '\\int', '\\prod', '\\lim', '\\infty', '\\partial', '\\nabla',
    '\\left', '\\right',
    '\\times', '\\cdot', '\\pm', '\\leq', '\\geq', '\\neq', '\\approx', '\\equiv',
    '\\alpha', '\\beta', '\\gamma', '\\delta', '\\epsilon', '\\theta', '\\lambda',
    '\\mu', '\\pi', '\\sigma', '\\phi', '\\omega', '\\Delta', '\\Sigma', '\\Omega',
]

// latexCompletions adalah CompletionSource CodeMirror -- dipanggil setiap
// posisi kursor berubah/karakter diketik, TAPI cuma mengembalikan hasil
// (memicu popup) kalau kursor persis SETELAH backslash diikuti nol atau
// lebih huruf (`\se`, `\`, dst.), bukan di sembarang posisi teks biasa.
// Regex-nya MEWAJIBKAN backslash literal (bukan opsional), jadi
// matchBefore SELALU mengembalikan null di posisi tanpa backslash
// (ditangani `!word` di bawah) -- match yang tidak null PASTI punya
// panjang >= 1 (backslash-nya sendiri), tidak pernah zero-length. Artinya
// `context.explicit` (Ctrl+Space) TIDAK relevan di sini -- beda dari
// contoh resmi @codemirror/autocomplete yang biasa dipakai dengan regex
// match-kosong-boleh macam `/\w*/` (di situ `explicit` membedakan "user
// eksplisit minta walau belum ngetik apa-apa"). Draf awal fungsi ini
// sempat menyalin guard `word.from === word.to && !context.explicit`
// dari pola itu tanpa disadari jadi dead code (kondisinya mustahil
// true dengan regex yang mewajibkan backslash) -- dihapus di sini,
// ditemukan lewat code review sebelum commit.
function latexCompletions(context) {
    const word = context.matchBefore(/\\[a-zA-Z]*/)
    if (!word) {
        return null
    }
    return {
        from: word.from,
        options: LATEX_COMMANDS.map((cmd) => ({label: cmd, type: 'keyword'})),
        validFor: /^\\[a-zA-Z]*$/,
    }
}

const DEFAULT_SOURCE = `\\documentclass{article}
\\title{Dokumen Baru}
\\author{}
\\date{}

\\begin{document}
\\maketitle

Halo, \\LaTeX!

$E = mc^2$

\\end{document}
`

const titleEl = document.getElementById('app-title')
const statusEl = document.getElementById('status')
const pdfFrame = document.getElementById('pdf-frame')
const logPane = document.getElementById('log-pane')

let currentPdfUrl = null
// lastPdfBase64 adalah PDF (base64, apa adanya dari Result.pdf) hasil
// compile TERAKHIR yang SUKSES -- dikirim balik ke ExportPDF tanpa
// decode/encode ulang di frontend (lihat komentar ExportPDF di app.go
// untuk kenapa itu aman). null berarti belum pernah ada compile yang
// sukses sama sekali, tombol Ekspor PDF dinonaktifkan selama itu.
let lastPdfBase64 = null
let debounceTimer = null
let compiling = false
// pendingAfterCurrent SENGAJA cuma boolean, bukan antrean isi -- kalau ada
// perubahan lagi SELAGI compile berjalan, kompilasi berikutnya cukup
// membaca isi editor TERKINI (view.state.doc) saat dia jalan, bukan isi
// pada saat perubahan itu terjadi. Menumpuk banyak compile job sekaligus
// cuma buang waktu untuk hasil yang toh akan ditimpa oleh compile
// berikutnya yang lebih baru.
let pendingAfterCurrent = false

// Satu dokumen bisa terdiri dari beberapa file. Tiap file yang pernah dibuka
// punya buffer: {path, state, saved, eol, isNew}. state menyimpan isi, kursor,
// dan riwayat undo selama file itu tidak tampil; saved adalah isi di disk, jadi
// "belum disimpan" selalu hasil perbandingan. isNew berarti belum ada di disk.
// mainBuf adalah dokumen utama yang dikompilasi, active yang sedang tampil.
let buffers = []
let mainBuf = null
let active = null
let files = [] // file yang dipanggil dokumen, dari ProjectFiles
let filesRequest = 0
let reportedUnsaved = false
// fileOperationInProgress mencegah Buka/Simpan/Simpan sebagai/Baru
// SALING TUMPANG TINDIH -- tanpa guard ini, dua shortcut/tombol yang
// dipicu berdekatan bisa membuka beberapa dialog sekaligus, menjalankan
// dua penyimpanan ke path yang sama, atau (kasus paling berbahaya)
// membuat currentPath/dirty akhir ditentukan oleh Promise mana yang
// SELESAI paling akhir alih-alih yang DIMULAI paling akhir -- operasi
// lambat (mis. tersimpan) mengembalikan hasil belakangan meski dipicu
// duluan, override state dari operasi yang sebenarnya lebih baru.
// Backend (app.go, fileMu) menyerialkan urutan tulis-disknya, tapi cuma
// guard di sini yang mencegah state currentPath/dirty di FRONTEND jadi
// tidak konsisten. Ditemukan lewat code review yang sama dengan
// docGeneration di atas.
let fileOperationInProgress = false

function setStatus(text) {
    statusEl.textContent = text
}

function showLog(text) {
    if (!text) {
        logPane.hidden = true
        logPane.textContent = ''
        return
    }
    logPane.hidden = false
    logPane.textContent = text
}

function fileNameOf(path) {
    if (!path) {
        return 'Dokumen baru'
    }
    const parts = path.split(/[\\/]/)
    return parts[parts.length - 1]
}

const samePath = (a, b) => (a ?? '').toLowerCase() === (b ?? '').toLowerCase()
const bufferOf = (path) => buffers.find((b) => b.path && samePath(b.path, path))
const docOf = (buf) => (buf === active ? view.state.doc : buf.state.doc)
const isDirty = (buf) => (buf.isNew ? docOf(buf).length > 0 : !docOf(buf).eq(buf.saved))
const textOf = (buf) => docOf(buf).sliceString(0, undefined, buf.eol)

function makeBuffer(path, content, isNew = false) {
    const state = EditorState.create({doc: content, extensions})
    return {path, state, saved: state.doc, eol: content.includes('\r\n') ? '\r\n' : '\n', isNew}
}

// Dokumen utama beserta file lain yang isinya belum sama dengan di disk.
function currentDocument() {
    return {
        path: mainBuf.path ?? '',
        source: docOf(mainBuf).toString(),
        buffers: buffers
            .filter((b) => b !== mainBuf && (b.isNew || isDirty(b)))
            .map((b) => ({path: b.path, content: docOf(b).toString()})),
    }
}

function updateTitle() {
    const name = fileNameOf(mainBuf.path)
    const unsaved = buffers.some(isDirty)
    titleEl.textContent = unsaved ? `${name} •` : name
    titleEl.title = mainBuf.path || '(belum pernah disimpan)'
    if (unsaved !== reportedUnsaved) {
        reportedUnsaved = unsaved
        SetUnsaved(unsaved)
    }
    renderFiles()
}

// ---------- daftar file ----------
const filePane = document.getElementById('file-pane')
const fileList = document.getElementById('file-list')
const fileNote = document.getElementById('file-note')

function fileRow({name, path, buf, editable, exists, outside}) {
    const li = document.createElement('li')
    const el = document.createElement(editable ? 'button' : 'span')
    const missing = !exists && !(buf && buf !== mainBuf && docOf(buf).length)
    el.className = 'file'
    el.textContent = name
    el.title = (path || name) + (outside ? '\nDi luar folder dokumen: perubahannya ikut pratinjau setelah disimpan.' : '')
    if (editable) {
        el.type = 'button'
        el.disabled = fileOperationInProgress
        if (buf && buf === active) {
            el.setAttribute('aria-current', 'true')
        }
        el.addEventListener('click', () => handleSelect(path))
    }
    const marks = []
    if (missing) {
        marks.push(editable ? 'belum ada, klik untuk membuat' : 'belum ada')
        el.classList.add('missing')
    }
    if (buf && isDirty(buf)) {
        marks.push('belum disimpan')
    }
    if (marks.length) {
        const small = document.createElement('small')
        small.textContent = marks.join(', ')
        el.append(small)
    }
    li.append(el)
    return li
}

let drawn = ''
function renderFiles() {
    const rows = files.map((f) => ({...f, buf: bufferOf(f.path)}))
    // File yang tidak lagi dipanggil tetap tampil selama dibuka atau belum disimpan.
    for (const buf of buffers) {
        if (buf !== mainBuf && !rows.some((r) => r.buf === buf) && (buf === active || isDirty(buf))) {
            rows.push({name: fileNameOf(buf.path), path: buf.path, buf, editable: true, exists: !buf.isNew})
        }
    }
    filePane.hidden = !rows.length
    fileNote.hidden = Boolean(mainBuf.path)
    if (mainBuf.path) {
        rows.unshift({name: fileNameOf(mainBuf.path), path: mainBuf.path, buf: mainBuf, editable: true, exists: true})
    }
    // Dipanggil tiap ketikan; DOM hanya disentuh kalau ada yang berubah.
    const next = JSON.stringify([fileOperationInProgress, rows.map((r) => [r.name, r.path, r.exists, r.outside, r.buf === active, r.buf && isDirty(r.buf), r.buf && docOf(r.buf).length > 0])])
    if (next === drawn) {
        return
    }
    drawn = next
    const focused = document.activeElement?.closest?.('#file-list') && document.activeElement.title
    fileList.replaceChildren(...rows.map((r) => fileRow(mainBuf.path ? r : {...r, editable: false, exists: true})))
    if (focused) {
        [...fileList.querySelectorAll('button')].find((b) => b.title === focused)?.focus()
    }
}

async function refreshFiles() {
    const request = ++filesRequest
    try {
        const result = await ProjectFiles(currentDocument())
        if (request === filesRequest) {
            files = result ?? []
            renderFiles()
        }
    } catch (err) {
        console.error(err)
    }
}

// b64ToBlobUrl mengubah string base64 (field `pdf` pada tectonic.Result --
// Wails otomatis meng-encode []byte Go jadi base64 saat di-marshal ke JSON)
// jadi blob: URL supaya bisa ditampilkan lewat <iframe>, memakai penampil
// PDF bawaan WebView2 (Chromium) -- tidak butuh library PDF.js terpisah
// untuk increment ini.
function b64ToBlobUrl(b64) {
    const binary = atob(b64)
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i)
    }
    return URL.createObjectURL(new Blob([bytes], {type: 'application/pdf'}))
}

async function runCompile(view) {
    if (compiling) {
        pendingAfterCurrent = true
        return
    }
    compiling = true
    setStatus('mengompilasi...')
    try {
        refreshFiles()
        const result = await Compile(currentDocument())
        if (result.ok && result.pdf) {
            const url = b64ToBlobUrl(result.pdf)
            pdfFrame.src = url
            if (currentPdfUrl) {
                URL.revokeObjectURL(currentPdfUrl)
            }
            currentPdfUrl = url
            lastPdfBase64 = result.pdf
            refreshFileButtonsDisabled()
            showLog('')
            setStatus('sukses')
        } else {
            showLog(result.log || '(tidak ada log)')
            setStatus('gagal compile -- lihat log di bawah preview')
        }
    } catch (err) {
        showLog(String(err))
        setStatus('error')
    } finally {
        compiling = false
        if (pendingAfterCurrent) {
            pendingAfterCurrent = false
            // Batalkan debounce timer yang mungkin MASIH tertunda dari
            // keystroke yang terjadi selagi compile ini berjalan --
            // tanpa ini, timer itu bisa tetap menyala dan memicu SATU
            // compile tambahan yang redundan beberapa saat setelah retry
            // di bawah ini selesai, walau kedua-duanya cuma mengompilasi
            // isi editor yang sama (tidak ada keystroke baru di antara
            // keduanya). Aman dibatalkan karena runCompile SELALU membaca
            // view.state.doc TERKINI (bukan snapshot), jadi retry di
            // bawah ini sudah mencakup perubahan yang tadinya mau dipicu
            // oleh timer itu.
            if (debounceTimer) {
                clearTimeout(debounceTimer)
                debounceTimer = null
            }
            runCompile(view)
        }
    }
}

function scheduleCompile(view) {
    if (debounceTimer) {
        clearTimeout(debounceTimer)
    }
    debounceTimer = setTimeout(() => {
        debounceTimer = null
        runCompile(view)
    }, DEBOUNCE_MS)
}

// stexLanguage dipisah jadi const (bukan inline di extensions[]) supaya
// bisa dipakai lagi untuk mendaftarkan latexCompletions lewat
// `.data.of(...)` -- ini cara resmi @codemirror/autocomplete menemukan
// completion source PER BAHASA, TANPA perlu memanggil autocompletion()
// kedua kalinya (basicSetup di bawah SUDAH memanggilnya sekali; facet
// config-nya cuma mengambil pemanggilan PERTAMA, jadi menambah
// autocompletion() lagi dengan override di sini justru DIABAIKAN diam-
// diam, bukan digabung -- lihat dokumentasi @codemirror/autocomplete).
const stexLanguage = StreamLanguage.define(stex)

// Warna bawaan CodeMirror dibuat untuk latar terang.
const darkColors = [
    syntaxHighlighting(HighlightStyle.define([
        {tag: tags.tagName, color: '#8ab4ff'}, // \perintah
        {tag: tags.atom, color: '#8fdcb0'}, // argumen \begin, \usepackage, dst.
        {tag: [tags.keyword, tags.standard(tags.variableName)], color: '#e0b0ff'}, // $ dan pembatas rumus
        {tag: tags.special(tags.variableName), color: '#f2d08a'}, // isi rumus
        {tag: [tags.number, tags.string], color: '#ffb38a'},
        {tag: tags.bracket, color: '#b9c4d6'},
        {tag: tags.comment, color: '#9aa8bf', fontStyle: 'italic'},
        {tag: tags.invalid, color: '#ff8f8f'},
    ])),
    EditorView.theme({
        '&': {color: 'var(--text)'},
        '.cm-gutters': {backgroundColor: 'var(--bg-pane)', color: 'var(--text-dim)', borderRight: '1px solid var(--border)'},
        '.cm-activeLine': {backgroundColor: '#ffffff0d'},
        '.cm-activeLineGutter': {backgroundColor: '#ffffff14', color: 'var(--text)'},
    }, {dark: true}),
]

const extensions = [
    basicSetup,
    darkColors,
    stexLanguage,
    stexLanguage.data.of({autocomplete: latexCompletions}),
    EditorView.updateListener.of((update) => {
        if (update.docChanged) {
            updateTitle()
            scheduleCompile(view)
        }
    }),
]

const view = new EditorView({parent: document.getElementById('editor-pane')})

// show menampilkan satu buffer; yang ditinggalkan menyimpan kursor dan undo-nya.
function show(buf) {
    if (active) {
        active.state = view.state
    }
    active = buf
    view.setState(buf.state)
    refreshFileButtonsDisabled()
    updateTitle()
}

// loadProject mengganti seluruh dokumen; first adalah file yang ditampilkan.
function loadProject(main, others = [], first = main) {
    active = null
    mainBuf = main
    buffers = [main, ...others]
    files = []
    show(first)
    runCompile(view)
}

function confirmDiscardIfDirty(message) {
    return !buffers.some(isDirty) || confirm(message)
}

const exportPdfBtn = document.getElementById('btn-export-pdf')
const fileButtons = [
    document.getElementById('btn-new'),
    document.getElementById('btn-open'),
    document.getElementById('btn-save'),
    document.getElementById('btn-save-as'),
    exportPdfBtn,
]
const saveAsBtn = document.getElementById('btn-save-as')

// refreshFileButtonsDisabled menyalakan/mematikan tombol toolbar sesuai
// DUA syarat independen: fileOperationInProgress (semua tombol, lihat
// withFileOperation) DAN, khusus tombol Ekspor PDF, ada tidaknya
// lastPdfBase64 -- tombol itu HARUS tetap nonaktif setelah operasi file
// lain selesai kalau belum pernah ada compile yang sukses, bukan
// diam-diam ikut dinyalakan oleh withFileOperation yang cuma tahu soal
// "operasi file sedang berjalan atau tidak", tidak tahu soal PDF.
function refreshFileButtonsDisabled() {
    fileButtons.forEach((b) => {
        b.disabled = fileOperationInProgress || (b === exportPdfBtn && !lastPdfBase64) || (b === saveAsBtn && active !== mainBuf)
    })
    if (mainBuf) {
        renderFiles()
    }
}

// withFileOperation menyerialkan Buka/Simpan/Simpan sebagai/Baru/Ekspor
// PDF DI SISI FRONTEND -- lihat komentar fileOperationInProgress. Tombol
// toolbar dinonaktifkan sementara juga supaya operator dapat umpan balik
// visual (bukan cuma klik/shortcut yang diam-diam diabaikan) selagi satu
// operasi file sedang berlangsung.
async function withFileOperation(fn) {
    if (fileOperationInProgress) {
        setStatus('operasi file lain sedang berjalan, tunggu sebentar...')
        return
    }
    fileOperationInProgress = true
    refreshFileButtonsDisabled()
    try {
        await fn()
    } finally {
        fileOperationInProgress = false
        refreshFileButtonsDisabled()
    }
}

async function handleOpen() {
    await withFileOperation(async () => {
        if (!confirmDiscardIfDirty('Ada perubahan belum disimpan. Buka file lain dan buang perubahan ini?')) {
            return
        }
        try {
            const result = await OpenDocument()
            if (result.cancelled) {
                return
            }
            const opened = makeBuffer(result.path, result.content)
            if (samePath(result.main, result.path)) {
                loadProject(opened)
            } else {
                loadProject(makeBuffer(result.main, await ReadDocument(result.main)), [opened], opened)
            }
            setStatus('membuka ' + fileNameOf(result.path))
        } catch (err) {
            showLog(String(err))
            setStatus('gagal membuka file')
        }
    })
}

// handleSelect berpindah ke file lain milik dokumen. File yang belum disentuh
// dibaca ulang, karena bisa saja sudah diubah dari program lain.
async function handleSelect(path) {
    await withFileOperation(async () => {
        const file = files.find((f) => samePath(f.path, path))
        let buf = bufferOf(path)
        try {
            if (!buf && file && !file.exists) {
                buf = makeBuffer(path, '', true)
                buffers.push(buf)
            } else if (!buf || (!buf.isNew && !isDirty(buf))) {
                const content = await ReadDocument(path)
                if (!buf) {
                    buf = makeBuffer(path, content)
                    buffers.push(buf)
                    scheduleCompile(view) // mungkin sudah beda dari pratinjau
                } else if (!Text.of(content.split(/\r\n?|\n/)).eq(docOf(buf))) {
                    const fresh = makeBuffer(path, content)
                    if (buf === active) {
                        view.setState(fresh.state)
                    }
                    Object.assign(buf, fresh)
                    scheduleCompile(view)
                }
            }
            if (buf !== active) {
                show(buf)
            }
        } catch (err) {
            showLog(String(err))
            setStatus('gagal membuka file')
        }
    })
    view.focus()
}

// saveBuffer mengingat persis isi yang ditulis. Ketikan selama penyimpanan
// berjalan tetap terhitung belum disimpan.
async function saveBuffer(buf) {
    const doc = docOf(buf)
    await SaveDocument(buf.path, textOf(buf))
    buf.saved = doc
    buf.isNew = false
}

// Simpan menulis semua file yang berubah, karena pratinjaunya juga memakai
// semuanya.
async function handleSave() {
    if (!mainBuf.path) {
        return handleSaveAs()
    }
    await withFileOperation(async () => {
        const changed = buffers.filter((b) => isDirty(b) || (b.isNew && b === active))
        try {
            for (const buf of changed) {
                await saveBuffer(buf)
            }
            setStatus(changed.length > 1 ? `${changed.length} file tersimpan` : 'tersimpan')
        } catch (err) {
            showLog(String(err))
            setStatus('gagal menyimpan')
        }
        updateTitle()
        refreshFiles()
    })
}

async function handleSaveAs() {
    if (active !== mainBuf) {
        setStatus('Simpan sebagai hanya untuk dokumen utama')
        return
    }
    await withFileOperation(async () => {
        const others = buffers.filter((b) => b !== mainBuf && isDirty(b))
        if (others.length && !confirm('File lain yang belum disimpan akan disimpan dulu di tempat asalnya. Lanjut?')) {
            return
        }
        try {
            for (const buf of others) {
                await saveBuffer(buf)
            }
            const doc = docOf(mainBuf)
            const result = await SaveDocumentAs(textOf(mainBuf))
            if (!result.cancelled) {
                mainBuf.path = result.path
                mainBuf.saved = doc
                buffers = [mainBuf]
                setStatus('tersimpan')
                runCompile(view)
            }
        } catch (err) {
            showLog(String(err))
            setStatus('gagal menyimpan')
        }
        updateTitle()
    })
}

async function handleNew() {
    await withFileOperation(async () => {
        if (!confirmDiscardIfDirty('Ada perubahan belum disimpan. Buat dokumen baru dan buang perubahan ini?')) {
            return
        }
        loadProject(makeBuffer(null, DEFAULT_SOURCE))
    })
}

async function handleExportPdf() {
    if (!lastPdfBase64) {
        return
    }
    await withFileOperation(async () => {
        try {
            const result = await ExportPDF(lastPdfBase64)
            if (result.cancelled) {
                return
            }
            setStatus('PDF diekspor ke ' + result.path)
        } catch (err) {
            showLog(String(err))
            setStatus('gagal mengekspor PDF')
        }
    })
}

document.getElementById('btn-new').addEventListener('click', handleNew)
document.getElementById('btn-open').addEventListener('click', handleOpen)
document.getElementById('btn-save').addEventListener('click', handleSave)
document.getElementById('btn-save-as').addEventListener('click', handleSaveAs)
exportPdfBtn.addEventListener('click', handleExportPdf)

window.addEventListener('keydown', (e) => {
    const mod = e.ctrlKey || e.metaKey
    if (!mod) {
        return
    }
    const key = e.key.toLowerCase()
    if (key === 's' && e.shiftKey) {
        e.preventDefault()
        handleSaveAs()
    } else if (key === 's') {
        e.preventDefault()
        handleSave()
    } else if (key === 'o') {
        e.preventDefault()
        handleOpen()
    }
})

EventsOn('engine:progress', (stage) => {
    setStatus(stage)
})

mainBuf = makeBuffer(null, DEFAULT_SOURCE)
buffers = [mainBuf]
show(mainBuf)
setStatus('menyiapkan engine Tectonic (unduhan pertama bisa beberapa menit)...')
EnsureEngine()
    .then(() => runCompile(view))
    .catch((err) => {
        setStatus('gagal menyiapkan engine')
        showLog(String(err))
    })
