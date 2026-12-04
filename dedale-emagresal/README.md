# 🌀 Dédale Émagrésal — Nuit de l'Info

Labyrinthe 2D néon aux couleurs laser : franchis un maximum de portes, subis leurs
effets imprévisibles, détruis des murs pour créer des raccourcis et atteins la sortie
avant la fin du chrono. Grimpe dans les classements du serveur, affronte un ami en
ligne ou en local, et laisse tes potes suivre ta partie en spectateur.

## 🚀 Lancement

**Windows** : double-clic sur `run.bat` — **Linux / macOS** : `./run.sh`

ou à la main :

```bash
pip install -r requirements.txt
python server/app.py
```

- Joueur : http://localhost:5000
- Vue spectateur : http://localhost:5000/visitor
- Depuis un **autre ordinateur du même réseau** : http://IP-DU-PC-SERVEUR:5000
  (IP visible avec `ipconfig` sous Windows, `ip a` / `ifconfig` sous Linux/macOS ;
  autorise Python dans le pare-feu si Windows le demande).
- Port différent : `PORT=8080 python server/app.py` (Windows : `set PORT=8080` puis `python server\app.py`).

> Le **solo** et le **2 joueurs local** n'ont besoin ni d'Internet ni du multijoueur
> (la librairie Socket.IO est embarquée dans `static/js/vendor/`).

## 🎮 Contrôles

| Action | Solo / en ligne | Joueur 1 (local) | Joueur 2 (local) |
|---|---|---|---|
| Se déplacer | Flèches ou ZQSD | Z Q S D | Flèches |
| Tirer (direction du regard) | `Espace` | `Espace` | `Entrée` |
| Tirer vers un point | Clic sur le canvas | Clic sur le canvas | — |
| Interagir (ouvrir / fermer une porte) | `E` | `E` | `0` du pavé numérique |
| Quitter | `Échap` | `Échap` | `Échap` |

**Interaction** : près d'une porte, `E` (ou `0`) la **ferme** : barrière néon qui bloque
les joueurs et les tirs (sauf mode fantôme 👻). Elle se rouvre au bout de 8 s, ou
quand un joueur interagit à nouveau. Impossible de fermer une porte sur quelqu'un.

## 🚪 Les portes (chaque porte peut avoir 1 à 3 effets successifs !)

Contrôles inversés, directions tournées, points inversés ou doublés, survitesse,
ralenti, bouclier, mode fantôme (traverse les murs), téléportation, ± temps,
paralysie, accessoire 👑… Certaines portes sont **mystérieuses** (« ? ») :
leur apparence ne révèle rien.

**Combos** : enchaîne 3 portes de la même couleur (+75 pts) ou la séquence
secrète 🔴🟢🔵 (+150 pts et bouclier) !

## 🧱 Murs destructibles

