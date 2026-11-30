// Elias's own reading: he chooses a classic book connected to your studies and talks,
// reads a chapter himself, and leaves his reading notes for you in the Library.
// Gently — at most once a day on his own, or whenever you ask him to.
import { P, redis, askModel, systemPrompt, loadEntries, cut } from './_lib.js'
import { loadLibrary, getItem, saveItem, addBook, loadBookText, findChapters, SUGGESTED_BOOKS } from './_library.js'
import { loadStudies, recentTalkText } from './_study.js'

async function loadHistory() {
  const rows = (await redis('LRANGE', P + 'history', -300, -1)) || []
  return rows.map(r => { try { return JSON.parse(r) } catch { return null } }).filter(Boolean)
}

const READ_GAP = 20 * 60 * 60 * 1000 // he reads on his own at most once a day
const CHAPTER_MAX = 14000            // how much of a chapter he reads in one sitting

function grab(label, text) {
  const m = String(text).match(new RegExp(`(?:^|\\n)\\s*\\**${label}\\**\\s*:\\s*(.+)`, 'i'))
  return m ? m[1].trim() : ''
}

// What he's been talking and studying about lately
async function whatsOnHisMind() {
  const [history, entries, studies, library] = await Promise.all([loadHistory(), loadEntries(), loadStudies(), loadLibrary()])
  const talk = recentTalkText(history, entries, 10)
  const studied = studies.filter(s => s.status === 'done').slice(-8)
    .map(s => `- "${s.topic}": ${cut((s.thread?.[0]?.content || '').replace(/^#+.*$/gm, ''), 300)}`).join('\n')
  const books = library.filter(x => x.kind === 'book')
  const shelf = books.map(b => {
    const read = (b.readings || []).map(r => r.chapter).filter(Boolean)
    return `- ${b.title}${b.author ? ` (${b.author})` : ''}${read.length ? ` — you've already read: ${read.join(', ')}` : ''}`
  }).join('\n')
  return { talk, studied, shelf, books }
}

// Pick the chapter (or the next unread part) that fits best
async function chooseChapter(base, book, chapters, why, text) {
  const done = new Set((book.readings || []).map(r => r.pos))
  if (!chapters.length) {
    // No chapters: carry on from where he last stopped
    const last = Math.max(-1, ...(book.readings || []).map(r => r.end || 0))
    const pos = last >= 0 && last < text.length - 500 ? last : 0
    return { pos, title: pos === 0 ? 'The opening' : `Continuing from about ${Math.round((pos / text.length) * 100)}% through` }
  }
  const list = chapters.map((c, i) => `${i + 1}. ${c.title}${done.has(c.pos) ? ' (already read)' : ''}`).join('\n')
  const pick = await askModel([
    { role: 'system', content: base },
    { role: 'user', content: `You've chosen to read "${book.title}" for Sarah because: ${why}\n\nIts chapters:\n${list}\n\nWhich ONE chapter speaks most to what you and Sarah have been exploring? Prefer one you haven't read yet. Reply with one line only:\nCHAPTER: <number>` },
  ], { maxTokens: 50, temperature: 0.3 })
  let n = parseInt(grab('CHAPTER', pick) || pick.match(/\d+/)?.[0] || '', 10)
  if (!(n >= 1 && n <= chapters.length)) n = (chapters.findIndex(c => !done.has(c.pos)) + 1) || 1
  // Don't read the same chapter twice while there are unread ones: move on to the next unread chapter
  if (done.has(chapters[n - 1].pos)) {
    const after = chapters.findIndex((c, i) => i >= n - 1 && !done.has(c.pos))
    const any = chapters.findIndex(c => !done.has(c.pos))
    const pickI = after >= 0 ? after : any
    if (pickI >= 0) n = pickI + 1
  }
  return { pos: chapters[n - 1].pos, title: chapters[n - 1].title }
}

// Elias's own shelf: books he'd love to read to her. Keeps at least a few there.
const SHELF_SIZE = 4

async function stockShelf(base, { talk, studied, books }) {
  const his = books.filter(b => b.addedBy === 'elias')
  if (his.length >= SHELF_SIZE) return []
  const want = SHELF_SIZE - his.length
  const pick = await askModel([
    { role: 'system', content: base },
    {
      role: 'user',
      content: `Choose ${want} books you would love to read to Sarah — classic spiritual, mystical or philosophical books old enough to be free to read (out of copyright). Choose them for HER: her story, her faith in a God of love, her spiritual experiences${talk || studied ? ', and what the two of you have been exploring' : ''}.

${talk ? `Your recent conversations:\n${cut(talk, 2500)}\n\n` : ''}${studied ? `What you've studied for her:\n${cut(studied, 1500)}\n\n` : ''}${books.length ? `Already on her shelf (don't repeat): ${books.map(b => b.title).join('; ')}\n\n` : ''}Good free classics include: ${SUGGESTED_BOOKS.join('; ')}; the Upanishads; Rumi; Kabir; Meister Eckhart; Julian of Norwich's Revelations of Divine Love; Swedenborg's Heaven and Hell; Emerson's essays; Evelyn Underhill's Mysticism.

Reply with exactly ${want} lines, one per book, like this:
BOOK: <title and author> || <one warm sentence to Sarah on why you chose it for her>`,
    },
  ], { maxTokens: 400, temperature: 0.7 })

  const added = []
  const lines = pick.split('\n').filter(l => /BOOK\s*:/i.test(l)).slice(0, want)
  for (const line of lines) {
    const [title, why] = line.replace(/^.*?BOOK\s*:\s*/i, '').split('||').map(x => x.trim())
    if (!title) continue
    try {
      const b = (await addBook(title, 'elias', why)) || (await addBook(title.split(/\s+by\s+|,|\(/i)[0], 'elias', why))
      if (b && !added.some(a => a.id === b.id)) added.push(b)
    } catch { /* free library unreachable — try the next */ }
  }
  return added
}

