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

### Prowlarr et sources : risques et précautions

Prowlarr ne fait que chercher : il interroge les indexeurs qu'on lui ajoute et renvoie des liens.
Les risques viennent surtout de ce qu'on télécharge, du protocole BitTorrent et de la façon dont Prowlarr est installé.

**1. Droit d'auteur (le risque principal).**
En Suisse, télécharger une œuvre publiée pour son usage privé est en principe toléré (art. 19 LDA), mais
**mettre une œuvre à disposition d'autres personnes est interdit**, même sans le vouloir. Or BitTorrent envoie
des morceaux du fichier aux autres pendant qu'il le télécharge : chaque téléchargement d'un film protégé est
donc aussi un partage. Les logiciels et les jeux ne sont jamais couverts par l'usage privé. Ailleurs (France,
Allemagne, etc.), même le simple téléchargement est souvent illégal et surveillé.
- Ne télécharger que des contenus libres de droits ou sous licence libre (films du domaine public, Creative
  Commons, films Blender, Internet Archive...), ou pour lesquels on a les droits.
- Choisir des indexeurs qui ne proposent que ce type de contenu.
- Un VPN cache l'adresse IP mais ne rend rien légal.
- WatchParty ferme un torrent dès la fin du téléchargement (réglable) : cela limite le partage, mais ne
  l'empêche pas pendant le téléchargement.

**2. Fichiers piégés.** Les indexeurs publics contiennent de fausses releases : `.exe`, raccourcis `.lnk`,
archives protégées par mot de passe, « codecs » à installer.
- WatchParty refuse un torrent sans vidéo et ne lit que le fichier vidéo, avec mpv.
- Ne jamais lancer un autre fichier du dossier téléchargé, ni installer quoi que ce soit qu'une release demande.
- Garder mpv et WatchParty à jour (le lecteur est la seule chose qui ouvre le fichier).

**3. Exposition de Prowlarr sur le réseau.** Prowlarr est un serveur web (port 9696) qui détient les comptes
des indexeurs et une clé API qui donne tout pouvoir sur lui.
- Laisser l'authentification activée (Settings > General > Security), avec un mot de passe solide.
- Ne jamais ouvrir le port 9696 sur la box ni l'exposer sur Internet.
- Ne pas partager la clé API ni le `config.xml`. WatchParty la chiffre (safeStorage) et ne la montre jamais.
  En cas de doute : Settings > General > API Key > régénérer, puis « Connecter Prowlarr » à nouveau.

**4. Installation.** Ne télécharger Prowlarr que depuis prowlarr.com ou github.com/Prowlarr/Prowlarr, et le
garder à jour. Sous Windows, l'installeur demande les droits administrateur pour installer un service ;
ce n'est pas une raison d'accepter un installeur venu d'ailleurs.

**5. Vie privée.** Sur BitTorrent, son adresse IP est visible de tous les pairs, y compris des sociétés
qui surveillent les échanges pour les ayants droit. En watchparty, les membres de la room voient aussi l'adresse
IP des autres.

**6. Comptes sur les trackers privés.** Ils exigent souvent de repartager (ratio) et interdisent certains
clients. WatchParty ne repartage pas par défaut : vérifier leurs règles avant d'y relier son compte, sous peine
de bannissement.

**7. Sites protégés par une vérification anti-robots.** WatchParty ne contourne pas ces protections, et ce dépôt
n'en fournira pas les moyens.

## Données

- Réglages et index de la librairie : dossier `userData` d'Electron (`%APPDATA%\watchparty` sous Windows, `~/.config/watchparty` sous Linux).
- À côté des films : `<dossier des films>/.watchparty/<infohash>/meta.json` et `source.torrent`. Ces fichiers suffisent à reconstruire la librairie et à relancer une watchparty sur un film déjà téléchargé.
