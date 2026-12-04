#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Serveur « Dédale Émagrésal » — classements (SQLite) + multijoueur (SocketIO).

Lance :  python server/app.py   puis ouvre http://localhost:5000
"""
import os
import random
import secrets
import sqlite3
import string
import sys
import threading
import time
import unicodedata

from flask import Flask, jsonify, request, send_from_directory
from flask_socketio import SocketIO, emit, join_room, leave_room

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from engine import GameSim  # noqa: E402  (moteur autoritaire du mode en ligne)

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
STATIC = os.path.join(BASE, "static")
# Emplacement de la base : variable DB_PATH, sinon /tmp sur Vercel (disque en lecture seule)
DB = os.environ.get("DB_PATH") or (
    "/tmp/scores.db" if os.environ.get("VERCEL") else os.path.join(BASE, "server", "scores.db"))

app = Flask(__name__, static_folder=STATIC, static_url_path="/static")
app.config["JSON_AS_ASCII"] = False
socketio = SocketIO(app, cors_allowed_origins="*", async_mode="threading")

# ------------------------------------------------------------------ #
#  Base de données : classements                                      #
# ------------------------------------------------------------------ #
SCHEMA = """CREATE TABLE IF NOT EXISTS scores(
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    pseudo TEXT NOT NULL,
    mode TEXT NOT NULL DEFAULT 'solo',
    score INTEGER NOT NULL,
    doors INTEGER NOT NULL DEFAULT 0,
    clicks INTEGER NOT NULL DEFAULT 0,
    time_left REAL NOT NULL DEFAULT 0,
    created_at REAL NOT NULL)"""

def db():
    con = sqlite3.connect(DB, timeout=5)
    con.row_factory = sqlite3.Row
    con.execute(SCHEMA)          # recrée la table si le fichier a été supprimé
    return con

def init_db():
    try:
        db().close()
    except sqlite3.Error as exc:
        print("Base de scores indisponible :", exc)

init_db()

LB_QUERIES = {
    "score":  "SELECT pseudo,mode,score,doors,clicks,time_left FROM scores ORDER BY score DESC LIMIT 10",
    "doors":  "SELECT pseudo,mode,score,doors,clicks,time_left FROM scores ORDER BY doors DESC LIMIT 10",
    "clicks": "SELECT pseudo,mode,score,doors,clicks,time_left FROM scores ORDER BY clicks DESC LIMIT 10",
    "time":   "SELECT pseudo,mode,score,doors,clicks,time_left FROM scores ORDER BY time_left DESC LIMIT 10",
}

@app.route("/")
def index():
    return send_from_directory(STATIC, "index.html")

@app.route("/visitor")
def visitor_page():
    return send_from_directory(STATIC, "visitor.html")

@app.get("/api/health")
def health():
    return jsonify(ok=True, ts=time.time())

@app.get("/api/leaderboard")
def leaderboard():
    kind = request.args.get("type", "score")
    con = db()
    rows = [dict(r) for r in con.execute(LB_QUERIES.get(kind, LB_QUERIES["score"]))]
    con.close()
    return jsonify(type=kind, entries=rows)

@app.post("/api/score")
def submit_score():
    d = request.get_json(force=True) or {}
    pseudo = (str(d.get("pseudo", "Anonyme")) or "Anonyme")[:20]
    mode = str(d.get("mode", "solo"))[:10]
    try:
        score = int(d.get("score", 0))
        doors = int(d.get("doors", 0))
        clicks = int(d.get("clicks", 0))
        tl = float(d.get("time_left", 0))
    except (TypeError, ValueError):
        return jsonify(error="invalid"), 400
    con = db()
    cur = con.execute(
        "INSERT INTO scores(pseudo,mode,score,doors,clicks,time_left,created_at)"
        " VALUES(?,?,?,?,?,?,?)",
        (pseudo, mode, score, doors, clicks, tl, time.time()),
    )
    con.commit()
    rid = cur.lastrowid
    con.close()
    return jsonify(ok=True, id=rid)

# ------------------------------------------------------------------ #
#  Multijoueur en ligne : salles + simulation autoritaire             #
# ------------------------------------------------------------------ #
MAX_PLAYERS = 4          # joueurs max par salle
MIN_PLAYERS = 2          # joueurs requis pour lancer
TICK_RATE = 30           # simulation serveur : 30 pas / s
SYNC_EVERY = 30          # resynchro complète du labyrinthe : 1 fois / s
LOBBY_GRACE = 20         # secondes pour se reconnecter en salle d'attente
GAME_GRACE = 60          # secondes pour se reconnecter en cours de partie
DURATIONS = (90, 120, 180)

rooms = {}               # code -> Room
rooms_lock = threading.RLock()
sid_players = {}         # sid -> (code, pid)
sid_watchers = {}        # sid -> code


class Room:
    def __init__(self, code):
        self.code = code
        self.lock = threading.RLock()
        self.players = {}        # pid -> dict(id,name,sid,token,connected,disc_at)
        self.host = None
        self.state = "lobby"     # lobby | playing
        self.seed = random.randrange(1, 2 ** 31)
        self.duration = 120
        self.sim = None
        self.game_id = 0
        self.created = time.time()

    def info(self):
        return {
            "code": self.code,
            "host": self.host,
            "state": self.state,
            "max": MAX_PLAYERS,
            "min": MIN_PLAYERS,
            "players": [
                {"id": p["id"], "name": p["name"], "connected": p["connected"],
                 "host": p["id"] == self.host}
                for p in self.players.values()
            ],
        }

    def connected_players(self):
        return [p for p in self.players.values() if p["connected"]]

    def pick_new_host(self):
        if self.host in self.players and self.players[self.host]["connected"]:
            return
        for p in self.players.values():
            if p["connected"]:
                self.host = p["id"]
                return
        self.host = next(iter(self.players), None)


def clean_pseudo(raw, default="Joueur"):
    txt = "".join(ch for ch in str(raw or "") if unicodedata.category(ch)[0] != "C")
    txt = " ".join(txt.split())[:20]
    return txt or default


def new_code(n=4):
    alphabet = string.ascii_uppercase + string.digits
    while True:
        c = "".join(random.choices(alphabet, k=n))
        if c not in rooms:
            return c


def unique_name(room, name):
    names = {p["name"] for p in room.players.values()}
    if name not in names:
        return name
    i = 2
    while (name[:17] + " " + str(i)) in names:
        i += 1
    return name[:17] + " " + str(i)


def broadcast_room(room, event=None):
    socketio.emit("room_update", room.info(), to=room.code)
    if event:
        socketio.emit("room_event", event, to=room.code)


def game_payload(room):
    return {
        "code": room.code,
        "seed": room.sim.maze.seed,
        "maze": room.sim.maze.serialize(),
        "time": room.duration,
        "players": room.sim.roster(),
    }


def add_player(room, name):
    pid = secrets.token_hex(4)
    token = secrets.token_urlsafe(18)
    room.players[pid] = {"id": pid, "name": unique_name(room, name), "sid": request.sid,
                         "token": token, "connected": True, "disc_at": None}
    sid_players[request.sid] = (room.code, pid)
    join_room(room.code)
    return room.players[pid]


def detach_sid_from_rooms(sid):
    """Si ce socket était déjà dans une salle, il la quitte proprement."""
    ref = sid_players.get(sid)
    if ref:
        remove_player(ref[0], ref[1], reason="leave")


def remove_player(code, pid, reason="leave"):
    with rooms_lock:
        room = rooms.get(code)
    if not room:
        return
    with room.lock:
        pl = room.players.get(pid)
        if not pl:
            return
        if pl["sid"] in sid_players and sid_players[pl["sid"]] == (code, pid):
            sid_players.pop(pl["sid"], None)
            try:
                leave_room(code, sid=pl["sid"])
            except Exception:
                pass
        name = pl["name"]
        if room.state == "playing" and room.sim and pid in room.sim.players:
            # en partie : le joueur garde ses stats mais abandonne
            sp = room.sim.players[pid]
            sp.left = True
            sp.connected = False
            room.sim.clear_input(pid)
            room.sim.check_all_done()
            pl["connected"] = False
            pl["left"] = True
        else:
            room.players.pop(pid, None)
        room.pick_new_host()
        empty = not room.connected_players()
        if empty and room.state == "lobby":
            with rooms_lock:
                rooms.pop(code, None)
            return
    broadcast_room(room, {"type": "leave" if reason == "leave" else "timeout", "name": name})


# ---------------- salle d'attente ----------------
@socketio.on("create_room")
def on_create(data):
    data = data if isinstance(data, dict) else {}
    detach_sid_from_rooms(request.sid)
    with rooms_lock:
        code = new_code()
        room = Room(code)
        rooms[code] = room
    with room.lock:
        pl = add_player(room, clean_pseudo(data.get("pseudo"), "Hôte"))
        room.host = pl["id"]
    emit("room_joined", {"code": code, "you": pl["id"], "token": pl["token"], "name": pl["name"]})
    broadcast_room(room, {"type": "create", "name": pl["name"]})


@socketio.on("join_room")
def on_join(data):
    data = data if isinstance(data, dict) else {}
    code = str(data.get("code", "")).upper().strip()[:8]
    with rooms_lock:
        room = rooms.get(code)
    if not room:
        emit("join_error", {"error": "Code de salle invalide"})
        return
    if sid_players.get(request.sid, (None,))[0] == code:
        emit("join_error", {"error": "Tu es déjà dans cette salle"})
        return
    detach_sid_from_rooms(request.sid)
    with room.lock:
        if room.state != "lobby":
            emit("join_error", {"error": "Partie déjà commencée dans cette salle"})
            return
        if len(room.players) >= MAX_PLAYERS:
            emit("join_error", {"error": "Salle pleine (%d joueurs max)" % MAX_PLAYERS})
            return
        pl = add_player(room, clean_pseudo(data.get("pseudo")))
        room.pick_new_host()
    emit("room_joined", {"code": code, "you": pl["id"], "token": pl["token"], "name": pl["name"]})
    broadcast_room(room, {"type": "join", "name": pl["name"]})


@socketio.on("rejoin")
def on_rejoin(data):
    """Reconnexion (coupure réseau, rechargement de page…) avec le jeton reçu."""
    data = data if isinstance(data, dict) else {}
    code = str(data.get("code", "")).upper().strip()[:8]
    token = str(data.get("token", ""))
    with rooms_lock:
        room = rooms.get(code)
    if not room:
        emit("rejoin_failed", {"error": "La salle n'existe plus"})
        return
    with room.lock:
        pl = next((p for p in room.players.values()
                   if p["token"] and secrets.compare_digest(p["token"], token)), None)
        if not pl or pl.get("left"):
            emit("rejoin_failed", {"error": "Session expirée"})
            return
        old = pl["sid"]
        if old != request.sid and sid_players.get(old) == (code, pl["id"]):
            sid_players.pop(old, None)
        pl["sid"] = request.sid
        pl["connected"] = True
        pl["disc_at"] = None
        sid_players[request.sid] = (code, pl["id"])
        join_room(code)
        room.pick_new_host()
        playing = room.state == "playing" and room.sim and pl["id"] in room.sim.players
        if playing:
            room.sim.players[pl["id"]].connected = True
            payload = game_payload(room)
            payload["snapshot"] = room.sim.snapshot(with_sync=True)
            # les événements « consommés » ici sont renvoyés au reste de la salle
            ev = payload["snapshot"].get("ev")
            if ev:
                room.sim.events = list(ev)
                payload["snapshot"].pop("ev", None)
    emit("room_joined", {"code": code, "you": pl["id"], "token": pl["token"],
                         "name": pl["name"], "rejoined": True})
    broadcast_room(room, {"type": "reconnect", "name": pl["name"]})
    if playing:
        emit("game_start", payload)


@socketio.on("leave_room")
def on_leave(_data=None):
    ref = sid_players.get(request.sid)
    if ref:
        remove_player(ref[0], ref[1], reason="leave")


@socketio.on("start_game")
def on_start(data):
    data = data if isinstance(data, dict) else {}
    ref = sid_players.get(request.sid)
    if not ref:
        return
    with rooms_lock:
        room = rooms.get(ref[0])
    if not room:
        return
    with room.lock:
        if room.host != ref[1] or room.state != "lobby":
            emit("start_error", {"error": "Seul l'hôte peut lancer la partie"})
            return
        # les joueurs déconnectés en salle d'attente ne sont pas embarqués
        for pid in [p["id"] for p in room.players.values() if not p["connected"]]:
            room.players.pop(pid, None)
        active = room.connected_players()
        if len(active) < MIN_PLAYERS:
            emit("start_error", {"error": "Il faut au moins %d joueurs connectés" % MIN_PLAYERS})
            return
        try:
            dur = int(data.get("time", 120))
        except (TypeError, ValueError):
            dur = 120
        room.duration = dur if dur in DURATIONS else 120
        room.seed = random.randrange(1, 2 ** 31)
        room.sim = GameSim(room.seed, [(p["id"], p["name"]) for p in active], room.duration)
        room.state = "playing"
        room.game_id += 1
        gid = room.game_id
        payload = game_payload(room)
    broadcast_room(room)
    socketio.emit("game_start", payload, to=room.code)
    socketio.start_background_task(game_loop, room.code, gid)


# ---------------- entrées de jeu (validées par le serveur) ----------------
def current_sim(sid):
    ref = sid_players.get(sid)
    if not ref:
        return None, None, None
    with rooms_lock:
        room = rooms.get(ref[0])
    if not room or room.state != "playing" or not room.sim:
        return None, None, None
    return room, room.sim, ref[1]


@socketio.on("input")
def on_input(data):
    room, sim, pid = current_sim(request.sid)
    if sim and isinstance(data, dict):
        with room.lock:
            sim.set_input(pid, data)


@socketio.on("shoot")
def on_shoot(data):
    room, sim, pid = current_sim(request.sid)
    if not sim:
        return
    data = data if isinstance(data, dict) else {}
    with room.lock:
        sim.shoot(pid, data.get("tx"), data.get("ty"), bool(data.get("click")), time.time())


@socketio.on("interact")
def on_interact(_data=None):
    room, sim, pid = current_sim(request.sid)
    if sim:
        with room.lock:
            sim.interact(pid)


def game_loop(code, gid):
    """Boucle autoritaire : simule, puis diffuse l'état à toute la salle."""
    dt = 1.0 / TICK_RATE
    tick = 0
    nxt = time.perf_counter()
    while True:
        with rooms_lock:
            room = rooms.get(code)
        if not room:
            return
        with room.lock:
            if room.game_id != gid or room.state != "playing" or not room.sim:
                return
            sim = room.sim
            sim.step(dt)
            tick += 1
            snap = sim.snapshot(with_sync=(tick % SYNC_EVERY == 0))
            over = sim.over
        socketio.emit("snapshot", snap, to=code)
        if over:
            finish_game(room, gid)
            return
        nxt += dt
        delay = nxt - time.perf_counter()
        if delay > 0:
            socketio.sleep(delay)
        else:
            nxt = time.perf_counter()


