/* =========================================================
   maze.js — génération procédurale du labyrinthe (seeded)
   backtracker récursif + boucles + murs destructibles + portes
   ========================================================= */
"use strict";

const COLS = 19, ROWS = 13, CELL = 40;
const WALL = 1, OPEN = 0, DESTRUCTIBLE = 2;
const DOOR_CHANCE = 0.5;
const DESTRUCTIBLE_CHANCE = 0.24;

function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function choice(rng, arr) { return arr[Math.floor(rng() * arr.length)]; }

class Maze {
  constructor(seed) {
    this.seed = seed >>> 0;
    this.rng = mulberry32(this.seed);
    this.vwalls = [];               // vwalls[c][r] : mur entre (c,r) et (c+1,r)
    this.hwalls = [];               // hwalls[c][r] : mur entre (c,r) et (c,r+1)
    for (let c = 0; c < COLS - 1; c++) this.vwalls[c] = new Array(ROWS).fill(WALL);
    for (let c = 0; c < COLS; c++)   this.hwalls[c] = new Array(ROWS - 1).fill(WALL);
    this.doors = {};                // clé "c,r,dir" -> porte
    this.exit = { c: COLS - 1, r: ROWS - 1 };
    this.generate();
    this.openLoops();
    this.markDestructible();
    this.placeDoors();
    this.pickExit();
  }

  generate() {
    const visited = Array.from({ length: COLS }, () => new Array(ROWS).fill(false));
    const stack = [[0, 0]];
    visited[0][0] = true;
    while (stack.length) {
      const [c, r] = stack[stack.length - 1];
      const nbs = [];
      if (c > 0 && !visited[c - 1][r]) nbs.push([c - 1, r, "W"]);
      if (c < COLS - 1 && !visited[c + 1][r]) nbs.push([c + 1, r, "E"]);
      if (r > 0 && !visited[c][r - 1]) nbs.push([c, r - 1, "N"]);
      if (r < ROWS - 1 && !visited[c][r + 1]) nbs.push([c, r + 1, "S"]);
      if (!nbs.length) { stack.pop(); continue; }
      const [nc, nr, d] = choice(this.rng, nbs);
      this.carve(c, r, d);
      visited[nc][nr] = true;
      stack.push([nc, nr]);
    }
  }

  carve(c, r, d) {
    if (d === "E") this.vwalls[c][r] = OPEN;
    else if (d === "W") this.vwalls[c - 1][r] = OPEN;
    else if (d === "S") this.hwalls[c][r] = OPEN;
    else if (d === "N") this.hwalls[c][r - 1] = OPEN;
  }

  openLoops() {  // quelques boucles supplémentaires = choix de raccourcis
    const n = Math.floor(COLS * ROWS * 0.07);
    for (let i = 0; i < n; i++) {
      const c = Math.floor(this.rng() * COLS), r = Math.floor(this.rng() * ROWS);
      if (this.rng() < 0.5) { if (c < COLS - 1) this.vwalls[c][r] = OPEN; }
      else { if (r < ROWS - 1) this.hwalls[c][r] = OPEN; }
    }
  }

  markDestructible() {
    for (let c = 0; c < COLS - 1; c++)
      for (let r = 0; r < ROWS; r++)
        if (this.vwalls[c][r] === WALL && this.rng() < DESTRUCTIBLE_CHANCE)
          this.vwalls[c][r] = DESTRUCTIBLE;
    for (let c = 0; c < COLS; c++)
      for (let r = 0; r < ROWS - 1; r++)
        if (this.hwalls[c][r] === WALL && this.rng() < DESTRUCTIBLE_CHANCE)
          this.hwalls[c][r] = DESTRUCTIBLE;
  }

  placeDoors() {
    for (let c = 0; c < COLS; c++) {
      for (let r = 0; r < ROWS; r++) {
        if (c < COLS - 1 && this.vwalls[c][r] === OPEN && this.rng() < DOOR_CHANCE)
          this.addDoor(c, r, "E");
        if (r < ROWS - 1 && this.hwalls[c][r] === OPEN && this.rng() < DOOR_CHANCE)
          this.addDoor(c, r, "S");
      }
    }
  }

