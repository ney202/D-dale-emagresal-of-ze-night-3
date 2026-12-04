# -*- coding: utf-8 -*-
"""Moteur de jeu côté serveur (mode en ligne, autoritaire).

Portage fidèle des règles de static/js/maze.js + game.js :
  - même générateur pseudo-aléatoire (mulberry32) => même labyrinthe pour une graine,
  - mêmes déplacements / collisions / portes / effets / tirs / combos / sortie.

Le serveur simule la partie ; les clients n'envoient que leurs entrées
(touches, tirs, interactions) et affichent l'état reçu. Les scores ne peuvent
donc pas être falsifiés par un client.
"""
import math
import random

# --------------------------------------------------------------------------- #
#  Constantes (identiques au client)                                          #
# --------------------------------------------------------------------------- #
COLS, ROWS, CELL = 19, 13, 40
W, H = COLS * CELL, ROWS * CELL
WALL, OPEN, DESTRUCTIBLE = 1, 0, 2
DOOR_CHANCE = 0.5
DESTRUCTIBLE_CHANCE = 0.24

PLAYER_RADIUS = 11
BASE_SPEED = 160
SHOT_SPEED = 420
INTERACT_RANGE = 34
DOOR_CLOSE_TIME = 8
SPAWN_OFFSETS = [(-7, -7), (7, 7), (7, -7), (-7, 7)]

SHOT_COOLDOWN = 0.15      # anti-spam : 1 tir toutes les 150 ms max
INTERACT_COOLDOWN = 0.25

DOOR_COLORS = ["#ff4d6d", "#4dc9ff", "#7dff6a", "#ffd166", "#c77dff"]
COMBO_SEQ = ["#ff4d6d", "#7dff6a", "#4dc9ff"]

# ordre identique à Object.keys(EFFECT_DEFS) côté client
EFFECT_DUR = {
    "invert": 8, "scramble": 8, "invertPts": 12, "speed": 10, "slow": 8,
    "shield": 12, "double": 10, "ghost": 6, "stun": 2.5, "teleport": 0,
    "timePlus": 0, "timeMinus": 0, "hat": 0,
}
EFFECT_IDS = list(EFFECT_DUR.keys())
FX_KEYS = ["invert", "scramble", "invertPts", "speed", "slow", "shield", "double", "ghost", "stun"]

M32 = 0xFFFFFFFF


def _imul(a, b):
    return (a * b) & M32


def mulberry32(seed):
    """Même générateur que maze.js (opérations sur 32 bits)."""
    state = [seed & M32]

    def rng():
        a = (state[0] + 0x6D2B79F5) & M32
        state[0] = a
        t = _imul(a ^ (a >> 15), 1 | a)
        t = ((t + _imul(t ^ (t >> 7), 61 | t)) & M32) ^ t
        return ((t ^ (t >> 14)) & M32) / 4294967296

    return rng


def js_round(x):
    return int(math.floor(x + 0.5))


def cell_center(c, r):
    return (c * CELL + CELL / 2, r * CELL + CELL / 2)


def cell_of(x, y):
    return (max(0, min(COLS - 1, int(math.floor(x / CELL)))),
            max(0, min(ROWS - 1, int(math.floor(y / CELL)))))


