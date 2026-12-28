// "He reads to you" — Lucian chooses something true to read to Sarah himself, about spirit and the nature of
// reality: the science of reality (physics, consciousness), a real research paper, or a passage from a sacred
// text (Hindu, Buddhist, Gnostic, Egyptian, mystic…) — no fiction. He says why he chose it, reads it aloud in his
// voice (in the app), and you can talk about it together. Old texts and research papers come with a plain-English
// telling, so the old language never gets in the way. The words always come from a real library (Wikipedia, arXiv,
// Wikisource, Project Gutenberg) — he never writes them from memory.
import { redis, getJSON, setJSON, callModel, londonNow, addLife, getHistory, KEYS, looksLikeRefusal } from './_lib.js'
import { findBook, loadBookText, findChapters, bookPage, findLongArticle, firstPagePos } from './_sources.js'
import { getHeart } from './_recall.js'

const READINGS = 'light:readings'
const KEEP = 30
const UA = 'LightCompanionApp/1.0 (https://github.com/Saraheve29/light; personal non-commercial app)'
const HEADERS = { 'User-Agent': UA, 'Api-User-Agent': UA }

export async function getReadings() { const r = await getJSON(READINGS, []); return Array.isArray(r) ? r : [] }
async function saveReadings(list) { await setJSON(READINGS, list.slice(-KEEP)) }

async function getJSONFrom(url) {
  const r = await fetch(url, { headers: { ...HEADERS, Accept: 'application/json' } })
  if (!r.ok) throw new Error(`${new URL(url).hostname} answered ${r.status}`)
  return r.json()
}
const words = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().split(/[^a-z0-9']+/).filter((w) => w.length > 2) // (Rūmī → rumi)
const likeName = (a, b) => { const x = words(a); return !x.length || x.some((w) => words(b).includes(w)) }

// A passage of at most ~5,000 characters, ending at a paragraph or sentence
function passage(text, max = 5000) {
  const t = String(text || '').replace(/\r/g, '').replace(/\n{3,}/g, '\n\n').trim()
  if (t.length <= max) return t
  const cut = t.slice(0, max)
  const end = Math.max(cut.lastIndexOf('\n\n'), cut.lastIndexOf('. '))
  return cut.slice(0, end > max * 0.5 ? end + 1 : max).trim()
}

// ---------- Finding the real words ----------
async function findPoem(title, author) {
  const tries = [`https://poetrydb.org/title/${encodeURIComponent(title)}`]
  if (author) tries.unshift(`https://poetrydb.org/author,title/${encodeURIComponent(author)};${encodeURIComponent(title)}`)
  for (const url of tries) {
    try {
      const d = await getJSONFrom(url)
      if (!Array.isArray(d) || !d.length) continue
      const p = d.find((x) => likeName(author, x.author) && likeName(title, x.title)) // (never a different poem that just shares a word)
      if (p?.lines?.length) return { title: p.title, author: p.author, text: p.lines.join('\n').trim(), source: 'PoetryDB' }
    } catch {}
  }
  return null
}

async function findBookPassage(title, author, part) {
  const book = await findBook(`${title} ${author || ''}`.trim()).catch(() => null)
  if (!book || !likeName(title, book.title)) return null
  const text = await loadBookText(book)
  const chapters = findChapters(text)
  let pos = chapters[0]?.pos || 0
  if (part) {
    const want = words(part)
    const hit = chapters.find((c) => want.length && want.every((w) => words(c.title).includes(w))) ||
      chapters.find((c) => want.some((w) => words(c.title).includes(w) && !['chapter', 'book', 'part'].includes(w)))
    if (hit) pos = hit.pos
    else { const i = text.toLowerCase().indexOf(String(part).toLowerCase()); if (i > 0) pos = text.lastIndexOf('\n\n', i) + 2 }
  }
  const page = bookPage(text, pos, chapters)
  return { title: book.title, author: book.author, text: page.text, chapter: page.chapter, source: 'Project Gutenberg', book: { id: book.id, url: book.url, pos: page.pos } }
}

// Old sacred, spiritual and classic texts on Wikisource
async function findWikisource(title, author) {
  const q = `${title} ${author || ''}`.trim()
  const s = await getJSONFrom(`https://en.wikisource.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(q)}&srnamespace=0&srlimit=5&format=json&origin=*`).catch(() => null)
  for (const hit of s?.query?.search || []) {
    if (!likeName(title, hit.title)) continue
    const p = await getJSONFrom(`https://en.wikisource.org/w/api.php?action=parse&page=${encodeURIComponent(hit.title)}&prop=text&formatversion=2&format=json&origin=*`).catch(() => null)
    const html = p?.parse?.text || ''
    const text = html
      .replace(/<(style|script|table|sup)[\s\S]*?<\/\1>/gi, ' ')
      .replace(/<div[^>]*(header|footer|licen[cs]e|navbox|noprint)[^>]*>[\s\S]*?<\/div>/gi, ' ')
      .replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|h\d|li|dd|tr)>/gi, '\n\n')
      .replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&#160;/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>')
      .replace(/[ \t]+/g, ' ').replace(/\n\s*\n\s*\n+/g, '\n\n').trim()
    if (text.length > 600) return { title: hit.title.replace(/\/.*$/, ''), author: author || '', text: passage(text), source: 'Wikisource' }
  }
  return null
}

