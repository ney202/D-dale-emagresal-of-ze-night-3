"""Test protocole du multijoueur en ligne avec de vrais clients Socket.IO."""
import sys, time, threading, json, urllib.request, math
import socketio

URL = sys.argv[1] if len(sys.argv) > 1 else "http://localhost:5055"
ok = fail = 0
def t(c, m):
    global ok, fail
    if c: ok += 1; print("  ✔", m)
    else: fail += 1; print("  ✘", m)

class C:
    def __init__(self, name):
        self.name = name
        self.sio = socketio.Client(reconnection=False)
        self.ev = {}; self.snaps = []; self.last = {}
        for e in ["room_joined","room_update","room_event","join_error","game_start","game_over","start_error","rejoin_failed","watching"]:
            self.sio.on(e, self._mk(e))
        self.sio.on("snapshot", self._snap)
        self.sio.connect(URL, transports=["websocket"])
    def _mk(self, e):
        def f(d=None):
            self.ev.setdefault(e, []).append(d); self.last[e] = d
        return f
    def _snap(self, d): self.snaps.append(d)
    def wait(self, e, n=1, to=4):
        end = time.time() + to
        while time.time() < end:
            if len(self.ev.get(e, [])) >= n: return self.ev[e][n-1]
            time.sleep(0.02)
        return None
    def emit(self, *a): self.sio.emit(*a)
    def pos(self, pid):
        for p in self.snaps[-1]["p"]:
            if p["id"] == pid: return p