def finish_game(room, gid):
    with room.lock:
        if room.game_id != gid or not room.sim:
            return
        sim = room.sim
        results = sim.results()
        payload = {"reason": sim.reason, "winner": sim.winner, "tie": sim.tie,
                   "results": results, "timeLeft": round(sim.time_left)}
        tl = sim.time_left
        room.sim = None
        room.state = "lobby"
        room.seed = random.randrange(1, 2 ** 31)
        # les joueurs ayant abandonné quittent la salle
        for pid in [p["id"] for p in room.players.values() if p.get("left")]:
            room.players.pop(pid, None)
        room.pick_new_host()
    socketio.emit("game_over", payload, to=room.code)
    broadcast_room(room)
    # scores calculés par le serveur => classement non falsifiable
    try:
        con = db()
        for r in results:
            con.execute(
                "INSERT INTO scores(pseudo,mode,score,doors,clicks,time_left,created_at)"
                " VALUES(?,?,?,?,?,?,?)",
                (r["name"], "online", r["score"], r["doors"], r["clicks"], round(tl), time.time()),
            )
        con.commit()
        con.close()
    except sqlite3.Error as exc:
        print("Erreur d'enregistrement des scores :", exc)


# ---------------- spectateurs ----------------
@socketio.on("watch")
def on_watch(data):
    data = data if isinstance(data, dict) else {}
    code = str(data.get("code", "")).upper().strip()[:8]
    with rooms_lock:
        room = rooms.get(code)
    if not room:
        emit("watch_error", {"error": "Code invalide"})
        return
    sid_watchers[request.sid] = code
    join_room(code)
    with room.lock:
        info = room.info()
        payload = None
        if room.state == "playing" and room.sim:
            payload = game_payload(room)
    emit("watching", {"code": code, "players": [p["name"] for p in info["players"]]})
    emit("room_update", info)
    if payload:
        emit("game_start", payload)


