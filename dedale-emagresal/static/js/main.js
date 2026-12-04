/* =========================================================
   main.js — menus, HUD, boucle de jeu, classements,
   mode 2 joueurs local, multijoueur en ligne (salles SocketIO)
   ========================================================= */
"use strict";

const $ = (id) => document.getElementById(id);
let sfx, game = null, lastConfig = null;

/* état du multijoueur en ligne */
const online = { code: null, me: null, token: null, room: null, inputTimer: null, lastInput: "" };

/* touches dont on bloque le comportement par défaut pendant la partie */
const GAME_KEYS = new Set(["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Space",
  "Enter", "NumpadEnter", "Numpad0", "KeyE", "KeyW", "KeyA", "KeyS", "KeyD"]);
const INTERACT_KEYS = new Set(["KeyE", "Numpad0"]);

window.addEventListener("DOMContentLoaded", init);

function show(id) { $(id).classList.remove("hidden"); }
function hide(id) { $(id).classList.add("hidden"); }

function getPseudo() {
  return ($("pseudo").value || "").trim().slice(0, 20) || "Anonyme";
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, c =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function init() {
  sfx = new SoundFX();

  document.querySelectorAll("[data-mode]").forEach(b =>
    b.addEventListener("click", () => onModeChosen(b.dataset.mode)));

  $("btn-quit").addEventListener("click", quitToMenu);
  $("btn-menu").addEventListener("click", quitToMenu);
  $("btn-replay").addEventListener("click", onReplay);

  document.querySelectorAll(".lb-tabs .tab").forEach(t =>
    t.addEventListener("click", () => {
      document.querySelectorAll(".lb-tabs .tab").forEach(x => x.classList.remove("active"));
      t.classList.add("active");
      loadLeaderboard(t.dataset.lb);
    }));
  loadLeaderboard("score");

  $("opt-sound").addEventListener("change", e => {
    sfx.enabled = e.target.checked;
    if (!sfx.enabled) sfx.stopAmbient();
  });

  // pseudo principal = pseudo J1 = pseudo en ligne (champs synchronisés)
  const syncFrom = (src) => {
    const v = $(src).value;
    for (const id of ["pseudo", "p1-name", "online-pseudo"]) if (id !== src) $(id).value = v;
  };
  ["pseudo", "p1-name", "online-pseudo"].forEach(id =>
    $(id).addEventListener("input", () => syncFrom(id)));

  // ---- mode local ----
  $("btn-start-local").addEventListener("click", startLocal);
  ["p1-name", "p2-name"].forEach(id => $(id).addEventListener("keydown", e => {
    if (e.key === "Enter") startLocal();
  }));

  // ---- réseau ----
  Net.connect();
  $("btn-create").addEventListener("click", () => {
    if (!Net.ready()) { setStatus("Serveur hors ligne — lance server/app.py (le solo et le local marchent sans serveur)."); return; }
    Net.createRoom(onlinePseudo());
  });
  $("btn-join").addEventListener("click", joinFromInput);
  $("room-code").addEventListener("keydown", e => { if (e.key === "Enter") joinFromInput(); });
  $("btn-start-online").addEventListener("click", () => {
    if (!online.room) return;
    const n = online.room.players.filter(p => p.connected).length;
    if (n < online.room.min) { setStatus("⏳ Il faut au moins " + online.room.min + " joueurs pour lancer."); return; }
    Net.startGame(+$("opt-time").value);
  });
  $("btn-leave-room").addEventListener("click", leaveOnlineRoom);
  wireSocket();

  // ---- saisie clavier ----
  window.addEventListener("keydown", e => {
    if (e.code === "Escape" && game && game.running) { quitToMenu(); return; }
    if (!game || !game.running) return;
    if (GAME_KEYS.has(e.code)) e.preventDefault();
    if (game.remote) { onlineKey(e, true); return; }
    game.keys[e.code] = true;
    if (e.repeat && INTERACT_KEYS.has(e.code)) return;     // une pression = une interaction
    game.handleKey(e.code);
  });
  window.addEventListener("keyup", e => {
    if (!game) return;
    if (game.remote) { onlineKey(e, false); return; }
    game.keys[e.code] = false;
  });
  window.addEventListener("blur", () => {                  // évite les touches « bloquées »
    if (!game) return;
    game.keys = {};
    if (game.remote) sendInput(true);
  });

  // clic = tir vers le pointeur (joueur 1 / joueur en ligne) + compteur de clics
  $("game").addEventListener("click", e => {
    if (!game || !game.running) return;
    const r = $("game").getBoundingClientRect();
    const x = (e.clientX - r.left) * ($("game").width / r.width);
    const y = (e.clientY - r.top) * ($("game").height / r.height);
    if (game.remote) { Net.shoot({ tx: Math.round(x), ty: Math.round(y), click: true }); return; }
    game.players[0].clicks++;
    game.shoot(game.players[0], x, y);
  });
}

function setStatus(msg) { $("online-status").textContent = msg; }
function onlinePseudo() { return ($("online-pseudo").value || "").trim().slice(0, 20) || getPseudo(); }

/* ---------------- modes & lancement ---------------- */

function onModeChosen(m) {
  if (m === "online") {
    hide("local-box");
    show("online-box");
    $("online-pseudo").value = $("online-pseudo").value || $("pseudo").value;
    if (!online.code) {
      setStatus(Net.ready()
        ? "Crée une salle ou rejoins-en une avec un code à 4 caractères."
        : "Serveur hors ligne — démarre le serveur Flask pour jouer en ligne.");
    }
    return;
  }
  if (m === "local") {
    hide("online-box");
    show("local-box");
    $("p1-name").value = $("p1-name").value || $("pseudo").value;
    $("p2-name").focus();
    return;
  }
  hide("online-box"); hide("local-box");
  startGame({
    mode: "solo",
    time: +$("opt-time").value,
    bots: $("opt-bots").checked,
    names: [getPseudo()]
  });
}

function startLocal() {
  const n1 = ($("p1-name").value || "").trim().slice(0, 20) || "Joueur 1";
  let n2 = ($("p2-name").value || "").trim().slice(0, 20) || "Joueur 2";
  if (n2 === n1) n2 = n2.slice(0, 17) + " 2";
  startGame({
    mode: "local",
    time: +$("opt-time").value,
    bots: $("opt-bots").checked,
    names: [n1, n2]
  });
}

function startGame(cfg) {
  if (game) { game.stop(); stopOnlineInput(); }
  lastConfig = cfg;
  if (document.activeElement) document.activeElement.blur();   // Espace/Entrée ne recliquent pas un bouton
  hide("menu"); hide("over-screen"); show("game-screen");
  game = new Game($("game"), cfg);
  wireEvents(game);
  game.onFrame = updateHUD;
  if (cfg.snapshot) game.applySnapshot(cfg.snapshot);
  game.start();
  sfx.ensure();
  sfx.startAmbient();
  hide("hud2");
  hudCache = {};
  updateHUD();

  if (game.remote) {
    online.lastInput = "";
    sendInput(true);
    online.inputTimer = setInterval(() => sendInput(true), 1000);   // entretien de l'état des touches
    const others = game.players.filter(p => p !== game.me).map(p => p.name);
    toast("⚔ En ligne contre " + others.join(", ") + " — premier à la sortie !", "combo");
  } else {
    toast(game.mode === "local"
      ? "👥 J1 : ZQSD + Espace + E • J2 : Flèches + Entrée + 0"
      : "🚪 Trouve la sortie avant la fin du chrono !", "info");
  }
}

function wireEvents(g) {
  const multi = g.mode !== "solo";
  const isMe = (p) => !g.remote || p === g.me;
  const who = (p) => (multi && p && p.name ? p.name + " : " : "");
  g.onEvent = (type, d) => {
    const p = d && d.player;
    switch (type) {
      case "door": {
        if (!isMe(p)) break;                         // effets des autres joueurs : silencieux
        const e = EFFECT_DEFS[d.effId];
        sfx.door();
        if (d.effId === "teleport") sfx.teleport();
        toast((g.remote ? "" : who(p)) + e.icon + " " + e.name, "fx");
        break;
      }
      case "shoot":     sfx.laser(g.remote && !isMe(p)); break;
      case "botshoot":  sfx.laser(true); break;
      case "destroy":
        sfx.boom();
        if (!(p instanceof Player)) break;
        if (isMe(p)) toast((g.remote ? "" : who(p)) + "💥 Mur destructible ! +15 pts, −2 s", "good");
        else toast("💥 " + p.name + " a détruit un mur", "fx");
        break;
      case "bounce":
        if (!isMe(p)) break;
        sfx.bounce(); toast((g.remote ? "" : who(p)) + "🧱 Mur indestructible… −5 pts, −1 s", "bad");
        break;
      case "hit": {
        const by = d.by instanceof Player ? d.by : null;
        if (g.remote) {
          if (p === g.me) { sfx.hurt(); toast("🎯 Touché" + (by ? " par " + by.name : "") + " ! −5 pts", "bad"); }
          else if (by === g.me) { sfx.block(); toast("🎯 Tu as touché " + p.name + " !", "good"); }
        } else {
          sfx.hurt(); toast(who(p) + "🎯 Touché ! −5 pts", "bad");
        }
        break;
      }
      case "shieldblock":
        if (!isMe(p)) break;
        sfx.block(); toast((g.remote ? "" : who(p)) + "🛡️ Bouclier absorbe le tir", "good");
        break;
      case "bothit":    sfx.combo(); toast(who(p) + "🤖 Bot neutralisé ! +25 pts", "good"); break;
      case "combo":
        if (isMe(p)) sfx.combo();
        toast((g.remote && !isMe(p) ? p.name + " : " : (g.remote ? "" : who(p))) + d.msg, "combo");
        break;
      case "exit":
        if (isMe(p)) {
          sfx.win();
          toast((g.remote ? "" : who(p)) + "🏁 Sortie atteinte ! Bonus +" + d.bonus, "combo");
          if (multi && !g.over) setTimeout(() => {
            if (game === g && !g.over) toast("⏳ En attente des autres joueurs…", "info");
          }, 1200);
        } else {
          toast("🏁 " + p.name + " a atteint la sortie ! (+" + d.bonus + ")", "combo");
        }
        break;
      case "doortoggle":
        sfx.door();
        if (isMe(p)) toast((g.remote ? "" : who(p)) + (d.closed ? "🚪 Porte fermée (8 s)" : "🚪 Porte ouverte"), "info");
        else if (d.closed && p) toast("🚪 " + p.name + " a fermé une porte", "fx");
        break;
      case "nointeract":
        if (isMe(p)) toast((g.remote ? "" : who(p)) + "Aucune porte à portée", "info");
        break;
      case "cantclose":
        if (isMe(p)) { sfx.bounce(); toast((g.remote ? "" : who(p)) + "Impossible : quelqu'un est dans la porte", "bad"); }
        break;
      case "tick":      sfx.tick();  flashTime(); break;
      case "gameover":  onGameOver(d); break;
    }
  };
}

/* ---------------- saisie en ligne ---------------- */

function logicalInput() {
  const k = game.keys;
  return {
    up: !!(k.ArrowUp || k.KeyW), down: !!(k.ArrowDown || k.KeyS),
    left: !!(k.ArrowLeft || k.KeyA), right: !!(k.ArrowRight || k.KeyD)
  };
}

function sendInput(force) {
  if (!game || !game.remote) return;
  const inp = logicalInput();
  const key = JSON.stringify(inp);
  if (force || key !== online.lastInput) {
    online.lastInput = key;
    Net.sendInput(inp);
  }
}

function onlineKey(e, down) {
  game.keys[e.code] = down;
  sendInput(false);
  if (!down) return;
  if (e.code === "Space") Net.shoot({});                    // maintenu = tir continu (cadence limitée par le serveur)
  else if (e.code === "KeyE" && !e.repeat) Net.interact();
}

function stopOnlineInput() {
  if (online.inputTimer) clearInterval(online.inputTimer);
  online.inputTimer = null;
}

/* ---------------- HUD ---------------- */

let hudCache = {};
function setHTML(id, html) {
  if (hudCache[id] !== html) { hudCache[id] = html; $(id).innerHTML = html; }
}

function fxChips(p) {
  const chips = [];
  for (const k in p.fx) {
    if (p.fx[k] > 0 && EFFECT_DEFS[k]) {
      chips.push(`<span class="chip" style="border-color:${EFFECT_DEFS[k].color}">${EFFECT_DEFS[k].icon} ${Math.ceil(p.fx[k])}s</span>`);
    }
  }
  if (p.hat) chips.push(`<span class="chip" style="border-color:#ffd166">👑</span>`);
  return chips;
}

function updateHUD() {
  if (!game) return;
  const p = game.remote ? game.me : game.players[0];
  $("hud-name").textContent = p.name;
  $("hud-score").textContent = p.score;
  const t = Math.max(0, game.timeLeft);
  $("hud-time").textContent = Math.floor(t / 60) + ":" + String(Math.floor(t % 60)).padStart(2, "0");
  $("hud-time").classList.toggle("low", t <= 10);
  $("hud-doors").textContent = p.doors;
  $("hud-clicks").textContent = p.clicks;

  let chips = fxChips(p);
  if (game.mode === "local") chips = chips.map(c => c.replace('class="chip"', 'class="chip" title="' + escapeHtml(p.name) + '"'));
  setHTML("fx-bar", chips.join(""));

  if (game.mode === "local") {
    const q = game.players[1];
    show("hud2");
    setHTML("hud2", `👤 <b>${escapeHtml(q.name)}</b> — ${q.score} pts • ${q.doors} 🚪 ` +
      (q.finished ? "🏁 " : "") + fxChips(q).join(" "));
  } else if (game.remote) {
    const others = game.players.filter(o => o !== game.me);
    show("hud2");
    setHTML("hud2", "⚔ " + others.map(o =>
      `<b style="color:${o.color}">${escapeHtml(o.name)}</b> — ${o.score} pts` +
      (o.finished ? " 🏁" : "") + (o.left ? " (a quitté)" : (!o.connected ? " ⚠ hors ligne" : ""))
    ).join(" • "));
  } else {
    hide("hud2");
  }
}

function flashTime() {
  const el = document.querySelector(".hud-center");
  el.style.transform = "scale(1.15)";
  setTimeout(() => { el.style.transform = ""; }, 120);
}

function toast(msg, cls) {
  const box = $("toast");
  const el = document.createElement("div");
  el.className = "toast " + (cls || "");
  el.textContent = msg;
  box.appendChild(el);
  while (box.children.length > 3) box.removeChild(box.firstChild);
  setTimeout(() => {
    el.classList.add("out");
    setTimeout(() => el.remove(), 450);
  }, 1900);
}

/* ---------------- fin de partie (solo / local) ---------------- */

function onGameOver(d) {
  sfx.stopAmbient();
  if (d.reason === "time") sfx.lose();
  const title = d.reason === "exit"
    ? (game.mode === "local" ? "🏁 Tout le monde est sorti !" : "🏁 Sortie atteinte !")
    : "⏱ Temps écoulé !";
  const results = d.results.slice().sort((a, b) => b.score - a.score);
  showOver(title, buildStats(game.mode === "solo" ? d.results : results, d), true);
  submitScores(d.results);
}

function buildStats(results, d) {
  const multi = results.length > 1;
  let html = "<table><tr><th>Joueur</th><th>Score</th><th>Portes</th><th>Tirs</th>" +
    (multi ? "<th>Touches</th><th>Murs</th>" : "") + "<th>Clics</th></tr>";
  for (const r of results) {
    const flag = r.left ? " 🚪" : (r.finished ? " 🏁" : "");
    html += `<tr><td>${escapeHtml(r.name)}${flag}</td><td>${r.score}</td><td>${r.doors}</td><td>${r.shots || 0}</td>` +
      (multi ? `<td>${r.hits || 0}</td><td>${r.walls || 0}</td>` : "") + `<td>${r.clicks || 0}</td></tr>`;
  }
  html += "</table>";
  if (d.tie) html += `<p class="winner">🤝 Égalité !</p>`;
  else if (d.winner) html += `<p class="winner">🏆 ${escapeHtml(d.winner.name)} gagne la partie !</p>`;
  if (!multi) {
    const p = results[0];
    html += `<p class="muted">${p.doors} portes • ${p.clicks || 0} clics • ${Math.round(d.timeLeft || 0)} s restantes</p>`;
  } else {
    html += `<p class="muted">${Math.round(d.timeLeft || 0)} s restantes au chrono</p>`;
  }
  return html;
}

function showOver(title, statsHtml, canReplay) {
  $("over-title").textContent = title;
  $("over-stats").innerHTML = statsHtml;
  $("btn-replay").classList.toggle("hidden", !canReplay);
  hide("game-screen");
  show("over-screen");
}

async function submitScores(results) {
  for (const r of results) {
    await Net.submitScore({
      pseudo: r.name, mode: lastConfig.mode,
      score: r.score, doors: r.doors, clicks: r.clicks || 0,
      time_left: Math.round(game.timeLeft)
    });
  }
  loadLeaderboard(document.querySelector(".lb-tabs .tab.active").dataset.lb);
}

function onReplay() {
  hide("over-screen");
  if (lastConfig && lastConfig.mode === "online") {
    // retour dans la salle d'attente : l'hôte peut relancer une manche
    if (game) game.stop();
    game = null;
    show("menu");
    hide("local-box");
    show("online-box");
    if (online.room) renderLobby(online.room);
    return;
  }
  startGame(lastConfig);
}

function quitToMenu() {
  const wasOnline = game && game.remote;
  if (game) game.stop();
  stopOnlineInput();
  if (wasOnline || (lastConfig && lastConfig.mode === "online" && online.code)) leaveOnlineRoom();
  game = null;
  sfx.stopAmbient();
  hide("game-screen"); hide("over-screen");
  show("menu");
  loadLeaderboard(document.querySelector(".lb-tabs .tab.active").dataset.lb);
}

/* ---------------- classements ---------------- */

async function loadLeaderboard(type) {
  const data = await Net.leaderboard(type);
  const ol = $("lb-list");
  if (!data.entries.length) {
    ol.innerHTML = "<li class='muted'>Aucun score pour l'instant — sois le premier !</li>";
    return;
  }
  ol.innerHTML = data.entries.map(e =>
    `<li><b>${escapeHtml(e.pseudo)}</b><span>${e.score} pts • ${e.doors} portes • ${e.clicks} clics</span></li>`
  ).join("");
}

/* ---------------- multijoueur en ligne ---------------- */

function joinFromInput() {
  const code = $("room-code").value.trim().toUpperCase();
  if (!code) { setStatus("Entre un code de salle (4 caractères)."); return; }
  if (!Net.ready()) { setStatus("Serveur hors ligne."); return; }
  Net.joinRoom(code, onlinePseudo());
}

function leaveOnlineRoom() {
  Net.leaveRoom();
  Net.clearSession();
  online.code = online.me = online.token = online.room = null;
  hide("lobby");
  show("online-actions");
  setStatus("Tu as quitté la salle.");
}

function renderLobby(info) {
  online.room = info;
  hide("online-actions");
  show("lobby");
  $("lobby-code").textContent = info.code;
  $("lobby-count").textContent = info.players.length + "/" + info.max;
  $("lobby-list").innerHTML = info.players.map(p => {
    const tags = [];
    if (p.host) tags.push("👑 hôte");
    if (p.id === online.me) tags.push("toi");
    tags.push(p.connected ? "🟢 connecté" : "⚠ déconnecté");
    return `<li><b>${escapeHtml(p.name)}</b><span>${tags.join(" • ")}</span></li>`;
  }).join("");
  const host = info.host === online.me;
  $("btn-start-online").classList.toggle("hidden", !host);
  const n = info.players.filter(p => p.connected).length;
  if (info.state === "lobby") {
    if (host) setStatus(n >= info.min
      ? "Tout le monde est là ? Lance la partie !"
      : "Partage le code " + info.code + " — en attente d'au moins " + info.min + " joueurs…");
    else setStatus("En attente du lancement par l'hôte…");
  }
}

const ROOM_EVENT_MSG = {
  create:     n => "🏠 Salle créée par " + n,
  join:       n => "👋 " + n + " a rejoint la salle",
  leave:      n => "🚪 " + n + " a quitté la partie",
  disconnect: n => "⚠ " + n + " s'est déconnecté (reconnexion possible)",
  reconnect:  n => "🔄 " + n + " s'est reconnecté",
  timeout:    n => "⌛ " + n + " n'est pas revenu à temps"
};

function wireSocket() {
  const s = Net.socket;
  if (!s) return;

  s.on("connect", () => {
    const sess = Net.loadSession();
    if (sess && sess.code && sess.token) Net.rejoin(sess.code, sess.token);   // reconnexion automatique
    else if (!$("online-box").classList.contains("hidden") && !online.code) {
      setStatus("Crée une salle ou rejoins-en une avec un code à 4 caractères.");
    }
  });

  s.on("disconnect", () => {
    if (game && game.remote && game.running) toast("⚠ Connexion perdue — reconnexion…", "bad");
    else if (online.code) setStatus("⚠ Connexion perdue — reconnexion…");
  });

  s.on("room_joined", d => {
    online.code = d.code; online.me = d.you; online.token = d.token;
    Net.saveSession({ code: d.code, token: d.token });
    if (d.name) { $("online-pseudo").value = d.name; }
    if (d.rejoined && game && game.remote) toast("🔄 Reconnecté !", "good");
  });

  s.on("room_update", info => {
    if (!online.code || info.code !== online.code) return;
    online.room = info;
    if (!game || !game.running) renderLobby(info);
  });

  s.on("room_event", ev => {
    const f = ROOM_EVENT_MSG[ev.type];
    if (!f) return;
    const msg = f(ev.name);
    if (game && game.remote && game.running) toast(msg, ev.type === "reconnect" || ev.type === "join" ? "good" : "fx");
    else setStatus(msg);
  });

  s.on("join_error", d => setStatus("❌ " + d.error));
  s.on("start_error", d => setStatus("❌ " + d.error));
  s.on("rejoin_failed", () => {
    Net.clearSession();
    online.code = online.me = online.token = online.room = null;
    hide("lobby"); show("online-actions");
    if (game && game.remote) { game.stop(); game = null; sfx.stopAmbient(); hide("game-screen"); show("menu"); }
    setStatus("La session précédente a expiré.");
  });

  s.on("game_start", d => {
    if (!online.me || d.code !== online.code) return;
    hide("local-box");
    startGame({
      mode: "online", time: d.time, bots: false, names: [],
      seed: d.seed, maze: d.maze, roster: d.players, me: online.me,
      snapshot: d.snapshot
    });
  });

  s.on("snapshot", snap => {
    if (game && game.remote && !game.over) game.applySnapshot(snap);
  });

  s.on("game_over", d => {
    if (!game || !game.remote) return;
    stopOnlineInput();
    game.over = true;
    game.stop();
    sfx.stopAmbient();
    if (d.reason === "time") sfx.lose(); else sfx.win();
    const winner = d.results.find(r => r.id === d.winner) || null;
    const title = d.tie ? "🤝 Égalité !"
      : winner ? (winner.id === online.me ? "🏆 Victoire !" : "🏆 " + winner.name + " remporte la partie !")
      : "Partie terminée";
    showOver(title, buildStats(d.results, { winner, tie: d.tie, timeLeft: d.timeLeft }) +
      "<p class='muted'>Scores validés par le serveur • « Rejouer » ramène à la salle " + escapeHtml(online.code || "") + "</p>",
      true);
    loadLeaderboard(document.querySelector(".lb-tabs .tab.active").dataset.lb);
  });
}
