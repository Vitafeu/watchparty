/**
 * @file Root component: onboarding on first launch, otherwise the sidebar, the current
 * page, the player bar and the notifications.
 */

import { useEffect, useRef } from 'react'
import { useStore } from './lib/store.jsx'
import { useRouter } from './lib/router.jsx'
import Sidebar from './components/Sidebar.jsx'
import PlayerBar from './components/PlayerBar.jsx'
import { Loading } from './components/ui.jsx'
import { ContextMenuHost } from './components/ContextMenu.jsx'
import Shortcuts from './components/Shortcuts.jsx'
import UpdatePrompt from './components/UpdatePrompt.jsx'
import Onboarding from './pages/Onboarding.jsx'
import Home from './pages/Home.jsx'
import Search from './pages/Search.jsx'
import Movie from './pages/Movie.jsx'
import Show from './pages/Show.jsx'
import Library from './pages/Library.jsx'
import Downloads from './pages/Downloads.jsx'
import Party from './pages/Party.jsx'
import Settings from './pages/Settings.jsx'

// Route name -> page component
const PAGES = { home: Home, search: Search, movie: Movie, show: Show, library: Library, downloads: Downloads, party: Party, settings: Settings }

/** Notifications stacked in a corner (they disappear by themselves). */
function Toasts () {
  const { toasts } = useStore()
  return (
    <div className="toasts" aria-live="polite">
      {toasts.map((x) => (
        <div key={x.id} className={'toast ' + x.kind}>
          <span>{x.kind === 'error' ? '⚠' : '✓'}</span>
          <span>{x.text}</span>
        </div>
      ))}
    </div>
  )
}

/** Application shell. */
export default function App () {
  const { api, settings, lang, invite, setInvite, party, toast, t } = useStore()
  const { route, navigate } = useRouter()
  const handledInvite = useRef(null)

  // An invitation link joins its room right away. If that fails, the lobby keeps the code
  // filled in to try again.
  useEffect(() => {
    if (!invite || invite.joining || invite.failed || !settings?.onboarded) return
    if (handledInvite.current === invite.at) return // effects can run twice in development
    handledInvite.current = invite.at
    const bare = (c) => String(c ?? '').toLowerCase().replace(/[\s-]/g, '')
    navigate('party')
    if (party?.active) {
      if (bare(party.code) !== bare(invite.code)) toast('error', t('party.inviteInRoom'))
      setInvite(null)
      return
    }
    setInvite({ ...invite, joining: true })
    api.party.join({ code: invite.code })
      .then(() => setInvite(null))
      .catch((e) => {
        toast('error', e.message)
        setInvite({ ...invite, joining: false, failed: true })
      })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [invite?.at, settings?.onboarded])

  if (!settings) return <Loading />
  if (!settings.onboarded) {
    return (
      <>
        <Onboarding />
        <Toasts />
        <ContextMenuHost />
      </>
    )
  }

  const Page = PAGES[route.name] ?? Home
  return (
    <div className="app">
      <Sidebar />
      <main className="main">
        {/* The key forces a fresh state when the movie or the language changes,
            and replays the cut between two pages */}
        <div className="cut" key={lang + route.name + JSON.stringify(route.params)}>
          <Page {...route.params} />
        </div>
      </main>
      <PlayerBar />
      <Toasts />
      <ContextMenuHost />
      <Shortcuts />
      <UpdatePrompt />
    </div>
  )
}
