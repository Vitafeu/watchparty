/**
 * @file Download options for a movie: the best one highlighted, all the others below.
 */

import { useState } from 'react'
import { useT } from '../lib/store.jsx'
import { fmtBytes, RES_LABEL, langLabel, SOURCE_LABEL, CODEC_LABEL } from '../lib/format.js'
import { IconDownload, IconUsers, IconSpark, IconCopy } from './Icons.jsx'
import { openMenu } from './ContextMenu.jsx'
import { copyText } from '../lib/menus.jsx'

/**
 * Tags describing a release (resolution, languages, source, codec, HDR, audio).
 *
 * @param {object} props
 * @param {object|null} props.parsed Parsed release name.
 */
export function ReleaseTags ({ parsed }) {
  if (!parsed) return null
  return (
    <div className="rel-tags">
      {parsed.resolution && <span className="tag res">{RES_LABEL(parsed.resolution)}</span>}
      {parsed.languages?.map((l) => <span key={l} className="tag lang">{langLabel(l)}</span>)}
      {parsed.source && <span className={'tag' + (parsed.source === 'cam' ? ' bad' : '')}>{SOURCE_LABEL[parsed.source]}</span>}
      {parsed.codec && <span className="tag">{CODEC_LABEL[parsed.codec]}</span>}
      {parsed.hdr && <span className="tag hdr">{parsed.hdr}</span>}
      {parsed.audio && <span className="tag">{parsed.audio}</span>}
    </div>
  )
}

/**
 * Number of seeders, colored (`?` when unknown).
 *
 * @param {object} props
 * @param {{ seeders: number|null }} props.r Release.
 */
function Seeds ({ r }) {
  if (r.seeders === null || r.seeders === undefined) return <span className="faint">?</span>
  return <span className={r.seeders === 0 ? 'dead' : 'seed'}>{r.seeders}</span>
}

/**
 * Text of a ranking argument.
 *
 * @param {(key: string, vars?: object) => string} t Translation function.
 * @param {{ key: string, vars?: object }} r Argument (translation key sent by the main process).
 * @returns {string} Translated text.
 */
function reasonText (t, r) {
  if (r.key === 'reason.screenFit') return t(r.key, { res: RES_LABEL(r.vars?.res) })
  return t(r.key, r.vars)
}

/**
 * Ranked releases, with download and Watch Together buttons.
 *
 * @param {object} props
 * @param {{ best: object|null, results: object[], hidden: object[] }} props.data Ranked releases.
 * @param {(release: object) => void} props.onDownload Starts a download.
 * @param {(release: object) => void} [props.onParty] Starts Watch Together with this release.
 * @param {string|null} [props.busyId] Id of the release being handled.
 * @param {string} [props.partyLabel] Text of the Watch Together button (for a whole season, say).
 */
export default function ReleaseList ({ data, onDownload, onParty, busyId, partyLabel }) {
  const t = useT()
  const [showHidden, setShowHidden] = useState(false)
  const { best, results, hidden } = data
  const rows = showHidden ? [...results, ...hidden] : results
  const partyText = partyLabel ?? t('release.createParty')

  // Right click on a release: download, Watch Together, copy its name
  const menu = (r) => (e) => {
    e.preventDefault()
    openMenu(e, [
      { title: r.sourceName },
      { label: t('release.download'), icon: IconDownload, disabled: !!busyId, onSelect: () => onDownload(r) },
      onParty && { label: partyText, icon: IconUsers, disabled: !!busyId, onSelect: () => onParty(r) },
      '-',
      { label: t('menu.copyName'), icon: IconCopy, onSelect: () => copyText(r.name) }
    ])
  }

  return (
    <>
      {best && (
        <div className="best" onContextMenu={menu(best)}>
          <div>
            <div className="best-kicker"><IconSpark />{t('release.best')}</div>
            <div className="best-name">{best.name}</div>
            <ReleaseTags parsed={best.parsed} />
            <div className="reasons">
              {best.reasons.map((r) => <span key={r.key}>{reasonText(t, r)}</span>)}
              <span>{fmtBytes(best.size)}</span>
            </div>
            <div className="small muted" style={{ marginTop: 8 }}>
              {t('release.stats', { seeders: best.seeders ?? '?', leechers: best.leechers ?? '?', source: best.sourceName })}
            </div>
          </div>
          <div className="actions-col">
            <button className="btn btn-primary btn-lg" disabled={!!busyId} onClick={() => onDownload(best)}>
              <IconDownload />{busyId === best.id ? t('release.starting') : t('release.download')}
            </button>
            {onParty && (
              <button className="btn btn-ghost" disabled={!!busyId} onClick={() => onParty(best)}>
                <IconUsers />{partyText}
              </button>
            )}
          </div>
        </div>
      )}

      {rows.length > 0 && (
        <div className="card" style={{ padding: '14px 6px 4px' }}>
          <table className="rel-table">
            <thead>
              <tr>
                <th>{t('release.col.release')}</th>
                <th className="num">{t('release.col.size')}</th>
                <th className="num">{t('release.col.seeders')}</th>
                <th className="num">{t('release.col.leechers')}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} className={best?.id === r.id ? 'is-best' : ''} onContextMenu={menu(r)}>
                  <td>
                    <div className="rel-name">{r.name}</div>
                    <ReleaseTags parsed={r.parsed} />
                    <div className="small faint" style={{ marginTop: 4 }}>{r.sourceName}</div>
                  </td>
                  <td className="num">{fmtBytes(r.size)}</td>
                  <td className="num"><Seeds r={r} /></td>
                  <td className="num leech">{r.leechers ?? '?'}</td>
                  <td>
                    <div className="rel-actions">
                      <button className="btn btn-sm btn-icon" title={t('release.download')} disabled={!!busyId} onClick={() => onDownload(r)}>
                        {busyId === r.id ? <span className="spinner" /> : <IconDownload />}
                      </button>
                      {onParty && (
                        <button className="btn btn-sm btn-icon" title={partyText} disabled={!!busyId} onClick={() => onParty(r)}>
                          <IconUsers />
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {hidden.length > 0 && (
        <button className="btn btn-ghost btn-sm" style={{ marginTop: 12 }} onClick={() => setShowHidden((v) => !v)}>
          {t(showHidden ? 'release.hideHidden' : 'release.showHidden', { count: hidden.length })}
        </button>
      )}
    </>
  )
}
