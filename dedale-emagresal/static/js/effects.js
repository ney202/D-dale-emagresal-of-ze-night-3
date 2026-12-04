/* =========================================================
   effects.js — définition de tous les effets de portes
   ========================================================= */
"use strict";

const DOOR_COLORS = ["#ff4d6d", "#4dc9ff", "#7dff6a", "#ffd166", "#c77dff"];

/* Séquence secrète de portes : rouge -> vert -> bleu */
const COMBO_SEQ = ["#ff4d6d", "#7dff6a", "#4dc9ff"];

const EFFECT_DEFS = {
  invert:    { name: "Contrôles inversés !",  icon: "🔀", dur: 8,   color: "#ff4d6d" },
  scramble:  { name: "Directions tournées !", icon: "🌀", dur: 8,   color: "#ffd166" },
  invertPts: { name: "Points inversés !",     icon: "📉", dur: 12,  color: "#ff9f1c" },
  speed:     { name: "Survitesse !",          icon: "⚡", dur: 10,  color: "#4dc9ff" },
  slow:      { name: "Ralenti...",            icon: "🐢", dur: 8,   color: "#6a8caf" },
  shield:    { name: "Bouclier !",            icon: "🛡️", dur: 12,  color: "#7dff6a" },
  double:    { name: "Points doublés !",      icon: "✖2", dur: 10,  color: "#c77dff" },
  ghost:     { name: "Mode fantôme !",        icon: "👻", dur: 6,   color: "#e0e0e0" },
  stun:      { name: "Paralysé !",            icon: "💫", dur: 2.5, color: "#ffffff" },
  teleport:  { name: "Téléportation !",       icon: "✨", dur: 0,   color: "#4dc9ff" },
  timePlus:  { name: "+10 secondes !",        icon: "⏰", dur: 0,   color: "#7dff6a" },
  timeMinus: { name: "-8 secondes !",         icon: "⏳", dur: 0,   color: "#ff4d6d" },
  hat:       { name: "Accessoire débloqué !", icon: "👑", dur: 0,   color: "#ffd166" },
};
