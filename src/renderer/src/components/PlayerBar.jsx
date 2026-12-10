/**
 * @file Player control bar, shown while the mpv window is open.
 */

import { useStore, useAction } from '../lib/store.jsx'
import { fmtTime } from '../lib/format.js'
import { Progress } from './ui.jsx'
import { IconPause, IconPlay, IconRewind, IconForward, IconStop, IconLock } from './Icons.jsx'

/** Play/pause, ±10 s, stop and position; disabled for guests when the host keeps control. */
export default function PlayerBar () {
  const { api, player, party, t } = useStore()
  const [run] = useAction()
  if (!player.open) return null
  const locked = party?.active && !party.canControl
  const ratio = player.duration > 0 ? player.pos / player.duration : 0

  return (
    <div className="playerbar">
      {/* Two reels that turn while the movie plays */}
      <span className={'reels' + (!player.pause && !player.buffering ? ' turning' : '')} aria-hidden="true"><i /><i /></span>
      <button className="btn btn-icon round" disabled={locked} title={t('player.back10')} onClick={() => run(() => api.player.seekRelative(-10))}><IconRewind /></button>
      <button className="btn btn-primary btn-icon round" disabled={locked} title={t('player.playPause')} onClick={() => run(() => api.player.toggle())}>
        {player.pause ? <IconPlay /> : <IconPause />}
      </button>
      <button className="btn btn-icon round" disabled={locked} title={t('player.forward10')} onClick={() => run(() => api.player.seekRelative(10))}><IconForward /></button>
      <Progress value={ratio} />
      <span className="time">
        {fmtTime(player.pos)} / {fmtTime(player.duration)}
        {player.buffering ? ' · ' + t('player.buffering') : ''}
      </span>
      {locked && <span className="pill warn" title={t('player.hostControls')}><IconLock width={12} height={12} />{t('party.host')}</span>}
      <button className="btn btn-icon round" title={t('player.close')} onClick={() => run(() => api.player.stop())}><IconStop /></button>
    </div>
  )
}
