// Liste des options de téléchargement : la meilleure mise en avant, toutes les autres dessous
import { useState } from 'react'
import { fmtBytes, RES_LABEL, LANG_LABEL, SOURCE_LABEL, CODEC_LABEL } from '../lib/format.js'
import { IconDownload, IconUsers, IconSpark } from './Icons.jsx'

export function ReleaseTags ({ parsed }) {
  if (!parsed) return null
  return (
    <div className="rel-tags">
      {parsed.resolution && <span className="tag res">{RES_LABEL(parsed.resolution)}</span>}
      {parsed.languages?.map((l) => <span key={l} className="tag lang">{LANG_LABEL[l] ?? l}</span>)}
      {parsed.source && <span className={'tag' + (parsed.source === 'cam' ? ' bad' : '')}>{SOURCE_LABEL[parsed.source]}</span>}
      {parsed.codec && <span className="tag">{CODEC_LABEL[parsed.codec]}</span>}
      {parsed.hdr && <span className="tag hdr">{parsed.hdr}</span>}
      {parsed.audio && <span className="tag">{parsed.audio}</span>}
    </div>
  )
}

function Seeds ({ r }) {
  if (r.seeders === null || r.seeders === undefined) return <span className="faint">?</span>
  return <span className={r.seeders === 0 ? 'dead' : 'seed'}>{r.seeders}</span>
}

export default function ReleaseList ({ data, onDownload, onParty, busyId }) {
  const [showHidden, setShowHidden] = useState(false)
  const { best, results, hidden } = data
  const rows = showHidden ? [...results, ...hidden] : results

  return (
    <>
      {best && (
        <div className="best">
          <div>
            <div className="best-kicker"><IconSpark />Meilleure option pour toi</div>
            <div className="best-name">{best.name}</div>
            <ReleaseTags parsed={best.parsed} />
            <div className="reasons">
              {best.reasons.map((r) => <span key={r}>{r}</span>)}
              <span>{fmtBytes(best.size)}</span>
            </div>
            <div className="small muted" style={{ marginTop: 8 }}>
              {best.seeders ?? '?'} seeders · {best.leechers ?? '?'} leechers · {best.sourceName}
            </div>
          </div>
          <div className="actions-col">
            <button className="btn btn-primary btn-lg" disabled={!!busyId} onClick={() => onDownload(best)}>
              <IconDownload />{busyId === best.id ? 'Lancement…' : 'Télécharger'}
            </button>
            {onParty && (
              <button className="btn btn-ghost" disabled={!!busyId} onClick={() => onParty(best)}>
                <IconUsers />Créer une watchparty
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
                <th>Release</th>
                <th className="num">Taille</th>
                <th className="num">Seeders</th>
                <th className="num">Leechers</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} className={best?.id === r.id ? 'is-best' : ''}>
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
                      <button className="btn btn-sm btn-icon" title="Télécharger" disabled={!!busyId} onClick={() => onDownload(r)}>
                        {busyId === r.id ? <span className="spinner" /> : <IconDownload />}
                      </button>
                      {onParty && (
                        <button className="btn btn-sm btn-icon" title="Créer une watchparty" disabled={!!busyId} onClick={() => onParty(r)}>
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
          {showHidden ? 'Masquer' : 'Afficher'} les {hidden.length} résultats qui ne semblent pas correspondre
        </button>
      )}
    </>
  )
}
