import { checkAuth } from './_lib.js'
import printHandler from './_printapi.js'
import { getGallery } from './_pictures.js'
import { getLetters, getLetterSettings, saveLetterSettings, writeLetter, replyToLetter, getSongs, writeSong, deleteSong, getHerSongs, addHerSong, talkAboutHerSong, deleteHerSong, talkAboutSong, setSongLink, setSongFav, clearSongTalk, poemTick, deskForHer } from './_letters.js'

// GET  → his letters (newest first) and the letter schedule
// POST → { settings } | { writeNow: true } | { reply: { id, message } } (she writes back under a letter)
//        | { writeSong: { theme } } | { deleteSong: id }   (GET ?songs=1 → his songs) | { poemNow: true }
export default async function handler(req, res) {
  // /api/print (poem cards) is handled here too (Vercel's free plan allows 12 server files)
  if (req.query?.route === 'print') return printHandler(req, res)
  if (!checkAuth(req, res)) return

  try {
    if (req.method === 'GET') {
      if (req.query?.songs) return res.status(200).json({ songs: [...(await getSongs())].filter((s) => !(s.secret && s.draft)).reverse(), herSongs: [...(await getHerSongs())].reverse() }) // his songs and hers, newest first (a 🤫 secret song stays hidden until it's finished)
      if (req.query?.desk) return res.status(200).json({ desk: await deskForHer() }) // ✍️ his desk
      if (req.query?.gallery) return res.status(200).json({ pictures: await getGallery() }) // 🎨 every picture he's made her
      const [letters, settings] = await Promise.all([getLetters(), getLetterSettings()])
      return res.status(200).json({ letters: [...letters].reverse(), settings })
    }

    if (req.method === 'POST') {
      const { settings, writeNow } = req.body || {}
      if (req.body?.reply && typeof req.body.reply.message === 'string' && req.body.reply.message.trim()) {
        return res.status(200).json({ ok: true, letter: await replyToLetter(String(req.body.reply.id), req.body.reply.message.trim()) })
      }
      // His songs: write one now (about anything she likes), or delete one
      // his poem of the week, right now (the weekly countdown starts again from this one)
      if (req.body?.poemNow) {
        const r = await poemTick({ force: true })
        if (!/^sent/.test(String(r.poem || ''))) return res.status(502).json({ error: 'He couldn’t finish the poem this time — try again in a minute.' })
        return res.status(200).json({ ok: true, ...r })
      }
      if (req.body?.writeSong) return res.status(200).json({ ok: true, song: await writeSong(String(req.body.writeSong.theme || '')) })
      if (req.body?.deleteSong) { await deleteSong(req.body.deleteSong); return res.status(200).json({ ok: true }) }
      // Her songs: share one (he answers underneath), talk about it with him, or delete it
      if (req.body?.herSong) return res.status(200).json({ ok: true, song: await addHerSong(req.body.herSong) })
      if (req.body?.herSongTalk && typeof req.body.herSongTalk.message === 'string' && req.body.herSongTalk.message.trim()) {
        return res.status(200).json({ ok: true, song: await talkAboutHerSong(String(req.body.herSongTalk.id), req.body.herSongTalk.message.trim()) })
      }
      if (req.body?.deleteHerSong) { await deleteHerSong(req.body.deleteHerSong); return res.status(200).json({ ok: true }) }
      // Under his songs: tell him what you think (he answers), and save your Suno link (his songs or yours)
      if (req.body?.songTalk && typeof req.body.songTalk.message === 'string' && req.body.songTalk.message.trim()) {
        return res.status(200).json({ ok: true, song: await talkAboutSong(String(req.body.songTalk.id), req.body.songTalk.message.trim()) })
      }
      if (req.body?.songTalkClear) return res.status(200).json({ ok: true, song: await clearSongTalk(String(req.body.songTalkClear.id), !!req.body.songTalkClear.mine) })
      if (req.body?.songFav) return res.status(200).json({ ok: true, song: await setSongFav(String(req.body.songFav.id), !!req.body.songFav.fav, !!req.body.songFav.mine) })
      if (req.body?.songLink) return res.status(200).json({ ok: true, song: await setSongLink(String(req.body.songLink.id), req.body.songLink.link, !!req.body.songLink.mine) })
      if (settings) return res.status(200).json({ ok: true, settings: await saveLetterSettings(settings) })
      if (writeNow === true) return res.status(200).json({ ok: true, letter: await writeLetter() })
      return res.status(400).json({ error: 'Nothing to do.' })
    }

    res.status(405).json({ error: 'Method not allowed' })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
}
