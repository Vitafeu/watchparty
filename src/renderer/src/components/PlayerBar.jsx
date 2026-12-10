// Barre de contrôle du lecteur, visible tant que la fenêtre mpv est ouverte
import { useStore, useAction } from '../lib/store.jsx'
import { fmtTime } from '../lib/format.js'
import { Progress } from './ui.jsx'
import { IconPause, IconPlay, IconRewind, IconForward, IconStop, IconLock } from './Icons.jsx'

export default function PlayerBar () {
  const { api, player, party } = useStore()
  const [run] = useAction()
  if (!player.open) return null
  const locked = party?.active && !party.canControl
  const ratio = player.duration > 0 ? player.pos / player.duration : 0

  return (
    <div className="playerbar">
      <button className="btn btn-icon round" disabled={locked} title="Reculer de 10 s" onClick={() => run(() => api.player.seekRelative(-10))}><IconRewind /></button>
      <button className="btn btn-primary btn-icon round" disabled={locked} title="Lecture / pause" onClick={() => run(() => api.player.toggle())}>
        {player.pause ? <IconPlay /> : <IconPause />}
      </button>
      <button className="btn btn-icon round" disabled={locked} title="Avancer de 10 s" onClick={() => run(() => api.player.seekRelative(10))}><IconForward /></button>
      <Progress value={ratio} />
      <span className="time">
        {fmtTime(player.pos)} / {fmtTime(player.duration)}
        {player.buffering ? ' · chargement' : ''}
      </span>
      {locked && <span className="pill warn" title="Le host contrôle la lecture"><IconLock width={12} height={12} />Host</span>}
      <button className="btn btn-icon round" title="Fermer le lecteur" onClick={() => run(() => api.player.stop())}><IconStop /></button>
    </div>
  )
}