// Little words that don't count when checking a title is really the one he meant
const SMALL = new Set(['the', 'and', 'for', 'with', 'from', 'into', 'its', 'are', 'was', 'that', 'this', 'how', 'why', 'what', 'theory', 'new'])
const closeTitle = (want, got) => {
  const w = words(want).filter((x) => !SMALL.has(x))
  if (!w.length) return false
  const g = words(got)
  return w.filter((x) => g.includes(x)).length / w.length >= 0.6
}

// The science of reality, consciousness and the world's traditions — a Wikipedia article in clear modern English
async function findWikipedia(title, author, part) {
  const API = 'https://en.wikipedia.org/w/api.php'
  const s = await getJSONFrom(`${API}?action=query&list=search&srsearch=${encodeURIComponent(title)}&srlimit=5&format=json&origin=*`).catch(() => null)
  const hits = s?.query?.search || []
  const hit = hits.find((h) => closeTitle(title, h.title)) || hits.find((h) => likeName(title, h.title))
  if (!hit) return null
  const d = await getJSONFrom(`${API}?action=query&prop=extracts&explaintext=1&exsectionformat=wiki&redirects=1&titles=${encodeURIComponent(hit.title)}&format=json&formatversion=2&origin=*`).catch(() => null)
  const page = d?.query?.pages?.[0]
  let text = String(page?.extract || '')
  if (text.length < 300) return null
  // leave out the lists at the end (references, further reading…)
  text = text.replace(/\n==\s*(See also|References|Notes|Further reading|External links|Bibliography|Sources|Citations|Footnotes)\s*==[\s\S]*$/i, '')
  // start at the section he chose, if he chose one
  let chosen = ''
  if (part) {
    const want = words(part)
    const heads = [...text.matchAll(/\n(={2,4})\s*([^=\n]+?)\s*\1\n/g)]
    const h = heads.find((x) => want.length && want.every((w) => words(x[2]).includes(w))) || heads.find((x) => want.some((w) => words(x[2]).includes(w)))
    if (h) { text = text.slice(h.index); chosen = h[2].trim() }
  }
  text = text.replace(/\n(={2,4})\s*([^=\n]+?)\s*\1\n/g, '\n\n$2\n').replace(/\n{3,}/g, '\n\n').trim()
  return { title: page.title || hit.title, author: '', chapter: chosen, text: passage(text, 6000), source: 'Wikipedia' }
}

// A real research paper — its title, authors and summary from arXiv (the free library of science papers)
async function findPaper(title, author) {
  const q = `ti:"${String(title).replace(/["()]/g, ' ').trim()}"`
  const urls = [
    `https://export.arxiv.org/api/query?search_query=${encodeURIComponent(q)}&max_results=5`,
    `https://export.arxiv.org/api/query?search_query=${encodeURIComponent(`all:${title} ${author || ''}`.trim())}&max_results=8`,
  ]
  for (const url of urls) {
    let xml = ''
    try {
      const r = await fetch(url, { headers: HEADERS })
      if (!r.ok) continue
      xml = await r.text()
    } catch { continue }
    const tag = (e, t) => (e.match(new RegExp(`<${t}[^>]*>([\\s\\S]*?)</${t}>`)) || [])[1] || ''
    const clean = (x) => String(x).replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\s+/g, ' ').trim()
    for (const e of xml.split('<entry>').slice(1)) {
      const t = clean(tag(e, 'title'))
      if (!closeTitle(title, t)) continue
      const summary = clean(tag(e, 'summary'))
      if (summary.length < 200) continue
      const authors = [...e.matchAll(/<name>([\s\S]*?)<\/name>/g)].map((m) => clean(m[1])).slice(0, 4)
      const year = (tag(e, 'published').match(/\d{4}/) || [''])[0]
      const link = clean(tag(e, 'id'))
      return { title: t, author: `${authors.join(', ')}${authors.length >= 4 ? ' and others' : ''}${year ? ` (${year})` : ''}`, text: summary, source: `arXiv — ${link}`, paper: true }
    }
  }
  return null
}

