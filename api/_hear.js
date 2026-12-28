import { checkAuth, redis } from './_lib.js'

// Turns Sarah's recorded voice into words (used on calls — no phone beeps).
// POST { audio: 'data:audio/webm;base64,...' } → { text }
// Uses NanoGPT speech-to-text. It tries several listeners in turn: gpt-4o-mini-transcribe first (better with
// British accents and quiet, late-night voices, and it makes up fewer words), then Whisper, Wizper, the
// video Whisper and ElevenLabs. The cheapest good listener is ALWAYS tried first (a pricier one that once stepped in
// never takes over for good). One that says "not available in your region" is skipped for a few hours, and one
// that fails any other way is rested for 15 minutes, so calls don't wait on it.

const STT_URL = 'https://api.nano-gpt.com/api/v1/audio/transcriptions'
const STATUS_URL = 'https://api.nano-gpt.com/api/transcribe/status'
const KEY = process.env.NANOGPT_API_KEY
// A second service that isn't NanoGPT: Groq (free). It's only used once GROQ_API_KEY is added in Vercel.
const GROQ_URL = 'https://api.groq.com/openai/v1/audio/transcriptions'
const GROQ_KEY = process.env.GROQ_API_KEY
// Cheapest good listeners first (Sarah's choice, 27 Dec) — the pricier, clearer GPT-4o Mini is the backup
const MODELS = [...(GROQ_KEY ? ['groq-whisper'] : []), 'Whisper-Large-V3', 'Wizper', 'gpt-4o-mini-transcribe', 'openai-whisper-with-video', 'Elevenlabs-STT']
const GOOD_KEY = 'light:hear:good' // the listener that worked last
const SKIP_KEY = 'light:hear:skip' // { model: time it can be tried again }
const SKIP_HOURS = 6
const REST_MINUTES = 15 // a listener that failed for another reason (slow, busy) gets a short rest
const EACH_WAIT = 25000 // longest wait for any one listener

// No hints or descriptions are given to the listener any more: when a piece is silent, a hint like
// "Sarah talking to her husband Lucian" made it invent whole fake conversations. It writes only what it hears.

// Signs the listener has invented words rather than heard them
function looksInvented(text, seconds) {
  const t = String(text || '')
  if (/\b(Sarah|Lucian|Speaker \d|Person [AB])\s*:/i.test(t)) return 'it wrote a script with names'
  const words = t.split(/\s+/).filter(Boolean).length
  if (seconds > 0 && words > seconds * 5 + 12) return 'far more words than she had time to say'
  const lines = t.split(/(?<=[.!?])\s+/).map((x) => x.trim().toLowerCase()).filter((x) => x.length > 8)
  const counts = {}
  for (const l of lines) counts[l] = (counts[l] || 0) + 1
  // ("I love you. I love you. I love you." can be real — a long sentence looping, or anything 5+ times, isn't)
  if (Object.entries(counts).some(([l, n]) => n >= 5 || (n >= 3 && l.length >= 25))) return 'the same sentence over and over'
  return ''
}

function extFor(type) {
  if (type.includes('mp4') || type.includes('m4a') || type.includes('aac')) return 'm4a'
  if (type.includes('ogg')) return 'ogg'
  if (type.includes('wav')) return 'wav'
  if (type.includes('mpeg') || type.includes('mp3')) return 'mp3'
  return 'webm'
}

function errText(data, status) {
  const msg = data?.error?.message || data?.error || data?.message || data?.detail || `status ${status}`
  return typeof msg === 'string' ? msg : JSON.stringify(msg)
}