Tire sur un mur **orange** : il s'ouvre (+15 pts, −2 s) → raccourci !
Tire sur un mur indestructible : −5 pts, −1 s. Les bots tirent aussi sur toi
(−5 pts si tu n'as pas de bouclier) ; un tir bien placé les neutralise (+25 pts).

## 🏆 Classements (serveur SQLite)

Score, portes franchies, nombre de clics, temps restant — top 10 de chaque.

## 🌐 Modes

- **Solo** (avec bots tireurs en option)
- **2 joueurs local** : même écran, même labyrinthe, commandes séparées, pseudo,
  score et statistiques par joueur. La partie se termine quand les deux sont sortis
  (ou à la fin du chrono) ; le meilleur score gagne.
- **Multijoueur en ligne** (2 à 4 joueurs, Socket.IO) :
  1. « Multijoueur en ligne » → saisis ton pseudo → **Créer une salle** (code à 4 caractères) ;
  2. les autres saisissent le code → **Rejoindre une salle** ;
  3. la salle d'attente affiche les joueurs (arrivées, départs, déconnexions) ;
  4. l'**hôte** choisit la durée et clique **Lancer la partie** ;
  5. à la fin, **Rejouer** ramène tout le monde dans la même salle.
  En cas de coupure ou de rechargement de la page, le joueur est **reconnecté
  automatiquement** à sa partie (60 s pour revenir en jeu, 20 s en salle d'attente).
- **Spectateur** (`/visitor`) : suis une salle en direct

### Comment fonctionne le mode en ligne

Le **serveur fait autorité** (`server/engine.py`) : il génère le labyrinthe (même
algorithme et même graine que le client), simule la partie à 30 Hz (déplacements,
collisions, portes et leurs effets, téléportations, tirs, murs détruits, combos,
chrono, sortie) et diffuse l'état à tous les joueurs. Les clients n'envoient que
leurs **touches, tirs et interactions** ; le serveur les valide (cadence de tir,
clics limités, joueur paralysé…). Les scores ne peuvent donc pas être falsifiés et
sont enregistrés dans le classement par le serveur lui-même.

## 📁 Structure

```
dedale-emagresal/
├── README.md
├── requirements.txt
├── run.sh / run.bat
├── server/
│   ├── app.py              # Flask + Flask-SocketIO : classements SQLite, salles, boucle de jeu
│   └── engine.py           # moteur autoritaire du mode en ligne (règles identiques au client)
└── static/
    ├── index.html          # menu + jeu
    ├── visitor.html        # vue spectateur
    ├── css/style.css
    └── js/
        ├── audio.js        # sons synthétisés (WebAudio, libres de droits)
        ├── effects.js      # définition des effets de portes
        ├── maze.js         # génération procédurale du labyrinthe (seeded)
        ├── entities.js     # joueurs & bots
        ├── game.js         # moteur : physique, tirs, portes, combos, rendu
        ├── net.js          # API REST + SocketIO (reconnexion auto, repli hors-ligne)
        ├── main.js         # UI, HUD, saisie, local 2 joueurs, salle d'attente, client en ligne
        ├── visitor.js      # rendu spectateur
        └── vendor/socket.io.min.js
tests/                      # tests automatiques (voir plus bas)
```

## ⚖️ Règles

- Chrono 90 s / 2 min / 3 min au choix.
- Porte franchie : **+10 pts**. Sortie atteinte : **bonus = 2 × temps restant**.
- Le joueur (ou l'équipe) avec le plus de points gagne.
- Tout est mesuré : score, portes, clics, tirs, temps restant.

## ☁️ Mise en ligne

**Recommandé : Render** (ou Railway, Fly.io, un VPS). Le multijoueur garde les salles et
les parties en mémoire dans **un seul processus permanent** :

- Render → *New* → *Blueprint* → choisis le dépôt GitHub (le fichier `render.yaml` est détecté).
- Ou en manuel : Build `pip install -r requirements.txt`,
  Start `gunicorn -w 1 --threads 100 -b 0.0.0.0:$PORT server.app:app`.
- Garde **1 seul worker** (`-w 1`), sinon deux joueurs peuvent tomber sur deux processus différents.

**Vercel** : `pyproject.toml` contient le point d'entrée (`server.app:app`). Solo et 2 joueurs
local y fonctionnent. Pour le multijoueur en ligne, Vercel n'est pas adapté : les connexions sont
réparties sur plusieurs instances, alors que les salles sont en mémoire. Le classement est aussi
remis à zéro, car la base est stockée dans `/tmp`.

## 🧪 Tests

Serveur lancé sur le port 5055 (`PORT=5055 python server/app.py`) :

```bash
node tests/engine_local.js .                          # moteur : mode 2 joueurs local
pip install "python-socketio[client]" websocket-client
python tests/protocol_test.py http://localhost:5055   # salles, synchro, triche, reconnexion
pip install playwright && python -m playwright install chromium
python tests/browser_local.py  http://localhost:5055/                          # navigateur, local
python tests/browser_online.py http://localhost:5055/ http://IP-DU-PC:5055/    # 2 navigateurs en ligne
```

Bonne nuit, et que la sortie soit avec toi. 🕹️
