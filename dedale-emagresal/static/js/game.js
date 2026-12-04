/* =========================================================
   game.js — moteur : physique, portes, effets, tirs, bots,
   combos, particules, rendu canvas
   ========================================================= */
"use strict";

const PLAYER_RADIUS = 11;
const BASE_SPEED = 160;
const SHOT_SPEED = 420;
const INTERACT_RANGE = 34;        // distance max (px) pour ouvrir / fermer une porte
const DOOR_CLOSE_TIME = 8;        // une porte fermée se rouvre seule au bout de 8 s
const PLAYER_COLORS = ["#39ff88", "#4dc9ff", "#ffd166", "#ff4d6d"];
const SPAWN_OFFSETS = [[-7, -7], [7, 7], [7, -7], [-7, 7]];
const INTERP_MS = 90;             // délai d'interpolation des joueurs distants (en ligne)

/* Commandes : chaque joueur a ses propres touches, aucune n'est partagée */
const CONTROLS = {
  solo: {
    move: { up: "ArrowUp", down: "ArrowDown", left: "ArrowLeft", right: "ArrowRight" },
    alt:  { up: "KeyW", down: "KeyS", left: "KeyA", right: "KeyD" },     // ZQSD (AZERTY) / WASD
    shoot: ["Space"], interact: ["KeyE"]
  },
  p1: {
    move: { up: "KeyW", down: "KeyS", left: "KeyA", right: "KeyD" },     // Z Q S D
    shoot: ["Space"], interact: ["KeyE"]
  },
  p2: {
    move: { up: "ArrowUp", down: "ArrowDown", left: "ArrowLeft", right: "ArrowRight" },
    shoot: ["Enter", "NumpadEnter"], interact: ["Numpad0"]
  }
};

class Game {
  constructor(canvas, opts) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.mode = opts.mode || "solo";            // solo | local | online
    this.remote = this.mode === "online";       // état piloté par le serveur
    this.seed = (opts.seed !== undefined ? opts.seed : Math.floor(Math.random() * 2 ** 31)) >>> 0;
    this.maze = opts.maze ? Maze.deserialize(opts.maze) : new Maze(this.seed);
    this.rng = mulberry32(this.seed ^ 0x9e3779b9);
    this.timeLeft = opts.time || 120;
    this.totalTime = this.timeLeft;
    this.players = [];
    this.bots = [];
    this.shots = [];
    this.particles = [];
    this.keys = {};
    this.running = false;
    this.over = false;
    this.time = 0;
    this.lastTickSecond = Math.ceil(this.timeLeft);
    this.onEvent = () => {};                    // (type, data)
    this.onFrame = null;                        // hook HUD
    this.ghost = null;
    this.shakeGlobal = 0;
    this.me = null;                             // joueur local (mode en ligne)
    this.snaps = [];                            // tampon de snapshots serveur

