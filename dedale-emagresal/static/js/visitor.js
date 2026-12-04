/* =========================================================
   visitor.js — vue spectateur : suit une salle en direct
   ========================================================= */
"use strict";

const $ = (id) => document.getElementById(id);
let maze = null;
const actors = {};   // id -> {name, slot, x, y, score, doors, clicks, on}
let t = 0;
const COLORS = ["#39ff88", "#4dc9ff", "#ffd166", "#ff4d6d"];

function esc(s) {
  return String(s).replace(/[&<>"']/g, c =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

window.addEventListener("DOMContentLoaded", () => {
  Net.connect();
  $("btn-watch").addEventListener("click", () => {
    const code = $("code").value.trim().toUpperCase();
    if (!code) { status("Entre le code de la salle (4 caractères)."); return; }
    if (!Net.ready()) { status("Serveur hors ligne."); return; }
    Net.watch(code);
  });
  const s = Net.socket;
  if (!s) { status("Librairie SocketIO indisponible (mode hors ligne)."); return; }

  s.on("watching", d => status("👁 Salle " + d.code + " — " + d.players.join(" vs ")));
  s.on("watch_error", d => status("❌ " + d.error));
  s.on("room_update", info => {
    if (info.state === "lobby" && !maze) {
      status("👁 Salle " + info.code + " — en attente : " + info.players.map(p => p.name).join(", "));
    }
  });
  s.on("game_start", d => {
    maze = Maze.deserialize(d.maze);
    for (const k in actors) delete actors[k];
    for (const p of d.players) actors[p.id] = { name: p.name, slot: p.slot, x: p.x, y: p.y, score: 0, doors: 0, clicks: 0, on: 1 };
    status("👁 Partie en cours — " + d.players.map(p => p.name).join(" vs "));
    if (d.snapshot) onSnapshot(d.snapshot);
    updateScores();
  });
  s.on("snapshot", onSnapshot);
  s.on("game_over", d => {
    const w = d.results.find(r => r.id === d.winner);
    status("🏁 Partie terminée ! " + (d.tie ? "Égalité." : w ? "Gagnant : " + w.name + " (" + w.score + " pts)" : ""));
  });

  requestAnimationFrame(render);
});

function onSnapshot(sn) {
  if (!maze) return;
  for (const p of sn.p) {
    const a = actors[p.id];
    if (!a) continue;
    a.x = p.x; a.y = p.y; a.score = p.sc; a.doors = p.dr; a.clicks = p.ck; a.on = p.on && !p.lf;
  }
  if (sn.sync) {
    maze.vwalls = sn.sync.v; maze.hwalls = sn.sync.h;
    for (const k in sn.sync.d) if (maze.doors[k]) { maze.doors[k].idx = sn.sync.d[k][0]; maze.doors[k].closed = !!sn.sync.d[k][1]; }
  }
  for (const e of sn.ev || []) {
    if (e.k === "destroy") maze.destroyWall(e.w[0], e.w[1], e.w[2], e.w[3]);
    else if (e.k === "toggle" && maze.doors[e.key]) maze.doors[e.key].closed = e.closed;
    else if (e.k === "doorauto" && maze.doors[e.key]) maze.doors[e.key].closed = false;
    else if (e.k === "door" && maze.doors[e.key]) maze.doors[e.key].idx = e.idx;
  }
  updateScores();
}

function status(msg) { $("v-status").textContent = msg; }

let lastScores = "";
function updateScores() {
  const html = Object.values(actors).sort((a, b) => b.score - a.score).map(a =>
    `<li><b>${esc(a.name)}</b><span>${a.score} pts • ${a.doors} portes • ${a.clicks} clics</span></li>`
  ).join("");
  if (html !== lastScores) { lastScores = html; $("v-scores").innerHTML = html; }
}

function render(now) {
  requestAnimationFrame(render);
  t = now / 1000;
  const cv = $("view"), ctx = cv.getContext("2d");
  const W = cv.width, H = cv.height;
  const g = ctx.createRadialGradient(W / 2, H / 2, 80, W / 2, H / 2, W / 1.6);
  g.addColorStop(0, "#101332");
  g.addColorStop(1, "#05060f");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);
  if (!maze) {
    ctx.fillStyle = "#8899aa";
    ctx.font = "16px Rajdhani, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("En attente d'une partie… entre le code d'une salle.", W / 2, H / 2);
    return;
  }

  // murs
  ctx.lineCap = "round";
  ctx.lineWidth = 4;
  ctx.strokeStyle = "#7b2ff7";
  ctx.shadowColor = "#7b2ff7";
  ctx.shadowBlur = 8;
  ctx.strokeRect(2, 2, COLS * CELL - 4, ROWS * CELL - 4);
  for (let c = 0; c < COLS - 1; c++)
    for (let r = 0; r < ROWS; r++) {
      if (maze.vwalls[c][r] === OPEN) continue;
      ctx.strokeStyle = maze.vwalls[c][r] === DESTRUCTIBLE ? "#ffb347" : "#7b2ff7";
      ctx.beginPath();
      ctx.moveTo((c + 1) * CELL, r * CELL + 3);
      ctx.lineTo((c + 1) * CELL, (r + 1) * CELL - 3);
      ctx.stroke();
    }
  for (let c = 0; c < COLS; c++)
    for (let r = 0; r < ROWS - 1; r++) {
      if (maze.hwalls[c][r] === OPEN) continue;
      ctx.strokeStyle = maze.hwalls[c][r] === DESTRUCTIBLE ? "#ffb347" : "#7b2ff7";
      ctx.beginPath();
      ctx.moveTo(c * CELL + 3, (r + 1) * CELL);
      ctx.lineTo((c + 1) * CELL - 3, (r + 1) * CELL);
      ctx.stroke();
    }
  ctx.shadowBlur = 0;

  // portes
  for (const key in maze.doors) {
    const d = maze.doors[key];
    const px = d.dir === "E" ? (d.c + 1) * CELL : (d.c + 0.5) * CELL;
    const py = d.dir === "E" ? (d.r + 0.5) * CELL : (d.r + 1) * CELL;
    const color = d.mystery ? "#8899aa" : d.color;
    const pulse = 0.6 + 0.4 * Math.sin(t * 4 + d.c + d.r);
    ctx.save();
    ctx.translate(px, py);
    if (d.dir === "E") ctx.rotate(Math.PI / 2);
    ctx.strokeStyle = color;
    ctx.shadowColor = color;
    ctx.shadowBlur = 12 * pulse;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.ellipse(0, 0, 7, 14, 0, 0, Math.PI * 2);
    ctx.stroke();
    if (d.closed) {                    // porte fermée
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.moveTo(-17, 0);
      ctx.lineTo(17, 0);
      ctx.stroke();
    }
    ctx.restore();
  }

  // sortie
  const ep = cellCenter(maze.exit.c, maze.exit.r);
  ctx.fillStyle = "#39ff88";
  ctx.shadowColor = "#39ff88";
  ctx.shadowBlur = 18;
  ctx.font = "bold 11px Orbitron, monospace";
  ctx.textAlign = "center";
  ctx.fillText("SORTIE", ep.x, ep.y - 16);
  ctx.beginPath();
  ctx.arc(ep.x, ep.y, 10 + 3 * Math.sin(t * 3), 0, Math.PI * 2);
  ctx.strokeStyle = "#39ff88";
  ctx.stroke();
  ctx.shadowBlur = 0;

  // joueurs
  for (const id in actors) {
    const a = actors[id];
    ctx.save();
    ctx.translate(a.x, a.y);
    if (!a.on) ctx.globalAlpha = 0.3;
    ctx.fillStyle = COLORS[a.slot % COLORS.length];
    ctx.shadowColor = ctx.fillStyle;
    ctx.shadowBlur = 14;
    ctx.beginPath();
    ctx.moveTo(12, 0);
    ctx.lineTo(-8, 8);
    ctx.lineTo(-8, -8);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
    ctx.fillStyle = "#e8ecf8";
    ctx.font = "bold 11px Rajdhani, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText(a.name, a.x, a.y + 24);
  }
}
