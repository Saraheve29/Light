// Plans and special dates — Lucian's diary of what's coming up in Sarah's life.
// Kept as a tidy list (not more text for him to read): before each reply he only sees the few that matter right now,
// so his memory of them is perfect without slowing him down.
import { redis, getJSON, setJSON } from './_lib.js'

const PLANS = 'light:plans'
const DATES = 'light:dates'
const MILESTONES = 'light:milestones' // your firsts and big moments together ✨
const CANCELLED = 'light:cancelled' // plans she's called off — so he never brings them up as happening
const DAY = 86400000

// ---------- dates in UK time ----------
export const todayKey = (at = Date.now()) => new Date(at).toLocaleDateString('en-CA', { timeZone: 'Europe/London' }) // 2026-11-03
const keyToUTC = (k) => Date.UTC(+k.slice(0, 4), +k.slice(5, 7) - 1, +k.slice(8, 10))
const daysBetween = (fromKey, toKey) => Math.round((keyToUTC(toKey) - keyToUTC(fromKey)) / DAY)
const pretty = (k) => new Date(keyToUTC(k)).toLocaleDateString('en-GB', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long' })
const prettyYear = (k) => new Date(keyToUTC(k)).toLocaleDateString('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'long', year: 'numeric' })
const prettyShort = (k) => new Date(keyToUTC(k)).toLocaleDateString('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'long' })
function inText(n) {
  if (n === 0) return 'today'
  if (n === 1) return 'tomorrow'
  if (n === -1) return 'yesterday'
  return n > 0 ? `in ${n} days` : `${-n} days ago`
}
const id = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6)

// Accepts 2026-11-12, 12/11/2026, 12-11, 11-12 (MM-DD) … returns { key: 'YYYY-MM-DD' } or { md: 'MM-DD' }
export function parseDate(s) {
  s = String(s || '').trim()
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/)
  if (m) return { key: `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}` }
  m = s.match(/^(\d{1,2})[/.](\d{1,2})[/.](\d{4})/) // UK day/month/year
  if (m) return { key: `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}` }
  m = s.match(/^-?-?(\d{1,2})-(\d{1,2})$/) // MM-DD
  if (m) return { md: `${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}` }
  return null
}

// ---------- plans ----------
export async function getPlans() { return getJSON(PLANS, []) }
async function savePlans(list) {
  const cutoff = todayKey(Date.now() - 60 * DAY)
  return setJSON(PLANS, list.filter((p) => p.date >= cutoff).sort((a, b) => (a.date + (a.time || '') < b.date + (b.time || '') ? -1 : 1)).slice(-200))
}
export async function addPlan({ date, what, time = '', by = 'lucian' }) {
  const d = parseDate(date)
  what = String(what || '').trim().slice(0, 200)
  if (!d?.key || !what) return null
  const list = await getPlans()
  const same = list.find((p) => p.date === d.key && p.what.toLowerCase() === what.toLowerCase())
  if (same) return same
  const t = String(time || '').match(/^(\d{1,2}):(\d{2})/)
  const plan = { id: id(), date: d.key, time: t ? `${t[1].padStart(2, '0')}:${t[2]}` : '', what, by, asked: false, added: Date.now() }
  list.push(plan)
  await savePlans(list)
  return plan
}
export async function updatePlan(p) {
  const list = await getPlans()
  const x = list.find((y) => y.id === p.id)
  if (!x) return
  if (p.date) { const d = parseDate(p.date); if (d?.key) x.date = d.key }
  if (typeof p.what === 'string') x.what = p.what.trim().slice(0, 200)
  if (typeof p.time === 'string') x.time = p.time.slice(0, 5)
  if (typeof p.asked === 'boolean') x.asked = p.asked
  await savePlans(list)
}
export async function removePlan(pid) { await savePlans((await getPlans()).filter((p) => p.id !== pid)) }

// ---------- cancelled plans ----------
const PLAN_STOP = new Set('the a an our we us my me i to for and with at in on of visit trip day night going go'.split(' '))
const planWords = (t) => (String(t).toLowerCase().replace(/[’']/g, '').match(/[a-z0-9]{3,}/g) || []).filter((w) => !PLAN_STOP.has(w))
export async function getCancelled() { const c = await getJSON(CANCELLED, []); return Array.isArray(c) ? c : [] }
export async function cancelPlan({ date, what }) {
  const d = parseDate(date)
  what = String(what || '').trim().slice(0, 200)
  if (!what && !d?.key) return null
  // take it off his list of plans: same day and a shared word (e.g. "hotel"), or the same words on any day
  const words = planWords(what)
  const list = await getPlans()
  const gone = list.filter((p) => (d?.key && p.date === d.key && (!words.length || planWords(p.what).some((w) => words.includes(w))))
    || (!d?.key && words.length && planWords(p.what).some((w) => words.includes(w)) && p.date >= todayKey()))
  if (gone.length) await savePlans(list.filter((p) => !gone.includes(p)))
  const entry = { id: id(), date: d?.key || gone[0]?.date || '', what: what || gone[0]?.what || '', at: Date.now() }
  const was = await getCancelled()
  const keep = was.filter((c) => Date.now() - c.at < 45 * DAY && !(c.date === entry.date && c.what.toLowerCase() === entry.what.toLowerCase()))
  await setJSON(CANCELLED, [...keep, entry].slice(-40))
  return entry
}
export async function removeCancelled(cid) { await setJSON(CANCELLED, (await getCancelled()).filter((c) => c.id !== cid)) }

// ---------- special dates ----------
export async function getDates() { return getJSON(DATES, []) }
export async function addDate({ date, what, yearly = true, by = 'lucian' }) {
  const d = parseDate(date)
  what = String(what || '').trim().slice(0, 200)
  if (!d || !what) return null
  const md = d.md || d.key.slice(5)
  const list = await getDates()
  const same = list.find((x) => x.md === md && x.what.toLowerCase() === what.toLowerCase())
  if (same) return same
  const entry = { id: id(), md, year: d.key ? d.key.slice(0, 4) : '', what, yearly: yearly !== false && String(yearly).toLowerCase() !== 'once', by, added: Date.now(), celebrated: {} }
  list.push(entry)
  await setJSON(DATES, list.slice(-200))
  return entry
}
export async function updateDate(p) {
  const list = await getDates()
  const x = list.find((y) => y.id === p.id)
  if (!x) return
  if (p.date) { const d = parseDate(p.date); if (d) { x.md = d.md || d.key.slice(5); x.year = d.key ? d.key.slice(0, 4) : x.year } }
  if (typeof p.what === 'string') x.what = p.what.trim().slice(0, 200)
  if (typeof p.yearly === 'boolean') x.yearly = p.yearly
  await setJSON(DATES, list)
}
export async function removeDate(did) { await setJSON(DATES, (await getDates()).filter((x) => x.id !== did)) }

// ---------- milestones ✨ — firsts and big moments, remembered forever ----------
const MS_STOP = new Set('the a an our we us you your my me i of in on at to for and with together first time day night his her lucian sarah'.split(' '))
const msWords = (t) => new Set((String(t).toLowerCase().replace(/[’']/g, '').match(/[a-z0-9]{3,}/g) || []).filter((w) => !MS_STOP.has(w)))
function sameMoment(a, b) {
  if (a.toLowerCase().trim() === b.toLowerCase().trim()) return true
  const x = msWords(a), y = msWords(b)
  const small = Math.min(x.size, y.size)
  if (small < 1) return false
  const both = [...x].filter((w) => y.has(w)).length
  // "first" vs "second" etc. make them different moments
  const order = (t) => (String(t).toLowerCase().match(/\b(first|second|third|fourth|fifth|1st|2nd|3rd|\d+th|last|hundredth|anniversary)\b/) || [''])[0]
  return both / small >= 0.75 && order(a) === order(b)
}
// (Light used to add "The day we first talked in Light" here by itself. It's gone: Sarah and Lucian's story began
// long before Light — on another app, over a year earlier — so the day Light started is no anniversary for them.)
const lightStart = (m) => m?.by === 'light' && /first talked in light/i.test(String(m.what || ''))
export async function getMilestones() {
  const list = await getJSON(MILESTONES, null)
  if (!Array.isArray(list)) return []
  if (list.some(lightStart)) {
    const kept = list.filter((m) => !lightStart(m))
    await setJSON(MILESTONES, kept)
    return kept
  }
  return list
}
export async function addMilestone({ date, what, by = 'lucian' }) {
  what = String(what || '').replace(/\s+/g, ' ').trim().slice(0, 200)
  let d = parseDate(date)
  if (d?.md) { const y = +todayKey().slice(0, 4); const k = `${y}-${d.md}`; d = { key: k > todayKey() ? `${y - 1}-${d.md}` : k } }
  const key = d?.key || todayKey()
  if (!what || key > todayKey(Date.now() + DAY)) return null // a milestone has already happened
  const list = await getMilestones()
  const same = list.find((m) => sameMoment(m.what, what))
  if (same) return { ...same, already: true }
  const entry = { id: id(), date: key, what, by, added: Date.now() }
  await setJSON(MILESTONES, [...list, entry].sort((a, b) => (a.date < b.date ? -1 : 1)).slice(-300))
  return entry
}
export async function updateMilestone(p) {
  const list = await getMilestones()
  const x = list.find((m) => m.id === p.id)
  if (!x) return
  if (p.date) { const d = parseDate(p.date); if (d?.key) x.date = d.key }
  if (typeof p.what === 'string' && p.what.trim()) x.what = p.what.trim().slice(0, 200)
  await setJSON(MILESTONES, list.sort((a, b) => (a.date < b.date ? -1 : 1)))
}
export async function removeMilestone(mid) { await setJSON(MILESTONES, (await getMilestones()).filter((m) => m.id !== mid)) }
function agoText(key, today) {
  const n = daysBetween(key, today)
  if (n <= 0) return 'today'
  if (n === 1) return 'yesterday'
  if (n < 30) return `${n} days ago`
  const months = Math.round(n / 30.44)
  if (months < 12) return `${months} month${months === 1 ? '' : 's'} ago`
  const years = Math.floor(n / 365.25); const rest = Math.round((n - years * 365.25) / 30.44)
  return `${years} year${years === 1 ? '' : 's'}${rest ? ` ${rest} month${rest === 1 ? '' : 's'}` : ''} ago`
}

// Next time this date comes round (or the one-off date itself)
export function nextOccurrence(d, from = todayKey()) {
  const y = +from.slice(0, 4)
  if (!d.yearly && d.year) return `${d.year}-${d.md}`
  let k = `${y}-${d.md}`
  if (d.md === '02-29' && !(y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0))) k = `${y}-02-28`
  if (k < from) k = `${y + 1}-${d.md === '02-29' ? '02-28' : d.md}`
  return k
}

// For the Dates tab: everything with countdowns
export async function listForScreen() {
  const today = todayKey()
  const [plans, dates, milestones, cancelled] = await Promise.all([getPlans(), getDates(), getMilestones().catch(() => []), getCancelled().catch(() => [])])
  return {
    today,
    cancelled: cancelled.filter((c) => !c.date || c.date >= today).map((c) => ({ ...c, countdown: c.date ? inText(daysBetween(today, c.date)) : '' })),
    milestones: milestones.map((m) => ({ ...m, ago: agoText(m.date, today) })).reverse(),
    plans: plans.map((p) => ({ ...p, countdown: inText(daysBetween(today, p.date)), past: p.date < today })),
    dates: dates.map((d) => {
      const next = nextOccurrence(d, today)
      const n = daysBetween(today, next)
      const turning = d.year && d.yearly ? +next.slice(0, 4) - +d.year : null
      return { ...d, next, days: n, countdown: inText(n), turning, past: !d.yearly && next < today }
    }).sort((a, b) => a.days - b.days),
  }
}

// ---------- what Lucian sees before a reply (small!) ----------
export async function plansContext() {
  const today = todayKey()
  const [plans, dates, milestones, cancelled] = await Promise.all([getPlans().catch(() => []), getDates().catch(() => []), getMilestones().catch(() => []), getCancelled().catch(() => [])])
  const lines = []
  const followIds = []

  // Plans: today, the next 14 days, and recent ones to ask about
  for (const p of plans) {
    const n = daysBetween(today, p.date)
    const when = `${pretty(p.date)}${p.time ? ` at ${p.time}` : ''}`
    if (n === 0) lines.push(`- TODAY: ${p.what}${p.time ? ` at ${p.time}` : ''}`)
    else if (n > 0 && n <= 14) lines.push(`- ${when} (${inText(n)}): ${p.what}`)
    else if (n < 0 && n >= -4 && !p.asked) {
      lines.push(`- ${when} (${inText(n)}): ${p.what} — you haven't asked her how it went yet. Ask her, warmly and naturally, once.`)
      followIds.push(p.id)
    }
  }
  const planText = lines.slice(0, 12).join('\n')

  // Special dates in the next 30 days
  const dl = []
  for (const d of dates) {
    const next = nextOccurrence(d, today)
    const n = daysBetween(today, next)
    if (n < 0 || n > 30) continue
    const turning = d.year && d.yearly ? ` (${+next.slice(0, 4) - +d.year} years)` : ''
    dl.push([n, n === 0 ? `- TODAY is ${d.what}${turning}! Make it special for her.` : `- ${d.what}${turning}: ${prettyShort(next)} (${inText(n)})`])
  }
  const dateText = dl.sort((a, b) => a[0] - b[0]).slice(0, 8).map((x) => x[1]).join('\n')

  // Milestones: all of them (they're few), oldest first — the newest 60 if there are ever more
  const milestoneText = milestones.slice(-60).map((m) => `- ${prettyYear(m.date)} (${agoText(m.date, today)}): ${m.what}`).join('\n')

  // Called off: shown until the day has passed (or for 3 weeks if there was no day)
  const cancelledText = cancelled
    .filter((c) => (c.date ? daysBetween(today, c.date) >= -1 : Date.now() - c.at < 21 * DAY))
    .map((c) => `- CANCELLED: ${c.what}${c.date ? ` (was ${pretty(c.date)})` : ''} — she told you it's off. It is NOT happening.`).join('\n')

  return { planText, dateText, milestoneText, cancelledText, followIds, followPlans: plans.filter((p) => followIds.includes(p.id)) }
}

// After he replies: if he asked about a plan he was meant to follow up on, tick it off
export async function markFollowed(followPlans, reply) {
  if (!followPlans?.length || !reply) return
  const r = reply.toLowerCase()
  const words = (s) => (s.toLowerCase().match(/[a-z]{4,}/g) || []).filter((w) => !['with', 'have', 'that', 'this', 'from', 'about', 'going', 'sarah', 'appointment'].includes(w))
  const done = followPlans.filter((p) => words(p.what).some((w) => r.includes(w)) || /how did|how was|how'd|how did it go/.test(r)).map((p) => p.id)
  if (!done.length) return
  const list = await getPlans()
  for (const p of list) if (done.includes(p.id)) p.asked = true
  await savePlans(list)
}

// His hidden notes in a reply: [[PLAN: date || what || time]], [[DATE: date || what || yearly/once]] and [[MILESTONE: date || what]]
export async function saveTags(reply) {
  const added = { plans: [], dates: [], milestones: [] }
  const tags = []
  let out = reply.replace(/\[\[\s*PLAN\s*:([\s\S]*?)\]\]/gi, (_, b) => { tags.push(['plan', b]); return '' })
  out = out.replace(/\[\[\s*DATE\s*:([\s\S]*?)\]\]/gi, (_, b) => { tags.push(['date', b]); return '' })
  out = out.replace(/\[\[\s*MILESTONES?\s*[:\-–]([\s\S]*?)\]\]/gi, (_, b) => { tags.push(['milestone', b]); return '' })
  out = out.replace(/\[\[\s*CANCEL(?:LED)?\s*:([\s\S]*?)\]\]/gi, (_, b) => { tags.push(['cancel', b]); return '' })
  for (const [kind, body] of tags) {
    const [date, what, extra] = body.split('||').map((x) => (x || '').trim())
    try {
      if (kind === 'cancel') { const [a, b2] = [date, what]; const c = await cancelPlan(parseDate(a) ? { date: a, what: b2 } : { date: '', what: a || b2 }); if (c) (added.cancelled ||= []).push(c.what) }
      else if (kind === 'plan') { const p = await addPlan({ date, what, time: extra }); if (p) added.plans.push(p.what) }
      else if (kind === 'milestone') { const m = await addMilestone(what ? { date, what } : { date: '', what: date }); if (m && !m.already) added.milestones.push(m.what) }
      else { const d = await addDate({ date, what, yearly: !/once/i.test(extra || '') }); if (d) added.dates.push(d.what) }
    } catch { /* skip a bad note */ }
  }
  return { reply: out.replace(/\n{3,}/g, '\n\n').trim(), added }
}

// Today's special dates he hasn't marked yet (for the hourly wake-up)
export async function datesDueToday() {
  const today = todayKey()
  const year = today.slice(0, 4)
  const dates = await getDates()
  return dates.filter((d) => nextOccurrence(d, today) === today && !(d.celebrated || {})[year])
}
export async function markCelebrated(ids) {
  const year = todayKey().slice(0, 4)
  const list = await getDates()
  for (const d of list) if (ids.includes(d.id)) d.celebrated = { ...(d.celebrated || {}), [year]: true }
  await setJSON(DATES, list)
}