    if (this.remote) {
      // joueurs fournis par le serveur (le serveur fait foi pour tout l'état)
      for (const r of opts.roster) {
        const p = new Player(r.name, PLAYER_COLORS[r.slot % PLAYER_COLORS.length], 0, 0, null);
        p.id = r.id; p.slot = r.slot;
        if (r.x !== undefined) { p.x = r.x; p.y = r.y; }
        this.players.push(p);
      }
      this.me = this.players.find(p => p.id === opts.me) || this.players[0];
    } else if (this.mode === "local") {
      const p1 = new Player(opts.names[0] || "Joueur 1", PLAYER_COLORS[0], 0, 0, CONTROLS.p1.move);
      p1.actions = { shoot: CONTROLS.p1.shoot, interact: CONTROLS.p1.interact };
      const p2 = new Player(opts.names[1] || "Joueur 2", PLAYER_COLORS[1], 0, 0, CONTROLS.p2.move);
      p2.actions = { shoot: CONTROLS.p2.shoot, interact: CONTROLS.p2.interact };
      p2.slot = 1;
      this.players.push(p1, p2);
    } else {
      const p1 = new Player(opts.names[0], PLAYER_COLORS[0], 0, 0, CONTROLS.solo.move);
      p1.alt = CONTROLS.solo.alt;
      p1.actions = { shoot: CONTROLS.solo.shoot, interact: CONTROLS.solo.interact };
      this.players.push(p1);
    }
    if (!this.remote && this.players.length > 1) {
      // départ commun, légèrement décalé pour que les personnages ne se superposent pas
      this.players.forEach((p, i) => {
        p.x += SPAWN_OFFSETS[i % 4][0];
        p.y += SPAWN_OFFSETS[i % 4][1];
      });
    }
    // les bots restent en solo/local (en ligne, le serveur fait foi)
    if (opts.bots && !this.remote) {
      const n = this.mode === "local" ? 2 : 3;
      for (let i = 0; i < n; i++) this.bots.push(new Bot(i, this.rng));
    }
  }

  start() {
    this.running = true;
    this.lastFrame = performance.now();
    const loop = (now) => {
      if (!this.running) return;
      const dt = Math.min(0.05, (now - this.lastFrame) / 1000);
      this.lastFrame = now;
      this.update(dt);
      this.render();
      if (this.onFrame) this.onFrame();
      this.raf = requestAnimationFrame(loop);
    };
    this.raf = requestAnimationFrame(loop);
    this.onEvent("start", {});
  }

  stop() {
    this.running = false;
    cancelAnimationFrame(this.raf);
  }

  byId(id) { return this.players.find(p => p.id === id) || null; }

  /* ---------------- saisie (solo / local) ---------------- */

  // renvoie true si la touche correspond à une action d'un joueur
  handleKey(code) {
    if (this.remote) return false;
    let used = false;
    for (const p of this.players) {
      if (p.actions.shoot.includes(code)) { this.shoot(p); used = true; }
      if (p.actions.interact.includes(code)) { this.interact(p); used = true; }
    }
    return used;
  }

  /* ---------------- score & effets ---------------- */

  addScore(p, pts) {
    if (pts > 0 && p.fx.invertPts > 0) pts = -pts;   // points inversés
    if (pts > 0 && p.fx.double > 0) pts *= 2;        // points doublés
    p.score += pts;
    this.onEvent("score", { player: p, pts });
    return pts;
  }

  applyEffect(p, effId) {
    const e = EFFECT_DEFS[effId];
    switch (effId) {
      case "invert":    p.fx.invert = e.dur; break;
      case "scramble":  p.fx.scramble = e.dur; break;
      case "invertPts": p.fx.invertPts = e.dur; break;
      case "speed":     p.fx.speed = e.dur; break;
      case "slow":      p.fx.slow = e.dur; break;
      case "shield":    p.fx.shield = e.dur; break;
      case "double":    p.fx.double = e.dur; break;
      case "ghost":     p.fx.ghost = e.dur; break;
      case "stun":      p.fx.stun = e.dur; p.shake = 0.4; break;
      case "teleport": {
        const c = Math.floor(this.rng() * COLS), r = Math.floor(this.rng() * ROWS);
        const pos = cellCenter(c, r);
        this.spawnParticles(p.x, p.y, "#4dc9ff", 18);
        p.x = pos.x; p.y = pos.y; p.cell = { c, r };
        this.spawnParticles(p.x, p.y, "#4dc9ff", 18);
        break;
      }
      case "timePlus":  this.timeLeft = Math.min(this.totalTime + 30, this.timeLeft + 10); break;
      case "timeMinus": this.timeLeft = Math.max(0, this.timeLeft - 8); break;
      case "hat":       p.hat = true; break;
    }
  }

  crossDoor(p, door) {
    p.doors++;
    door.flash = 0.6;
    this.addScore(p, 10);
    const effId = door.effects[door.idx % door.effects.length];
    door.idx++;                                     // la porte "change" d'effet au fil du jeu
    this.applyEffect(p, effId);
    p.doorSeq.push(door.color);                     // séquence propre à chaque joueur
    if (p.doorSeq.length > 3) p.doorSeq.shift();
    this.checkCombo(p);
    const pos = this.passagePos(door);
    this.spawnParticles(pos.x, pos.y, door.color, 12);
    this.onEvent("door", { player: p, door, effId });
  }

  passagePos(door) {
    if (door.dir === "E") return { x: (door.c + 1) * CELL, y: (door.r + 0.5) * CELL };
    return { x: (door.c + 0.5) * CELL, y: (door.r + 1) * CELL };
  }

  checkCombo(p) {
    const s = p.doorSeq;
    if (s.length < 3) return;
    if (s.every(c => c === s[0])) {
      this.addScore(p, 75);
      p.fx.shield = Math.max(p.fx.shield, 8);
      p.doorSeq = [];
      this.onEvent("combo", { player: p, msg: "✨ SÉRIE x3 ! +75 pts + bouclier" });
    } else if (s.every((c, i) => c === COMBO_SEQ[i])) {
      this.addScore(p, 150);
      p.fx.shield = Math.max(p.fx.shield, 12);
      p.doorSeq = [];
      this.onEvent("combo", { player: p, msg: "🌈 SÉQUENCE SECRÈTE ! +150 pts + bouclier" });
    }
  }

  /* ---------------- interaction : ouvrir / fermer une porte ---------------- */

  nearestDoor(p) {
    let best = null, bd = INTERACT_RANGE;
    for (const key in this.maze.doors) {
      const d = this.maze.doors[key];
      const pos = this.passagePos(d);
      const dist = Math.hypot(pos.x - p.x, pos.y - p.y);
      if (dist < bd) { bd = dist; best = d; }
    }
    return best;
  }

  interact(p) {
    if (p.finished || p.fx.stun > 0) return false;
    const d = this.nearestDoor(p);
    if (!d) { this.onEvent("nointeract", { player: p }); return false; }
    const pos = this.passagePos(d);
    if (!d.closed) {
      // impossible de fermer une porte sur quelqu'un
      const blocked = this.players.some(q => !q.finished &&
        Math.hypot(q.x - pos.x, q.y - pos.y) < PLAYER_RADIUS + 4);
      if (blocked) { this.onEvent("cantclose", { player: p }); return false; }
    }
    d.closed = !d.closed;
    d.closedT = d.closed ? DOOR_CLOSE_TIME : 0;
    d.flash = 0.4;
    this.spawnParticles(pos.x, pos.y, d.mystery ? "#8899aa" : d.color, 8);
    this.onEvent("doortoggle", { player: p, door: d, closed: d.closed });
    return true;
  }

  /* ---------------- déplacements ---------------- */

  movePlayer(p, dt) {
    const v = p.inputVector(this.keys);
    const sp = BASE_SPEED * p.speedMult() * dt;
    p.x = this.collideAxis(p, p.x + v.x * sp, true, Math.sign(v.x));
    p.y = this.collideAxis(p, p.y + v.y * sp, false, Math.sign(v.y));
    const cell = cellOf(p.x, p.y);
    if (cell.c !== p.cell.c || cell.r !== p.cell.r) {
      const prev = p.cell;
      const door = this.maze.doorBetween(prev.c, prev.r, cell.c, cell.r);
      p.cell = cell;
      if (door) this.crossDoor(p, door);
      if (cell.c === this.maze.exit.c && cell.r === this.maze.exit.r) this.playerExits(p);
    }
  }

  blocks(c1, r1, c2, r2) {        // mur plein, mur destructible ou porte fermée
    if (this.maze.wallBetween(c1, r1, c2, r2) !== OPEN) return true;
    const d = this.maze.doorBetween(c1, r1, c2, r2);
    return !!(d && d.closed);
  }

  collideAxis(p, val, isX, dirSign) {
    const ghost = p.fx.ghost > 0;
    const cur = p.cell;
    if (isX) {
      const nc = cellOf(val, p.y);
      if (nc.c !== cur.c) {
        const boundary = Math.max(cur.c, nc.c) * CELL;
        if (this.blocks(cur.c, cur.r, nc.c, cur.r) && !ghost) {
          val = dirSign > 0 ? boundary - PLAYER_RADIUS - 1 : boundary + PLAYER_RADIUS + 1;
        }
      }
      return Math.max(PLAYER_RADIUS, Math.min(this.canvas.width - PLAYER_RADIUS, val));
    }
    const nr = cellOf(p.x, val);
    if (nr.r !== cur.r) {
      const boundary = Math.max(cur.r, nr.r) * CELL;
      if (this.blocks(cur.c, cur.r, cur.c, nr.r) && !ghost) {
        val = dirSign > 0 ? boundary - PLAYER_RADIUS - 1 : boundary + PLAYER_RADIUS + 1;
      }
    }
    return Math.max(PLAYER_RADIUS, Math.min(this.canvas.height - PLAYER_RADIUS, val));
  }

  /* ---------------- tirs ---------------- */

  shoot(p, tx, ty) {
    if (p.finished || p.fx.stun > 0) return;
    let dx, dy;
    if (tx !== undefined) { dx = tx - p.x; dy = ty - p.y; }
    else { dx = p.dir.x; dy = p.dir.y; }
    const d = Math.hypot(dx, dy) || 1;
    this.shots.push({ x: p.x, y: p.y, vx: dx / d * SHOT_SPEED, vy: dy / d * SHOT_SPEED, owner: p });
    p.shots++;
    this.onEvent("shoot", { player: p });
  }

  botShoot(bot, target) {
    const dx = target.x - bot.x, dy = target.y - bot.y;
    const d = Math.hypot(dx, dy) || 1;
    this.shots.push({ x: bot.x, y: bot.y, vx: dx / d * SHOT_SPEED * 0.8, vy: dy / d * SHOT_SPEED * 0.8, owner: bot });
    this.onEvent("botshoot", {});
  }

  updateShots(dt) {
    for (let i = this.shots.length - 1; i >= 0; i--) {
      const s = this.shots[i];
      const byPlayer = s.owner instanceof Player;
      let dead = false;
      for (let step = 0; step < 2 && !dead; step++) {
        const nx = s.x + s.vx * dt / 2, ny = s.y + s.vy * dt / 2;
        const c1 = cellOf(s.x, s.y), c2 = cellOf(nx, ny);
        if (c2.c !== c1.c || c2.r !== c1.r) {
          const w = this.maze.wallBetween(c1.c, c1.r, c2.c, c2.r);
          const pos = this.maze.passageCenter(c1.c, c1.r, c2.c, c2.r);
          const door = this.maze.doorBetween(c1.c, c1.r, c2.c, c2.r);
          if (w === DESTRUCTIBLE) {
            this.maze.destroyWall(c1.c, c1.r, c2.c, c2.r);
            this.timeLeft = Math.max(0, this.timeLeft - 2);
            if (byPlayer) { this.addScore(s.owner, 15); s.owner.walls++; }
            this.spawnParticles(pos.x, pos.y, "#ffb347", 18);
            this.shakeGlobal = 0.25;
            this.onEvent("destroy", { x: pos.x, y: pos.y, player: s.owner });
            dead = true;
          } else if (w === WALL) {
            if (byPlayer) {
              this.addScore(s.owner, -5);
              this.timeLeft = Math.max(0, this.timeLeft - 1);
              this.onEvent("bounce", { player: s.owner });
            }
            this.spawnParticles(pos.x, pos.y, "#ff4d6d", 6);
            dead = true;
          } else if (door && door.closed) {          // une porte fermée arrête le tir
            this.spawnParticles(pos.x, pos.y, door.mystery ? "#8899aa" : door.color, 6);
            dead = true;
          }
        }
        s.x = nx; s.y = ny;
        if (s.x < 4 || s.x > this.canvas.width - 4 || s.y < 4 || s.y > this.canvas.height - 4) dead = true;
        if (dead) break;

        for (const p of this.players) {
          if (p === s.owner || p.finished) continue;
          if (Math.hypot(p.x - s.x, p.y - s.y) < PLAYER_RADIUS + 4) {
            if (p.fx.shield > 0) {
              this.spawnParticles(s.x, s.y, "#7dff6a", 10);
              this.onEvent("shieldblock", { player: p });
            } else {
              this.addScore(p, -5);
              p.fx.stun = Math.max(p.fx.stun, 0.4);
              p.shake = 0.5;
              if (byPlayer) s.owner.hits++;
              this.spawnParticles(s.x, s.y, "#ff3355", 14);
              this.onEvent("hit", { player: p, by: s.owner });
            }
            dead = true;
            break;
          }
        }
        if (dead) break;
        for (const b of this.bots) {
          if (b === s.owner || b.disabled > 0) continue;
          if (Math.hypot(b.x - s.x, b.y - s.y) < PLAYER_RADIUS + 4) {
            if (byPlayer) {
              b.disabled = 6;
              this.addScore(s.owner, 25);
              s.owner.hits++;
              this.spawnParticles(b.x, b.y, "#ff3355", 16);
              this.onEvent("bothit", { player: s.owner });
            }
            dead = true;
            break;
          }
        }
      }
      if (dead) this.shots.splice(i, 1);
    }
    if (this.shakeGlobal > 0) this.shakeGlobal -= dt;
  }

  /* ---------------- boucle ---------------- */

  update(dt) {
    if (this.over) return;
    if (this.remote) return this.updateRemote(dt);
    this.time += dt;
    this.timeLeft -= dt;
    this.tickClock();
    if (this.timeLeft <= 0) {
      this.timeLeft = 0;
      return this.endGame(null, "time");
    }
    for (const p of this.players) {
      p.tick(dt);
      if (!p.finished) this.movePlayer(p, dt);
      if (this.over) return;
    }
    for (const b of this.bots) b.update(dt, this.maze, this.players, this);
    this.updateShots(dt);
    this.updateParticles(dt);
    this.updateDoors(dt);
  }

  tickClock() {
    const sec = Math.ceil(this.timeLeft);
    if (sec !== this.lastTickSecond) {
      this.lastTickSecond = sec;
      if (sec <= 10 && sec > 0) this.onEvent("tick", { sec });
    }
  }

  updateDoors(dt) {
    for (const key in this.maze.doors) {
      const d = this.maze.doors[key];
      if (d.flash > 0) d.flash -= dt;
      if (!this.remote && d.closed) {
        d.closedT -= dt;
        if (d.closedT <= 0) {
          d.closed = false;
          d.closedT = 0;
          this.onEvent("doorauto", { door: d });
        }
      }
    }
  }

  playerExits(p) {
    if (p.finished) return;
    p.finished = true;
    const bonus = Math.round(this.timeLeft * 2);
    p.exitBonus = bonus;
    this.addScore(p, bonus);
    this.onEvent("exit", { player: p, bonus });
    // la partie s'arrête quand tous les joueurs encore en jeu sont sortis
    const active = this.players.filter(q => !q.left);
    if (active.every(q => q.finished)) this.endGame(p, "exit");
  }

  results() {
    return this.players.map(p => ({
      id: p.id, name: p.name, score: p.score, doors: p.doors,
      shots: p.shots, clicks: p.clicks, walls: p.walls, hits: p.hits,
      finished: p.finished, left: p.left
    }));
  }

  endGame(winner, reason) {
    if (this.over) return;
    this.over = true;
    this.running = false;
    const results = this.results();
    let tie = false;
    if (this.players.length > 1) {
      const best = Math.max(...results.map(r => r.score));
      const top = results.filter(r => r.score === best);
      tie = top.length > 1;
      winner = tie ? null : top[0];
    }
    this.onEvent("gameover", { winner, reason, results, tie, timeLeft: this.timeLeft });
  }

  /* ---------------- mode en ligne : état reçu du serveur ---------------- */

  updateRemote(dt) {
    this.time += dt;
    this.timeLeft = Math.max(0, this.timeLeft - dt);    // décompte fluide, recalé à chaque snapshot
    this.tickClock();
    this.interpolatePlayers(dt);
    for (const s of this.shots) { s.x += s.vx * dt; s.y += s.vy * dt; }
    for (const p of this.players) if (p.shake > 0) p.shake -= dt;
    if (this.shakeGlobal > 0) this.shakeGlobal -= dt;
    this.updateParticles(dt);
    this.updateDoors(dt);
  }

  interpolatePlayers(dt) {
    const n = this.snaps.length;
    if (!n) return;
    const latest = this.snaps[n - 1];
    const renderT = performance.now() - INTERP_MS;
    let a = null, b = null;
    for (let i = n - 1; i > 0; i--) {
      if (this.snaps[i - 1].t <= renderT) { a = this.snaps[i - 1]; b = this.snaps[i]; break; }
    }
    for (const p of this.players) {
      const L = latest.pos[p.id];
      if (!L) continue;
      p.dir = { x: L[2], y: L[3] };
      if (p === this.me) {
        // joueur local : on suit directement la dernière position validée par le serveur
        const dx = L[0] - p.x, dy = L[1] - p.y;
        if (Math.hypot(dx, dy) > 60) { p.x = L[0]; p.y = L[1]; }
        else { const k = Math.min(1, dt * 25); p.x += dx * k; p.y += dy * k; }
        continue;
      }
      let tx = L[0], ty = L[1];
      if (a && b && a.pos[p.id] && b.pos[p.id]) {
        const A = a.pos[p.id], B = b.pos[p.id];
        const k = Math.max(0, Math.min(1, (renderT - a.t) / Math.max(1, b.t - a.t)));
        if (Math.hypot(B[0] - A[0], B[1] - A[1]) > 60) { tx = B[0]; ty = B[1]; }   // téléportation
        else { tx = A[0] + (B[0] - A[0]) * k; ty = A[1] + (B[1] - A[1]) * k; }
      }
      p.x = tx; p.y = ty;
    }
  }

  applySnapshot(s) {
    const pos = {};
    for (const sp of s.p) {
      pos[sp.id] = [sp.x, sp.y, sp.dx, sp.dy];
      const p = this.byId(sp.id);
      if (!p) continue;
      p.score = sp.sc; p.doors = sp.dr; p.shots = sp.sh; p.clicks = sp.ck;
      p.walls = sp.wl; p.hits = sp.ht;
      p.finished = !!sp.fin; p.hat = !!sp.hat;
      p.connected = !!sp.on; p.left = !!sp.lf;
      for (const k in p.fx) p.fx[k] = 0;
      Object.assign(p.fx, sp.fx || {});
      p.cell = cellOf(sp.x, sp.y);
    }
    this.snaps.push({ t: performance.now(), pos });
    if (this.snaps.length > 40) this.snaps.shift();
    this.timeLeft = s.tl;
    this.shots = s.s.map(a => ({ x: a[0], y: a[1], vx: a[2], vy: a[3], owner: this.byId(a[4]) || {} }));
    if (s.sync) this.applySync(s.sync);
    if (s.ev) for (const e of s.ev) this.applyRemoteEvent(e);
  }

  applySync(sync) {                 // resynchronisation complète du labyrinthe
    this.maze.vwalls = sync.v;
    this.maze.hwalls = sync.h;
    for (const key in sync.d) {
      const d = this.maze.doors[key];
      if (!d) continue;
      d.idx = sync.d[key][0];
      d.closed = !!sync.d[key][1];
    }
  }

  applyRemoteEvent(e) {
    const p = e.pid !== undefined ? this.byId(e.pid) : null;
    switch (e.k) {
      case "door": {
        const d = this.maze.doors[e.key];
        if (!d) break;
        d.idx = e.idx; d.flash = 0.6;
        const pos = this.passagePos(d);
        this.spawnParticles(pos.x, pos.y, d.color, 12);
        if (e.tp && p) {
          this.spawnParticles(e.tp[0], e.tp[1], "#4dc9ff", 18);
          this.spawnParticles(e.tp[2], e.tp[3], "#4dc9ff", 18);
          p.x = e.tp[2]; p.y = e.tp[3];
        }
        if (e.eff === "stun" && p) p.shake = 0.4;
        this.onEvent("door", { player: p, door: d, effId: e.eff });
        break;
      }
      case "toggle": {
        const d = this.maze.doors[e.key];
        if (!d) break;
        d.closed = e.closed; d.flash = 0.4;
        const pos = this.passagePos(d);
        this.spawnParticles(pos.x, pos.y, d.mystery ? "#8899aa" : d.color, 8);
        this.onEvent("doortoggle", { player: p, door: d, closed: e.closed });
        break;
      }
      case "doorauto": {
        const d = this.maze.doors[e.key];
        if (d) d.closed = false;
        this.onEvent("doorauto", { door: d });
        break;
      }
      case "destroy":
        this.maze.destroyWall(e.w[0], e.w[1], e.w[2], e.w[3]);
        this.spawnParticles(e.x, e.y, "#ffb347", 18);
        this.shakeGlobal = 0.25;
        this.onEvent("destroy", { x: e.x, y: e.y, player: p });
        break;
      case "bounce":
        this.spawnParticles(e.x, e.y, "#ff4d6d", 6);
        this.onEvent("bounce", { player: p });
        break;
      case "blocked":
        this.spawnParticles(e.x, e.y, "#8899aa", 6);
        break;
      case "hit":
        if (p) p.shake = 0.5;
        this.spawnParticles(e.x, e.y, "#ff3355", 14);
        this.onEvent("hit", { player: p, by: this.byId(e.by) });
        break;
      case "shield":
        this.spawnParticles(e.x, e.y, "#7dff6a", 10);
        this.onEvent("shieldblock", { player: p });
        break;
      case "combo":    this.onEvent("combo", { player: p, msg: e.msg }); break;
      case "exit":     this.onEvent("exit", { player: p, bonus: e.bonus }); break;
      case "shoot":    this.onEvent("shoot", { player: p }); break;
      case "nointeract": this.onEvent("nointeract", { player: p }); break;
      case "cantclose":  this.onEvent("cantclose", { player: p }); break;
    }
  }

  /* ---------------- particules ---------------- */

  spawnParticles(x, y, color, n) {
    for (let i = 0; i < n; i++) {
      const a = this.rng() * Math.PI * 2;
      const sp = 40 + this.rng() * 160;
      this.particles.push({
        x, y,
        vx: Math.cos(a) * sp, vy: Math.sin(a) * sp,
        life: 0.4 + this.rng() * 0.5, color
      });
    }
  }

  updateParticles(dt) {
    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.x += p.vx * dt; p.y += p.vy * dt;
      p.vx *= 0.95; p.vy *= 0.95;
      p.life -= dt;
      if (p.life <= 0) this.particles.splice(i, 1);
    }
  }

  /* ---------------- rendu ---------------- */

  render() {
    const ctx = this.ctx, W = this.canvas.width, H = this.canvas.height;
    ctx.save();
    if (this.shakeGlobal > 0 || this.players.some(p => p.shake > 0)) {
      ctx.translate((Math.random() - 0.5) * 6, (Math.random() - 0.5) * 6);
    }
    const g = ctx.createRadialGradient(W / 2, H / 2, 80, W / 2, H / 2, W / 1.6);
    g.addColorStop(0, "#101332");
    g.addColorStop(1, "#05060f");
    ctx.fillStyle = g;
    ctx.fillRect(-10, -10, W + 20, H + 20);

    this.drawGrid(ctx, W, H);
    this.drawExit(ctx);
    this.drawWalls(ctx);
    this.drawDoors(ctx);
    for (const b of this.bots) this.drawBot(ctx, b);
    if (this.ghost) this.drawGhost(ctx, this.ghost);
    for (const p of this.players) this.drawPlayer(ctx, p);

    ctx.globalCompositeOperation = "lighter";
    for (const s of this.shots) {
      ctx.strokeStyle = s.owner instanceof Player ? "#7dff6a" : "#ff3355";
      ctx.lineWidth = 3;
      ctx.shadowColor = ctx.strokeStyle;
      ctx.shadowBlur = 10;
      ctx.beginPath();
      ctx.moveTo(s.x - s.vx * 0.02, s.y - s.vy * 0.02);
      ctx.lineTo(s.x, s.y);
      ctx.stroke();
    }
    for (const p of this.particles) {
      ctx.globalAlpha = Math.max(0, p.life);
      ctx.fillStyle = p.color;
      ctx.beginPath();
      ctx.arc(p.x, p.y, 2.2, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
    ctx.shadowBlur = 0;
    ctx.globalCompositeOperation = "source-over";
    ctx.restore();
  }

  drawGrid(ctx, W, H) {
    ctx.strokeStyle = "#1a1040";
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = CELL; x < W; x += CELL) { ctx.moveTo(x, 0); ctx.lineTo(x, H); }
    for (let y = CELL; y < H; y += CELL) { ctx.moveTo(0, y); ctx.lineTo(W, y); }
    ctx.stroke();
  }

  drawWalls(ctx) {
    ctx.lineCap = "round";
    ctx.lineWidth = 4;
    // bordure extérieure
    ctx.strokeStyle = "#7b2ff7";
    ctx.shadowColor = "#7b2ff7";
    ctx.shadowBlur = 8;
    ctx.strokeRect(2, 2, COLS * CELL - 4, ROWS * CELL - 4);
    for (let c = 0; c < COLS - 1; c++) {
      for (let r = 0; r < ROWS; r++) {
        const w = this.maze.vwalls[c][r];
        if (w === OPEN) continue;
        if (w === DESTRUCTIBLE) {
          ctx.strokeStyle = "#ffb347";
          ctx.shadowColor = "#ffb347";
        } else {
          ctx.strokeStyle = "#7b2ff7";
          ctx.shadowColor = "#7b2ff7";
        }
        ctx.beginPath();
        ctx.moveTo((c + 1) * CELL, r * CELL + 3);
        ctx.lineTo((c + 1) * CELL, (r + 1) * CELL - 3);
        ctx.stroke();
        if (w === DESTRUCTIBLE) {  // petites encoches « brique »
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.moveTo((c + 1) * CELL - 5, (r + 0.35) * CELL);
          ctx.lineTo((c + 1) * CELL + 5, (r + 0.35) * CELL);
          ctx.moveTo((c + 1) * CELL - 5, (r + 0.65) * CELL);
          ctx.lineTo((c + 1) * CELL + 5, (r + 0.65) * CELL);
          ctx.stroke();
          ctx.lineWidth = 4;
        }
      }
    }
    for (let c = 0; c < COLS; c++) {
      for (let r = 0; r < ROWS - 1; r++) {
        const w = this.maze.hwalls[c][r];
        if (w === OPEN) continue;
        if (w === DESTRUCTIBLE) {
          ctx.strokeStyle = "#ffb347";
          ctx.shadowColor = "#ffb347";
        } else {
          ctx.strokeStyle = "#7b2ff7";
          ctx.shadowColor = "#7b2ff7";
        }
        ctx.beginPath();
        ctx.moveTo(c * CELL + 3, (r + 1) * CELL);
        ctx.lineTo((c + 1) * CELL - 3, (r + 1) * CELL);
        ctx.stroke();
        if (w === DESTRUCTIBLE) {
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.moveTo((c + 0.35) * CELL, (r + 1) * CELL - 5);
          ctx.lineTo((c + 0.35) * CELL, (r + 1) * CELL + 5);
          ctx.moveTo((c + 0.65) * CELL, (r + 1) * CELL - 5);
          ctx.lineTo((c + 0.65) * CELL, (r + 1) * CELL + 5);
          ctx.stroke();
          ctx.lineWidth = 4;
        }
      }
    }
    ctx.shadowBlur = 0;
  }

  drawDoors(ctx) {
    for (const key in this.maze.doors) {
      const d = this.maze.doors[key];
      const pos = this.passagePos(d);
      const pulse = 0.6 + 0.4 * Math.sin(this.time * 4 + d.c + d.r);
      const color = d.mystery ? "#8899aa" : d.color;
      ctx.save();
      ctx.translate(pos.x, pos.y);
      if (d.dir === "E") ctx.rotate(Math.PI / 2);
      ctx.strokeStyle = color;
      ctx.shadowColor = color;
      ctx.shadowBlur = 12 * pulse + (d.flash > 0 ? 20 : 0);
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.ellipse(0, 0, 7 + d.flash * 10, 14 + d.flash * 14, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.globalAlpha = d.closed ? 0.75 : 0.25 + 0.2 * pulse;
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.ellipse(0, 0, 7, 14, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = 1;
      if (d.closed) {                 // porte fermée : barrière néon dans l'axe du mur
        ctx.lineWidth = 4;
        ctx.beginPath();
        ctx.moveTo(-17, 0);
        ctx.lineTo(17, 0);
        ctx.stroke();
        ctx.lineWidth = 3;
      }
      if (d.mystery) {
        ctx.fillStyle = "#e8ecf8";
        ctx.font = "bold 13px Rajdhani, sans-serif";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText("?", 0, 0);
      }
      // pastilles = nombre d'effets restants
      ctx.shadowBlur = 0;
      ctx.fillStyle = "#ffffffaa";
      for (let i = 0; i < d.effects.length; i++) {
        const used = i < (d.idx % d.effects.length);
        ctx.globalAlpha = used ? 0.25 : 0.9;
        ctx.beginPath();
        ctx.arc(-8 + i * 8, -19, 2, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
      ctx.restore();
    }
  }

  drawExit(ctx) {
    const p = cellCenter(this.maze.exit.c, this.maze.exit.r);
    const pulse = 0.7 + 0.3 * Math.sin(this.time * 3);
    ctx.save();
    ctx.translate(p.x, p.y);
    ctx.rotate(this.time);
    ctx.strokeStyle = "#39ff88";
    ctx.shadowColor = "#39ff88";
    ctx.shadowBlur = 22 * pulse;
    for (let i = 0; i < 3; i++) {
      ctx.rotate(Math.PI / 3);
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(0, 0, 10 + i * 5, 0.3, Math.PI * 1.2);
      ctx.stroke();
    }
    ctx.restore();
    ctx.fillStyle = "#39ff88";
    ctx.font = "bold 11px Orbitron, monospace";
    ctx.textAlign = "center";
    ctx.fillText("SORTIE", p.x, p.y - 22);
  }

  drawPlayer(ctx, p) {
    ctx.save();
    ctx.translate(p.x, p.y);
    if (p.fx.stun > 0) ctx.globalAlpha = 0.6 + 0.4 * Math.sin(this.time * 20);
    if (!p.connected || p.left) ctx.globalAlpha = 0.3;
    ctx.rotate(Math.atan2(p.dir.y, p.dir.x));
    ctx.fillStyle = p.color;
    ctx.shadowColor = p.color;
    ctx.shadowBlur = 14;
    ctx.beginPath();
    ctx.moveTo(13, 0);
    ctx.lineTo(-9, 8);
    ctx.lineTo(-5, 0);
    ctx.lineTo(-9, -8);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
    if (p.fx.shield > 0) {
      ctx.strokeStyle = "#7dff6a";
      ctx.shadowColor = "#7dff6a";
      ctx.shadowBlur = 10;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(p.x, p.y, 17, 0, Math.PI * 2);
      ctx.stroke();
      ctx.shadowBlur = 0;
    }
    if (p.hat) {  // 👑 accessoire
      ctx.fillStyle = "#ffd166";
      ctx.shadowColor = "#ffd166";
      ctx.shadowBlur = 8;
      ctx.beginPath();
      ctx.moveTo(p.x - 8, p.y - 14);
      ctx.lineTo(p.x - 8, p.y - 22);
      ctx.lineTo(p.x - 4, p.y - 17);
      ctx.lineTo(p.x, p.y - 23);
      ctx.lineTo(p.x + 4, p.y - 17);
      ctx.lineTo(p.x + 8, p.y - 22);
      ctx.lineTo(p.x + 8, p.y - 14);
      ctx.closePath();
      ctx.fill();
      ctx.shadowBlur = 0;
    }
    if (p.finished) {
      ctx.font = "20px sans-serif";
      ctx.textAlign = "center";
      ctx.fillText("🏁", p.x, p.y - 20);
    }
    ctx.fillStyle = "#e8ecf8";
    ctx.font = "bold 11px Rajdhani, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText(p.name, p.x, p.y + 24);
  }

  drawGhost(ctx, g) {  // adversaire en ligne
    ctx.save();
    ctx.globalAlpha = 0.75;
    ctx.translate(g.x, g.y);
    ctx.fillStyle = "#4dc9ff";
    ctx.shadowColor = "#4dc9ff";
    ctx.shadowBlur = 14;
    ctx.beginPath();
    ctx.moveTo(12, 0);
    ctx.lineTo(-8, 8);
    ctx.lineTo(-8, -8);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
    ctx.fillStyle = "#4dc9ff";
    ctx.font = "bold 11px Rajdhani, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText(g.name + " — " + g.score + " pts", g.x, g.y + 24);
  }

  drawBot(ctx, b) {
    ctx.save();
    ctx.translate(b.x, b.y);
    if (b.disabled > 0) ctx.globalAlpha = 0.35;
    ctx.fillStyle = b.disabled > 0 ? "#666" : b.color;
    ctx.shadowColor = b.color;
    ctx.shadowBlur = 12;
    ctx.beginPath();
    ctx.roundRect(-9, -9, 18, 18, 4);
    ctx.fill();
    if (b.disabled <= 0) {  // yeux
      ctx.shadowBlur = 0;
      ctx.fillStyle = "#fff";
      ctx.fillRect(-5, -4, 4, 4);
      ctx.fillRect(2, -4, 4, 4);
    }
    ctx.restore();
    if (b.disabled > 0) {
      ctx.fillStyle = "#ffd166";
      ctx.font = "12px sans-serif";
      ctx.textAlign = "center";
      ctx.fillText("✖", b.x, b.y - 14);
    }
  }
}
