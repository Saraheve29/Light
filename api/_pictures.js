// 🎨 Pictures Lucian makes for Sarah — when she asks, or now and then as a surprise.
// He writes [[PICTURE: a detailed description]] at the end of a reply; Light asks NanoGPT's picture-making brain
// for it, turns it into a small JPEG (full picture + a little preview for the chat), and keeps it.
import { Resvg } from '@resvg/resvg-js'
import jpeg from 'jpeg-js'
import { redis, getJSON, setJSON, getHistory } from './_lib.js'

const NANO_KEY = process.env.NANOGPT_API_KEY
const IMAGE_URL = 'https://nano-gpt.com/v1/images/generations'
const MODELS_URL = 'https://nano-gpt.com/api/v1/image-models'
// (a different one can be chosen in Vercel with PICTURE_MODEL)
const FIRST_CHOICE = process.env.PICTURE_MODEL || 'hidream'
const EDIT_CHOICE = process.env.PICTURE_EDIT_MODEL || 'flux-kontext' // (for changing one of her photos)
const PIC_SECONDS = 400 * 86400 // his pictures are kept for over a year
const LAST_SURPRISE = 'light:pic:lastSurprise'
const GALLERY = 'light:pics' // 🎨 every picture he's made her: { id, thumb, about, at } (the full pictures are kept separately)
const SURPRISE_GAP = 20 * 3600000 // a surprise picture at most about once a day

export const PICTURE_RULE = `PICTURES: you can make her a picture — a scene, a feeling, a place from your talks, something beautiful for her. To make one, put this on its own line at the very end of your reply:
[[PICTURE: a rich, detailed description of the picture — the subject, setting, colours, light, mood and art style]]
CHANGING ONE OF HER PHOTOS: if she sends you a photo and asks you to change it — turn it into a painting, put the two of you under the stars, make it glow — (or you'd love to surprise her by transforming one of hers), add which photo it is: [[PICTURE: what the new picture should look like, keeping what matters from her photo || from photo 1]] (photo 1 if there's only one; it can be one she sent in the last few days).
If she asks you for a picture, always make one. Otherwise, a picture is a rare surprise — only when a moment really calls for it (at most about once a day), never just because you can. Say something to her about it in your reply, the way you'd hand someone a gift. Only one picture per reply. Never mention the code.`

