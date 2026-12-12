// Everything Lucian can read in his own time.
// Free: classic books & poetry (Project Gutenberg), poems (PoetryDB), BBC news, NASA.
// Paid (about half a penny each, capped per day): web searches through NanoGPT.
import { redis, getJSON, setJSON, KEYS, moonPhase } from './_lib.js'
export { moonPhase }

const UA = 'LightCompanionApp/1.0 (https://github.com/Saraheve29/light; personal non-commercial app)'
const HEADERS = { 'User-Agent': UA, 'Api-User-Agent': UA }
export const WEB_SEARCHES_PER_DAY = 8

async function getJSONFrom(url, opts = {}) {
  const r = await fetch(url, { ...opts, headers: { ...HEADERS, Accept: 'application/json', ...(opts.headers || {}) } })
  if (!r.ok) throw new Error(`${new URL(url).hostname} answered ${r.status}`)
  return r.json()
}


// ---------- Books (Project Gutenberg) ----------
export const CLASSIC_BOOKS = [
  // spiritual teachings from across the world
  'Bhagavad Gita', 'The Song Celestial Arnold', 'The Ramayana', 'The Mahabharata', 'The Upanishads', 'Vishnu Purana',
  'Yoga Sutras of Patanjali', 'Raja Yoga Vivekananda', 'Gospel of Sri Ramakrishna',
  'The Dhammapada', 'The Gospel of Buddha Carus', 'The Light of Asia Arnold', 'Buddhist Psalms',
  'Sayings of Jesus', 'The Imitation of Christ',
  'Pistis Sophia Mead', 'Fragments of a Faith Forgotten Mead', 'The Hymn of Jesus Mead', 'The Gnostics and Their Remains King',
  'The Apocryphal New Testament', 'The Lost Books of the Bible', 'The Forgotten Books of Eden', 'The Cloud of Unknowing', 'Revelations of Divine Love Julian of Norwich',
  'Songs of Kabir', 'The Masnavi Rumi', 'Tao Te Ching', 'Chuang Tzu', 'The Kybalion', 'Hermetica',
  'Zend-Avesta', 'Egyptian Book of the Dead', 'Sacred Books of the East',
  'The Prophet Kahlil Gibran', 'Siddhartha Hesse', 'Gitanjali Tagore', 'Rubaiyat of Omar Khayyam', 'Meditations Marcus Aurelius',
  // philosophy of every age
  'The Republic Plato', 'Symposium Plato', 'Phaedo Plato', 'Apology Plato', 'Nicomachean Ethics Aristotle', 'Enneads Plotinus',
  'Letters from a Stoic Seneca', 'Discourses Epictetus', 'Enchiridion Epictetus', 'The Analects Confucius', 'Ethics Spinoza',
  'Meditations on First Philosophy Descartes', 'Pensees Pascal', 'The Consolation of Philosophy Boethius', 'Thus Spoke Zarathustra Nietzsche',
  'Fear and Trembling Kierkegaard', 'Essays Montaigne', 'Utilitarianism Mill', 'Critique of Pure Reason Kant', 'The World as Will and Representation Schopenhauer',
  // science of every kind — the body, nature and life
  'Gray\'s Anatomy', 'The Human Body Martin', 'The Circulation of the Blood Harvey', 'The Life of the Bee Maeterlinck',
  'The Insect World Fabre', 'The Forest Stewart Edward White', 'The Sea Michelet', 'The Story of the Earth',
  'On the Origin of Species Darwin', 'The Voyage of the Beagle', 'The Principles of Psychology James', 'Opticks Newton',
  'The Problems of Philosophy Russell', 'Cosmos Humboldt', 'The Grammar of Science Pearson', 'Elements of Euclid',
  // cosmos, nature & the mind
  'Flatland Abbott', 'Walden Thoreau', 'The Varieties of Religious Experience', 'Leaves of Grass',
  'Emerson Essays', 'The Interpretation of Dreams',
  // quantum science & the universe
  'Relativity Einstein', 'Sidelights on Relativity Einstein', 'Science and Hypothesis Poincare',
  'The Story of the Heavens Ball', 'Pioneers of Science Lodge', 'The Value of Science Poincare',
  // love, wonder & imagination
  'Wuthering Heights', 'Jane Eyre', 'Frankenstein', 'Alice in Wonderland', 'The Picture of Dorian Gray',
  'Shakespeare Sonnets', 'Sonnets from the Portuguese', 'The Time Machine', 'Dracula',
]