# ---------------- déconnexions ----------------
@socketio.on("disconnect")
def on_disconnect(*_args):
    sid_watchers.pop(request.sid, None)
    ref = sid_players.pop(request.sid, None)
    if not ref:
        return
    code, pid = ref
    with rooms_lock:
        room = rooms.get(code)
    if not room:
        return
    with room.lock:
        pl = room.players.get(pid)
        if not pl or pl["sid"] != request.sid:
            return
        pl["connected"] = False
        pl["disc_at"] = time.time()
        if room.state == "playing" and room.sim and pid in room.sim.players:
            room.sim.players[pid].connected = False
            room.sim.clear_input(pid)
            room.sim.check_all_done()
        room.pick_new_host()
        name = pl["name"]
    broadcast_room(room, {"type": "disconnect", "name": name})


def janitor():
    """Expire les joueurs non reconnectés et supprime les salles vides."""
    while True:
        socketio.sleep(2)
        now = time.time()
        with rooms_lock:
            snapshot = list(rooms.items())
        for code, room in snapshot:
            expired = []
            with room.lock:
                grace = GAME_GRACE if room.state == "playing" else LOBBY_GRACE
                for p in room.players.values():
                    if not p["connected"] and not p.get("left") and p["disc_at"] \
                            and now - p["disc_at"] > grace:
                        expired.append(p["id"])
            for pid in expired:
                remove_player(code, pid, reason="timeout")
            with room.lock:
                nobody = not room.connected_players()
                old = now - room.created > 60
                if nobody and (room.state == "lobby" or not any(
                        not p.get("left") and p["disc_at"] and now - p["disc_at"] <= GAME_GRACE
                        for p in room.players.values())) and old:
                    room.state = "closed"
                    with rooms_lock:
                        rooms.pop(code, None)


_janitor_started = False


def start_janitor():
    global _janitor_started
    if not _janitor_started:
        _janitor_started = True
        socketio.start_background_task(janitor)


start_janitor()

if __name__ == "__main__":
    port = int(os.environ.get("PORT", "5000"))
    print("=" * 60)
    print("  DÉDALE ÉMAGRÉSAL")
    print("  Joueur     -> http://localhost:%d" % port)
    print("  Spectateur -> http://localhost:%d/visitor" % port)
    print("  Autres PC du réseau : http://<IP-de-ce-PC>:%d" % port)
    print("=" * 60)
    socketio.run(app, host="0.0.0.0", port=port, allow_unsafe_werkzeug=True)