# --------------------------------------------------------------------------- #
#  Labyrinthe                                                                 #
# --------------------------------------------------------------------------- #
class Maze:
    def __init__(self, seed):
        self.seed = seed & M32
        self.rng = mulberry32(self.seed)
        self.vwalls = [[WALL] * ROWS for _ in range(COLS - 1)]
        self.hwalls = [[WALL] * (ROWS - 1) for _ in range(COLS)]
        self.doors = {}
        self.exit = {"c": COLS - 1, "r": ROWS - 1}
        self._generate()
        self._open_loops()
        self._mark_destructible()
        self._place_doors()
        self._pick_exit()

    def _choice(self, arr):
        return arr[int(math.floor(self.rng() * len(arr)))]

    def _generate(self):
        visited = [[False] * ROWS for _ in range(COLS)]
        stack = [(0, 0)]
        visited[0][0] = True
        while stack:
            c, r = stack[-1]
            nbs = []
            if c > 0 and not visited[c - 1][r]:
                nbs.append((c - 1, r, "W"))
            if c < COLS - 1 and not visited[c + 1][r]:
                nbs.append((c + 1, r, "E"))
            if r > 0 and not visited[c][r - 1]:
                nbs.append((c, r - 1, "N"))
            if r < ROWS - 1 and not visited[c][r + 1]:
                nbs.append((c, r + 1, "S"))
            if not nbs:
                stack.pop()
                continue
            nc, nr, d = self._choice(nbs)
            self._carve(c, r, d)
            visited[nc][nr] = True
            stack.append((nc, nr))

    def _carve(self, c, r, d):
        if d == "E":
            self.vwalls[c][r] = OPEN
        elif d == "W":
            self.vwalls[c - 1][r] = OPEN
        elif d == "S":
            self.hwalls[c][r] = OPEN
        elif d == "N":
            self.hwalls[c][r - 1] = OPEN

    def _open_loops(self):
        n = int(math.floor(COLS * ROWS * 0.07))
        for _ in range(n):
            c = int(math.floor(self.rng() * COLS))
            r = int(math.floor(self.rng() * ROWS))
            if self.rng() < 0.5:
                if c < COLS - 1:
                    self.vwalls[c][r] = OPEN
            else:
                if r < ROWS - 1:
                    self.hwalls[c][r] = OPEN

    def _mark_destructible(self):
        for c in range(COLS - 1):
            for r in range(ROWS):
                if self.vwalls[c][r] == WALL and self.rng() < DESTRUCTIBLE_CHANCE:
                    self.vwalls[c][r] = DESTRUCTIBLE
        for c in range(COLS):
            for r in range(ROWS - 1):
                if self.hwalls[c][r] == WALL and self.rng() < DESTRUCTIBLE_CHANCE:
                    self.hwalls[c][r] = DESTRUCTIBLE

    def _place_doors(self):
        for c in range(COLS):
            for r in range(ROWS):
                if c < COLS - 1 and self.vwalls[c][r] == OPEN and self.rng() < DOOR_CHANCE:
                    self._add_door(c, r, "E")
                if r < ROWS - 1 and self.hwalls[c][r] == OPEN and self.rng() < DOOR_CHANCE:
                    self._add_door(c, r, "S")

    def _add_door(self, c, r, d):
        nb = 1 + int(math.floor(self.rng() * 3))
        effects, last = [], None
        for _ in range(nb):
            while True:
                e = self._choice(EFFECT_IDS)
                if e != last:
                    break
            effects.append(e)
            last = e
        color = self._choice(DOOR_COLORS)
        mystery = self.rng() < 0.45
        self.doors["%d,%d,%s" % (c, r, d)] = {
            "c": c, "r": r, "dir": d, "effects": effects, "idx": 0,
            "color": color, "mystery": mystery, "flash": 0,
            "closed": False, "closedT": 0,
        }

    def _pick_exit(self):
        dist = [[-1] * ROWS for _ in range(COLS)]
        q = [(0, 0)]
        qi = 0
        dist[0][0] = 0
        best = (0, 0)
        while qi < len(q):
            c, r = q[qi]
            qi += 1
            if dist[c][r] > dist[best[0]][best[1]]:
                best = (c, r)
            for nc, nr in self.open_neighbors(c, r):
                if dist[nc][nr] == -1:
                    dist[nc][nr] = dist[c][r] + 1
                    q.append((nc, nr))
        self.exit = {"c": best[0], "r": best[1]}

    def open_neighbors(self, c, r):
        out = []
        if c > 0 and self.vwalls[c - 1][r] == OPEN:
            out.append((c - 1, r))
        if c < COLS - 1 and self.vwalls[c][r] == OPEN:
            out.append((c + 1, r))
        if r > 0 and self.hwalls[c][r - 1] == OPEN:
            out.append((c, r - 1))
        if r < ROWS - 1 and self.hwalls[c][r] == OPEN:
            out.append((c, r + 1))
        return out

    def wall_between(self, c1, r1, c2, r2):
        if c2 == c1 + 1:
            return self.vwalls[c1][r1]
        if c2 == c1 - 1:
            return self.vwalls[c2][r1]
        if r2 == r1 + 1:
            return self.hwalls[c1][r1]
        if r2 == r1 - 1:
            return self.hwalls[c1][r2]
        return WALL

    @staticmethod
    def door_key(c1, r1, c2, r2):
        if c2 == c1 + 1:
            return "%d,%d,E" % (c1, r1)
        if c2 == c1 - 1:
            return "%d,%d,E" % (c2, r1)
        if r2 == r1 + 1:
            return "%d,%d,S" % (c1, r1)
        if r2 == r1 - 1:
            return "%d,%d,S" % (c1, r2)
        return None

    def door_between(self, c1, r1, c2, r2):
        k = self.door_key(c1, r1, c2, r2)
        return (k, self.doors.get(k)) if k else (None, None)

    def destroy_wall(self, c1, r1, c2, r2):
        if c2 == c1 + 1:
            self.vwalls[c1][r1] = OPEN
        elif c2 == c1 - 1:
            self.vwalls[c2][r1] = OPEN
        elif r2 == r1 + 1:
            self.hwalls[c1][r1] = OPEN
        elif r2 == r1 - 1:
            self.hwalls[c1][r2] = OPEN

    @staticmethod
    def passage_center(c1, r1, c2, r2):
        if c1 != c2:
            return (max(c1, c2) * CELL, (r1 + 0.5) * CELL)
        return ((c1 + 0.5) * CELL, max(r1, r2) * CELL)

    @staticmethod
    def passage_pos(d):
        if d["dir"] == "E":
            return ((d["c"] + 1) * CELL, (d["r"] + 0.5) * CELL)
        return ((d["c"] + 0.5) * CELL, (d["r"] + 1) * CELL)

    def serialize(self):
        return {
            "seed": self.seed,
            "vwalls": self.vwalls,
            "hwalls": self.hwalls,
            "doors": self.doors,
            "exit": self.exit,
        }

    def dynamic_state(self):
        """État modifiable du labyrinthe (murs détruits, portes) pour resynchroniser."""
        return {
            "v": self.vwalls,
            "h": self.hwalls,
            "d": {k: [d["idx"], 1 if d["closed"] else 0] for k, d in self.doors.items()},
        }


