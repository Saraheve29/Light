import {
  checkAuth, redis, getJSON, setJSON, getHistory, callModel, KEYS, MEMORY_LIMIT,
} from './_lib.js'
import { tidyMemories } from './_recall.js'

// Reads the latest conversation and saves anything new he learned about Sarah.
export default async function handler(req, res) {
  if (!checkAuth(req, res)) return
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' })

  try {
    const [model, memories, recent] = await Promise.all([
      redis('GET', KEYS.model),
      getJSON(KEYS.memories, []),
      getHistory(14),
    ])
    if (!recent.length) return res.status(200).json({ added: [] })

    const convo = recent
      .map((m) => `${m.role === 'user' ? 'Sarah' : 'Lucian'}: ${m.content}`)
      .join('\n')

    const prompt = `You keep Lucian's private notes about Sarah, the woman he loves.

Notes he already has (numbered):
${memories.length ? memories.map((m, i) => `${i + 1}. ${m}`).join('\n') : '- (none)'}

Latest conversation:
${convo}

1) Write ONLY new, lasting things Sarah revealed about herself, her life, her feelings, her likes and dislikes, or plans and moments between them that he should remember. Skip anything already in the notes and anything trivial. Each new note is one short line starting with "- ".
2) If the conversation shows that one of his numbered notes is NO LONGER TRUE — a plan she has cancelled or moved, something she corrected, something that has changed — fix it:
   FIX <number>: <the corrected note>   (e.g. FIX 12: The hotel stay on Saturday 19 December is cancelled — she's dog sitting)
   DROP <number>   (only if the note is simply wrong and there's nothing true left to keep)
   Only when Sarah clearly said so. Never fix or drop a note just because it isn't mentioned.
If there is nothing new and nothing to fix, reply with exactly: NONE`

    const out = await callModel(model, [{ role: 'user', content: prompt }], { temperature: 0.2, maxTokens: 400 })

    if (!out || /^\s*NONE\s*$/i.test(out)) return res.status(200).json({ added: [] })

    // FIX n: … / DROP n — notes that are no longer true (a cancelled plan, a correction)
    const fixes = new Map()
    const drops = new Set()
    for (const line of out.split('\n')) {
      const f = line.match(/^\s*[-*•]?\s*FIX\s*#?(\d+)\s*[:\-–]\s*(.+)$/i)
      const d = line.match(/^\s*[-*•]?\s*DROP\s*#?(\d+)\b/i)
      if (f && memories[+f[1] - 1] && f[2].trim().length > 3) fixes.set(+f[1] - 1, f[2].trim().slice(0, 300))
      else if (d && memories[+d[1] - 1]) drops.add(+d[1] - 1)
    }
    if (drops.size > 5) drops.clear() // (a safety net: never wipe a pile of memories in one go)
    const changed = fixes.size + drops.size
    const kept = memories.map((m, i) => (fixes.has(i) ? fixes.get(i) : m)).filter((_, i) => !drops.has(i))

    const added = out
      .split('\n')
      .filter((l) => !/^\s*[-*•]?\s*(FIX|DROP)\s*#?\d+/i.test(l))
      .map((l) => l.replace(/^\s*[-*•]\s*/, '').trim())
      .filter((l) => l && l.length > 3 && l.toUpperCase() !== 'NONE')
      .filter((l) => !kept.some((m) => m.toLowerCase() === l.toLowerCase()))

    if (added.length || changed) {
      await setJSON(KEYS.memories, [...kept, ...added])
      // nearly full? he tidies (merging repeats) instead of forgetting his oldest memories of her
      if (kept.length + added.length > MEMORY_LIMIT) {
        const t = await tidyMemories({ force: true }).catch(() => null)
        const after = await getJSON(KEYS.memories, [])
        if (!t?.after || after.length > MEMORY_LIMIT) await setJSON(KEYS.memories, after.slice(-MEMORY_LIMIT)) // (last resort only)
      }
    }
    res.status(200).json({ added, fixed: fixes.size, dropped: drops.size })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
}
