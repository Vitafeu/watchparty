# WatchParty

> [!CAUTION]
> ## ⚠️ Vibe-coded app: use it at your own risk
>
> **This whole application was written by "vibe coding", that is, mostly generated with an AI assistant.**
> It has not been audited by a security professional. It downloads files from peer-to-peer networks, opens
> direct connections between computers and runs a media player on what it downloads.
>
> **The author takes no responsibility for the security risks, the damage or the legal consequences that
> using it may bring. You use it entirely at your own risk.** The code is public: you are free (and
> encouraged) to read it and check its security yourself before installing it.

Desktop app (Windows, Linux) to find movies and series, download them in the best quality for your screen, and watch them alone or in a synchronized P2P room (Watch Together). Everyone has their own copy: no server, no lag.

WatchParty provides no content. Users add their own sources and remain responsible for their legality.

The interface is available in English, French, German and Spanish (chosen on first launch, and in the settings).

What changed in each version: [CHANGELOG.md](CHANGELOG.md).

## Installation guide

### 1. Install WatchParty

**From a release (recommended).** Download the installer from the
[Releases](https://github.com/Vitafeu/watchparty/releases) page:

- **Windows**: `WatchParty-Setup-x.y.z.exe`. The installer is not signed, so Windows SmartScreen may show
  "Windows protected your PC": click *More info*, then *Run anyway* (only for a file downloaded from this page).
- **Linux**: `WatchParty-x.y.z.AppImage`. Make it executable (`chmod +x WatchParty-*.AppImage`), then run it.

The mpv player is bundled with the installers: there is nothing else to install. The installed app updates
itself: it looks for a new release at startup and every 6 hours, downloads it in the background (checked against
the SHA-512 published with it), and offers to restart; otherwise the update is installed when the app quits.
All the members of a room should use the same version: the room warns when they differ.

**From the source code.** You need [Node.js](https://nodejs.org) 22 LTS or newer, git, and mpv installed on the
system (development builds use the system mpv):

- Windows: download mpv from [mpv.io](https://mpv.io/installation/) (or `scoop install mpv`), and make sure
  `mpv` is in the `PATH`, or set `WATCHPARTY_MPV` to the full path of `mpv.exe`;
- Fedora: `sudo dnf install mpv` (RPM Fusion gives the most complete codecs); Debian/Ubuntu: `sudo apt install mpv`.

```bash
git clone https://github.com/Vitafeu/watchparty.git
cd watchparty
npm install
npm run dev
```

### 2. First launch

The app asks for the language, the folder for your movies, your sources (you can skip this step and connect
Prowlarr later), an optional [TMDB](https://www.themoviedb.org/settings/api) API key (posters, summaries,
trending movies and series; free account) and your nickname for Watch Together. Everything can be changed later
in the settings.

### 3. Install Prowlarr (to search for releases)

WatchParty ships with no source. The easiest way to search is [Prowlarr](https://prowlarr.com), a free indexer
manager: you add your indexers in Prowlarr, and WatchParty searches all of them at once. Read
[Prowlarr and sources: risks and precautions](#prowlarr-and-sources-risks-and-precautions) first.

**Windows**

1. Download the Windows x64 installer from [prowlarr.com](https://prowlarr.com) (or the
   [GitHub releases](https://github.com/Prowlarr/Prowlarr/releases)). Never take it from another site.
2. Run it and keep the default options (it installs Prowlarr as a Windows service).
3. Open <http://localhost:9696> in a browser.

**Linux**

- *Debian, Ubuntu and similar*: the [Servarr install script](https://wiki.servarr.com/install-script) installs
  Prowlarr as a systemd service (`curl -o servarr-install-script.sh https://raw.githubusercontent.com/Servarr/Wiki/master/servarr/servarr-install-script.sh`
  then `sudo bash servarr-install-script.sh`, and choose Prowlarr). Read the script before running it with `sudo`.
- *Any distribution (Fedora included)*: the manual installation of the
  [Servarr wiki](https://wiki.servarr.com/prowlarr/installation/linux), or a container, for instance with Podman
  or Docker, listening on this computer only:

  ```bash
  mkdir -p ~/.config/prowlarr
  podman run -d --name prowlarr -p 127.0.0.1:9696:9696 \
    -v ~/.config/prowlarr:/config:Z -e PUID=$(id -u) -e PGID=$(id -g) \
    --restart unless-stopped lscr.io/linuxserver/prowlarr:latest
  ```

- Then open <http://localhost:9696>.

**Set up Prowlarr**

1. On the first visit, create the login (*Authentication*: Forms, with a strong password). Keep it enabled.
2. *Indexers > Add Indexer*: add the indexers you want to use (prefer those with legal content, see the
   precautions below). Test each one.
3. In WatchParty: *Settings > Movie sources > Connect Prowlarr*. If Prowlarr runs on this computer,
   WatchParty finds its address and API key in its `config.xml` by itself. Otherwise (other computer, or a file
   it cannot read), it asks for the address and the API key, found in Prowlarr under *Settings > General > API Key*.

You can also add a website or a Torznab feed directly in *Settings > Movie sources*, without Prowlarr.

### 4. Watch together

One person creates a room in *Watch Together* and sends the invitation link (or the room code) to the others:
the link is clickable in Discord, WhatsApp and the like, and opens WatchParty on the room.
Everyone needs WatchParty, ideally in the same version. The room connects directly between computers; on some
networks (strict NAT, some company or school networks), a connection may fail.

## Commands

```bash
npm install          # dependencies
npm run dev          # development (hot reload of the interface)
npm start            # preview of the built app
npm test             # tests of the pure modules (release parsing, ranking, detection, security)
npm run check:i18n   # checks that every language has every translation
npm run reset        # resets the app data (settings, sources, library); add -- --films to delete the movies too
npm run dist:linux   # AppImage (on Linux)
npm run dist:win     # NSIS installer (on Windows)
npm run release:linux  # AppImage, uploaded to the draft GitHub release (needs GH_TOKEN, see "Releasing a version")
npm run release:win    # NSIS installer, uploaded to the draft GitHub release
```

Useful variables: `WATCHPARTY_MPV` (path to mpv), `WATCHPARTY_MPV_ARGS` (extra options, e.g. `--hwdec=no`).

## Releasing a version

Releases are built on each system (Windows for the installer, Linux for the AppImage) and uploaded to a
**draft** GitHub release, which you then publish: installed apps only see published releases.

1. Put the mpv binaries in `vendor/mpv-win` (Windows) or `vendor/mpv-linux` (Linux): `scripts/check-vendor.mjs`
   refuses to build if they do not match `vendor/checksums.json`.
2. Raise the version in `package.json` (e.g. `npm version 0.3.0 --no-git-tag-version`), add its section to
   `CHANGELOG.md`, commit and push to `main`.
3. Create a GitHub token that can write to the repository: a fine-grained token limited to `Vitafeu/watchparty`
   with *Contents: Read and write*. Put it in the `GH_TOKEN` variable of your terminal only, never in a file of
   the project:
   - PowerShell: `$env:GH_TOKEN = "github_pat_..."`
   - bash: `export GH_TOKEN=github_pat_...`
4. On GitHub, create the draft first: *Releases > Draft a new release*, tag `vX.Y.Z` (new tag, target `main`),
   title `X.Y.Z`, then *Save draft*. Without it, the parallel uploads of electron-builder can create two drafts.
5. Build and upload: `npm run release:win` on Windows, `npm run release:linux` on Linux. Both add their files
   (installer or AppImage, `latest.yml` or `latest-linux.yml`, block maps) to that draft.
6. Check that the draft holds the 5 files, write the notes, then *Publish release*. The tag `vX.Y.Z` is created
   on `main` at that moment.

`npm run dist:win` / `dist:linux` build the same files locally without uploading anything.

The installers are not signed: Windows SmartScreen warns about an unknown publisher at the first installation.
Updates are still checked against the SHA-512 listed in `latest.yml`, downloaded over HTTPS from GitHub.

## Architecture

```
src/
  main/                      main process (Node)
    index.js                 creates the services and connects them to the interface
    window.js                locked-down main window
    ipc.js                   every function the interface can call, validated
    i18n.js                  language of the main process
    catalog.js               releases of a movie + ranking for the screen
    services/
      settings.js            settings (secrets encrypted by the system)
      library.js             library + metadata saved next to the movies
      tmdb.js                TMDB catalog (posters, popular movies, search)
      http.js                network: limited requests + hidden browser for JavaScript sites
      netguard.js            detection of local network addresses
    sources/
      manager.js             search on every source, deduplication, link resolution
      prowlarr.js            Prowlarr: detection of the local instance + global search
      torznab.js             Torznab feeds (Jackett, a single Prowlarr indexer...)
      magnet.js              magnet link helpers (parsing, cleaning)
      html/detect.js         automatic detection of a site's search
      html/scrape.js         generic extraction of results
    media/
      release.js             parsing of a release name (resolution, language, codec...)
      rank.js                choice of the best version
    torrent/
      downloads.js           solo downloads
      util.js                shared WebTorrent helpers (main file, target checks)
    party/
      controller.js          Watch Together logic
      room.js                P2P room (Hyperswarm)
      code.js                room codes (with the host's key fingerprint)
      sync.js                play / pause / seek sync
      (voice)                voice datagrams travel on the room connection (room.js)
      party-torrent.js       shared torrent of the room (cut off once everyone has finished)
    player/mpv.js            mpv control over IPC
  shared/i18n/               translations (en, fr, de, es), shared by main and interface
  preload/index.js           secure bridge main <-> interface (window.api)
  renderer/                  React interface
    src/pages/               Home, Search, Movie, Show (series), Library, Downloads, Watch Together, Settings, Onboarding
    src/components/          reusable components
    src/lib/                 global state, navigation, formatting, voice engine and its audio worklets
test/                        node:test tests of the pure modules
scripts/                     mpv build, check of the bundled binaries, translation check, reset
```

## Security

- Every page runs in the Chromium sandbox, with context isolation and no Node access. In the Linux AppImage, the
  sandbox needs unprivileged user namespaces: the launcher checks for them and only turns the sandbox off on a
  system without them (Settings > About tells which). If the AppImage does not start on your distribution, run it
  with `--no-sandbox`. Only the app page in the main window can call the main process, and every input is validated there.
- Secrets (TMDB key, API keys) are encrypted with the system keychain (safeStorage) and never sent to the interface.
- Watch Together: the room code contains a fingerprint of the host's public key, so guests recognize the real host; another member cannot pose as the host. Messages are size- and rate-limited.
- Torrents: magnet links are reduced to their info hash, name and trackers; a torrent that would overwrite existing files, has a hidden name or contains no video is refused before anything is written; deleting a movie only deletes the torrent's own files.
- Links from sources cannot point to devices on the local network (except the source's own server, e.g. a local Prowlarr).
- mpv's command socket is private and randomly named. Installers are built with hardened Electron fuses.

## Discord Rich Presence

If you turn it on (Settings > General, off by default), your Discord profile shows what you watch, alone or in
Watch Together, with the poster and the time left; "Show the title and the poster" can be turned off to only
show "Watching a movie". The app talks to the Discord app of the computer through its local socket; nothing is
sent anywhere else.

It needs the id of a Discord application, which is public (not a secret):

1. On the [Discord Developer Portal](https://discord.com/developers/applications), *New Application*, named
   `WatchParty` (this name is the one shown on the profile).
2. Copy the *Application ID* and paste it in `DISCORD_CLIENT_ID` in `src/main/services/discord.js` (or set the
   `WATCHPARTY_DISCORD_CLIENT_ID` variable while developing). Nothing else is needed: the images are given by URL.

Without an id, the option does not appear in the settings.

## Series

A series page lists its seasons and episodes (TMDB). For each episode, WatchParty searches the
sources for `Title S01E02` (TV search on Torznab, TV categories on Prowlarr) and ranks the versions
like a movie; "Whole season" looks for season packs instead (`S01`, `Season 1`, `S01-S03`...).
From a season pack, only the video files of that season are downloaded, and each one is recognized
as an episode. The library shows one poster per series.

Watch Together covers either one episode or a whole season. For a whole season, every episode of the
season is downloaded; the host picks the episode everyone watches, its file goes first in the
download queue and the next ones keep coming behind it. The torrent network is only cut once every
member has the whole season. Each episode is added to the library as soon as its own file is complete,
and every complete episode of a torrent is listed, even those that were not asked for. For a download
recorded before this, "Find the episodes on disk" checks every file against the saved .torrent,
with a client that has no network at all, and lists what is already there.

## Watch Together: changing media

The host picks what the room watches in a searchable grid of the library (movies, then a series'
seasons and episodes), or from a magnet link or a .torrent file, and can change it at any time,
during or after the download. Moving to another episode of the season switches the open players to
it, paused at the start (if someone does not have it yet, their player closes and reopens by itself
once everyone has it). Moving to another movie closes the players and downloads the new one.
Room options: guests may control playback, auto-launch (the player opens for everyone when the host
opens it) and auto-close (it closes for everyone when the host closes it).

## Watch Together: during the movie

- **Over the video**: chat messages and reactions show at the bottom left of the mpv window, and
  who paused, played or jumped (and where) at the top left, so nobody has to leave full screen.
- **Reactions**: 😂 😮 😱 👏 ❤️ 🔥 from the room page or with Ctrl+1…6 in the player.
- **Wait for me**: any member, even without playback control, can ask for a pause (button, or H in
  the player); the host's player pauses, which pauses everyone. The host also pauses when a member
  who was watching loses the connection.
- **Next**: at the end of an episode, the host counts down 10 s (shown to everyone, N or Cancel
  stops it), then the next episode of the season, or the next one on disk, starts for everyone.
  After a movie, the next item of the queue comes instead.
- **Queue**: the host lines up what comes next (movies, episodes, seasons of the library). The first
  item downloads in the background on every member's computer (a normal solo download), so it is
  ready when the room gets to it.
- **Invitation links**: chat apps only make `https://` links clickable, so the copied link is
  `https://vitafeu.github.io/watchparty/join/#<code>`, a static page (`docs/join/index.html`) that opens
  `watchparty://join/<code>`, with the code to copy and a download link as fallbacks. The code is in the
  fragment (`#…`), which browsers never send: neither GitHub nor a chat app's link preview sees it.
  `watchparty://join/<code>` opens WatchParty and joins the room right away (if that fails, the lobby keeps
  the code filled in; if you are already in another room, you are told to leave it first);
  it is registered with the system by the installer, and in development Electron registers it for the
  current session. A whole link pasted in the code field works too.
- **Invitation page hosting**: GitHub Pages, from the `docs` folder of `main` (*Settings > Pages > Deploy
  from a branch*, `main`, `/docs`). The address is `INVITE_PAGE` in `src/shared/invite.js`.

- **Relay for strict networks**: two members behind strict NATs (some mobile, school or company networks)
  cannot reach each other by hole punching. The host elects a member with an easy network (itself if it can)
  as the room's relay: such connections then go through it, still encrypted end to end (the relay sees
  neither messages nor voice). The member list shows who relays. It needs UDP: a network that blocks UDP
  entirely still blocks the room, and the movie itself is downloaded through the torrent network, not the relay.

## Library

The library can be searched (title, original title, release name, year) and filtered by type, genre and
watched state (not watched, in progress, watched), and sorted by date added, last watched, title, year or
size. Genres come from TMDB; items recorded without them are completed in the background.

## Troubleshooting

*Settings > About > Copy the diagnostic* copies a report to paste to whoever helps you: version, system,
sandbox, state of the room and of the library, and the last 400 lines of the log. IP addresses, keys, tokens,
magnet links and your home folder are replaced before it leaves the app; read it before sending it.

## Resume, history and new episodes

Positions are recorded while the player plays, alone or in a room (`history.json` next to the
settings). A movie or episode can be resumed where it was left ("Resume at 42:10", or "From the
start"); in a room, the host's position is used and the others join it. What was watched to the end
is marked with a tick, and the home page offers "Continue watching": movies started, and for each
series the episode in progress or the next one on disk. Alone, the next episode starts by itself after
a 10 s countdown.

For the series in My list, TMDB is asked every 6 hours for the last aired episode; a new one shows in
"New episodes" on the home page, with a notification. Opening it goes to that episode's versions.

The library offers to free space: the movies and episodes watched to the end are listed with their
size, and only the ticked files are deleted, after a click (a warning shows when the disk is
almost full).

## Keyboard shortcuts

Ctrl+K quick search (library and My list as you type, Enter searches everywhere), Space and ←/→ to
control the player from the app, Ctrl+1…5 for the pages, Alt+← to go back, ? for the list. In the mpv
window: H wait for me, Ctrl+1…6 reactions, N cancel the next episode.

## Context menus and My list

A right click opens a menu almost everywhere: posters (open, add to My list, copy the title, TMDB page;
in the library also watch, Watch Together, folder, pause or resume, delete), episodes, releases,
downloads, the room (copy the code, leave), chat messages and members. A member's menu sets the
volume of their voice on this computer only, or mutes them for you; the choice is remembered by
nickname. Text fields get cut, copy, paste and select all. Menus work with the keyboard too
(menu key or Shift+F10, arrows, Enter, Escape).

My list (favorites) is a row at the top of the home page, filled from the menus or the heart on a
movie or series page; it is stored with the settings (500 entries at most).

## Voice chat

Each room has a voice chat, built for the lowest possible delay:

- capture at 48 kHz with the system's echo cancellation, noise suppression and gain control,
  cut into 10 ms frames on the audio thread; a noise gate sends nothing during silence;
- Opus encoding of each 10 ms frame (WebCodecs, low-delay mode), with no encoder queue;
- one unreliable encrypted datagram per frame on the room's existing P2P connection
  (Hyperswarm/UDX): no server, no STUN, and a lost packet is never waited for;
- per member, a jitter buffer that starts at 20 ms, grows only when the network is late
  (at most 100 ms), shrinks back when it is calm, and drops audio rather than letting delay build up.

Apart from the network, the delay is about 50 to 70 ms from mouth to ear. Headphones are recommended:
the sound of the movie (mpv) is not removed from the microphone.

## Sources

The easiest way: install Prowlarr, add your indexers there, then click "Connect Prowlarr" in WatchParty.
The API key is read from Prowlarr's `config.xml` (`C:\ProgramData\Prowlarr` on Windows, `~/.config/Prowlarr`
or `~/.config/prowlarr` on Linux), and searches go through `/api/v1/search` on every indexer at once.

### Prowlarr and sources: risks and precautions

Prowlarr only searches: it queries the indexers you add to it and returns links.
The risks mostly come from what you download, from the BitTorrent protocol, and from how Prowlarr is installed.

**1. Copyright (the main risk).**
In Switzerland, downloading a published work for private use is in principle tolerated (art. 19 of the Copyright
Act), but **making a work available to other people is forbidden**, even unintentionally. BitTorrent sends pieces of
the file to others while it downloads, so every download of a protected movie is also sharing. Software and games are
never covered by private use. Elsewhere (France, Germany, etc.), even downloading alone is often illegal and monitored.
- Only download content that is free of rights or under a free license (public domain movies, Creative Commons,
  Blender films, Internet Archive...), or content you hold the rights to.
- Choose indexers that only offer this kind of content.
- A VPN hides your IP address but makes nothing legal.
- WatchParty closes a torrent as soon as the download is finished (configurable): this limits sharing, but does
  not prevent it during the download.

**2. Booby-trapped files.** Public indexers contain fake releases: `.exe` files, `.lnk` shortcuts,
password-protected archives, "codecs" to install.
- WatchParty refuses a torrent without a video and only plays the video file, with mpv.
- Never run another file from the downloaded folder, and never install anything a release asks for.
- Keep mpv and WatchParty up to date (the player is the only thing that opens the file).

**3. Prowlarr exposed on the network.** Prowlarr is a web server (port 9696) that holds the indexer accounts and
an API key that gives full control over it.
- Keep authentication enabled (Settings > General > Security), with a strong password.
- Never open port 9696 on your router or expose it to the Internet.
- Do not share the API key or `config.xml`. WatchParty encrypts the key (safeStorage) and never shows it.
  If in doubt: Settings > General > API Key > regenerate, then "Connect Prowlarr" again.

**4. Installation.** Only download Prowlarr from prowlarr.com or github.com/Prowlarr/Prowlarr, and keep it
up to date. On Windows, the installer asks for administrator rights to install a service;
that is no reason to accept an installer from anywhere else.

**5. Privacy.** On BitTorrent, your IP address is visible to every peer, including companies that monitor
exchanges for rights holders. In Watch Together, room members also see each other's IP addresses.

**6. Accounts on private trackers.** They often require you to keep sharing (ratio) and forbid some clients.
WatchParty does not keep sharing by default: check their rules before linking your account, or you may be banned.

**7. Sites protected by an anti-bot check.** WatchParty does not bypass these protections, and this repository
will not provide the means to do so.

## Data

- Settings and library index: Electron's `userData` folder (`%APPDATA%\watchparty` on Windows, `~/.config/watchparty` on Linux).
- Next to the movies: `<movies folder>/.watchparty/<infohash>/meta.json` and `source.torrent`. These files are enough to rebuild the library and to start Watch Together again on a movie already downloaded.