# --------------------------------------------------------------------------- #
#  Joueur                                                                     #
# --------------------------------------------------------------------------- #
class PlayerState:
    def __init__(self, pid, name, slot, n_players):
        self.id = pid
        self.name = name
        self.slot = slot
        x, y = cell_center(0, 0)
        if n_players > 1:
            ox, oy = SPAWN_OFFSETS[slot % 4]
            x, y = x + ox, y + oy
        self.x, self.y = x, y
        self.cell = (0, 0)
        self.dir = (1, 0)
        self.fx = {k: 0.0 for k in FX_KEYS}
        self.hat = False
        self.score = 0
        self.doors = 0
        self.shots = 0
        self.clicks = 0
        self.walls = 0
        self.hits = 0
        self.door_seq = []
        self.finished = False
        self.exit_bonus = 0
        self.connected = True
        self.left = False
        self.inp = {"up": False, "down": False, "left": False, "right": False}
        self.shot_cd = 0.0
        self.interact_cd = 0.0
        self.click_window = [0.0, 0]   # anti-triche : clics comptés au plus 20/s

    def speed_mult(self):
        m = 1.0
        if self.fx["speed"] > 0:
            m *= 1.7
        if self.fx["slow"] > 0:
            m *= 0.55
        return m

    def input_vector(self):
        if self.fx["stun"] > 0 or not self.connected or self.left:
            return 0, 0
        x = y = 0
        if self.inp["left"]:
            x -= 1
        if self.inp["right"]:
            x += 1
        if self.inp["up"]:
            y -= 1
        if self.inp["down"]:
            y += 1
        if self.fx["invert"] > 0:
            x, y = -x, -y
        if self.fx["scramble"] > 0:
            x, y = -y, x
        if x != 0:
            self.dir = ((x > 0) - (x < 0), 0)
        if y != 0:
            self.dir = (0, (y > 0) - (y < 0))
        return x, y

    def tick(self, dt):
        for k in FX_KEYS:
            if self.fx[k] > 0:
                self.fx[k] -= dt
        if self.shot_cd > 0:
            self.shot_cd -= dt
        if self.interact_cd > 0:
            self.interact_cd -= dt

    def to_snap(self):
        return {
            "id": self.id,
            "x": round(self.x, 1), "y": round(self.y, 1),
            "dx": self.dir[0], "dy": self.dir[1],
            "sc": self.score, "dr": self.doors, "sh": self.shots, "ck": self.clicks,
            "wl": self.walls, "ht": self.hits,
            "fin": 1 if self.finished else 0, "hat": 1 if self.hat else 0,
            "on": 1 if self.connected else 0, "lf": 1 if self.left else 0,
            "fx": {k: round(v, 1) for k, v in self.fx.items() if v > 0},
        }

    def result(self):
        return {
            "id": self.id, "name": self.name, "score": self.score, "doors": self.doors,
            "shots": self.shots, "clicks": self.clicks, "walls": self.walls,
            "hits": self.hits, "finished": self.finished, "left": self.left,
        }