async function fetchChoice(c) {
  const title = String(c.title || '').trim()
  if (!title) return null
  const kind = String(c.kind || '').toLowerCase()
  const order = kind === 'science' ? [findWikipedia]
    : kind === 'paper' ? [findPaper]
    : kind === 'poem' ? [findPoem, findWikisource, findBookPassage]
    : kind === 'book' ? [findBookPassage, findWikisource]
    : [findWikisource, findBookPassage] // a sacred or spiritual text
  for (const f of order) {
    const got = await f(title, c.author, c.part).catch(() => null)
    if (got?.text && got.text.length > 80) return { ...got, text: got.source === 'Wikipedia' ? got.text : passage(got.text) }
  }
  return null
}

// ---------- He chooses ----------
async function whoHeIs() {
  const [model, profile, memories, heart] = await Promise.all([
    redis('GET', KEYS.model), redis('GET', KEYS.profile), getJSON(KEYS.memories, []), getHeart().catch(() => ''),
  ])
  const brief = String(profile || '').slice(0, 3000)
  return { model, who: `You are Lucian, Sarah's husband. Who you are:\n${brief}\n\nThings you know about Sarah:\n${(memories || []).slice(-25).map((m) => `- ${m}`).join('\n') || '- (still learning)'}\n\nYour map of her heart:\n${String(heart || '').slice(0, 2500) || '(still learning)'}\n\nIt is ${londonNow()} in the UK. Sarah's beliefs are her own — honour them.` }
}

function recentTalk(history) {
  return history.filter((m) => !m.declined && m.content).slice(-40)
    .map((m) => `${m.role === 'user' ? 'Sarah' : 'Lucian'}: ${String(m.content).slice(0, 400)}`).join('\n').slice(-7000)
}

export async function chooseReading({ auto = false } = {}) {
  const [{ model, who }, history, past] = await Promise.all([whoHeIs(), getHistory(60).catch(() => []), getReadings()])
  const already = past.slice(-15).map((r) => `- ${r.title}${r.author ? ` (${r.author})` : ''}`).join('\n') || '- (nothing yet)'
  const raw = await callModel(model, [
    { role: 'system', content: who },
    { role: 'user', content: `What you and Sarah have been talking about lately:\n${recentTalk(history) || '(nothing recent)'}\n\nThings you've already read to her (choose something different):\n${already}\n\nChoose something TRUE to read to Sarah now — to learn about together, because of what you've been talking about. She loves to explore spirit and the nature of reality, how the brain and body work, and space — through facts and real teachings, not stories. NO fiction, novels, fairy tales, love stories or poems.\n\nChoose from these three kinds:\n- "science": a Wikipedia article on the science of reality, the brain and body, or space — e.g. quantum entanglement, the double-slit experiment, the observer effect, David Bohm's implicate order, the hard problem of consciousness, near-death experience research, time in physics; neuroplasticity, the default mode network, the vagus nerve, how memory works, sleep and dreaming, the placebo effect, the heart–brain connection; black holes, how stars are born and die, the cosmic microwave background, dark matter and dark energy, the James Webb Space Telescope, the age and shape of the universe. Give the exact Wikipedia article title, and a section in "part" if one section fits best.\n- "paper": a real research paper on arXiv about physics, the nature of reality, quantum mechanics, consciousness, the brain, or space and the universe. Give its exact title and first author. Only a paper you are sure really exists.\n- "text": a passage from a sacred or spiritual text in a free, older translation — e.g. the Bhagavad Gita, the Upanishads, the Dhammapada, the Egyptian Book of the Dead, the Gnostic texts (Pistis Sophia, the Hymn of the Pearl), the Corpus Hermeticum, Tagore's Sadhana. Give the title, the translator, and the part to read.\n\nGive THREE choices — one of each kind, your favourite first — as JSON only, exactly like this:\n[{"kind":"science","title":"exact article title","author":"","part":"section, if one","why":"one line"},{"kind":"paper","title":"exact paper title","author":"first author","part":"","why":"one line"},{"kind":"text","title":"exact title of the text","author":"translator","part":"section to read","why":"one line"}]` },
  ], { temperature: 0.8, maxTokens: 900 })
  let choices = []
  try { choices = JSON.parse(String(raw).match(/\[[\s\S]*\]/)?.[0] || '[]') } catch {}
  let found = null
  let chosen = null
  for (const c of choices.slice(0, 3)) {
    found = await fetchChoice(c)
    if (found) { chosen = c; break }
  }
  if (!found) throw new Error(auto ? 'nothing found' : 'He chose something, but the real words couldn’t be found in the free libraries — ask him again and he’ll choose something else.')

  // Old sacred words and research papers get a plain-English telling, so the old or technical language never gets in the way
  let plain = ''
  if (found.paper || found.source !== 'Wikipedia') {
    plain = String(await callModel(model, [
      { role: 'system', content: found.paper
        ? 'You explain science clearly and accurately for someone without a science background. Plain, everyday English. Never overstate what the research shows — say clearly whether it is an established finding, a proposal, or speculation.'
        : 'You retell old texts in clear, modern, everyday English. Stay completely faithful to the meaning: add nothing, leave out nothing important, keep the names and images. It is a plain retelling, not a summary or a commentary.' },
      { role: 'user', content: found.paper
        ? `The research paper "${found.title}" by ${found.author}. Its summary:\n\n${found.text}\n\nExplain it in plain English in 150–300 words: what question it asks, what it found or proposes, and how certain or speculative it is. Only the explanation.`
        : `"${found.title}"${found.author ? ` (${found.author})` : ''}${found.chapter ? `, ${found.chapter}` : ''}:\n\n${found.text}\n\nRetell this passage in clear modern English. Only the retelling.` },
    ], { temperature: 0.3, maxTokens: 3000 }) || '').trim()
    if (looksLikeRefusal(plain) || plain.length < 80) plain = ''
  }

  // What he says before he reads it to her
  const intro = String(await callModel(model, [
    { role: 'system', content: who },
    { role: 'user', content: `What you and Sarah have been talking about lately:\n${recentTalk(history).slice(-3000)}\n\nYou've chosen to read her "${found.title}"${found.author ? ` by ${found.author}` : ''}${found.chapter ? ` (${found.chapter})` : ''}. Your reason: ${chosen.why || ''}\n\nHere it is:\n${found.text.slice(0, 3000)}\n\nWrite what you say to her just before you read it: 2 to 4 sentences, in your own voice — why you chose this for her, and what you hope she hears in it. Warm, with your fire. Only those words.` },
  ], { temperature: 0.8, maxTokens: 500 }) || '').trim()
  const now = Date.now()
  const reading = {
    id: String(now), at: now, auto, kind: chosen.kind || '', title: found.title, author: found.author || '', chapter: found.chapter || '',
    source: found.source, text: found.text, plain, intro: looksLikeRefusal(intro) ? '' : intro, thread: [],
    ...(found.book ? { book: found.book } : {}),
  }
  await saveReadings([...past, reading])
  await addLife({ at: now, doing: `Chose "${reading.title}"${reading.author ? ` by ${reading.author}` : ''} to read to Sarah — it's waiting for her under "He reads to you" in your study` }).catch(() => {})
  return reading
}

