/* =========================================================
   net.js — API REST + SocketIO, avec repli gracieux hors-ligne
   ========================================================= */
"use strict";

const Net = {
  online: false,
  socket: null,

  async api(path, opts) {
    const r = await fetch(path, opts);
    if (!r.ok) throw new Error("HTTP " + r.status);
    return r.json();
  },

  async submitScore(data) {
    try {
      return await this.api("/api/score", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data)
      });
    } catch (e) {
      return { ok: false, offline: true };
    }
  },

  async leaderboard(type) {
    try { return await this.api("/api/leaderboard?type=" + type); }
    catch (e) { return { entries: [] }; }
  },

  connect() {
    // le solo et le local fonctionnent sans serveur ni Internet
    if (typeof io === "undefined" || location.protocol === "file:") { this.online = false; return null; }
    try {
      this.socket = io({
        transports: ["websocket", "polling"],
        reconnection: true,               // reconnexion automatique illimitée
        reconnectionDelay: 500,
        reconnectionDelayMax: 3000,
        timeout: 5000
      });
      this.online = true;
      return this.socket;
    } catch (e) {
      this.online = false;
      return null;
    }
  },

  ready() { return !!(this.socket && this.socket.connected); },

  // ---- salles ----
  createRoom(pseudo)      { this.socket.emit("create_room", { pseudo }); },
  joinRoom(code, pseudo)  { this.socket.emit("join_room", { code, pseudo }); },
  rejoin(code, token)     { this.socket.emit("rejoin", { code, token }); },
  leaveRoom()             { if (this.socket) this.socket.emit("leave_room", {}); },
  startGame(time)         { this.socket.emit("start_game", { time }); },
  watch(code)             { this.socket.emit("watch", { code }); },

  // ---- entrées de jeu (le serveur valide et simule) ----
  sendInput(inp)          { if (this.ready()) this.socket.emit("input", inp); },
  shoot(data)             { if (this.ready()) this.socket.emit("shoot", data || {}); },
  interact()              { if (this.ready()) this.socket.emit("interact", {}); },

  // ---- session (reconnexion après coupure / rechargement) ----
  saveSession(s)  { try { sessionStorage.setItem("dedale_session", JSON.stringify(s)); } catch (e) {} },
  loadSession()   { try { return JSON.parse(sessionStorage.getItem("dedale_session") || "null"); } catch (e) { return null; } },
  clearSession()  { try { sessionStorage.removeItem("dedale_session"); } catch (e) {} },
};