  addDoor(c, r, dir) {
    const nbEffects = 1 + Math.floor(this.rng() * 3);   // 1 à 3 effets successifs
    const effects = [];
    const pool = Object.keys(EFFECT_DEFS);
    let last = null;
    for (let i = 0; i < nbEffects; i++) {
      let e;
      do { e = choice(this.rng, pool); } while (e === last);
      effects.push(e);
      last = e;
    }
    this.doors[c + "," + r + "," + dir] = {
      c, r, dir, effects, idx: 0,
      color: choice(this.rng, DOOR_COLORS),
      mystery: this.rng() < 0.45,     // apparence ne révèle rien !
      flash: 0,
      closed: false,                  // porte fermée par un joueur (touche d'interaction)
      closedT: 0                      // réouverture automatique
    };
  }

  pickExit() {  // cellule la plus éloignée du départ (BFS)
    const dist = Array.from({ length: COLS }, () => new Array(ROWS).fill(-1));
    const q = [[0, 0]];
    dist[0][0] = 0;
    let best = [0, 0];
    while (q.length) {
      const [c, r] = q.shift();
      if (dist[c][r] > dist[best[0]][best[1]]) best = [c, r];
      for (const [nc, nr] of this.openNeighbors(c, r)) {
        if (dist[nc][nr] === -1) { dist[nc][nr] = dist[c][r] + 1; q.push([nc, nr]); }
      }
    }
    this.exit = { c: best[0], r: best[1] };
  }

  openNeighbors(c, r) {
    const out = [];
    const ok = (k) => { const d = this.doors[k]; return !(d && d.closed); };
    if (c > 0 && this.vwalls[c - 1][r] === OPEN && ok((c - 1) + "," + r + ",E")) out.push([c - 1, r]);
    if (c < COLS - 1 && this.vwalls[c][r] === OPEN && ok(c + "," + r + ",E")) out.push([c + 1, r]);
    if (r > 0 && this.hwalls[c][r - 1] === OPEN && ok(c + "," + (r - 1) + ",S")) out.push([c, r - 1]);
    if (r < ROWS - 1 && this.hwalls[c][r] === OPEN && ok(c + "," + r + ",S")) out.push([c, r + 1]);
    return out;
  }

  wallBetween(c1, r1, c2, r2) {
    if (c2 === c1 + 1) return this.vwalls[c1][r1];
    if (c2 === c1 - 1) return this.vwalls[c2][r1];
    if (r2 === r1 + 1) return this.hwalls[c1][r1];
    if (r2 === r1 - 1) return this.hwalls[c1][r2];
    return WALL;
  }

  doorBetween(c1, r1, c2, r2) {
    let key = null;
    if (c2 === c1 + 1) key = c1 + "," + r1 + ",E";
    else if (c2 === c1 - 1) key = c2 + "," + r1 + ",E";
    else if (r2 === r1 + 1) key = c1 + "," + r1 + ",S";
    else if (r2 === r1 - 1) key = c1 + "," + r2 + ",S";
    return key ? this.doors[key] : null;
  }

  destroyWall(c1, r1, c2, r2) {
    if (c2 === c1 + 1) this.vwalls[c1][r1] = OPEN;
    else if (c2 === c1 - 1) this.vwalls[c2][r1] = OPEN;
    else if (r2 === r1 + 1) this.hwalls[c1][r1] = OPEN;
    else if (r2 === r1 - 1) this.hwalls[c1][r2] = OPEN;
  }

  passageCenter(c1, r1, c2, r2) {
    if (c1 !== c2) return { x: Math.max(c1, c2) * CELL, y: (r1 + 0.5) * CELL };
    return { x: (c1 + 0.5) * CELL, y: Math.max(r1, r2) * CELL };
  }

  serialize() {
    return {
      seed: this.seed,
      vwalls: this.vwalls,
      hwalls: this.hwalls,
      doors: this.doors,
      exit: this.exit
    };
  }

  static deserialize(data) {
    const m = Object.create(Maze.prototype);
    m.seed = data.seed;
    m.rng = mulberry32(data.seed);
    m.vwalls = data.vwalls;
    m.hwalls = data.hwalls;
    m.doors = data.doors || {};
    for (const k in m.doors) {
      const d = m.doors[k];
      if (d.flash === undefined) d.flash = 0;
      if (d.closed === undefined) d.closed = false;
      if (d.closedT === undefined) d.closedT = 0;
    }
    m.exit = data.exit;
    return m;
  }
}

function cellCenter(c, r) {
  return { x: c * CELL + CELL / 2, y: r * CELL + CELL / 2 };
}

function cellOf(x, y) {
  return {
    c: Math.max(0, Math.min(COLS - 1, Math.floor(x / CELL))),
    r: Math.max(0, Math.min(ROWS - 1, Math.floor(y / CELL)))
  };
}
