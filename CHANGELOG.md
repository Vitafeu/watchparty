# Changelog

All notable changes to WatchParty. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and versions follow [Semantic Versioning](https://semver.org/).

## [0.3.5] - 2026-12-16

### Changed
- Watch Together: the copied invitation is now an https link, clickable in Discord, WhatsApp and the like. It
  opens a small page that launches WatchParty on the room, with the code and a download link as fallbacks. The
  room code stays in the part of the link that is never sent to a server. Pasting a whole link in the code
  field also works.
- Watch Together: an invitation link now joins the room right away, without checking the code and clicking
  Join. If you are already in another room, you are asked to leave it first.
- Updates: the first check for a new version of the app runs 2 seconds after launch, and the check for new
  episodes of the series in My list 10 seconds after launch.

### Fixed
- Releases of a series or movie with a short title no longer include other titles that contain it: "House"
  (Dr House) no longer finds House of the Dragon or House of Cards. The title of the release must now be the
  title of the series or movie, its original title, or one of its other titles on TMDB ("House M.D."); leading
  articles, a year or a country tag ("The Office US") and initials ("S.H.I.E.L.D.") are still recognized.

## [0.3.4] - 2026-12-12

### Added
- Watch Together: a relay for the connections between members behind strict NATs, run by a member with an
  easy network elected by the host; the traffic stays encrypted end to end. The member list shows the relay.
- Library: search (title, original title, release, year), filters by type, genre and watched state, and sort by
  date added, last watched, title, year or size. Genres come from TMDB, filled in the background for older items.
- Settings > About: "Copy the diagnostic" (version, system, state, last log lines), without IP addresses, keys,
  tokens, magnet links or home folder.
- Discord Rich Presence (off by default): what you watch, alone or in Watch Together, on your Discord profile,
  with or without the title. Needs the id of a Discord application (see the README).

### Changed
- Secrets (TMDB and source API keys) use the asynchronous keychain functions of Electron: the deprecation
  warnings are gone, and secrets are encrypted again when the system rotates its key. Existing keys are read
  as before.
- More useful logs and diagnostic: Discord connection state, network type (firewalled, randomized NAT) from
  startup, genres filled in.

### Security
- Linux AppImage: the Chromium sandbox is now on wherever the system allows it (user namespaces); the launcher
  only turns it off on systems without them. Settings > About shows whether it is on.

### Fixed
- Watch Together: two members who joined at the same moment could stay connected only to the host, never to
  each other. The host now tells everyone who is in the room, and members keep searching for the ones they miss.

### Developers
- `scripts/relay-lab.sh` (Linux, root): checks the relay behind simulated strict NATs, with network namespaces
  and a private DHT (`WATCHPARTY_DHT_BOOTSTRAP`). `--control` checks that the guests cannot connect without it.

## [0.3.3] - 2026-12-11

### Changed
- Resolution: a screen between two common resolutions (1440p, ultrawide, 1366×768...) now aims for the one
  above (4K for 1440p), since 1440p releases are rare.
- The resolution setting is now a **target** ("Target resolution"): choosing 4K aims for 4K releases even on a
  1080p screen (it used to only cap the resolution, so 4K kept 1080p on such a screen).

## [0.3.2] - 2026-12-11

### Changed
- Updates: the app looks for a new version a few seconds after launch and asks before downloading it
  ("Update" or "Later"), with the release notes; it then downloads it and restarts on it, unless a room or the
  player is open. "Later" keeps a reminder in the sidebar.

## [0.3.1] - 2026-12-11

### Fixed
- An error dialog ("Cannot read properties of null (reading '_debugId')") could appear at the end of a
  download: a peer connection timer of the torrent library fired after the torrent was closed. The download
  itself was not affected.

### Documentation
- The release guide now creates the draft release first, so that the uploads cannot end up in two drafts.

## [0.3.0] - 2026-12-11

First public release, and the first one that updates itself.

### Added
- **Automatic updates** from the GitHub releases (Windows installer and Linux AppImage): checked at startup and
  every 6 hours, downloaded in the background, installed on restart or when the app quits.
- **Series**: seasons and episodes from TMDB, versions per episode, season packs, one poster per series in the
  library, "Find the episodes on disk" for older downloads.
- **Watch Together** (the synchronized room, formerly "watch party"):
  - a whole season or a single episode; the host picks the episode and the rest downloads behind it;
  - next episode after a 10 s countdown, and a queue whose next item downloads in the background for everyone;
  - chat, reactions and who paused, played or jumped, drawn over the video in mpv;
  - "Wait for me" for any member (H in the player), and a pause when a watching member loses the connection;
  - media picker with search, change of media at any time, players that follow the episode changes;
  - auto-close option, invitation links (`watchparty://join/<code>`), version check between members;
  - low-latency P2P voice chat, with the volume of each member.
- **Resume** where a movie or episode was left, "Continue watching", watched marks.
- **My list** (favorites) and **new episodes** of its series (home page row and notification).
- **Free up space**: delete what was already watched, file by file, on request.
- Right-click menus everywhere, and keyboard shortcuts (Ctrl+K quick search, Space and arrows for the player,
  Ctrl+1…5 for the pages, ? for the list).
- Settings: language in English, French, German or Spanish; open the player in full screen (on by default).
- Disk space used by the library, and an `npm run reset` command for developers.
- New dark-cinema design, animations and app icon.

### Changed
- The room feature is now called "Watch Together"; WatchParty remains the name of the app.
- Comments and documentation are in English; the README has an installation guide (with Prowlarr) and a
  section on the risks of sources.

### Fixed
- mpv now closes reliably on Windows, also when the `mpv.exe` found is a launcher (Scoop, Chocolatey).
- Peer connection resets (uTP) no longer open an error dialog.
- The episodes of a season pack all stay in the library after a Watch Together on one of them.
- Poster rows: same size for every poster, hover glow no longer cut at the edges.

### Security
- Many hardening measures: sandboxed windows, strict content security policy, validated inputs on every IPC
  call, encrypted API keys, checks of torrent file names before anything is written, checksums of the bundled
  mpv binaries.

## [0.2.0] and earlier

Private development builds.

[0.3.5]: https://github.com/Vitafeu/watchparty/releases/tag/v0.3.5
[0.3.4]: https://github.com/Vitafeu/watchparty/releases/tag/v0.3.4
[0.3.3]: https://github.com/Vitafeu/watchparty/releases/tag/v0.3.3
[0.3.2]: https://github.com/Vitafeu/watchparty/releases/tag/v0.3.2
[0.3.1]: https://github.com/Vitafeu/watchparty/releases/tag/v0.3.1
[0.3.0]: https://github.com/Vitafeu/watchparty/releases/tag/v0.3.0