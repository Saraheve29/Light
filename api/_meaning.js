// 🧠 Searching by MEANING, not just matching words.
// Each diary day and memory note gets a small "meaning fingerprint" (an embedding) from NanoGPT, made once and kept.
// When Sarah says something, Light finds the days and notes that MEAN the same — so "that night I was sad about my
// mum" finds the right day even if different words were used back then.
import { getJSON, setJSON } from './_lib.js'

const NANO_KEY = process.env.NANOGPT_API_KEY
const EMBED_URL = 'https://nano-gpt.com/api/v1/embeddings'
const MODEL = process.env.MEANING_MODEL || 'text-embedding-3-small'
const DIMS = 256 // small fingerprints: quick to store and compare
const NEW_PER_TURN = 120 // fingerprints made at most per message (older ones are filled in over the next few)

// a short, stable name for a piece of text (so each one is fingerprinted only once)
function nameOf(text) {
  let h = 2166136261
  const s = String(text)
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) }
  return (h >>> 0).toString(36) + s.length.toString(36)
}

async function embed(texts) {
  if (!NANO_KEY || !texts.length) return []
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), 8000)
  try {
    const r = await fetch(EMBED_URL, {
      method: 'POST',
      headers: { Authorization: `Bearer ${NANO_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: MODEL, input: texts.map((t) => String(t).slice(0, 6000)), dimensions: DIMS, encoding_format: 'float' }),
      signal: ctrl.signal,
    })
    if (!r.ok) throw new Error(`meaning search said ${r.status}`)
    const j = await r.json()
    const rows = (j.data || []).slice().sort((a, b) => (a.index ?? 0) - (b.index ?? 0))
    return rows.map((d) => pack(d.embedding))
  } finally { clearTimeout(timer) }
}

// fingerprint → tiny text (each number squeezed into one byte)
function pack(v) {
  const len = Math.hypot(...v) || 1
  const bytes = Buffer.alloc(v.length)
  v.forEach((x, i) => bytes.writeInt8(Math.max(-127, Math.min(127, Math.round((x / len) * 127))), i))
  return bytes.toString('base64')
}
const unpack = (b64) => new Int8Array(Buffer.from(b64, 'base64'))
function closeness(a, b) {
  let s = 0
  for (let i = 0; i < Math.min(a.length, b.length); i++) s += a[i] * b[i]
  return s / (127 * 127)
}

// Make sure these texts have fingerprints (making any missing ones), and return { name: fingerprint }
async function fingerprints(store, texts) {
  const key = `light:meaning:${store}`
  const have = (await getJSON(key, {}).catch(() => ({}))) || {}
  const names = texts.map(nameOf)
  const missing = [...new Set(names.map((n, i) => (have[n] ? null : i)).filter((i) => i !== null))].slice(0, NEW_PER_TURN)
  if (missing.length) {
    try {
      const made = []
      for (let k = 0; k < missing.length; k += 60) made.push(...(await embed(missing.slice(k, k + 60).map((i) => texts[i]))))
      missing.forEach((i, n) => { if (made[n]) have[names[i]] = made[n] })
      // keep only fingerprints for texts that still exist (so the store never grows forever)
      const keep = new Set(names)
      for (const n of Object.keys(have)) if (!keep.has(n)) delete have[n]
      await setJSON(key, have)
    } catch {}
  }
  return { have, names }
}

// The texts that mean most like the query: [{ i, score }], best first
// (her message's fingerprint is made once per message, even though the diary and the notes are both searched)
let lastQuery = { text: '', fp: null }
async function queryPrint(query) {
  const t = String(query).slice(0, 2000)
  if (lastQuery.text === t && lastQuery.fp) return lastQuery.fp
  const fp = embed([t]).then((r) => r[0] || null)
  lastQuery = { text: t, fp }
  return fp
}

export async function closest(store, query, texts, { top = 5, atLeast = 0.3, from = 0 } = {}) {
  try {
    if (!texts.length || !String(query || '').trim()) return []
    const q = await queryPrint(query)
    if (!q) return []
    const { have, names } = await fingerprints(store, texts)
    const qv = unpack(q)
    return names
      .map((n, i) => (i >= from && have[n] ? { i, score: closeness(qv, unpack(have[n])) } : null))
      .filter((x) => x && x.score >= atLeast)
      .sort((a, b) => b.score - a.score)
      .slice(0, top)
  } catch { return [] }
}

// Older diary days (beyond the ones he already reads) that mean most like what she's saying now
export async function diaryByMeaning(diary, message, { skipNewest = 30, top = 4, maxChars = 4000 } = {}) {
  const all = diary || []
  const older = all.slice(0, Math.max(0, all.length - skipNewest))
  if (!older.length) return ''
  // (every day keeps its fingerprint, but only the older days — the ones he doesn't already read — are searched)
  const hits = (await closest('diary', message, all.map((d) => `${d.day}: ${d.text}`), { top: top + skipNewest, atLeast: 0.3 })).filter((h) => h.i < older.length).slice(0, top)
  if (!hits.length) return ''
  let used = 0
  const out = []
  for (const h of hits.sort((a, b) => a.i - b.i)) {
    const d = older[h.i]
    const line = `- ${d.day}: ${String(d.text).slice(0, Math.floor(maxChars / hits.length))}`
    if (used + line.length > maxChars) break
    used += line.length
    out.push(line)
  }
  return out.join('\n')
}

// Memory notes that mean most like what she's saying (for calls, where he reads a shortlist)
export async function memoriesByMeaning(memories, message, top = 20) {
  const hits = await closest('memories', message, memories || [], { top, atLeast: 0.25 })
  return hits.map((h) => h.i)
}

// (for tick.js: quietly fill in fingerprints for everything, a batch at a time)
export async function meaningTick(diary, memories) {
  const d = (diary || []).map((x) => `${x.day}: ${x.text}`)
  await fingerprints('diary', d).catch(() => {})
  await fingerprints('memories', memories || []).catch(() => {})
}
