// Lucian's realistic voice, via NanoGPT text-to-speech (same service as Light).
// POST { text, voice, speed } -> { audio: "data:audio/...;base64,..." }
// Uses Kokoro (open-source, natural, no content restrictions) by default.
// Needs NANOGPT_API_KEY set in Vercel's environment variables.

const TTS_URL = 'https://api.nano-gpt.com/api/tts'
const STATUS_URL = 'https://api.nano-gpt.com/api/tts/status'
const KEY = process.env.NANOGPT_API_KEY
const MODEL = 'Kokoro-82m'

// Only speak real words: drop *actions*, [[codes]], emoji and stray symbols.
function speakable(text) {
  return String(text || '')
    .replace(/\[\[[\s\S]*?\]\]/g, ' ')
    .replace(/\*[^*\n]{1,200}\*/g, ' ')
    .replace(/https?:\/\/[^\s)]+/g, 'the link')
    .replace(/[\p{Extended_Pictographic}\u{FE0F}\u{200D}]/gu, '')
    .replace(/[_#>~`|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 3800)
}

async function fetchAudio(url) {
  const r = await fetch(url)
  if (!r.ok) throw new Error('Could not download his voice.')
  const type = r.headers.get('content-type') || 'audio/mpeg'
  const buf = Buffer.from(await r.arrayBuffer())
  return 'data:' + type + ';base64,' + buf.toString('base64')
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' })
  if (!KEY) return res.status(500).json({ error: 'NANOGPT_API_KEY is not set in Vercel.' })
  try {
    const words = speakable((req.body || {}).text)
    if (!words) return res.status(200).json({ audio: null })
    const voice = String((req.body || {}).voice || 'bm_george').slice(0, 40)
    const speed = Math.min(1.6, Math.max(0.6, Number((req.body || {}).speed) || 1))

    const r = await fetch(TTS_URL, {
      method: 'POST',
      headers: { 'x-api-key': KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: words, model: MODEL, voice: voice, speed: speed }),
    })
    const type = r.headers.get('content-type') || ''

    // Some voices send the audio straight back
    if (r.ok && type.startsWith('audio/')) {
      const buf = Buffer.from(await r.arrayBuffer())
      return res.status(200).json({ audio: 'data:' + type + ';base64,' + buf.toString('base64') })
    }

    const data = await r.json().catch(() => ({}))
    if (!r.ok && r.status !== 202) {
      const msg = data.error && data.error.message ? data.error.message : (data.error || data.message || ('status ' + r.status))
      return res.status(500).json({ error: typeof msg === 'string' ? msg : JSON.stringify(msg) })
    }
    if (data.audioUrl) {
      return res.status(200).json({ audio: await fetchAudio(data.audioUrl) })
    }
    // Queued jobs: poll for the result
    if (data.runId) {
      for (let i = 0; i < 30; i++) {
        await new Promise((x) => setTimeout(x, 800))
        const s = await fetch(STATUS_URL + '?runId=' + encodeURIComponent(data.runId) + '&model=' + encodeURIComponent(data.model || MODEL), { headers: { 'x-api-key': KEY } })
        const st = await s.json().catch(() => ({}))
        if (st.status === 'completed' && st.audioUrl) return res.status(200).json({ audio: await fetchAudio(st.audioUrl) })
        if (st.status === 'error') return res.status(500).json({ error: st.error || 'The voice service had a problem.' })
      }
      return res.status(500).json({ error: 'His voice took too long.' })
    }
    return res.status(500).json({ error: 'The voice service sent something unexpected.' })
  } catch (err) {
    return res.status(500).json({ error: err.message })
  }
}
