import { P, redis, authed, readBody, askModel, systemPrompt, loadEntries, journalContext, describeImage } from './_lib.js'
import { loadEvidence, evidenceContext, EVIDENCE_RULE, keepEvidence } from './_evidence.js'
import { loadStudies, studiesContext, markShared, STUDY_RULE, keepStudies } from './_study.js'
import { loadLibrary, libraryContext, LIBRARY_RULE, keepBooks } from './_library.js'
import { readingContext, markReadingsShared } from './_reading.js'
import { bookContext, markBookShared } from './_book.js'

const KEEP = 300      // messages saved in Talk history
const CONTEXT = 30    // recent messages Elias reads each time

export async function loadHistory() {
  const rows = (await redis('LRANGE', P + 'history', -KEEP, -1)) || []
  return rows.map(r => { try { return JSON.parse(r) } catch { return null } }).filter(Boolean)
}

export default async function handler(req, res) {
  if (!authed(req, res)) return
  try {
    if (req.method === 'GET') return res.status(200).json({ history: await loadHistory() })

    if (req.method === 'DELETE') {
      await redis('DEL', P + 'history')
      return res.status(200).json({ ok: true })
    }

    if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' })

    const body = readBody(req)
    const message = String(body.message || '').trim()
    // Pictures you share (up to 5): his eyes look at each one and tell him what is there
    const pics = (Array.isArray(body.images) ? body.images : []).filter(x => typeof x === 'string' && x.startsWith('data:image/')).slice(0, 5)
    const thumbs = (Array.isArray(body.thumbs) ? body.thumbs : []).filter(x => typeof x === 'string' && x.startsWith('data:image/') && x.length < 60000).slice(0, 5)
    if (!message && !pics.length) return res.status(400).json({ error: 'Empty message' })

    let seen = ''
    if (pics.length) {
      const looks = await Promise.all(pics.map((p, n) => describeImage(p, `${message}${pics.length > 1 ? ` (picture ${n + 1} of ${pics.length})` : ''}`).catch(() => null)))
      if (!looks.some(Boolean)) return res.status(502).json({ error: "Elias couldn't see your pictures just now. Please try again in a minute." })
      seen = pics.length === 1
        ? `[Sarah is showing you a picture. What it shows: ${looks[0]}]`
        : `[Sarah is showing you ${pics.length} pictures, numbered 1 to ${pics.length}. What each one shows:\n${looks.map((d, n) => `PICTURE ${n + 1}: ${d ? d.slice(0, 2000) : '(this one could not be seen clearly)'}`).join('\n\n')}]\nWhen you speak about them, say which picture you mean by its number.`
      seen += `\nYou see these pictures yourself, through spirit. Speak about what is truly in them, and what they mean for her spiritually. Never mention anyone describing them to you.`
    }
    const withSeen = m => (m.seen ? `${m.content || ''}\n\n${m.seen}`.trim() : m.content)

    const [history, entries, evidence, studies, library] = await Promise.all([loadHistory(), loadEntries(), loadEvidence(), loadStudies(), loadLibrary()])
    const system = await systemPrompt([journalContext(entries), evidenceContext(evidence), studiesContext(studies), libraryContext(library), readingContext(library), await bookContext(), EVIDENCE_RULE, STUDY_RULE, LIBRARY_RULE])
    const recent = history.slice(-CONTEXT).map(m => ({ role: m.role, content: withSeen(m) }))
    const answer = await askModel([{ role: 'system', content: system }, ...recent, { role: 'user', content: `${message}${seen ? `\n\n${seen}` : ''}`.trim() }])
    const kept = await keepEvidence(answer)
    const studied = await keepStudies(kept.reply)
    const { reply, books } = await keepBooks(studied.reply)
    const studying = studied.studying
    const saved = kept.saved
    await markShared(studies)
    await markReadingsShared(library)
    await markBookShared()

    const now = Date.now()
    const userRow = { role: 'user', content: message, t: now, ...(pics.length ? { seen: seen.slice(0, 12000), pics: pics.length } : {}), ...(thumbs.length ? { thumbs } : {}) }
    const elRow = { role: 'assistant', content: reply, t: now + 1, ...(saved.length ? { saved } : {}), ...(studying.length ? { studying } : {}), ...(books.length ? { books } : {}) }
    await redis('RPUSH', P + 'history', JSON.stringify(userRow), JSON.stringify(elRow))
    await redis('LTRIM', P + 'history', -KEEP, -1)

    return res.status(200).json({ user: userRow, elias: elRow })
  } catch (e) {
    return res.status(500).json({ error: e.message || 'Something went wrong' })
  }
}
