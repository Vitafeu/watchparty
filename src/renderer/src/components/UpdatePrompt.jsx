/**
 * @file Asks the user about a new version of the app, then follows its download and restarts
 * on it (unless a room or the player is open: then the user decides when).
 */

import { useEffect, useState } from 'react'
import { useStore } from '../lib/store.jsx'
import { Modal, Progress } from './ui.jsx'
import { IconDownload } from './Icons.jsx'

/** Dialog of the app updates. Mount it once. */
export default function UpdatePrompt () {
  const { api, update, updateAccepted, setUpdateAccepted, party, player, toast, t } = useStore()
  const [dismissed, setDismissed] = useState(null) // version the user postponed (this session)
  const [hidden, setHidden] = useState(false) // download continues in the background
  const busy = !!party?.active || !!player?.open

  // Accepted and downloaded: restart right away, unless the user is watching
  useEffect(() => {
    if (updateAccepted && update?.status === 'ready' && !busy) api.update.install().catch((e) => toast('error', e.message))
  }, [updateAccepted, update?.status, busy, api, toast])

  if (!update) return null
  const accept = () => {
    setUpdateAccepted(true)
    setHidden(false)
    api.update.download().catch((e) => toast('error', e.message))
  }
  const later = () => {
    setDismissed(update.version)
    setUpdateAccepted(false)
  }

  // A new version: ask
  if (update.status === 'available' && !updateAccepted && dismissed !== update.version) {
    return (
      <Modal
        title={t('update.availableTitle')}
        onClose={later}
        actions={
          <>
            <button className="btn btn-ghost" onClick={later}>{t('update.later')}</button>
            <button className="btn btn-primary" onClick={accept}><IconDownload />{t('update.now')}</button>
          </>
        }
      >
        <p>{t('update.availableText', { version: update.version, current: update.current })}</p>
        {update.notes && <pre className="update-notes">{update.notes}</pre>}
        <p className="small faint">{t('update.availableHint')}</p>
      </Modal>
    )
  }

  if (!updateAccepted || hidden) return null

  if (update.status === 'downloading') {
    return (
      <Modal
        title={t('update.downloadingTitle', { version: update.version ?? '' })}
        onClose={() => setHidden(true)}
        actions={<button className="btn btn-ghost" onClick={() => setHidden(true)}>{t('update.background')}</button>}
      >
        <Progress large value={update.progress ?? 0} />
        <p className="small muted">{Math.round((update.progress ?? 0) * 100)} % · {t('update.restartAfter')}</p>
      </Modal>
    )
  }

  if (update.status === 'ready') {
    if (!busy) return <Modal title={t('update.restarting')}><p className="muted">{t('update.restartingText')}</p></Modal>
    return (
      <Modal
        title={t('update.ready', { version: update.version })}
        onClose={() => setHidden(true)}
        actions={
          <>
            <button className="btn btn-ghost" onClick={() => setHidden(true)}>{t('update.later')}</button>
            <button className="btn btn-primary" onClick={() => api.update.install()}>{t('update.restartShort')}</button>
          </>
        }
      >
        <p className="muted">{party?.active ? t('update.restartRoom') : t('update.restartPlayer')}</p>
      </Modal>
    )
  }

  if (update.status === 'error') {
    return (
      <Modal title={t('update.failedTitle')} onClose={() => setUpdateAccepted(false)} actions={<button className="btn" onClick={() => setUpdateAccepted(false)}>{t('common.close')}</button>}>
        <p className="muted">{t('update.error', { error: update.error ?? '' })}</p>
      </Modal>
    )
  }
  return null
}
