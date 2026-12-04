"""Test navigateur réel du multijoueur en ligne : 2 navigateurs séparés (2 « ordinateurs »)."""
import asyncio, sys, json, urllib.request
from collections import deque
from playwright.async_api import async_playwright
URL_A, URL_B = sys.argv[1], sys.argv[2]
ok = fail = 0
def t(c, m):
    global ok, fail
    print(("  ✔ " if c else "  ✘ ") + m, flush=True); ok += bool(c); fail += (not c)

COLS, ROWS, CELL = 19, 13, 40
DIRS = {"right": (1, 0), "left": (-1, 0), "down": (0, 1), "up": (0, -1)}
KEYS = {"A": {"up": "ArrowUp", "down": "ArrowDown", "left": "ArrowLeft", "right": "ArrowRight"},
        "B": {"up": "KeyW", "down": "KeyS", "left": "KeyA", "right": "KeyD"}}   # B joue en ZQSD

def passable(m, c, r, nc, nr, avoid_doors):
    if not (0 <= nc < COLS and 0 <= nr < ROWS): return False
    if nc == c + 1: w = m["v"][c][r]; k = f"{c},{r},E"
    elif nc == c - 1: w = m["v"][nc][r]; k = f"{nc},{r},E"
    elif nr == r + 1: w = m["h"][c][r]; k = f"{c},{r},S"
    else: w = m["h"][c][nr]; k = f"{c},{nr},S"
    if w != 0: return False
    d = m["d"].get(k)
    if d and d[1]: return False
    if avoid_doors and d is not None: return False
    return True

def bfs(m, start, goal_fn, avoid_doors=False):
    prev = {start: None}; q = deque([start])
    while q:
        cur = q.popleft()
        if goal_fn(cur):
            path = []
            while cur: path.append(cur); cur = prev[cur]
            return path[::-1]
        for dx, dy in DIRS.values():
            n = (cur[0] + dx, cur[1] + dy)
            if n not in prev and passable(m, cur[0], cur[1], n[0], n[1], avoid_doors):
                prev[n] = cur; q.append(n)
    return None

STATE_JS = """() => { const s=game.snaps[game.snaps.length-1]; if(!s) return null; const P=s.pos[game.me.id];
  const m=game.maze; const d={}; for (const k in m.doors) d[k]=[m.doors[k].idx, m.doors[k].closed?1:0];
  return {x:P[0], y:P[1], fx:game.me.fx, fin:game.me.finished, m:{v:m.vwalls,h:m.hwalls,d}, exit:m.exit, over:game.over}; }"""

def map_input(want, fx):
    """Trouve la touche qui produit la direction voulue malgré les effets (inversion, rotation)."""
    for name, (x, y) in DIRS.items():
        ox, oy = x, y
        if fx.get("invert", 0) > 0: ox, oy = -ox, -oy
        if fx.get("scramble", 0) > 0: ox, oy = -oy, ox
        if (ox, oy) == want: return name
    return None