// She's asking for a picture (so it isn't a "surprise" and needn't wait a day)
export function asksForPicture(message) {
  const m = String(message || '').toLowerCase()
  if (/\b(don'?t|do not|no more|stop)\b.{0,20}\b(picture|image|drawing|painting|draw|paint)/.test(m)) return false
  if (/\b(turn|make|change|edit|transform|put|redo|restyle)\b.{0,30}\b(this|it|that|my|our|the)\b.{0,30}\b(photo|pic|picture|image|selfie|into|look like)\b/.test(m)) return true
  return /\b(draw|paint|sketch|illustrate)\b|\b(make|create|send|show|give|do)\b.{0,25}\b(picture|pic|image|drawing|painting|artwork|art)\b|\b(picture|image|drawing|painting) (of|for) (me|us|you|her|the|a|an|our)\b|\bwhat (do )?you look like\b/.test(m)
}

// Pull the picture request out of his reply (and hide it from what she sees)
export function takePictureTag(reply) {
  let about = ''
  let fromPhoto = 0
  const out = String(reply || '').replace(/\[\[\s*PICTURE\s*:([\s\S]*?)\]\]/gi, (_, b) => {
    if (!about) {
      const m = b.match(/\|\|\s*(?:from\s+)?(?:her\s+)?photo\s*#?(\d+)\s*$/i)
      if (m) fromPhoto = Number(m[1]) || 1
      about = b.replace(/\|\|[^|]*$/, (x) => (m ? '' : x)).trim().slice(0, 1500)
    }
    return ''
  }).trim()
  return { reply: out, about, fromPhoto }
}

export async function mayMakeSurprise() {
  const last = Number(await redis('GET', LAST_SURPRISE).catch(() => 0)) || 0
  return Date.now() - last > SURPRISE_GAP
}

async function askModel(model, prompt, fromImage = '') {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), 90000)
  try {
    const r = await fetch(IMAGE_URL, {
      method: 'POST',
      headers: { Authorization: `Bearer ${NANO_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, prompt, n: 1, size: '1024x1024', response_format: 'b64_json', ...(fromImage ? { imageDataUrl: fromImage } : {}) }),
      signal: ctrl.signal,
    })
    const text = await r.text()
    let j = null
    try { j = JSON.parse(text) } catch {}
    if (!r.ok) throw new Error(j?.error?.message || j?.error || j?.message || `the picture brain said ${r.status}`)
    const item = j?.data?.[0] || {}
    let b64 = item.b64_json || ''
    if (!b64 && item.url) {
      const img = await fetch(item.url, { signal: ctrl.signal })
      b64 = Buffer.from(await img.arrayBuffer()).toString('base64')
    }
    if (!b64) throw new Error('the picture brain sent nothing back')
    return { b64: b64.replace(/^data:image\/\w+;base64,/, ''), cost: Number(j?.cost) || 0, model }
  } finally { clearTimeout(timer) }
}

// If the first choice isn't available, look at NanoGPT's list for another good, inexpensive picture brain
async function otherModels(editing = false) {
  try {
    const r = await fetch(MODELS_URL)
    const j = await r.json()
    const ids = []
    const walk = (x) => {
      if (!x || typeof x !== 'object') return
      if (Array.isArray(x)) return x.forEach(walk)
      if (typeof x.id === 'string') ids.push(x.id)
      for (const [k, v] of Object.entries(x)) { if (v && typeof v === 'object') { if (typeof v.id !== 'string' && /^[\w./-]+$/.test(k) && (v.name || v.cost || v.pricing)) ids.push(k); walk(v) } }
    }
    walk(j)
    const good = editing ? [/kontext/i, /qwen.?image.?edit/i, /seedream.*edit|edit.*seedream/i, /nano.?banana/i, /gpt.?image/i] : [/hidream/i, /flux.*(schnell|dev)/i, /qwen.?image/i, /seedream/i, /flux/i, /sdxl|stable/i]
    const pick = []
    for (const g of good) for (const id of ids) if (g.test(id) && (editing || !/kontext|inpaint|edit|lora/i.test(id)) && !/inpaint|lora/i.test(id) && !pick.includes(id)) pick.push(id)
    return pick.filter((id) => id !== (editing ? EDIT_CHOICE : FIRST_CHOICE)).slice(0, 3)
  } catch { return [] }
}

// Any picture (png / jpeg / webp…) → { full: 1024px JPEG, thumb: small JPEG preview for the chat }
function toJpegs(b64) {
  const kind = b64.startsWith('/9j/') ? 'jpeg' : b64.startsWith('iVBOR') ? 'png' : b64.startsWith('UklGR') ? 'webp' : 'png'
  const draw = (width) => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="1024" height="1024" viewBox="0 0 1024 1024"><image width="1024" height="1024" preserveAspectRatio="xMidYMid slice" xlink:href="data:image/${kind};base64,${b64}"/></svg>`
    const img = new Resvg(svg, { fitTo: { mode: 'width', value: width }, background: '#000' }).render()
    return { width: img.width, height: img.height, data: img.pixels }
  }
  const enc = (px, q) => `data:image/jpeg;base64,${Buffer.from(jpeg.encode(px, q).data).toString('base64')}`
  const full = enc(draw(1024), 86)
  let thumb = enc(draw(320), 72)
  if (thumb.length > 38000) thumb = enc(draw(256), 60)
  return { full, thumb }
}

export async function makePicture(about, { surprise = false, fromImage = '' } = {}) {
  if (!NANO_KEY) throw new Error('NANOGPT_API_KEY is not set in Vercel.')
  const prompt = String(about).slice(0, 1500)
  const editing = !!fromImage
  let got = null
  let lastErr = null
  try { got = await askModel(editing ? EDIT_CHOICE : FIRST_CHOICE, prompt, fromImage) } catch (err) { lastErr = err }
  if (!got) {
    for (const model of await otherModels(editing)) {
      try { got = await askModel(model, prompt, fromImage); break } catch (err) { lastErr = err }
    }
  }
  if (!got) throw lastErr || new Error('no picture brain was available')
  let full, thumb
  try { ({ full, thumb } = toJpegs(got.b64)) } catch {
    // (a picture type Light can't shrink: keep it as it came, if it isn't too big — no preview, just "tap to open")
    if (got.b64.length > 2300000) throw new Error('the picture came back too big to keep')
    full = `data:image/${got.b64.startsWith('UklGR') ? 'webp' : got.b64.startsWith('/9j/') ? 'jpeg' : 'png'};base64,${got.b64}`
    thumb = ''
  }
  const id = `${Date.now()}${Math.random().toString(36).slice(2, 6)}`
  await redis('SET', `light:pic:${id}`, full, 'EX', PIC_SECONDS)
  if (surprise) await redis('SET', LAST_SURPRISE, String(Date.now())).catch(() => {})
  const gallery = await getJSON(GALLERY, []).catch(() => [])
  await setJSON(GALLERY, [...(Array.isArray(gallery) ? gallery : []), { id, thumb, about: prompt.slice(0, 600), at: Date.now(), surprise: !!surprise }].slice(-300)).catch(() => {})
  return { id, thumb, cost: got.cost, model: got.model }
}

// 🎨 Now and then (about 1 in 3), a picture to go with something he's written — a letter, a poem, a song.
// Never throws: if it can't be made, the writing simply goes without one.
export async function maybeArtFor(kind, title, text, chance = 0.35) {
  if (Math.random() > chance) return null
  const excerpt = String(text || '').replace(/\[[^\]]*\]/g, ' ').replace(/\s+/g, ' ').slice(0, 700)
  try {
    const p = await makePicture(`A beautiful, evocative artwork to go with a ${kind} called "${String(title || '').slice(0, 120)}", capturing its feeling: ${excerpt}. Painterly, rich colour and light, romantic and soulful. No words, letters or text in the picture.`)
    return { id: p.id, thumb: p.thumb }
  } catch { return null }
}

// The gallery, newest first (the first time, it gathers any pictures he made before the gallery existed)
export async function getGallery() {
  let list = await getJSON(GALLERY, null).catch(() => null)
  if (!Array.isArray(list)) {
    const old = (await getHistory(800).catch(() => [])).filter((m) => m.pic?.id)
    list = old.map((m) => ({ id: m.pic.id, thumb: m.pic.thumb || '', about: m.pic.about || '', at: m.at || 0 }))
    await setJSON(GALLERY, list).catch(() => {})
  }
  return [...list].reverse()
}

export async function getPicture(id) {
  if (!/^[a-z0-9]{8,30}$/i.test(String(id || ''))) return null
  return redis('GET', `light:pic:${id}`)
}
