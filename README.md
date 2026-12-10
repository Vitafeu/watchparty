# WatchParty

Application de bureau (Windows, Linux) pour chercher des films, les télécharger dans la meilleure qualité pour son écran, et les regarder seul ou en watchparty P2P synchronisée. Chacun a sa propre copie : pas de serveur, pas de lag.

WatchParty ne fournit aucun contenu. L'utilisateur ajoute ses propres sources et reste responsable de leur légalité.

## Commandes

```bash
npm install          # dépendances
npm run dev          # développement (rechargement à chaud de l'interface)
npm start            # aperçu de la version compilée
npm test             # tests des modules purs (analyse des releases, classement, détection)
npm run dist:linux   # AppImage (sous Linux)
npm run dist:win     # installeur NSIS (sous Windows)
```

Variables utiles : `WATCHPARTY_MPV` (chemin de mpv), `WATCHPARTY_MPV_ARGS` (options en plus, ex. `--hwdec=no`).

## Architecture

```
src/
  main/                      processus principal (Node)
    index.js                 crée les services et les relie à l'interface
    window.js                fenêtre principale verrouillée
    ipc.js                   toutes les fonctions appelables par l'interface, validées
    catalog.js               releases d'un film + classement selon l'écran
    services/
      settings.js            réglages (secrets chiffrés par le système)
      library.js             librairie + métadonnées sauvegardées à côté des films
      tmdb.js                catalogue TMDB (affiches, populaires, recherche)
      http.js                réseau : requêtes limitées + navigateur caché pour les sites en JS
    sources/
      manager.js             recherche sur toutes les sources, dédoublonnage, résolution du lien
      prowlarr.js            Prowlarr : détection de l'instance locale + recherche globale
      torznab.js             flux Torznab (Jackett, indexeur Prowlarr seul...)
      magnet.js              outils magnet
      html/detect.js         détection automatique de la recherche sur un site
      html/scrape.js         extraction générique des résultats
    media/
      release.js             analyse d'un nom de release (résolution, langue, codec...)
      rank.js                choix de la meilleure version
    torrent/
      downloads.js           téléchargements solo
      util.js                outils WebTorrent communs
    party/
      controller.js          logique de la watchparty
      room.js                room P2P (Hyperswarm)
      sync.js                synchro play / pause / seek
      party-torrent.js       torrent partagé de la room (coupé une fois que tout le monde a fini)
    player/mpv.js            pilotage de mpv par IPC
  preload/index.js           pont sécurisé main <-> interface (window.api)
  renderer/                  interface React
    src/pages/               Accueil, Recherche, Fiche film, Librairie, Téléchargements, Watchparty, Options, Onboarding
    src/components/          composants réutilisables
    src/lib/                 état global, navigation, formatage
test/                        tests node:test des modules purs
scripts/                     build de mpv, vérification des binaires embarqués
```

## Sources

Le plus simple : installer Prowlarr, y ajouter ses indexeurs, puis « Connecter Prowlarr » dans WatchParty.
La clé API est lue dans le `config.xml` de Prowlarr (`C:\ProgramData\Prowlarr` sous Windows, `~/.config/Prowlarr`
ou `~/.config/prowlarr` sous Linux), et la recherche passe par `/api/v1/search` sur tous les indexeurs à la fois.

## Données

- Réglages et index de la librairie : dossier `userData` d'Electron (`%APPDATA%\watchparty` sous Windows, `~/.config/watchparty` sous Linux).
- À côté des films : `<dossier des films>/.watchparty/<infohash>/meta.json` et `source.torrent`. Ces fichiers suffisent à reconstruire la librairie et à relancer une watchparty sur un film déjà téléchargé.