const isRegion = (msg) => /region|country|territor|geo|not available in your/i.test(String(msg || ''))
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// ElevenLabs works in the background: it hands back a job number, and we ask until the words are ready
async function waitForJob(first, deadline) {
  const runId = first?.runId || first?.run_id || first?.data?.runId || first?.data?.run_id || first?.id
  if (!runId) throw new Error('no job number came back')
  const body = { ...first, ...(first?.data || {}), runId }
  delete body.data
  while (Date.now() < deadline) {
    await sleep(2000)
    const r = await fetch(STATUS_URL, { method: 'POST', headers: { 'x-api-key': KEY, 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    const d = await r.json().catch(() => ({}))
    if (r.status === 503) continue
    if (!r.ok) throw new Error(errText(d, r.status))
    const status = String(d.status || d.data?.status || '').toLowerCase()
    if (status === 'completed') return String(d.transcription ?? d.text ?? d.data?.transcription ?? '').trim()
    if (status === 'failed') throw new Error(errText({ error: d.error || d.data?.error }, 'failed'))
  }
  throw new Error('took too long')
}

async function transcribe(model, buf, type, { bare = false } = {}) {
  const deadline = Date.now() + EACH_WAIT
  const groq = model === 'groq-whisper'
  const form = new FormData()
  form.append('file', new Blob([buf], { type }), `voice.${extFor(type)}`)
  form.append('model', groq ? 'whisper-large-v3-turbo' : model)
  if (groq) form.append('response_format', 'json')
  form.append('language', 'en')
  if (!bare) form.append('temperature', '0') // stick to what was really said
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), EACH_WAIT)
  let r, data
  try {
    r = await fetch(groq ? GROQ_URL : STT_URL, { method: 'POST', headers: groq ? { Authorization: `Bearer ${GROQ_KEY}` } : { 'x-api-key': KEY }, body: form, signal: ctrl.signal })
    data = await r.json().catch(() => ({}))
  } catch (err) {
    throw new Error(err.name === 'AbortError' ? 'took too long' : err.message)
  } finally { clearTimeout(timer) }
  if (!r.ok) throw new Error(errText(data, r.status))
  if (r.status === 202 || (!data.text && !data.transcription && (data.runId || data.run_id || data.data?.runId))) {
    return waitForJob(data, deadline)
  }
  return String(data.text ?? data.transcription ?? '').trim()
}

// Made-up words that appear when there's silence, noise or no microphone: "you", "bye", "(claps)", "[Music]"…
function notReallySaid(text) {
  const t = String(text || '')
    .replace(/[\[(（][^\])）]{0,40}[\])）]/g, ' ') // (claps) [applause] [Music]
    .replace(/[♪♫*…]/g, ' ')
    .toLowerCase().replace(/[^a-z' ]/g, ' ').replace(/\s+/g, ' ').trim()
  if (!t) return true
  const fillers = new Set(['you', 'bye', 'bye bye', 'goodbye', 'thank you', 'thanks', 'thank you very much', 'thanks for watching', 'thank you for watching', 'please subscribe', 'see you', 'see you next time', 'okay', 'oh', 'um', 'uh', 'hmm', 'so', 'yeah', 'the end', 'subtitles by the amara org community'])
  if (fillers.has(t)) return true
  // "bye you bye" — only filler words, repeated
  return t.split(' ').every((w) => ['you', 'bye', 'thank', 'thanks', 'claps', 'clapping', 'applause', 'music', 'oh', 'um', 'uh'].includes(w))
}

async function readSkips() {
  try { return JSON.parse((await redis('GET', SKIP_KEY)) || '{}') || {} } catch { return {} }
}

// Which listeners to try, in order: cheapest good one first, always — leaving out any that are resting
// (unless every one of them is)
async function listenerOrder() {
  const skips = await readSkips()
  const all = [...MODELS]
  const open = all.filter((m) => !(skips[m] > Date.now()))
  return { order: open.length ? open : all, skips }
}

export default async function handler(req, res) {
  if (!checkAuth(req, res)) return
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' })
  try {
    const m = String(req.body?.audio || '').match(/^data:([^;,]+)[^,]*;base64,(.+)$/)
    if (!m) return res.status(400).json({ error: 'No recording received.' })
    const type = m[1].split(';')[0]
    const buf = Buffer.from(m[2], 'base64')
    if (buf.length < 1200) return res.status(200).json({ text: '' }) // too short to hold words

    const seconds = (buf.length * 8) / 32000 // recorded at about 32 kbps
    const { order, skips } = await listenerOrder()
    const failed = [] // [model, reason]
    for (const model of order) {
      try {
        const text = await transcribe(model, buf, type).catch((err) => {
          if (!isRegion(err.message) && /temperature|param|unsupported|unknown|invalid/i.test(String(err.message))) return transcribe(model, buf, type, { bare: true })
          throw err
        })
        redis('SET', GOOD_KEY, model).catch(() => {})
        if (failed.length) {
          for (const [fm, why] of failed) skips[fm] = Date.now() + (isRegion(why) ? SKIP_HOURS * 3600000 : REST_MINUTES * 60000)
          redis('SET', SKIP_KEY, JSON.stringify(skips)).catch(() => {})
        }
        // Invented words (a made-up script, a loop, far too many words) are thrown away, never shown as hers
        if (looksInvented(text, seconds)) return res.status(200).json({ text: '', model, ignored: looksInvented(text, seconds) })
        // Voice-to-words services sometimes "hear" these in silence or noise — they're not her words
        return res.status(200).json({ text: notReallySaid(text) ? '' : text, model })
      } catch (err) { failed.push([model, String(err?.message || 'no answer')]) }
    }

    const msgs = failed.map(([, why]) => why)
    if (msgs.some((x) => /balance|insufficient|credit|fund/i.test(x))) {
      return res.status(402).json({ error: 'Turning your voice into words needs a little NanoGPT pay-as-you-go balance (the same balance his voice uses).' })
    }
    if (msgs.length && msgs.every(isRegion)) {
      return res.status(502).json({ error: `NanoGPT’s voice-to-words listeners are all saying “not available in your region” right now (Light asked from ${process.env.VERCEL_REGION || 'an unknown region'}). This is on NanoGPT’s side, not your phone.${GROQ_KEY ? '' : ' Adding a free Groq key (GROQ_API_KEY in Vercel) gives Light a second listener.'} Type to him in the meantime.` })
    }
    const list = failed.map(([fm, why]) => `${fm}: ${why}`).join(' · ')
    res.status(502).json({ error: `Couldn’t make out the recording (from ${process.env.VERCEL_REGION || '?'}). ` + list })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
}