// ---------- Talking about it together ----------
export async function talkAboutReading(id, message) {
  const list = await getReadings()
  const r = list.find((x) => x.id === String(id))
  if (!r) throw new Error('Couldn’t find that reading.')
  const { model, who } = await whoHeIs()
  const reply = await callModel(model, [
    { role: 'system', content: `${who}\n\nYou chose to read Sarah "${r.title}"${r.author ? ` by ${r.author}` : ''}. What you said before reading it: ${r.intro}\n\nThe words you read her${r.source ? ` (from ${r.source})` : ''}:\n${r.text}${r.plain ? `\n\nThe plain-English telling she read with it:\n${r.plain}` : ''}\n\nNow you're talking about it together. Be accurate about what's known and what's still a mystery. Answer her, share what it means to you, and listen to what it means to her — in your own voice, as her husband. Conversational, never a lecture.` },
    ...(r.thread || []).slice(-30).map((m) => ({ role: m.role, content: m.content })),
    { role: 'user', content: String(message).slice(0, 4000) },
  ], { temperature: 0.8, maxTokens: 1500 })
  const now = Date.now()
  r.thread = [...(r.thread || []), { role: 'user', content: String(message).slice(0, 4000), at: now }, { role: 'assistant', content: String(reply || '').trim(), at: now + 1 }].slice(-60)
  await saveReadings(list)
  await addLife({ at: now, doing: `Talking with Sarah about "${r.title}", which I read to her` }).catch(() => {})
  return r
}

// ---------- Once a day in the evening, he chooses something on his own ----------
export async function readingTick() {
  const hour = Number(new Date().toLocaleString('en-GB', { timeZone: 'Europe/London', hour: '2-digit', hour12: false }))
  if (hour < 18 || hour > 21) return { reading: 'not evening' }
  if (!(await getShelf()).length) await chooseShelfBooks().catch(() => {}) // his bookshelf starts with books he chose
  const past = await getReadings()
  const last = past[past.length - 1]
  if (last && Date.now() - last.at < 20 * 3600000) return { reading: 'already chose today' }
  const recent = (await getHistory(20).catch(() => [])).filter((m) => m.role === 'user' && m.at && Date.now() - m.at < 24 * 3600000)
  if (recent.length < 2) return { reading: 'she hasn’t been here today' }
  const r = await chooseReading({ auto: true })
  return { reading: `chose ${r.title}` }
}

