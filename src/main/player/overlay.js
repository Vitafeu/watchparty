/**
 * @file Text drawn over the video in mpv: the room's chat and reactions, who paused or
 * jumped, and a banner (next episode countdown).
 *
 * Uses mpv's `osd-overlay` command with ASS subtitles events, on a 1920×1080 canvas that
 * mpv scales to the window.
 */

const W = 1920
const H = 1080
const OVERLAY_ID = 61
const CHAT_LINES = 6
const CHAT_MS = 12_000
const NOTICE_MS = 3500

// Colors in ASS order (&HBBGGRR&): the projector beam and the screen white of the app
const BEAM = '&H60B8F4&'
const WHITE = '&HDAE6EF&'
const SHADOW = '&H100C16&'

/**
 * @param {string} text Text from a member.
 * @returns {string} Text that cannot start ASS override tags or line breaks.
 */
function esc (text) {
  return String(text ?? '')
    .replace(/[\r\n]+/g, ' ')
    .replace(/\\/g, '∖')
    .replace(/\{/g, '｛')
    .replace(/\}/g, '｝')
    .slice(0, 300)
}

/** What is drawn over the video, kept in sync with the player. */
export class Overlay {
  /**
   * @param {import('./mpv.js').MpvPlayer} player Player.
   */
  constructor (player) {
    this.player = player
    this.chat = [] // { from, text, at, big }
    this.notices = [] // { text, at }
    this.banner = null
    this.timer = null
    this.drawn = false
    player.on('ready', () => this.#render())
    player.on('close', () => {
      this.chat = []
      this.notices = []
      this.banner = null
      this.drawn = false
      clearTimeout(this.timer)
    })
  }

  /**
   * Adds a chat line at the bottom left of the video.
   *
   * @param {string} from Author.
   * @param {string} text Message.
   * @param {boolean} [big=false] Larger text (reactions).
   */
  chatLine (from, text, big = false) {
    this.chat.push({ from: esc(from), text: esc(text), at: Date.now(), big })
    if (this.chat.length > CHAT_LINES) this.chat.shift()
    this.#render()
  }

  /**
   * Shows a short notice at the top left (who paused, who jumped...).
   *
   * @param {string} text Notice.
   */
  notice (text) {
    this.notices.push({ text: esc(text), at: Date.now() })
    if (this.notices.length > 3) this.notices.shift()
    this.#render()
  }

  /**
   * Shows a banner at the top center, until it is replaced or removed.
   *
   * @param {string|null} text Banner, or null to remove it.
   */
  setBanner (text) {
    this.banner = text ? esc(text) : null
    this.#render()
  }

  /** Draws everything that is still current, and plans the next refresh. */
  #render () {
    clearTimeout(this.timer)
    if (!this.player.sock) return
    const now = Date.now()
    this.chat = this.chat.filter((l) => now - l.at < CHAT_MS)
    this.notices = this.notices.filter((n) => now - n.at < NOTICE_MS)

    const base = `\\bord2.4\\shad1\\3c${SHADOW}\\4c${SHADOW}\\1c${WHITE}`
    const events = []
    if (this.chat.length) {
      const lines = this.chat.map((l) =>
        `{\\c${BEAM}\\b1}${l.from}{\\c${WHITE}\\b0} ${l.big ? `{\\fs58}${l.text}{\\fs34}` : l.text}`)
      events.push(`{\\an1\\pos(48,${H - 70})\\fs34${base}}${lines.join('\\N')}`)
    }
    if (this.notices.length) {
      events.push(`{\\an7\\pos(48,44)\\fs34${base}}${this.notices.map((n) => n.text).join('\\N')}`)
    }
    if (this.banner) {
      events.push(`{\\an8\\pos(${W / 2},44)\\fs40\\b1${base}\\1c${BEAM}}${this.banner}`)
    }

    if (!events.length && !this.drawn) return
    this.drawn = events.length > 0
    this.player
      .commandNamed(events.length
        ? { name: 'osd-overlay', id: OVERLAY_ID, format: 'ass-events', data: events.join('\n'), res_x: W, res_y: H, z: 10 }
        : { name: 'osd-overlay', id: OVERLAY_ID, format: 'none', data: '' })
      .catch(() => {})

    // Refresh when the oldest line expires
    const next = [
      ...this.chat.map((l) => l.at + CHAT_MS),
      ...this.notices.map((n) => n.at + NOTICE_MS)
    ].sort((a, b) => a - b)[0]
    if (next) this.timer = setTimeout(() => this.#render(), Math.max(50, next - now + 20))
  }
}