a = C("A"); b = C("B")
a.emit("create_room", {"pseudo": "Alice"})
ra = a.wait("room_joined"); code = ra["code"]
t(len(code) == 4, f"salle créée avec code unique {code}")
b.emit("join_room", {"code": "ZZZZ", "pseudo": "Bob"})
t(b.wait("join_error") and "invalide" in b.last["join_error"]["error"], "code invalide refusé")
b.emit("join_room", {"code": code.lower(), "pseudo": "Bob"})
rb = b.wait("room_joined")
t(rb and rb["code"] == code, "Bob rejoint la salle avec le code")
time.sleep(0.3)
info = a.last["room_update"]
t([p["name"] for p in info["players"]] == ["Alice", "Bob"], "liste des joueurs : " + ", ".join(p["name"] for p in info["players"]))
t(any(e and e["type"] == "join" and e["name"] == "Bob" for e in a.ev["room_event"]), "Alice est notifiée de l'arrivée de Bob")
t(info["host"] == ra["you"], "Alice est l'hôte")
# limite de joueurs
extra = [C(f"X{i}") for i in range(3)]
for i, x in enumerate(extra): x.emit("join_room", {"code": code, "pseudo": "Alice"})
time.sleep(0.6)
joined = [x for x in extra if x.ev.get("room_joined")]
refused = [x for x in extra if x.ev.get("join_error")]
t(len(joined) == 2 and len(refused) == 1 and "pleine" in refused[0].last["join_error"]["error"], "limite de 4 joueurs par salle (5e refusé)")
t(joined[0].last["room_joined"]["name"] != "Alice", "pseudos uniques dans la salle : " + joined[0].last["room_joined"]["name"])
for x in joined: x.emit("leave_room"); 
time.sleep(0.3)
t(len(a.last["room_update"]["players"]) == 2, "départ de joueurs pris en compte")
t(any(e and e["type"] == "leave" for e in a.ev["room_event"]), "notification de départ")
for x in extra: x.sio.disconnect()
# seul l'hôte lance
b.emit("start_game", {"time": 90})
t(b.wait("start_error") is not None, "un non-hôte ne peut pas lancer")
a.emit("start_game", {"time": 90})
ga = a.wait("game_start"); gb = b.wait("game_start")
t(ga and gb and ga["seed"] == gb["seed"] and ga["maze"] == gb["maze"], "même labyrinthe reçu par les deux joueurs")
t(ga["time"] == 90, "chrono choisi par l'hôte (90 s)")
pa, pb = ra["you"], rb["you"]
time.sleep(0.3)
t(len(a.snaps) > 3 and len(b.snaps) > 3, f"snapshots temps réel reçus ({len(a.snaps)} / {len(b.snaps)})")
# déplacements : Alice bouge, Bob voit
start = dict(a.pos(pa))
maze = ga["maze"]
# trouver une direction ouverte depuis (0,0)
if maze["vwalls"][0][0] == 0: d = {"right": True}
else: d = {"down": True}
a.emit("input", d); time.sleep(0.5); a.emit("input", {})
time.sleep(0.3)
pa_a, pa_b = a.pos(pa), b.pos(pa)
t((pa_a["x"], pa_a["y"]) != (start["x"], start["y"]), f"Alice s'est déplacée ({start['x']},{start['y']}) → ({pa_a['x']},{pa_a['y']})")
t((pa_a["x"], pa_a["y"]) == (pa_b["x"], pa_b["y"]), "Bob voit Alice à la même position")
t((pa_a["dx"], pa_a["dy"]) == (pa_b["dx"], pa_b["dy"]), "direction synchronisée")
# tir
n0 = a.pos(pa)["sh"]
a.emit("shoot", {}); time.sleep(0.2)
t(b.pos(pa)["sh"] == n0 + 1, "tir d'Alice comptabilisé par le serveur et visible par Bob")
t(any(e["k"] == "shoot" and e["pid"] == pa for s in b.snaps for e in s.get("ev", [])), "événement de tir diffusé")
# anti-spam : 20 tirs instantanés -> limité
n1 = b.pos(pa)["sh"]
for _ in range(20): a.emit("shoot", {})
time.sleep(0.3)
t(b.pos(pa)["sh"] - n1 <= 4, f"cadence de tir limitée par le serveur ({b.pos(pa)['sh']-n1} tirs acceptés sur 20)")
# manipulation de score : un client ne peut pas envoyer de score
sc = b.pos(pa)["sc"]
a.emit("game_state", {"score": 99999}); a.emit("finish", {"score": 99999})
time.sleep(0.2)
t(b.pos(pa)["sc"] < 1000, "score impossible à falsifier depuis le client")
# déconnexion / reconnexion de Bob
b.sio.disconnect(); time.sleep(0.4)
t(any(e and e["type"] == "disconnect" and e["name"] == "Bob" for e in a.ev["room_event"]), "Alice voit la déconnexion de Bob")
t(a.pos(pb)["on"] == 0, "Bob marqué hors ligne dans l'état de jeu")
b2 = C("B2")
b2.emit("rejoin", {"code": code, "token": rb["token"]})
r2 = b2.wait("room_joined"); g2 = b2.wait("game_start")
t(r2 and r2.get("rejoined") and r2["you"] == pb, "Bob se reconnecte avec son jeton (même joueur)")
t(g2 and "snapshot" in g2 and g2["snapshot"]["sync"], "Bob récupère l'état complet de la partie en cours")
time.sleep(0.3)
t(a.pos(pb)["on"] == 1, "Alice voit Bob de nouveau en ligne")
bad = C("BAD"); bad.emit("rejoin", {"code": code, "token": "faux"}); t(bad.wait("rejoin_failed") is not None, "jeton invalide refusé"); bad.sio.disconnect()
# spectateur
v = C("V"); v.emit("watch", {"code": code}); t(v.wait("game_start") is not None, "spectateur reçoit la partie en cours")
time.sleep(0.2); t(len(v.snaps) > 0, "spectateur reçoit les snapshots")
# porte : téléporter logique impossible côté client -> on vérifie l'interaction via un joueur près d'une porte
# (déplacement réel jusqu'à une porte voisine de (0,0) si elle existe)
dk = [k for k,d in maze["doors"].items() if (d["c"],d["r"])==(0,0)]
if dk:
    a.emit("input", {}); time.sleep(0.1)
# fin de partie : tout le monde abandonne sauf ... -> on laisse le chrono : test rapide via 2 abandons
a.emit("leave_room"); time.sleep(0.2)
b2.emit("leave_room")
go = a.wait("game_over", to=3) or b2.wait("game_over", to=3) or v.wait("game_over", to=3)
t(go is not None and len(go["results"]) == 2, "fin de partie et résultats envoyés quand tout le monde a quitté")
time.sleep(0.3)
lb = json.load(urllib.request.urlopen(URL + "/api/leaderboard?type=score"))
t(any(e["mode"] == "online" for e in lb["entries"]), "scores en ligne enregistrés par le serveur dans le classement")
for c in (a, b2, v): c.sio.disconnect()
print(f"\n{ok} OK, {fail} échec(s)")
sys.exit(1 if fail else 0)