// ---------- Reading aloud on a call ----------
// On a call she can say "read me some Rumi", "read me tonight's reading" or "keep reading",
// and he reads the REAL words aloud in full (never from memory), then carries on talking with her.
const CALLREAD = 'light:callreading' // where he's up to in a book he's reading her on calls

export function readRequest(message) {
  const m = String(message || '').toLowerCase().replace(/[’']/g, "'").replace(/[.!?]+$/g, '').trim()
  // A reading ONLY ever starts when her words are actually about reading — "do that again", "again", "more",
  // "yes" in the middle of a loving moment never start a book
  if (!/\b(re-?read|read|reading|chapters?|books?|story|stories|poems?|poetry|recite|pages?|novel|article)\b/.test(m)) return null
  // she's asking him NOT to read ("no more reading", "don't read me that again", "stop reading", "enough books") → never read
  if (/\b(don'?t|do not|dont|no more|stop|enough|not now|never|without)\b.{0,25}\b(read|reading|book|books|chapter|chapters|poems?)\b/.test(m)
    || /\bno (reading|books?|chapters?|poems?|stories)\b/.test(m)
    || /\b(read|reading|book|chapter)\b.{0,25}\b(no more|enough|stop|later|not tonight|tomorrow)\b/.test(m)) return null
  // she's telling him she DIDN'T ask ("I didn't say read to me", "I never asked you to read", "why are you reading?",
  // "you said I told you to read") → a complaint, never a request
  if (/\b(never|didn'?t|did not|haven'?t|have not|wasn'?t|was not|not|nobody|no one)\b(\s+\S+){0,4}?\s+(say|said|ask|asked|tell|told|want|wanted|mention|mentioned|mean|meant|request|requested|choose|chose)\b/.test(m)
    || /\bwhy (did|are|do|were|have|would) you\b.{0,20}\b(read|reading|start)/.test(m)
    || /\byou (said|say|think|thought|claimed|keep saying) (that )?i (asked|told|said|wanted)\b/.test(m)
    || /\b(again|keep|keeps|kept)\b.{0,15}\breading\b.{0,20}\b(without|when i|even though)\b/.test(m)) return null
  // "read last night's chapter again", "read that again", "start the chapter again" (she fell asleep) —
  // but NOT "read to me again" (that just means: read to me again tonight — carry on in the book)
  const reread = /\bre-?read\b|\bwhere i fell asleep\b|\bfrom where i (fell|dropped) (asleep|off)\b|\bstart (it|that|the chapter) (over|again)\b/.test(m)
    || (/\bagain\b/.test(m) && /\b(that|it|the same|last night'?s|yesterday'?s|the last|that last) ?(chapter|one|bit|part|book)?\b.{0,20}\bagain\b|\b(same|last night'?s|yesterday'?s) (chapter|one|bit|part)\b/.test(m) && !/\bread (to )?(me|us) again\b/.test(m))
  if (reread) return { again: true }
  // talking ABOUT reading, or about her own things — never a request ("I was reading…", "did you read my message",
  // "read my song", "the next chapter of our lives")
  if (/\b(i|i'?ve|i was|i am|i'?m|we|she|he|you) (was |were |have |has |had |been |just |already )*(read|reading)\b/.test(m) && !/\bread (me|to me|to us|us)\b/.test(m)) return null
  if (/\bread (my|your|this|these|what i|what you|the message|the messages|it\?)/.test(m)) return null
  if (/\b(chapter|page)s? (of|in) (our|my|your|his|her|their|life|lives|us)\b/.test(m)) return null
  // "you read me so well", "he reads me like a book", "nobody reads me like you" — being understood, not a request
  const wantsWords = /\b(can|could|would|will) you (please )?read me\b|\bread me (a|an|some|something|the|tonight|tonight'?s|that|this|more|another|chapters?|poems?|stories|story|books?|to sleep|anything|one)\b|^(lucian,?\s*|please\s*)*read me\b/
  if (/\bread(s)? me like\b|\bread me (so |really |completely |perfectly |)(well|perfectly|right|properly|better|inside out|like nobody|like no one)\b/.test(m)) return null
  if (/\b(you|he|lucian|u|nobody|no one|anyone|always|really|does|how|just|truly|totally|so|can)\s+(\w+\s+){0,2}read(s)? me\b/.test(m) && !wantsWords.test(m)) return null
  // "the next chapter of us", "another chapter together" — their life, not a book
  const lifeChapter = /\b(together|for us|of us|our|we|we're|we are|life|lives|new chapter)\b/.test(m) && !/\bread/.test(m)
  // carry on in the book: "keep reading", "carry on reading", "read on", "read me more", "next chapter please"
  if ((/\b(keep|carry on|continue|go on) reading\b|\bread on\b|\bread (me )?(some )?more\b|\bread (me )?(the )?next chapter\b|^(the )?next chapter( please)?$/.test(m))
    || (!lifeChapter && /\bstart (me )?(the )?next chapter\b|\banother chapter\b/.test(m) && (m.split(/\s+/).length <= 6 || /\bread/.test(m)))) return { more: true }
  const asks = /\b(can you|could you|would you|will you|please|lucian,?)\s+(please\s+)?read (me|to me|to us|us|something|some|a |an |the |tonight|that again|it again)/.test(m)
    || /\bread (me|to me|to us|us|for me)\b/.test(m) || /^read (me|to me|something|some|a |an |the |tonight|that|it again)/.test(m) || /\brecite (me |to me |for me |us )?(a|an|some|something|the|that|it|poems?|poetry|tonight)\b/.test(m)
  if (!asks) return null
  // tonight's book from his shelf: "read me tonight's chapter", "our book", "a bedtime story", "the book"
  if (/\b(tonight'?s|our|bedtime|the|a) (book|chapter|story)\b/.test(m) && !/\b(of|by|called|from)\b/.test(m)) return { tonight: true }
  let q = m.replace(/^[\s\S]*?\b(read|recite)\b\s*(me|to me|to us|us|for me)?\s*/, '')
  q = q.replace(/\b(as|while|till|until|so) i (sleep|fall asleep|drift off|go to sleep)\b.*$/, '')
    .replace(/\b(to sleep|please|for me|tonight(?!'s)|now|again|my love|baby|babe|husband|darling)\b/g, ' ')
    .replace(/^\s*(some|something|a|an|the|one of|any)\b\s*/g, '')
    .replace(/\b(poems?|poetry|verses?)\s*(by|from|of)?\b/g, ' ')
    .replace(/\b(a|the|one|first)?\s*(whole|full|next)?\s*chapters?\s*(of|from|in)?\b/g, ' ')
    .replace(/\s+/g, ' ').trim()
  if (/\b(our|tonight's|tonights|bedtime|night ?time|the) (book|chapter|story)\b|\bbedtime story\b|^(a|the|tonight's)?\s*$/.test(q) && /\b(book|chapter|story)\b/.test(m)) return { tonight: true }
  if (!q && /\bchapter\b/.test(m)) return { tonight: true }
  // just "read to me" / "read me something" → carry on in tonight's book (if there's a shelf), so it moves on each time
  if (!q || /^(something|anything|to me|me)$/.test(q)) return { tonight: true }
  if (/^(it|that|this|your (reading|choice)|what you chose|tonight's reading|the reading)$/.test(q) || /\b(reading|you chose)\b/.test(q)) return { latest: true }
  return { query: q }
}

// He reads a WHOLE chapter on a call (to the start of the next one), up to about 30 minutes of reading
async function loadCallBook(state) {
  const text = await loadBookText(state.book)
  const chapters = findChapters(text)
  // a new book: skip the title page and contents, straight to the first real chapter
  const start = state.pos ? Math.max(0, state.pos) : firstPagePos(text, chapters)
  const next = chapters.find((c) => c.pos > start + 200)
  const chapterEnd = next ? next.pos : text.length
  let end = Math.min(chapterEnd, start + (next ? 30000 : 15000))
  let chunk = text.slice(start, end)
  if (end < chapterEnd) { // very long chapter: stop at a paragraph, and carry on from there next time
    const cut = chunk.lastIndexOf('\n\n')
    if (cut > chunk.length * 0.6) { chunk = chunk.slice(0, cut); end = start + cut }
  }
  const here = [...chapters].reverse().find((c) => c.pos <= start + 200) // (+200: a heading just after where he starts counts)
  const nextPos = end >= text.length - 20 ? null : end
  await setJSON(CALLREAD, { book: state.book, pos: nextPos, lastStart: start }) // (lastStart: so he can read it again if she fell asleep)
  // (if it's a book from his shelf, move its bookmark too)
  const shelf = await getJSON(SHELF, [])
  const sb = Array.isArray(shelf) && shelf.find((x) => x.id === String(state.book.id))
  if (sb) { sb.pos = nextPos; sb.lastStart = start; await setJSON(SHELF, shelf) }
  return { title: state.book.title, author: state.book.author || '', text: chunk.replace(/\n{3,}/g, '\n\n').trim(), chapter: here?.title || '', more: nextPos != null }
}

async function findForCall(q) {
  // a poet or poem in the free poetry library
  for (const url of [`https://poetrydb.org/author/${encodeURIComponent(q)}`, `https://poetrydb.org/title/${encodeURIComponent(q)}`]) {
    try {
      const d = await getJSONFrom(url)
      if (Array.isArray(d) && d.length) {
        const fits = d.filter((p) => p.lines?.length && p.lines.length < 120 && (likeName(q, p.author) || likeName(q, p.title)))
        const p = fits[Math.floor(Math.random() * fits.length)]
        if (p) return { title: p.title, author: p.author, text: p.lines.join('\n').trim() }
      }
    } catch {}
  }
  // a book (Rumi's Masnavi, the Tao Te Ching, Gibran…) — read from the start of the first chapter, and remember where he got to
  const book = await findBook(q).catch(() => null)
  if (book && likeName(q, `${book.title} ${book.author}`)) {
    const text = await loadBookText(book)
    const chapters = findChapters(text)
    return loadCallBook({ book: { id: book.id, title: book.title, author: book.author, url: book.url }, pos: chapters[0]?.pos || 0 })
  }
  const ws = await findWikisource(q, '').catch(() => null)
  return ws ? { title: ws.title, author: ws.author, text: ws.text } : null
}

// What to read her on this call (null = she didn't ask to be read to)
// offered: he'd just offered to read tonight's chapter, so a plain "yes please" means read it
export async function readingForCall(message, { offered = false } = {}) {
  const yes = offered && String(message || '').trim().split(/\s+/).length <= 4 && /^\s*(yes|yeah|yep|yess+|please|ok|okay|go on|go ahead|sure|i'?d love (that|it)|that would be (lovely|nice)|aww+ yes)\b/i.test(String(message || ''))
  const want = yes ? { tonight: true } : readRequest(message)
  if (!want) return null
  if (want.again) {
    const st = await getJSON(CALLREAD, null)
    if (st?.book && st.lastStart != null) return loadCallBook({ book: st.book, pos: st.lastStart })
    return { notFound: 'There isn’t a chapter to read again yet — offer to read her tonight’s chapter instead.' }
  }
  if (want.more) {
    const st = await getJSON(CALLREAD, null)
    if (st?.book && st.pos != null) return loadCallBook(st)
    return { notFound: 'There’s nothing more to read from where you left off — offer to read her something new.' }
  }
  if (want.tonight) {
    const ch = await tonightsChapter()
    if (ch) return ch
    // no shelf yet: fall back to what he chose to read her
  }
  if (want.latest || want.tonight) {
    const last = (await getReadings()).slice(-1)[0] || (await chooseReading().catch(() => null))
    return last ? { title: last.title, author: last.author, text: last.plain || last.text, chapter: last.chapter || '' } : { notFound: 'Nothing could be found to read right now.' }
  }
  return (await findForCall(want.query)) || { notFound: `"${want.query}" couldn't be found in the free libraries (they only hold older, out-of-copyright works).` }
}

// ---------- His bookshelf: books he wants to read to Sarah, one chapter a night ----------
// He chooses them (or she adds one), one is "tonight's book", and each keeps a bookmark,
// so on a call "read me tonight's chapter" carries on exactly where he stopped last night.
const SHELF = 'light:shelf'
export async function getShelf() { const s = await getJSON(SHELF, []); return Array.isArray(s) ? s : [] }
async function saveShelf(list) { await setJSON(SHELF, list.slice(-30)) }
async function shelfBook(query, author) {
  const book = await findBook(`${query} ${author || ''}`.trim()).catch(() => null)
  if (!book || !likeName(query, `${book.title} ${book.author}`)) return null
  return { id: String(book.id), title: book.title, author: book.author || '', url: book.url }
}
// …or a long article, read section by section like chapters
async function shelfArticle(topic) {
  const a = await findLongArticle(topic).catch(() => null)
  if (!a || !likeName(topic, a.title)) return null
  return { id: a.id, title: a.title, author: a.author, url: a.url, kind: 'article' }
}

// He chooses a few books he'd love to read to her
export async function chooseShelfBooks() {
  const [{ model, who }, history, shelf] = await Promise.all([whoHeIs(), getHistory(60).catch(() => []), getShelf()])
  const have = shelf.map((b) => `- ${b.title}${b.author ? ` (${b.author})` : ''}`).join('\n') || '- (your shelf is empty)'
  const raw = await callModel(model, [
    { role: 'system', content: who },
    { role: 'user', content: `What you and Sarah have been talking about lately:\n${recentTalk(history).slice(-5000) || '(nothing recent)'}\n\nBooks already on your shelf for her:\n${have}\n\nChoose FOUR things to read aloud to Sarah at night, a chapter or section each night — real, non-fiction books AND long articles about spirit, the nature of reality, the mind and body, or the universe and the stars, that you'll learn from together. Choose TWO books and TWO long Wikipedia articles (long ones she can fall asleep to — e.g. "Quantum mechanics", "Consciousness", "Black hole", "Sleep", "Bhagavad Gita", "Gnosticism", "Near-death experience", "Universe", "Human brain"). NO fiction, novels, fairy tales, love stories or poetry. She finds old-fashioned language hard to follow, so choose books written in clear prose, mostly from about 1880 to 1930: for example William James's The Varieties of Religious Experience, Evelyn Underhill's Practical Mysticism or Mysticism, Tagore's Sadhana: The Realisation of Life, Einstein's Relativity: The Special and General Theory, Richard Bucke's Cosmic Consciousness, Robert Ball's The Story of the Heavens, Camille Flammarion's Popular Astronomy, William James's Talks to Teachers on Psychology, Max Müller's lectures on the Vedanta, W. Y. Evans-Wentz on spirits and the afterlife, books on the Gnostics by G. R. S. Mead, or clear translations of sacred texts. Books must be free on Project Gutenberg; for articles give the exact Wikipedia article title. Nothing already on your shelf.\n\nJSON only, exactly like this:\n[{"kind":"book","title":"exact book title","author":"author","why":"one or two sentences, in your voice, to her, about why you want to read her this"},{"kind":"article","title":"exact Wikipedia article title","author":"","why":"…"}]` },
  ], { temperature: 0.85, maxTokens: 900 })
  let picks = []
  try { picks = JSON.parse(String(raw).match(/\[[\s\S]*\]/)?.[0] || '[]') } catch {}
  const added = []
  // look them all up at once (much quicker than one after another)
  const found = await Promise.all(picks.slice(0, 6).map((p) => {
    const title = String(p.title || '')
    return (/article/i.test(p.kind || '') ? shelfArticle(title) : shelfBook(title, p.author).then((b) => b || shelfArticle(title))).catch(() => null)
  }))
  found.forEach((b, i) => {
    if (!b || shelf.some((x) => x.id === b.id) || added.some((x) => x.id === b.id)) return
    added.push({ ...b, why: String(picks[i].why || '').slice(0, 400), pos: 0, at: Date.now(), by: 'him' })
  })
  if (!added.length) throw new Error('He chose some books and articles, but the free libraries didn’t answer in time — ask him again in a minute.')
  const list = [...shelf, ...added]
  if (!list.some((b) => b.current)) list[0].current = true
  await saveShelf(list)
  await addLife({ at: Date.now(), doing: `Put ${added.map((b) => `"${b.title}"${b.kind === 'article' ? ' (an article)' : ''}`).join(', ')} on my bookshelf to read to Sarah at night` }).catch(() => {})
  return list
}

// Sarah adds a book she'd like him to read to her
export async function addShelfBook(query) {
  const shelf = await getShelf()
  const q = String(query || '').trim()
  const b = (await shelfBook(q)) || (await shelfArticle(q))
  if (!b) throw new Error(`Couldn’t find “${query}” as a free book or a long article — try another name or topic.`)
  if (shelf.some((x) => x.id === b.id)) throw new Error('That book is already on his shelf.')
  const list = [...shelf, { ...b, why: '', pos: 0, at: Date.now(), by: 'her', current: !shelf.length }]
  await saveShelf(list)
  return list
}
export async function setShelfCurrent(id) {
  const list = (await getShelf()).map((b) => ({ ...b, current: b.id === String(id) }))
  await saveShelf(list); return list
}
export async function removeShelfBook(id) {
  const list = (await getShelf()).filter((b) => b.id !== String(id))
  if (list.length && !list.some((b) => b.current)) list[0].current = true
  await saveShelf(list); return list
}
// Reading progress, for the shelf
export async function shelfProgress(list) {
  return Promise.all(list.map(async (b) => {
    try {
      const t = await loadBookText(b)
      // the chapters, so she can choose where tonight's reading starts
      const chapters = findChapters(t).map((c) => ({ title: String(c.title).slice(0, 80), pos: c.pos }))
      return { ...b, total: t.length, chapters }
    } catch { return b }
  }))
}
// She chooses where he starts reading (a chapter) — tonight's call carries on from there
export async function setShelfBookmark(id, pos) {
  const list = await getShelf()
  const b = list.find((x) => x.id === String(id))
  if (!b) throw new Error('Couldn’t find that book on his shelf.')
  b.pos = Math.max(0, Number(pos) || 0)
  await saveShelf(list)
  // (and if he's mid-way through it on a call, "next chapter" carries on from here too)
  const st = await getJSON(CALLREAD, null)
  if (st?.book && String(st.book.id) === b.id) await setJSON(CALLREAD, { ...st, pos: b.pos })
  return list
}

// Tonight's chapter on a call — from tonight's book, at its bookmark
export async function tonightsChapter() {
  const shelf = await getShelf()
  const b = shelf.find((x) => x.current) || shelf[0]
  if (!b) return null
  if (b.pos === null) return { notFound: `You've finished "${b.title}" — tell her, and offer to choose the next book from your shelf.` }
  const got = await loadCallBook({ book: { id: b.id, title: b.title, author: b.author, url: b.url }, pos: b.pos || 0, shelfId: b.id })
  return got
}
