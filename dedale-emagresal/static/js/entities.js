/* =========================================================
   entities.js — joueurs (humains) et bots
   ========================================================= */
"use strict";

class Player {
  constructor(name, color, c, r, controls) {
    const p = cellCenter(c, r);
    this.name = name;
    this.color = color;
    this.x = p.x; this.y = p.y;
    this.cell = { c, r };
    this.controls = controls;      // {up,down,left,right} : codes KeyboardEvent.code
    this.alt = null;               // mapping alternatif (ZQSD/WASD en solo)
    this.actions = { shoot: [], interact: [] };   // touches d'action (tir / interaction)
    this.id = null;                // identifiant réseau (mode en ligne)
    this.slot = 0;
    this.dir = { x: 1, y: 0 };
    this.fx = { invert: 0, scramble: 0, invertPts: 0, speed: 0, slow: 0,
                shield: 0, double: 0, ghost: 0, stun: 0 };
    this.hat = false;
    this.score = 0;
    this.doors = 0;
    this.shots = 0;
    this.clicks = 0;               // statistiques individuelles
    this.walls = 0;                // murs détruits
    this.hits = 0;                 // tirs ayant touché un adversaire / bot
    this.doorSeq = [];             // dernières couleurs de portes (combos)
    this.connected = true;
    this.left = false;             // a abandonné / quitté la partie
    this.finished = false;
    this.exitBonus = 0;
    this.shake = 0;
  }

  speedMult() {
    let m = 1;
    if (this.fx.speed > 0) m *= 1.7;
    if (this.fx.slow > 0) m *= 0.55;
    return m;
  }

  inputVector(keys) {
    if (this.fx.stun > 0 || !this.controls) return { x: 0, y: 0 };
    let x = 0, y = 0;
    const k = { ...this.controls };
    if (this.alt) {
      for (const d in this.alt) if (keys[this.alt[d]]) k[d] = this.alt[d];
    }
    if (keys[k.left])  x -= 1;
    if (keys[k.right]) x += 1;
    if (keys[k.up])    y -= 1;
    if (keys[k.down])  y += 1;
    if (this.fx.invert > 0) { x = -x; y = -y; }
    if (this.fx.scramble > 0) { const t = x; x = -y; y = t; }   // rotation 90°
    if (x !== 0) this.dir = { x: Math.sign(x), y: 0 };
    if (y !== 0) this.dir = { x: 0, y: Math.sign(y) };
    return { x, y };
  }

  tick(dt) {
    for (const key in this.fx) if (this.fx[key] > 0) this.fx[key] -= dt;
    if (this.shake > 0) this.shake -= dt;
  }
}

class Bot {
  constructor(id, rng) {
    this.id = id;
    this.cell = { c: Math.floor(rng() * COLS), r: Math.floor(rng() * ROWS) };
    if (this.cell.c === 0 && this.cell.r === 0) this.cell = { c: COLS - 1, r: 0 };
    const p = cellCenter(this.cell.c, this.cell.r);
    this.x = p.x; this.y = p.y;
    this.target = null;
    this.think = 0;
    this.disabled = 0;
    this.cooldown = 2 + rng() * 3;
    this.color = "#ff3355";
  }

  update(dt, maze, players, game) {
    if (this.disabled > 0) { this.disabled -= dt; return; }
    this.think -= dt;
    this.cooldown -= dt;
    for (const pl of players) {
      if (pl.finished) continue;
      if (this.cooldown <= 0 && this.canSee(maze, pl)) {
        game.botShoot(this, pl);
        this.cooldown = 2.5 + Math.random() * 2.5;
      }
    }
    if (!this.target || this.think <= 0) {
      const nbs = maze.openNeighbors(this.cell.c, this.cell.r);
      if (nbs.length) {
        const pick = nbs[Math.floor(Math.random() * nbs.length)];
        this.target = { c: pick[0], r: pick[1] };
      }
      this.think = 1 + Math.random() * 2;
    }
    if (this.target) {
      const p = cellCenter(this.target.c, this.target.r);
      const dx = p.x - this.x, dy = p.y - this.y;
      const d = Math.hypot(dx, dy);
      const sp = 80 * dt;
      if (d <= sp) {
        this.x = p.x; this.y = p.y;
        this.cell = { c: this.target.c, r: this.target.r };
        this.target = null;
      } else {
        this.x += dx / d * sp;
        this.y += dy / d * sp;
      }
    }
  }

  canSee(maze, pl) {  // même ligne/colonne, chemin dégagé, distance 2..6 cases
    const a = this.cell, b = pl.cell;
    if (a.r === b.r) {
      const c1 = Math.min(a.c, b.c), c2 = Math.max(a.c, b.c);
      for (let c = c1; c < c2; c++) if (maze.vwalls[c][a.r] !== OPEN) return false;
      return c2 - c1 >= 2 && c2 - c1 <= 6;
    }
    if (a.c === b.c) {
      const r1 = Math.min(a.r, b.r), r2 = Math.max(a.r, b.r);
      for (let r = r1; r < r2; r++) if (maze.hwalls[a.c][r] !== OPEN) return false;
      return r2 - r1 >= 2 && r2 - r1 <= 6;
    }
    return false;
  }
}