async def drive_to(page, who, goal_fn, avoid_doors=False, timeout=80, stop_before=False):
    """Pilote réellement le joueur au clavier, case par case (BFS), en relisant l'état serveur."""
    loop = asyncio.get_event_loop(); end = loop.time() + timeout
    held = None
    async def press(k):
        nonlocal held
        if held != k:
            if held: await page.keyboard.up(held)
            if k: await page.keyboard.down(k)
            held = k
    try:
        while loop.time() < end:
            st = await page.evaluate(STATE_JS)
            if not st or st["over"]: return st
            cell = (int(st["x"] // CELL), int(st["y"] // CELL))
            if goal_fn(cell) or st["fin"]:
                await press(None); return st
            path = bfs(st["m"], cell, goal_fn, avoid_doors)
            if not path or len(path) < 2:
                await press(None); return st
            if stop_before and len(path) == 2:
                await press(None); return st
            nxt = path[1]
            want = (nxt[0] - cell[0], nxt[1] - cell[1])
            # recentrer sur l'axe perpendiculaire avant de tourner (évite d'accrocher un coin)
            cx, cy = cell[0] * CELL + 20, cell[1] * CELL + 20
            if want[0] != 0 and abs(st["y"] - cy) > 9: want2 = (0, 1 if cy > st["y"] else -1)
            elif want[1] != 0 and abs(st["x"] - cx) > 9: want2 = (1 if cx > st["x"] else -1, 0)
            else: want2 = want
            if st["fx"].get("stun", 0) > 0:
                await press(None); await asyncio.sleep(0.05); continue
            key = map_input(want2, st["fx"])
            await press(KEYS[who][key])
            await asyncio.sleep(0.03)
    finally:
        if held: await page.keyboard.up(held)
    return await page.evaluate(STATE_JS)

async def main():
    async with async_playwright() as pw:
        # deux processus navigateurs distincts = deux ordinateurs
        brA = await pw.chromium.launch(); brB = await pw.chromium.launch()
        A = await (await brA.new_context(viewport={"width": 1100, "height": 1000})).new_page()
        B = await (await brB.new_context(viewport={"width": 1100, "height": 1000})).new_page()
        errs = {"A": [], "B": []}
        for n, p in (("A", A), ("B", B)):
            p.on("pageerror", lambda e, n=n: errs[n].append(str(e)))
            p.on("console", lambda m, n=n: errs[n].append(m.text) if m.type == "error" else None)
        await A.goto(URL_A); await B.goto(URL_B)
        await A.wait_for_function("Net.ready()"); await B.wait_for_function("Net.ready()")
        # --- salle ---
        await A.click("[data-mode=online]"); await A.fill("#online-pseudo", "Alice")
        await A.click("#btn-create")
        await A.wait_for_selector("#lobby:not(.hidden)")
        code = await A.inner_text("#lobby-code")
        t(len(code) == 4, f"Alice (PC A, {URL_A}) crée la salle {code}")
        await B.click("[data-mode=online]"); await B.fill("#online-pseudo", "Bob")
        await B.fill("#room-code", code); await B.click("#btn-join")
        await B.wait_for_selector("#lobby:not(.hidden)")
        await A.wait_for_function("document.querySelectorAll('#lobby-list li').length===2")
        la = await A.inner_text("#lobby-list"); lb = await B.inner_text("#lobby-list")
        t("Alice" in la and "Bob" in la and "Alice" in lb and "Bob" in lb, f"Bob (PC B, {URL_B}) rejoint — salle d'attente : Alice + Bob des deux côtés")
        t("hôte" in la and await A.is_visible("#btn-start-online") and not await B.is_visible("#btn-start-online"), "seul l'hôte voit « Lancer la partie »")
        st = await A.inner_text("#online-status")
        t("Bob" in st, "Alice voit l'arrivée de Bob : « " + st + " »")
        await A.screenshot(path="/home/claude/tests/shot_online_lobby.png")
        await A.select_option("#opt-time", "180")
        await A.click("#btn-start-online")
        await A.wait_for_function("game && game.remote && game.running"); await B.wait_for_function("game && game.remote && game.running")
        t(True, "partie lancée par l'hôte sur les deux PC")
        same = await A.evaluate("JSON.stringify([game.maze.vwalls,game.maze.hwalls,Object.keys(game.maze.doors)])") == \
               await B.evaluate("JSON.stringify([game.maze.vwalls,game.maze.hwalls,Object.keys(game.maze.doors)])")
        t(same, "même labyrinthe sur les deux PC")
        await A.wait_for_timeout(300)
        # --- tir d'Alice sur Bob (clic souris) ---
        bpos = await A.evaluate("(()=>{const b=game.players.find(p=>p!==game.me);return [b.x,b.y]})()")
        box = await A.locator("#game").bounding_box()
        await A.mouse.click(box["x"] + bpos[0] * box["width"] / 760, box["y"] + bpos[1] * box["height"] / 520)
        await A.wait_for_timeout(400)
        hitA = await A.evaluate("[game.me.hits, game.me.clicks, game.players.find(p=>p!==game.me).score]")
        hitB = await B.evaluate("[game.players.find(p=>p!==game.me).hits, game.me.score]")
        t(hitA[0] == 1 and hitB[0] == 1 and hitA[2] == -5 and hitB[1] == -5, f"Alice tire sur Bob au clic : impact vu des 2 côtés (Bob {hitB[1]} pts)")
        t(hitA[1] == 1, "clic comptabilisé par le serveur")
        # --- déplacements simultanés et synchro ---
        sA = await A.evaluate(STATE_JS); m0 = sA["m"]
        await asyncio.gather(
            drive_to(A, "A", lambda c: c == (bfs(m0, (0, 0), lambda x: abs(x[0]) + abs(x[1]) >= 3) or [(0, 0)])[-1], timeout=10),
            drive_to(B, "B", lambda c: c == (bfs(m0, (0, 0), lambda x: abs(x[0]) + abs(x[1]) >= 2) or [(0, 0)])[-1], timeout=10))
        await A.wait_for_timeout(400)
        pa = await A.evaluate("[game.me.x, game.me.y, game.me.dir.x, game.me.dir.y]")
        pa_seen = await B.evaluate("(()=>{const o=game.players.find(p=>p!==game.me);return [o.x,o.y,o.dir.x,o.dir.y]})()")
        pb = await B.evaluate("[game.me.x, game.me.y]")
        pb_seen = await A.evaluate("(()=>{const o=game.players.find(p=>p!==game.me);return [o.x,o.y]})()")
        t(abs(pa[0] - pa_seen[0]) < 2 and abs(pa[1] - pa_seen[1]) < 2 and pa[2:] == pa_seen[2:], f"Bob voit Alice au même endroit et même direction ({pa[0]:.0f},{pa[1]:.0f})")
        t(abs(pb[0] - pb_seen[0]) < 2 and abs(pb[1] - pb_seen[1]) < 2, f"Alice voit Bob au même endroit ({pb[0]:.0f},{pb[1]:.0f}) — Bob joue en ZQSD")
        # --- destruction de mur par Alice : elle va à côté d'un mur orange, se tourne, tire ---
        st = await A.evaluate(STATE_JS)
        def near_destr(c):
            x, y = c
            if not (0 <= x < COLS and 0 <= y < ROWS): return None
            for (dx, dy) in DIRS.values():
                nx, ny = x + dx, y + dy
                if not (0 <= nx < COLS and 0 <= ny < ROWS): continue
                w = st["m"]["v"][min(x, nx)][y] if dy == 0 else st["m"]["h"][x][min(y, ny)]
                if w == 2: return (dx, dy)
            return None
        st = await drive_to(A, "A", lambda c: near_destr(c) is not None, avoid_doors=True, timeout=25)
        cell = (int(st["x"] // CELL), int(st["y"] // CELL))
        if near_destr(cell) is None:
            st = await drive_to(A, "A", lambda c: near_destr(c) is not None, avoid_doors=False, timeout=40)
            cell = (int(st["x"] // CELL), int(st["y"] // CELL))
        wd = near_destr(cell)
        t(wd is not None, f"Alice atteint une case voisine d'un mur orange {cell}")
        dname = [k for k, v in DIRS.items() if v == wd][0]
        await A.keyboard.down(KEYS["A"][map_input(wd, st["fx"])]); await A.wait_for_timeout(250); await A.keyboard.up(KEYS["A"][map_input(wd, st["fx"])])
        wi = (min(cell[0], cell[0] + wd[0]), cell[1]) if wd[1] == 0 else (cell[0], min(cell[1], cell[1] + wd[1]))
        arr = "vwalls" if wd[1] == 0 else "hwalls"
        sc0 = await B.evaluate("game.players.find(p=>p!==game.me).score")
        fxA = await A.evaluate("({d: game.me.fx.double>0, i: game.me.fx.invertPts>0})")
        expect = (-15 if fxA["i"] else (30 if fxA["d"] else 15))
        await A.keyboard.press("Space"); await A.wait_for_timeout(500)
        wa = await A.evaluate(f"game.maze.{arr}[{wi[0]}][{wi[1]}]"); wb = await B.evaluate(f"game.maze.{arr}[{wi[0]}][{wi[1]}]")
        sc1 = await B.evaluate("game.players.find(p=>p!==game.me).score")
        t(wa == 0 and wb == 0, f"mur détruit par Alice → disparu aussi chez Bob ({arr}[{wi[0]}][{wi[1]}])")
        t(sc1 - sc0 == expect, f"Bob voit le score d'Alice {expect:+d} ({sc0} → {sc1}){' — points doublés actifs' if fxA['d'] else ''}")
        await B.screenshot(path="/home/claude/tests/shot_online_B.png")
        # --- porte : Bob va près d'une porte et la ferme avec E ---
        st = await B.evaluate(STATE_JS)
        def door_adj(c):
            for k, d in st["m"]["d"].items():
                cc, rr, dd = k.split(","); cc, rr = int(cc), int(rr)
                if (cc, rr) == c or (dd == "E" and (cc + 1, rr) == c) or (dd == "S" and (cc, rr + 1) == c): return k
            return None
        st = await drive_to(B, "B", lambda c: door_adj(c) is not None, avoid_doors=True, timeout=25)
        if door_adj((int(st["x"] // CELL), int(st["y"] // CELL))) is None:
            st = await drive_to(B, "B", lambda c: door_adj(c) is not None, avoid_doors=False, timeout=40)
        bcell = (int(st["x"] // CELL), int(st["y"] // CELL))
        bstate = await B.evaluate("[game.me.x, game.me.y, JSON.stringify(game.me.fx), game.me.finished]")
        await B.keyboard.press("KeyE"); await B.wait_for_timeout(400)
        toastsB = await B.inner_text("#toast")
        print("    (Bob en", bstate, "— messages :", toastsB.replace("\n", " | "), ")")
        closedA = await A.evaluate("Object.keys(game.maze.doors).filter(k=>game.maze.doors[k].closed)")
        closedB = await B.evaluate("Object.keys(game.maze.doors).filter(k=>game.maze.doors[k].closed)")
        t(len(closedB) == 1 and closedA == closedB, f"Bob ferme la porte {closedB} avec E → fermée aussi chez Alice")
        await A.screenshot(path="/home/claude/tests/shot_online_A.png")
        await B.keyboard.press("KeyE"); await B.wait_for_timeout(400)
        t(await A.evaluate("Object.values(game.maze.doors).every(d=>!d.closed)"), "Bob la rouvre → rouverte chez Alice")
        # --- reconnexion : Bob recharge la page en pleine partie ---
        bscore = await B.evaluate("game.me.score")
        await B.reload()
        await B.wait_for_function("game && game.remote && game.running", timeout=8000)
        await B.wait_for_timeout(400)
        t(await B.evaluate("game.me.name") == "Bob" and await B.evaluate("game.me.score") == bscore, "Bob recharge la page → reconnecté à la même partie, score conservé")
        t(await A.evaluate("game.players.find(p=>p!==game.me).connected") is True, "Alice voit Bob de nouveau connecté")
        wb2 = await B.evaluate(f"game.maze.{arr}[{wi[0]}][{wi[1]}]")
        t(wb2 == 0, "après reconnexion Bob récupère bien le mur détruit")
        # --- course jusqu'à la sortie, les deux en même temps ---
        print("  … Alice et Bob courent vers la sortie en même temps (portes et effets réels)", flush=True)
        ex = await A.evaluate("[game.maze.exit.c, game.maze.exit.r]"); ex = tuple(ex)
        ra, rb = await asyncio.gather(drive_to(A, "A", lambda c: c == ex, timeout=120),
                                      drive_to(B, "B", lambda c: c == ex, timeout=120))
        await A.wait_for_selector("#over-screen:not(.hidden)", timeout=20000)
        await B.wait_for_selector("#over-screen:not(.hidden)", timeout=20000)
        oa = await A.inner_text("#over-stats"); ob = await B.inner_text("#over-stats")
        ta = await A.inner_text("#over-title"); tb = await B.inner_text("#over-title")
        t("Alice" in oa and "Bob" in oa and oa == ob, "écran de fin identique chez les deux (" + ta + " / " + tb + ")")
        await A.screenshot(path="/home/claude/tests/shot_online_over.png")
        lb = json.load(urllib.request.urlopen(URL_A + "api/leaderboard?type=score"))
        names = {(e["pseudo"], e["mode"]) for e in lb["entries"]}
        t(("Alice", "online") in names and ("Bob", "online") in names, "les 2 scores en ligne sont enregistrés par le serveur")
        # --- rejouer dans la même salle ---
        await A.click("#btn-replay"); await B.click("#btn-replay")
        await A.wait_for_selector("#lobby:not(.hidden)")
        t(await A.is_visible("#btn-start-online") and "Bob" in await A.inner_text("#lobby-list"), "« Rejouer » ramène les deux joueurs dans la salle d'attente")
        # --- départ d'un joueur ---
        await B.click("#btn-leave-room"); await A.wait_for_timeout(400)
        t("Bob a quitté" in await A.inner_text("#online-status") and "Bob" not in await A.inner_text("#lobby-list"), "Alice voit le départ de Bob")
        t(not errs["A"] and not errs["B"], "aucune erreur JavaScript" + ("" if not (errs["A"] or errs["B"]) else str(errs)))
        await brA.close(); await brB.close()
    print(f"\n{ok} OK, {fail} échec(s)")
    sys.exit(1 if fail else 0)
asyncio.run(main())