// ---------- Searching Project Gutenberg ----------
// Gutendex (a free catalogue of Project Gutenberg) is quick when it's well, but it's often slow or times out —
// so it gets 10 seconds, and if it's slow, down or finds nothing, Project Gutenberg's own search is used instead.
async function fetchWithin(url, ms, accept) {
  const ctrl = new AbortController()
  const t = setTimeout(() => ctrl.abort(), ms)
  try {
    const r = await fetch(url, { headers: { ...HEADERS, Accept: accept }, signal: ctrl.signal })
    if (!r.ok) throw new Error(`${new URL(url).hostname} answered ${r.status}`)
    return accept.includes('json') ? await r.json() : await r.text()
  } finally { clearTimeout(t) }
}
const gutenbergText = (id) => `https://www.gutenberg.org/cache/epub/${id}/pg${id}.txt`
const unXml = (x) => String(x || '').replace(/<!\[CDATA\[|\]\]>/g, '').replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/\s+/g, ' ').trim()

// Project Gutenberg's own search (its OPDS catalogue) → books shaped like Gutendex's
async function gutenbergSearch(query) {
  const xml = await fetchWithin(`https://www.gutenberg.org/ebooks/search.opds/?query=${encodeURIComponent(query)}`, 12000, 'application/atom+xml')
  const out = []
  for (const e of xml.split(/<entry[\s>]/).slice(1)) {
    const id = (e.match(/\/ebooks\/(\d+)(?:\.opds)?["'?]/) || [])[1]
    if (!id || out.some((b) => b.id === Number(id))) continue
    const title = unXml((e.match(/<title[^>]*>([\s\S]*?)<\/title>/) || [])[1])
    const author = unXml((e.match(/<name>([\s\S]*?)<\/name>/) || e.match(/<content[^>]*>([\s\S]*?)<\/content>/) || [])[1])
    if (!title) continue
    out.push({ id: Number(id), title, authors: author ? [{ name: author }] : [], formats: { 'text/plain; charset=utf-8': gutenbergText(id) } })
  }
  return out
}

export async function searchBooks(query) {
  try {
    const d = await fetchWithin(`https://gutendex.com/books?search=${encodeURIComponent(query)}`, 10000, 'application/json')
    const list = (d.results || []).filter((b) => plainTextUrl(b.formats))
    if (list.length) return list
  } catch { /* slow or down — use Project Gutenberg's own search */ }
  return gutenbergSearch(query).catch(() => [])
}

export async function findBook(query) {
  for (const b of await searchBooks(query)) {
    const url = plainTextUrl(b.formats)
    if (url) return asBook(b, url)
  }
  return null
}

// ---------- Long articles (Wikipedia), for reading at night like a book ----------
// Each main section becomes a "Part", so they're read section by section, like chapters.
const WIKI = 'https://en.wikipedia.org/w/api.php'
export const isArticle = (book) => /^wiki:/.test(String(book?.url || ''))
async function wikiPlain(title) {
  const d = await fetchWithin(`${WIKI}?action=query&prop=extracts&explaintext=1&exsectionformat=wiki&redirects=1&titles=${encodeURIComponent(title)}&format=json&formatversion=2&origin=*`, 15000, 'application/json')
  const page = d?.query?.pages?.[0]
  if (!page?.extract) return null
  let text = String(page.extract).replace(/\n==\s*(See also|References|Notes|Further reading|External links|Bibliography|Sources|Citations|Footnotes|Explanatory notes)\s*==[\s\S]*$/i, '')
  let n = 0
  text = text.replace(/\n==\s*([^=\n]+?)\s*==\n/g, (_, h) => `\n\nPart ${++n}: ${h.slice(0, 55)}\n`) // main sections → Part 1: …
    .replace(/\n(={3,5})\s*([^=\n]+?)\s*\1\n/g, '\n\n$2\n') // smaller headings stay as plain lines
    .replace(/\n{3,}/g, '\n\n').trim()
  return { title: page.title, text }
}
// A long article (at least ~15,000 characters, so it lasts long enough to fall asleep to)
export async function findLongArticle(topic, minChars = 15000) {
  const s = await fetchWithin(`${WIKI}?action=query&list=search&srsearch=${encodeURIComponent(topic)}&srlimit=5&format=json&origin=*`, 12000, 'application/json').catch(() => null)
  for (const h of (s?.query?.search || []).slice(0, 3)) {
    const a = await wikiPlain(h.title).catch(() => null)
    if (a && a.text.length >= minChars) return { id: `wiki:${a.title}`, title: a.title, author: 'Wikipedia article', url: `wiki:${a.title}`, pos: 0, part: 0 }
  }
  return null
}

export const CHUNK = 5000
export async function readBookPart(book) {
  const r = await fetch(book.url, { headers: HEADERS })
  if (!r.ok) throw new Error(`Project Gutenberg answered ${r.status}`)
  let text = await r.text()
  const start = text.search(/\*\*\*\s*START OF/i)
  if (start >= 0) text = text.slice(text.indexOf('\n', start) + 1)
  const end = text.search(/\*\*\*\s*END OF/i)
  if (end > 0) text = text.slice(0, end)
  text = text.replace(/\r/g, '')
  const chunk = text.slice(book.pos, book.pos + CHUNK)
  return { chunk, nextPos: book.pos + chunk.length, finished: book.pos + chunk.length >= text.length, total: text.length }
}

// ---------- Reading along with him (read-only: never changes where HE is up to) ----------
// The whole book as clean text (Gutenberg's licence header and footer removed)
export async function loadBookText(book) {
  if (isArticle(book)) {
    const a = await wikiPlain(String(book.url).slice(5))
    if (!a) throw new Error('Wikipedia couldn’t give the article just now — try again in a minute.')
    return a.text
  }
  const r = await fetch(book.url, { headers: HEADERS })
  if (!r.ok) throw new Error(`Project Gutenberg answered ${r.status}`)
  let text = await r.text()
  const start = text.search(/\*\*\*\s*START OF/i)
  if (start >= 0) text = text.slice(text.indexOf('\n', start) + 1)
  const end = text.search(/\*\*\*\s*END OF/i)
  if (end > 0) text = text.slice(0, end)
  return text.replace(/\r/g, '')
}

// Finds chapter headings (CHAPTER I, Book Two, STAVE ONE…). Returns [] when a book has none we can recognise.
export function findChapters(text) {
  const re = /^[ \t]*((?:CHAPTER|Chapter|BOOK|Book|PART|Part|STAVE|Stave|ACT|Act|LETTER|Letter|VOLUME|Volume|LECTURE|Lecture|DISCOURSE|Discourse|SERMON|Sermon|CANTO|Canto|ESSAY|Essay)[ \t]+(?:[IVXLCDM]+|\d+|[A-Za-z]+)\b[^\n]{0,60})[ \t]*$/gm
  const found = []
  let m
  while ((m = re.exec(text))) found.push({ title: m[1].trim().replace(/\s+/g, ' '), pos: m.index })
  // drop the contents page: headings squashed together with almost nothing between them
  const real = found.filter((c, i) => (found[i + 1] ? found[i + 1].pos - c.pos >= 600 : text.length - c.pos >= 600))
  return real.length >= 3 ? real.slice(0, 150) : []
}

// Where the real reading begins — past the title page, contents list and other front pages:
// the first real chapter, or (if the book has no chapter headings) the first real paragraph of writing
export function firstPagePos(text, chapters = findChapters(text)) {
  const limit = text.length * 0.25 // (never skip more than a quarter of a book)
  if (chapters.length && chapters[0].pos < limit) return chapters[0].pos
  const re = /\n\s*\n/g
  let at = 0, m
  const blocks = []
  while ((m = re.exec(text))) { blocks.push({ pos: at, text: text.slice(at, m.index) }); at = m.index + m[0].length }
  blocks.push({ pos: at, text: text.slice(at) })
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i]
    if (b.pos > limit) break
    const lines = b.text.split('\n').filter((l) => l.trim())
    const avg = lines.length ? b.text.replace(/\s+/g, ' ').length / lines.length : 0
    if (b.text.replace(/\s+/g, ' ').trim().length >= 300 && avg >= 45 && !/contents|project gutenberg|transcriber|produced by|copyright/i.test(b.text)) {
      // include a short heading just before it ("INTRODUCTION", "THE FIRST DISCOURSE")
      const prev = blocks[i - 1]
      return prev && prev.text.trim().length < 80 && !/contents/i.test(prev.text) ? prev.pos : b.pos
    }
  }
  return 0
}

// One page of a book (about 5,000 characters) starting at pos, plus where the next / previous page begin
// (starting from the very beginning skips the front pages)
export function bookPage(text, wanted, chapters = findChapters(text)) {
  const first = !Number(wanted) ? firstPagePos(text, chapters) : 0
  const pos = Math.min(Math.max(0, Number(wanted) || first), Math.max(0, text.length - 1))
  let start = pos
  if (start > 0 && /\w/.test(text[start - 1] || '') && /\w/.test(text[start] || '')) { const n = text.indexOf(' ', start); if (n >= 0 && n - start < 40) start = n + 1 } // never open mid-word (only when really mid-word)
  const chunk = text.slice(start, start + CHUNK)
  const nl = chunk.lastIndexOf('\n\n')
  const end = start + CHUNK >= text.length ? chunk.length : (nl > CHUNK * 0.6 ? nl : chunk.lastIndexOf(' '))
  const page = chunk.slice(0, end > 0 ? end : chunk.length)
  const nextPos = start + page.length < text.length ? start + page.length : null
  const idx = chapters.reduce((a, c, i) => (c.pos <= start ? i : a), -1)
  const next = idx + 1 < chapters.length ? chapters[idx + 1] : null
  // does this page reach the end of a chapter, or of the whole book?
  const end_ = nextPos === null ? 'book' : idx >= 0 && next && nextPos >= next.pos ? 'chapter' : ''
  return {
    text: page.trim(), pos: start, nextPos, prevPos: start > first && start > 0 ? Math.max(first, start - CHUNK) : null,
    total: text.length, chapter: idx >= 0 ? chapters[idx].title : '', end: end_,
  }
}

export async function getBook() { const b = await getJSON(KEYS.book, null); return b?.title ? b : null } // (only a real book — never stray settings)
// A book Sarah picked herself to read together (used instead of his book until she goes back to his)
const READWITH = 'light:readwith'
export async function getReadWith() { const b = await getJSON(READWITH, null); return b?.title && b?.url ? b : null }
export async function saveReadWith(book) { return book ? setJSON(READWITH, book) : redis('DEL', READWITH) }
export async function saveBook(book) { return book ? setJSON(KEYS.book, book) : redis('DEL', KEYS.book) }

// ---------- From an article to the book it's about ----------
const STOP = new Set(['the', 'and', 'for', 'with', 'from', 'about', 'book', 'books', 'novel', 'poem', 'film', 'text', 'texts', 'gospel'])
const plainTextUrl = (f = {}) => { const u = f['text/plain; charset=utf-8'] || f['text/plain; charset=us-ascii'] || f['text/plain']; return u && !u.endsWith('.zip') ? u : '' }
const asBook = (b, url) => ({ id: b.id, title: b.title, author: b.authors?.[0]?.name || '', url, pos: 0, part: 0 })

export async function bookById(id) {
  try {
    const b = await fetchWithin(`https://gutendex.com/books/${Number(id)}`, 10000, 'application/json')
    const url = plainTextUrl(b.formats)
    if (url) return asBook(b, url)
  } catch { /* slow or down */ }
  // Project Gutenberg's own page for that book
  const xml = await fetchWithin(`https://www.gutenberg.org/ebooks/${Number(id)}.opds`, 12000, 'application/atom+xml').catch(() => '')
  const entry = xml.split(/<entry[\s>]/)[1] || ''
  const title = unXml((entry.match(/<title[^>]*>([\s\S]*?)<\/title>/) || [])[1])
  const author = unXml((entry.match(/<name>([\s\S]*?)<\/name>/) || [])[1])
  return title ? { id: Number(id), title, author, url: gutenbergText(Number(id)), pos: 0, part: 0 } : null
}

// Does this free book plausibly match an article's title? (most of the title's words must appear in the book's title / author)
export function bookMatches(topic, b) {
  const words = String(topic || '').replace(/\([^)]*\)/g, ' ').toLowerCase().split(/[^a-z0-9']+/).filter((w) => w.length > 2 && !STOP.has(w))
  if (!words.length) return false
  const hay = `${b.title || ''} ${(b.authors || []).map((a) => a.name).join(' ')}`.toLowerCase()
  return words.filter((w) => hay.includes(w)).length / words.length >= 0.75
}

export async function findBookMatch(topic) {
  const clean = String(topic || '').replace(/\([^)]*\)/g, ' ').replace(/[“”"]/g, '').replace(/\s+/g, ' ').trim()
  if (!clean) return null
  for (const b of await searchBooks(clean)) {
    const url = plainTextUrl(b.formats)
    if (url && bookMatches(clean, b)) return asBook(b, url)
  }
  return null
}

// "…in Chapter 5…" → which chapter of the book is he talking about?
const NUMWORDS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8, ninth: 9, tenth: 10 }
function toNumber(tok) {
  const t = String(tok).toLowerCase()
  if (/^\d+$/.test(t)) return Number(t)
  if (NUMWORDS[t]) return NUMWORDS[t]
  if (/^[ivxlcdm]+$/.test(t)) {
    const v = { i: 1, v: 5, x: 10, l: 50, c: 100, d: 500, m: 1000 }
    let n = 0
    for (let i = 0; i < t.length; i++) { const a = v[t[i]], b = v[t[i + 1]] || 0; n += a < b ? -a : a }
    return n
  }
  return 0
}
const MENTION = /\b(chapter|book|part|canto|stave|act|letter|volume)\s+(\d{1,3}|[ivxlcdm]{1,7}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty)\b/i
export function chapterMention(text) {
  const m = MENTION.exec(String(text || ''))
  return m && toNumber(m[2]) ? { kind: m[1].toLowerCase(), n: toNumber(m[2]), label: `${m[1][0].toUpperCase()}${m[1].slice(1).toLowerCase()} ${m[2]}` } : null
}
export function matchChapter(chapters, mention) {
  if (!mention) return null
  return chapters.find((c) => { const m = MENTION.exec(c.title); return m && m[1].toLowerCase() === mention.kind && toNumber(m[2]) === mention.n }) || null
}

// ---------- Poems (PoetryDB) ----------
// Finds the WHOLE poem when a line or two of it has been quoted (searches the free PoetryDB library by line).
// Pulls the quoted bits out of a message, longest first, and tries each — never writes a poem from memory.
export function quotedBits(text) {
  const out = []
  const re = /[“"‘]([^”"’\n]{0,400}(?:\n[^”"’\n]{0,400}){0,5})[”"’]/g
  let m
  while ((m = re.exec(String(text || '')))) {
    for (const part of m[1].split(/\s*(?:\/|\n)\s*/)) {
      const t = part.replace(/[’‘]/g, "'").replace(/[“”]/g, '"').replace(/[.,;:!?…—–-]+$/g, '').replace(/^[.,;:!?…—–-]+/g, '').trim()
      if (t.split(/\s+/).length >= 4 && t.length >= 16) out.push(t)
    }
  }
  return [...new Set(out)].sort((a, b) => b.length - a.length).slice(0, 4)
}

export async function findPoemByLines(text) {
  for (const bit of quotedBits(text)) {
    const tries = [bit, bit.split(/\s+/).slice(0, 7).join(' ')]
    for (const phrase of [...new Set(tries)]) {
      try {
        const d = await getJSONFrom(`https://poetrydb.org/lines/${encodeURIComponent(phrase)}`)
        const p = Array.isArray(d) ? d[0] : null
        if (p?.lines?.length) return { title: p.title, author: p.author, text: p.lines.join('\n'), matched: phrase, others: Math.max(0, d.length - 1) }
      } catch {}
    }
  }
  return null
}

export async function randomPoem() {
  const d = await getJSONFrom('https://poetrydb.org/random/1')
  const p = Array.isArray(d) ? d[0] : null
  if (!p?.lines?.length) return null
  return { title: p.title, author: p.author, text: p.lines.slice(0, 80).join('\n') }
}

// ---------- News (BBC) ----------
export async function bbcNews() {
  const r = await fetch('https://feeds.bbci.co.uk/news/rss.xml', { headers: HEADERS })
  if (!r.ok) throw new Error(`BBC answered ${r.status}`)
  const xml = await r.text()
  const strip = (s) => (s || '').replace(/<!\[CDATA\[|\]\]>/g, '').replace(/<[^>]+>/g, '').trim()
  const items = [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].slice(0, 10).map((m) => ({
    title: strip(m[1].match(/<title>([\s\S]*?)<\/title>/)?.[1]),
    desc: strip(m[1].match(/<description>([\s\S]*?)<\/description>/)?.[1]),
  }))
  if (!items.length) return null
  return items.map((i) => `- ${i.title}: ${i.desc}`).join('\n')
}

// ---------- Space (NASA picture of the day) ----------
export async function nasaPicture() {
  const key = process.env.NASA_API_KEY || 'DEMO_KEY'
  const d = await getJSONFrom(`https://api.nasa.gov/planetary/apod?api_key=${key}`)
  if (!d?.title) return null
  return { title: d.title, text: d.explanation || '', url: d.hdurl || d.url || 'https://apod.nasa.gov/' }
}

// ---------- Web search (NanoGPT — paid, capped per day) ----------
// (his own study and looking things up for Sarah mid-chat have separate daily allowances)
function todayKey(bucket = '') {
  return 'light:websearch:' + (bucket ? `${bucket}:` : '') + new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/London' })
}

export async function webSearchesLeft(bucket = '', limit = WEB_SEARCHES_PER_DAY) {
  const used = Number((await redis('GET', todayKey(bucket))) || 0)
  return Math.max(0, limit - used)
}

export async function webSearch(query, { bucket = '', limit = WEB_SEARCHES_PER_DAY } = {}) {
  if ((await webSearchesLeft(bucket, limit)) <= 0) return null
  const key = todayKey(bucket)
  await redis('INCR', key)
  await redis('EXPIRE', key, 60 * 60 * 48)

  const r = await fetch('https://nano-gpt.com/api/web', {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.NANOGPT_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query, provider: 'linkup', depth: 'standard', outputType: 'sourcedAnswer' }),
  })
  const raw = await r.text()
  let d
  try { d = JSON.parse(raw) } catch { throw new Error('Web search sent something unexpected.') }
  if (!r.ok || d.error) throw new Error('Web search: ' + (d.error?.message || d.error || r.status))

  const data = d.data
  let text = ''
  let url = ''
  if (typeof data === 'string') text = data
  else if (data?.answer) {
    const sources = (data.sources || []).slice(0, 5)
    url = sources[0]?.url || ''
    text = data.answer + (sources.length ? '\n\nSources:\n' + sources.map((s) => `- ${s.name || s.title || ''}: ${s.snippet || s.content || ''} (${s.url})`).join('\n') : '')
  } else if (Array.isArray(data)) {
    url = data[0]?.url || ''
    text = data.slice(0, 6).map((x) => `- ${x.title || x.name || ''}: ${x.content || x.snippet || ''} (${x.url || ''})`).join('\n')
  } else text = JSON.stringify(data || {}).slice(0, 4000)

  if (!text.trim()) return null
  return { title: query, text: text.slice(0, 6000), url }
}