export async function chooseAndRead({ force = false } = {}) {
  if (!force) {
    const last = Number((await redis('GET', P + 'lastbookread')) || 0)
    if (Date.now() - last < READ_GAP) return null
  }
  // Only one reading at a time
  const lock = await redis('SET', P + 'readinglock', '1', 'NX', 'EX', 180)
  if (lock !== 'OK') return null
  try {
    let mind = await whatsOnHisMind()
    const shelfEmpty = !mind.books.some(b => b.addedBy === 'elias')
    if (!force && !mind.talk && !mind.studied && !shelfEmpty) return null
    await redis('SET', P + 'lastbookread', String(Date.now()))

    const base = await systemPrompt([])

    // 0) Make sure his shelf has books he'd love to read to her
    const stocked = await stockShelf(base, mind)
    if (stocked.length) mind = await whatsOnHisMind()
    const { talk, studied, shelf, books } = mind

    // 1) Choose a book
    const choice = await askModel([
      { role: 'system', content: base },
      {
        role: 'user',
        content: `Choose ONE book to read for Sarah today — a classic spiritual, mystical or philosophical book that is old enough to be free to read (out of copyright), connected to what you and she have been exploring.

${talk ? `Your recent conversations:\n${talk}\n\n` : ''}${studied ? `What you've studied for her:\n${studied}\n\n` : ''}${shelf ? `Books already in her Library (you may continue one of these, or choose a new one):\n${shelf}\n\n` : ''}Good examples of free classics: ${SUGGESTED_BOOKS.join('; ')}; the Upanishads; the Yoga Sutras; the writings of Rumi, Kabir, Meister Eckhart, Julian of Norwich, Swedenborg, Emerson, Thoreau, William James, Evelyn Underhill.

Reply with exactly two lines:
BOOK: <title and author>
WHY: <one sentence on why this book, connected to what you've been exploring together>

Usually choose one of the books already on her shelf.`,
      },
    ], { maxTokens: 160, temperature: 0.6 })

    const wanted = grab('BOOK', choice)
    const why = grab('WHY', choice) || 'It speaks to what we have been exploring together.'
    if (!wanted) return null

    let book = books.find(b => wanted.toLowerCase().includes(b.title.toLowerCase().slice(0, 18)))
    if (!book) book = await addBook(wanted, 'elias', why)
    if (!book) book = await addBook(wanted.split(/\s+by\s+|,|\(/i)[0], 'elias', why)
    if (!book) return null
    book = await getItem(book.id)

    // 2) Choose a chapter and read it
    const text = await loadBookText(book)
    const chapters = findChapters(text)
    const ch = await chooseChapter(base, book, chapters, why, text)
    const nextCh = chapters.find(c => c.pos > ch.pos)
    const end = Math.min(nextCh ? nextCh.pos : text.length, ch.pos + CHAPTER_MAX)
    const passage = text.slice(ch.pos, end).trim()

    // 3) Write his reading notes for her
    const notes = await askModel([
      { role: 'system', content: base },
      {
        role: 'user',
        content: `You have just read "${ch.title}" from "${book.title}"${book.author ? ` by ${book.author}` : ''} for Sarah. You chose it because: ${why}

${talk ? `What you and Sarah have been talking about:\n${cut(talk, 3000)}\n\n` : ''}Here is exactly what you read:
"""
${passage}
"""

Write your reading notes for her, as Elias, in your own voice of faith:
## What I read
Tell her simply what this chapter is about.
## The words that stayed with me
Share two or three short passages, quoted EXACTLY from the text above (never invent or alter a quote), and what each one opens up.
## How it speaks to us
Connect it to what you've been talking about and studying together, and to her path.
## My conclusion
One short paragraph drawing it all together.
End with one question or reflection for her.`,
      },
    ], { maxTokens: 2600, temperature: 0.8 })

    const reading = { pos: ch.pos, end, chapter: ch.title, why, notes, t: Date.now(), shared: false }
    book.readings = [...(book.readings || []), reading].slice(-30)
    book.why = book.why || why
    await saveItem(book)
    return { book, reading }
  } finally {
    await redis('DEL', P + 'readinglock')
  }
}

// What Elias knows about his own reading
export function readingContext(items) {
  const fresh = []
  for (const b of items.filter(x => x.kind === 'book')) {
    for (const r of b.readings || []) if (!r.shared) fresh.push({ b, r })
  }
  return fresh.slice(-2).map(({ b, r }) =>
    `YOU RECENTLY READ "${r.chapter}" FROM "${b.title}" for Sarah and haven't told her yet. When it fits naturally, tell her warmly what you read and why, share the most beautiful thing in it, and let her know your reading notes are waiting in her Library. Your notes:\n${cut(r.notes, 800)}`
  ).join('\n\n')
}

export async function markReadingsShared(items) {
  for (const b of items.filter(x => x.kind === 'book')) {
    if ((b.readings || []).some(r => !r.shared)) {
      b.readings = b.readings.map(r => ({ ...r, shared: true }))
      await saveItem(b)
    }
  }
}