# --------------------------------------------------------------------------- #
#  Simulation                                                                 #
# --------------------------------------------------------------------------- #
class GameSim:
    def __init__(self, seed, roster, duration):
        """roster : liste de (pid, name) dans l'ordre des emplacements."""
        self.maze = Maze(seed)
        self.rng = random.Random(seed ^ 0x9E3779B9)
        n = len(roster)
        self.players = {}
        self.order = []
        for slot, (pid, name) in enumerate(roster):
            self.players[pid] = PlayerState(pid, name, slot, n)
            self.order.append(pid)
        self.shots = []          # dicts {x,y,vx,vy,owner}
        self.time_left = float(duration)
        self.total_time = float(duration)
        self.events = []
        self.over = False
        self.reason = None
        self.winner = None
        self.tie = False

    # ---------------- entrées des joueurs (validées) ----------------
    def set_input(self, pid, inp):
        p = self.players.get(pid)
        if not p or not isinstance(inp, dict):
            return
        for k in ("up", "down", "left", "right"):
            p.inp[k] = bool(inp.get(k))

    def clear_input(self, pid):
        p = self.players.get(pid)
        if p:
            for k in p.inp:
                p.inp[k] = False

    def count_click(self, p, now):
        w = p.click_window
        if now - w[0] >= 1.0:
            w[0], w[1] = now, 0
        if w[1] < 20:
            w[1] += 1
            p.clicks += 1

    def shoot(self, pid, tx=None, ty=None, click=False, now=0.0):
        p = self.players.get(pid)
        if not p or self.over or p.left:
            return
        if click:
            self.count_click(p, now)
        if p.finished or p.fx["stun"] > 0 or p.shot_cd > 0:
            return
        if tx is not None and ty is not None:
            try:
                tx, ty = float(tx), float(ty)
            except (TypeError, ValueError):
                return
            if not (math.isfinite(tx) and math.isfinite(ty)):
                return
            dx, dy = tx - p.x, ty - p.y
        else:
            dx, dy = p.dir
        d = math.hypot(dx, dy) or 1.0
        self.shots.append({"x": p.x, "y": p.y, "vx": dx / d * SHOT_SPEED,
                           "vy": dy / d * SHOT_SPEED, "owner": pid})
        p.shots += 1
        p.shot_cd = SHOT_COOLDOWN
        self.events.append({"k": "shoot", "pid": pid})

    def interact(self, pid):
        p = self.players.get(pid)
        if not p or self.over or p.left or p.finished or p.fx["stun"] > 0 or p.interact_cd > 0:
            return
        p.interact_cd = INTERACT_COOLDOWN
        best_k, best, bd = None, None, INTERACT_RANGE
        for k, d in self.maze.doors.items():
            px, py = Maze.passage_pos(d)
            dist = math.hypot(px - p.x, py - p.y)
            if dist < bd:
                bd, best, best_k = dist, d, k
        if not best:
            self.events.append({"k": "nointeract", "pid": pid})
            return
        px, py = Maze.passage_pos(best)
        if not best["closed"]:
            for q in self.players.values():
                if not q.finished and not q.left and math.hypot(q.x - px, q.y - py) < PLAYER_RADIUS + 4:
                    self.events.append({"k": "cantclose", "pid": pid})
                    return
        best["closed"] = not best["closed"]
        best["closedT"] = DOOR_CLOSE_TIME if best["closed"] else 0
        self.events.append({"k": "toggle", "pid": pid, "key": best_k, "closed": best["closed"]})

    # ---------------- règles ----------------
    def add_score(self, p, pts):
        if pts > 0 and p.fx["invertPts"] > 0:
            pts = -pts
        if pts > 0 and p.fx["double"] > 0:
            pts *= 2
        p.score += pts
        return pts

    def apply_effect(self, p, eff, ev):
        dur = EFFECT_DUR[eff]
        if eff in FX_KEYS:
            p.fx[eff] = dur
        elif eff == "teleport":
            c = int(math.floor(self.rng.random() * COLS))
            r = int(math.floor(self.rng.random() * ROWS))
            ox, oy = p.x, p.y
            p.x, p.y = cell_center(c, r)
            p.cell = (c, r)
            ev["tp"] = [round(ox, 1), round(oy, 1), p.x, p.y]
        elif eff == "timePlus":
            self.time_left = min(self.total_time + 30, self.time_left + 10)
        elif eff == "timeMinus":
            self.time_left = max(0.0, self.time_left - 8)
        elif eff == "hat":
            p.hat = True

    def cross_door(self, p, key, door):
        p.doors += 1
        self.add_score(p, 10)
        eff = door["effects"][door["idx"] % len(door["effects"])]
        door["idx"] += 1
        ev = {"k": "door", "pid": p.id, "key": key, "eff": eff, "idx": door["idx"]}
        self.apply_effect(p, eff, ev)
        self.events.append(ev)
        p.door_seq.append(door["color"])
        if len(p.door_seq) > 3:
            p.door_seq.pop(0)
        self.check_combo(p)

    def check_combo(self, p):
        s = p.door_seq
        if len(s) < 3:
            return
        if all(c == s[0] for c in s):
            self.add_score(p, 75)
            p.fx["shield"] = max(p.fx["shield"], 8)
            p.door_seq = []
            self.events.append({"k": "combo", "pid": p.id, "msg": "✨ SÉRIE x3 ! +75 pts + bouclier"})
        elif s == COMBO_SEQ:
            self.add_score(p, 150)
            p.fx["shield"] = max(p.fx["shield"], 12)
            p.door_seq = []
            self.events.append({"k": "combo", "pid": p.id, "msg": "🌈 SÉQUENCE SECRÈTE ! +150 pts + bouclier"})

    def blocks(self, c1, r1, c2, r2):
        if self.maze.wall_between(c1, r1, c2, r2) != OPEN:
            return True
        _, d = self.maze.door_between(c1, r1, c2, r2)
        return bool(d and d["closed"])

    def collide_axis(self, p, val, is_x, sign):
        ghost = p.fx["ghost"] > 0
        cc, cr = p.cell
        if is_x:
            nc, _ = cell_of(val, p.y)
            if nc != cc:
                boundary = max(cc, nc) * CELL
                if self.blocks(cc, cr, nc, cr) and not ghost:
                    val = boundary - PLAYER_RADIUS - 1 if sign > 0 else boundary + PLAYER_RADIUS + 1
            return max(PLAYER_RADIUS, min(W - PLAYER_RADIUS, val))
        _, nr = cell_of(p.x, val)
        if nr != cr:
            boundary = max(cr, nr) * CELL
            if self.blocks(cc, cr, cc, nr) and not ghost:
                val = boundary - PLAYER_RADIUS - 1 if sign > 0 else boundary + PLAYER_RADIUS + 1
        return max(PLAYER_RADIUS, min(H - PLAYER_RADIUS, val))

    def move_player(self, p, dt):
        vx, vy = p.input_vector()
        sp = BASE_SPEED * p.speed_mult() * dt
        sx = (vx > 0) - (vx < 0)
        sy = (vy > 0) - (vy < 0)
        p.x = self.collide_axis(p, p.x + vx * sp, True, sx)
        p.y = self.collide_axis(p, p.y + vy * sp, False, sy)
        cell = cell_of(p.x, p.y)
        if cell != p.cell:
            prev = p.cell
            key, door = self.maze.door_between(prev[0], prev[1], cell[0], cell[1])
            p.cell = cell
            if door:
                self.cross_door(p, key, door)
            if p.cell == (self.maze.exit["c"], self.maze.exit["r"]):
                self.player_exits(p)

    def player_exits(self, p):
        if p.finished:
            return
        p.finished = True
        bonus = js_round(self.time_left * 2)
        p.exit_bonus = bonus
        self.add_score(p, bonus)
        self.events.append({"k": "exit", "pid": p.id, "bonus": bonus})
        self.check_all_done()

    def check_all_done(self):
        """Fin quand tous les joueurs connectés (n'ayant pas abandonné) sont sortis.
        Si plus personne n'est connecté, on laisse le temps de se reconnecter."""
        active = [q for q in self.players.values() if not q.left]
        if not active:
            self.end("exit")
            return
        online = [q for q in active if q.connected]
        if online and all(q.finished for q in online):
            self.end("exit")

    def update_shots(self, dt):
        alive = []
        for s in self.shots:
            dead = False
            owner = self.players.get(s["owner"])
            for _ in range(2):
                nx, ny = s["x"] + s["vx"] * dt / 2, s["y"] + s["vy"] * dt / 2
                c1, c2 = cell_of(s["x"], s["y"]), cell_of(nx, ny)
                if c1 != c2:
                    w = self.maze.wall_between(c1[0], c1[1], c2[0], c2[1])
                    px, py = Maze.passage_center(c1[0], c1[1], c2[0], c2[1])
                    _, door = self.maze.door_between(c1[0], c1[1], c2[0], c2[1])
                    if w == DESTRUCTIBLE:
                        self.maze.destroy_wall(c1[0], c1[1], c2[0], c2[1])
                        self.time_left = max(0.0, self.time_left - 2)
                        if owner:
                            self.add_score(owner, 15)
                            owner.walls += 1
                        self.events.append({"k": "destroy", "pid": s["owner"],
                                            "w": [c1[0], c1[1], c2[0], c2[1]], "x": px, "y": py})
                        dead = True
                    elif w == WALL:
                        if owner:
                            self.add_score(owner, -5)
                            self.time_left = max(0.0, self.time_left - 1)
                        self.events.append({"k": "bounce", "pid": s["owner"], "x": px, "y": py})
                        dead = True
                    elif door and door["closed"]:
                        self.events.append({"k": "blocked", "x": px, "y": py})
                        dead = True
                s["x"], s["y"] = nx, ny
                if s["x"] < 4 or s["x"] > W - 4 or s["y"] < 4 or s["y"] > H - 4:
                    dead = True
                if dead:
                    break
                for p in self.players.values():
                    if p.id == s["owner"] or p.finished or p.left:
                        continue
                    if math.hypot(p.x - s["x"], p.y - s["y"]) < PLAYER_RADIUS + 4:
                        if p.fx["shield"] > 0:
                            self.events.append({"k": "shield", "pid": p.id,
                                                "x": round(s["x"], 1), "y": round(s["y"], 1)})
                        else:
                            self.add_score(p, -5)
                            p.fx["stun"] = max(p.fx["stun"], 0.4)
                            if owner:
                                owner.hits += 1
                            self.events.append({"k": "hit", "pid": p.id, "by": s["owner"],
                                                "x": round(s["x"], 1), "y": round(s["y"], 1)})
                        dead = True
                        break
                if dead:
                    break
            if not dead:
                alive.append(s)
        self.shots = alive

    def update_doors(self, dt):
        for k, d in self.maze.doors.items():
            if d["closed"]:
                d["closedT"] -= dt
                if d["closedT"] <= 0:
                    d["closed"] = False
                    d["closedT"] = 0
                    self.events.append({"k": "doorauto", "key": k})

    def step(self, dt):
        if self.over:
            return
        self.time_left -= dt
        if self.time_left <= 0:
            self.time_left = 0.0
            self.end("time")
            return
        for pid in self.order:
            p = self.players[pid]
            p.tick(dt)
            if not p.finished and not p.left:
                self.move_player(p, dt)
            if self.over:
                return
        self.update_shots(dt)
        self.update_doors(dt)

    def end(self, reason):
        if self.over:
            return
        self.over = True
        self.reason = reason
        res = self.results()
        best = max(r["score"] for r in res) if res else 0
        top = [r for r in res if r["score"] == best]
        self.tie = len(top) > 1
        self.winner = None if self.tie or not top else top[0]["id"]

    def results(self):
        res = [self.players[pid].result() for pid in self.order]
        return sorted(res, key=lambda r: -r["score"])

    # ---------------- sérialisation ----------------
    def snapshot(self, with_sync=False):
        snap = {
            "tl": round(self.time_left, 2),
            "p": [self.players[pid].to_snap() for pid in self.order],
            "s": [[round(s["x"], 1), round(s["y"], 1), round(s["vx"]), round(s["vy"]), s["owner"]]
                  for s in self.shots],
        }
        if self.events:
            snap["ev"] = self.events
            self.events = []
        if with_sync:
            snap["sync"] = self.maze.dynamic_state()
        return snap

    def roster(self):
        return [{"id": pid, "name": self.players[pid].name, "slot": self.players[pid].slot,
                 "x": self.players[pid].x, "y": self.players[pid].y} for pid in self.order]
