// Outils communs aux deux usages de WebTorrent (téléchargements solo et watchparty)

export const VIDEO_EXT = /\.(mkv|mp4|avi|mov|webm|m4v|ts|wmv)$/i

// destroy() selon les versions : callback ou promesse. Garde-fou de 3 s si rien ne revient.
export function destroyAsync (obj) {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, 3000)
    const done = () => {
      clearTimeout(timer)
      resolve()
    }
    try {
      const r = obj.destroy(done)
      if (r && typeof r.then === 'function') r.then(done, done)
    } catch {
      done()
    }
  })
}

// Le film = le plus gros fichier vidéo du torrent ; on ne télécharge que lui
export function pickMainFile (torrent) {
  const videos = torrent.files.filter((f) => VIDEO_EXT.test(f.name))
  const pool = videos.length ? videos : torrent.files
  const file = pool.reduce((a, b) => (b.length > a.length ? b : a))
  for (const f of torrent.files) if (f !== file) f.deselect()
  file.select()
  return file
}
