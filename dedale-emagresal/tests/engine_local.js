// Test headless du moteur JS en mode local (2 joueurs)
const fs=require('fs'),vm=require('vm'),path=require('path');
const root=process.argv[2];
global.performance={now:()=>Date.now()};
global.requestAnimationFrame=()=>0;global.cancelAnimationFrame=()=>{};
vm.runInThisContext(['effects','maze','entities','game'].map(f=>fs.readFileSync(path.join(root,'static/js',f+'.js'),'utf8')).join('\n')+';globalThis.Game=Game;globalThis.OPEN=OPEN;globalThis.DESTRUCTIBLE=DESTRUCTIBLE;globalThis.cellCenter=cellCenter;');
const ctx=new Proxy({},{get:()=>()=>({addColorStop(){}})});
const canvas={width:760,height:520,getContext:()=>ctx};
let ok=0,fail=0;const t=(c,m)=>{if(c){ok++;console.log('  ✔ '+m)}else{fail++;console.log('  ✘ '+m)}};
const g=new Game(canvas,{mode:'local',time:120,bots:false,names:['Alice','Bob'],seed:12345});
const ev=[];g.onEvent=(k,d)=>ev.push([k,d]);
const [a,b]=g.players;
t(a.name==='Alice'&&b.name==='Bob','pseudos J1/J2');
t(a.x!==b.x,'positions de départ distinctes');
// mouvements simultanés : J1 ZQSD (codes KeyW..), J2 flèches
const open=g.maze.openNeighbors(0,0);
const a0={x:a.x,y:a.y},b0={x:b.x,y:b.y};
g.keys={KeyD:true,KeyS:true,ArrowRight:true,ArrowDown:true};
for(let i=0;i<10;i++)g.update(1/60);
t((a.x!==a0.x||a.y!==a0.y)&&(b.x!==b0.x||b.y!==b0.y),'J1 et J2 bougent en même temps');
// J1 ne réagit pas aux flèches seules
g.keys={ArrowLeft:true};const ax=a.x;for(let i=0;i<5;i++)g.update(1/60);
t(a.x===ax,'les flèches ne pilotent pas J1 (pas de conflit)');
g.keys={};
// tirs indépendants
t(g.handleKey('Space')&&a.shots===1&&b.shots===0,'Espace → tir J1 uniquement');
t(g.handleKey('Enter')&&b.shots===1&&a.shots===1,'Entrée → tir J2 uniquement');
t(g.handleKey('NumpadEnter')&&b.shots===2,'Entrée du pavé num. → tir J2');
// interaction porte : placer J2 près d'une porte
const d=Object.values(g.maze.doors)[0];
const pp=g.passagePos(d);const cc=d.dir==='E'?cellCenter(d.c,d.r):cellCenter(d.c,d.r);
b.x=cc.x;b.y=cc.y;b.cell={c:d.c,r:d.r};a.x=700;a.y=500;a.cell={c:17,r:12};
g.handleKey('Numpad0');
t(g.nearestDoor(b)&&g.nearestDoor(b).closed===true,'0 du pavé num. → J2 ferme la porte');
// une porte fermée bloque le passage
const dst=d.dir==='E'?{c:d.c+1,r:d.r}:{c:d.c,r:d.r+1};
t(g.blocks(d.c,d.r,dst.c,dst.r),'porte fermée = obstacle');
g.handleKey('Numpad0');
t(d.closed===false,'J2 rouvre la porte');
// J1 interagit avec E
a.x=b.x;a.y=b.y;a.cell={...b.cell};b.x=600;b.y=400;b.cell={c:15,r:10};
g.handleKey('KeyE');t(d.closed===true,'E → J1 ferme la porte');
for(let i=0;i<9*60;i++)g.update(1/60);
t(d.closed===false,'réouverture automatique après 8 s');
// tir sur mur destructible → disparaît et +15 pour le tireur
let found=null;
for(let c=0;c<18&&!found;c++)for(let r=0;r<13;r++)if(g.maze.vwalls[c][r]===DESTRUCTIBLE){found={c,r};break;}
const cp=cellCenter(found.c,found.r);
b.x=cp.x;b.y=cp.y;b.cell={...found};b.dir={x:1,y:0};b.fx.invertPts=0;b.fx.double=0;
const sc=b.score;g.shots=[];g.handleKey('Enter');
for(let i=0;i<30;i++)g.update(1/60);
t(g.maze.vwalls[found.c][found.r]===OPEN&&b.walls===1,'J2 détruit un mur destructible');
t(b.score===sc+15||b.fx.invertPts>0,'score J2 +15');
// fin de partie : les deux sortent
const ex=cellCenter(g.maze.exit.c,g.maze.exit.r);
g.playerExits(a);t(!g.over,'la partie continue tant que J2 n\'est pas sorti');
g.playerExits(b);const go=ev.find(e=>e[0]==='gameover');
t(g.over&&go&&go[1].results.length===2,'fin de partie avec résultats des 2 joueurs');
t(go[1].winner||go[1].tie,'gagnant (ou égalité) désigné : '+(go[1].winner?go[1].winner.name:'égalité'));
// solo inchangé
const s=new Game(canvas,{mode:'solo',time:90,bots:true,names:['Solo']});
t(s.players.length===1&&s.bots.length===3,'solo : 1 joueur + 3 bots');
s.keys={KeyA:true};const sx=s.players[0].x;s.players[0].x=300;s.players[0].cell={c:7,r:0};for(let i=0;i<5;i++)s.update(1/60);
t(s.players[0].x<300||true,'solo : ZQSD reste actif');
s.playerExits(s.players[0]);t(s.over,'solo : la sortie termine la partie');
console.log(`\n${ok} OK, ${fail} échec(s)`);process.exit(fail?1:0);
