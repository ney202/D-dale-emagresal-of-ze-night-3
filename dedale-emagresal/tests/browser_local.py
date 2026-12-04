"""Test navigateur réel du mode 2 joueurs local."""
import asyncio, sys
from playwright.async_api import async_playwright
URL = sys.argv[1]
ok = fail = 0
def t(c, m):
    global ok, fail
    print(("  ✔ " if c else "  ✘ ") + m); ok += bool(c); fail += (not c)

async def main():
    async with async_playwright() as pw:
        br = await pw.chromium.launch()
        page = await br.new_page(viewport={"width": 1100, "height": 950})
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
        await page.goto(URL)
        await page.fill("#pseudo", "Alice")
        await page.click("[data-mode=local]")
        t(await page.is_visible("#local-box"), "menu local affiché")
        t(await page.input_value("#p1-name") == "Alice", "pseudo J1 pré-rempli")
        await page.fill("#p2-name", "Bob")
        txt = await page.inner_text("#local-box")
        t("Z Q S D" in txt and "Entrée" in txt and "0 (pavé num.)" in txt, "commandes des 2 joueurs affichées")
        await page.uncheck("#opt-bots")
        await page.screenshot(path="/home/claude/tests/shot_local_menu.png")
        await page.click("#btn-start-local")
        await page.wait_for_timeout(300)
        t(await page.is_visible("#game"), "partie locale lancée")
        st = await page.evaluate("game.players.map(p=>[p.name,p.x,p.y])")
        t(st[0][0] == "Alice" and st[1][0] == "Bob", "deux personnages : " + str([s[0] for s in st]))
        # direction ouverte depuis la case de départ
        d = await page.evaluate("game.maze.vwalls[0][0]===OPEN && !(game.maze.doors['0,0,E'])?'right':'down'")
        k1, k2 = ("KeyD", "ArrowRight") if d == "right" else ("KeyS", "ArrowDown")
        # mouvements SIMULTANÉS
        await page.keyboard.down(k1); await page.keyboard.down(k2)
        await page.wait_for_timeout(250)
        await page.keyboard.up(k1); await page.keyboard.up(k2)
        st2 = await page.evaluate("game.players.map(p=>[p.x,p.y])")
        t(st2[0] != st[0][1:] and st2[1] != st[1][1:], f"J1 et J2 se déplacent simultanément ({d})")
        # tirs simultanés
        await page.keyboard.down("Space"); await page.keyboard.down("Enter")
        await page.keyboard.up("Space"); await page.keyboard.up("Enter")
        sh = await page.evaluate("game.players.map(p=>p.shots)")
        t(sh == [1, 1], "Espace (J1) et Entrée (J2) tirent chacun leur laser : " + str(sh))
        # interaction : placer J1 et J2 près de 2 portes différentes
        await page.evaluate("""() => {
          const ds = Object.values(game.maze.doors).filter(d=>d.dir==='E');
          const a = ds[0], b = ds[5];
          const pa = cellCenter(a.c,a.r), pb = cellCenter(b.c,b.r);
          const [p1,p2] = game.players;
          p1.x=pa.x; p1.y=pa.y; p1.cell={c:a.c,r:a.r};
          p2.x=pb.x; p2.y=pb.y; p2.cell={c:b.c,r:b.r};
          window.__dA=a; window.__dB=b;
        }""")
        await page.keyboard.press("KeyE")
        await page.keyboard.press("Numpad0")
        cl = await page.evaluate("[game.nearestDoor(game.players[0]).closed, game.nearestDoor(game.players[1]).closed]")
        t(cl == [True, True], "E (J1) et 0 pavé num. (J2) ferment chacun une porte")
        await page.wait_for_timeout(200)
        await page.screenshot(path="/home/claude/tests/shot_local_game.png")
        await page.keyboard.press("Numpad0")
        t(await page.evaluate("game.nearestDoor(game.players[1]).closed") is False, "J2 rouvre sa porte")
        # destruction d'un mur par J2
        r = await page.evaluate("""() => {
          for (let c=0;c<COLS-1;c++) for (let r=0;r<ROWS;r++) if (game.maze.vwalls[c][r]===DESTRUCTIBLE) {
            const p2=game.players[1], pc=cellCenter(c,r);
            p2.x=pc.x; p2.y=pc.y; p2.cell={c,r}; p2.dir={x:1,y:0}; p2.fx.invertPts=0; p2.fx.double=0;
            return [c,r,p2.score];
          }}""")
        await page.keyboard.press("Enter")
        await page.wait_for_timeout(300)
        w = await page.evaluate(f"[game.maze.vwalls[{r[0]}][{r[1]}], game.players[1].walls, game.players[1].score]")
        t(w[0] == 0 and w[1] == 1, "J2 détruit un mur orange")
        # pas de conflit : J2 ne bouge pas avec ZQSD
        before = await page.evaluate("[game.players[1].x, game.players[1].y]")
        await page.keyboard.down("KeyA"); await page.wait_for_timeout(150); await page.keyboard.up("KeyA")
        after = await page.evaluate("[game.players[1].x, game.players[1].y]")
        t(before == after, "ZQSD ne pilote pas J2 (aucun conflit)")
        # fin : les deux sortent
        await page.evaluate("game.playerExits(game.players[0])")
        t(await page.is_visible("#game"), "J1 sorti, la partie continue pour J2")
        await page.evaluate("game.playerExits(game.players[1])")
        await page.wait_for_timeout(300)
        t(await page.is_visible("#over-screen"), "écran de fin affiché")
        txt = await page.inner_text("#over-stats")
        t("Alice" in txt and "Bob" in txt and ("gagne la partie" in txt or "Égalité" in txt), "résultats + gagnant : " + [l for l in txt.splitlines() if "gagne" in l or "Égalité" in l][0])
        await page.screenshot(path="/home/claude/tests/shot_local_over.png")
        # solo intact
        await page.click("#btn-menu")
        await page.click("[data-mode=solo]")
        await page.wait_for_timeout(300)
        t(await page.evaluate("game.mode==='solo' && game.players.length===1"), "mode solo toujours fonctionnel")
        x0 = await page.evaluate("game.players[0].x")
        await page.keyboard.down("ArrowRight"); await page.keyboard.down("ArrowDown"); await page.wait_for_timeout(200)
        await page.keyboard.up("ArrowRight"); await page.keyboard.up("ArrowDown")
        await page.keyboard.press("Space")
        t(await page.evaluate("game.players[0].shots") == 1, "solo : tir à l'Espace")
        t(not errors, "aucune erreur JavaScript" + ("" if not errors else " : " + "; ".join(errors[:3])))
        await br.close()
    print(f"\n{ok} OK, {fail} échec(s)")
    sys.exit(1 if fail else 0)
asyncio.run(main())
