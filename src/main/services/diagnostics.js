/**
 * @file Diagnostic report: version, system, state of the app and the last lines of the log,
 * to copy and send to whoever helps when something goes wrong.
 *
 * Private data is removed before the text leaves the app: IP addresses, API keys and tokens,
 * the user's home folder; source addresses and secrets are never included.
 */

import { app, screen } from 'electron'
import os from 'node:os'
import util from 'node:util'
import { redact } from './redact.js'
import { networkInfo } from '../party/room.js'

const MAX_LINES = 400
const lines = []

/**
 * Keeps a copy of everything the main process logs (the last {@link MAX_LINES} lines).
 * To be called first thing at startup.
 */
export function captureLogs () {
  for (const level of ['log', 'info', 'warn', 'error']) {
    const original = console[level].bind(console)
    console[level] = (...args) => {
      try {
        const text = util.format(...args)
        const stamp = new Date().toISOString().slice(11, 19)
        for (const l of text.split('\n')) lines.push(`${stamp} ${level === 'log' ? '' : level.toUpperCase() + ' '}${l}`.slice(0, 600))
        if (lines.length > MAX_LINES) lines.splice(0, lines.length - MAX_LINES)
      } catch {}
      original(...args)
    }
  }
}

/**
 * Builds the report.
 *
 * @param {{ settings: object, library: object, downloads: object, party: object, updater: object, discord: object }} ctx Services.
 * @returns {string} Report, already cleaned of private data.
 */
export function buildDiagnostics ({ settings, library, downloads, party, updater, discord }) {
  const s = settings.publicView() // (no secret in it)
  const display = screen.getPrimaryDisplay()
  const items = library.list()
  const snap = party.active ? party.snapshot() : null
  const out = []
  const kv = (k, v) => out.push(`${k}: ${v}`)

  out.push('# WatchParty diagnostic', '')
  kv('Version', app.getVersion() + (app.isPackaged ? '' : ' (development)'))
  kv('Date', new Date().toISOString())
  kv('System', `${os.type()} ${os.release()} (${process.platform} ${process.arch})`)
  kv('Electron / Chrome / Node', `${process.versions.electron} / ${process.versions.chrome} / ${process.versions.node}`)
  kv('Linux package', process.env.APPIMAGE ? 'AppImage' : process.platform === 'linux' ? 'other' : '-')
  kv('Sandbox', app.commandLine.hasSwitch('no-sandbox') ? 'off' : 'on')
  kv('Screen', `${Math.round(display.size.width * display.scaleFactor)}x${Math.round(display.size.height * display.scaleFactor)} (scale ${display.scaleFactor})`)
  kv('Memory', `${Math.round(os.totalmem() / 1024 ** 3)} GB total, ${Math.round(os.freemem() / 1024 ** 3)} GB free`)
  kv('Update', `${updater.state.status}${updater.state.version ? ' ' + updater.state.version : ''}${updater.state.error ? ' (' + updater.state.error + ')' : ''}`)
  out.push('')
  kv('Language', s.ui?.language ?? '-')
  kv('Preferences', JSON.stringify(s.prefs ?? {}))
  kv('TMDB', s.tmdb?.hasKey ? 'configured' : 'not configured')
  kv('Sources', (s.sources ?? []).map((x) => `${x.type ?? 'site'}${x.enabled === false ? ' (off)' : ''}`).join(', ') || 'none')
  const net = networkInfo()
  kv('Network (DHT)', net.ready ? `firewalled ${net.firewalled}, randomized NAT ${net.randomized}${net.randomized ? ' (strict: the room relay may be needed)' : ''}` : 'not ready yet')
  kv('Discord', discord?.state ?? 'off')
  kv('Library', `${items.length} items, ${items.filter((i) => i.status === 'done').length} ready, ${items.filter((i) => i.status === 'error').length} in error`)
  kv('Downloads', `${downloads.active?.size ?? 0} active`)
  if (snap) {
    kv('Watch Together', `${snap.isHost ? 'host' : 'guest'}, ${snap.members.length} member(s), status ${snap.status}, network ${snap.summary?.net ?? '-'}`)
    kv('Room versions', snap.members.map((m) => m.version ?? '?').join(', '))
    if (party.room?.net) kv('NAT', `randomized ${party.room.net.randomized}, firewalled ${party.room.net.firewalled}`)
    kv('Relay', snap.members.find((m) => m.relay) ? (snap.members.find((m) => m.relay).me ? 'this computer' : 'another member') : 'none')
    kv('Media', snap.meta ? `${snap.meta.mediaType}${snap.want ? ' S' + snap.want.season + (snap.want.episode ? 'E' + snap.want.episode : ' (season)') : ''}, torrent ${snap.torrent?.phase ?? '-'}` : 'none')
  } else {
    kv('Watch Together', 'not in a room')
  }
  out.push('', '## Last log lines', '', ...lines)
  return redact(out.join('\n'))
}
