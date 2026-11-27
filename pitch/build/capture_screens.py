"""Capture real dashboard screenshots for the pitch via headless Chrome (DevTools protocol).

Requires the backend running on http://localhost:8000 (serving frontend/dist).
    python pitch/build/capture_screens.py
"""
import asyncio
import base64
import json
import subprocess
import tempfile
import time
import urllib.request
from pathlib import Path

import websockets

APP = "http://localhost:8000"
OUT = Path(__file__).resolve().parent / "screens"
CHROME = r"C:\Program Files\Google\Chrome\Application\chrome.exe"
PORT = 9233


def api(path, body=None):
    req = urllib.request.Request(APP + "/api" + path, data=json.dumps(body).encode() if body is not None else None,
                                 headers={"Content-Type": "application/json"}, method="POST" if body is not None else "GET")
    return json.loads(urllib.request.urlopen(req, timeout=60).read())


class Page:
    def __init__(self, ws):
        self.ws, self.i = ws, 0

    async def cmd(self, method, **params):
        self.i += 1
        mid = self.i
        await self.ws.send(json.dumps({"id": mid, "method": method, "params": params}))
        while True:
            m = json.loads(await self.ws.recv())
            if m.get("id") == mid:
                if "error" in m:
                    raise RuntimeError(m["error"])
                return m.get("result", {})

    async def js(self, expr):
        r = await self.cmd("Runtime.evaluate", expression=expr, awaitPromise=True, returnByValue=True)
        return r.get("result", {}).get("value")

    async def shot(self, name):
        r = await self.cmd("Page.captureScreenshot", format="png", captureBeyondViewport=False)
        (OUT / f"{name}.png").write_bytes(base64.b64decode(r["data"]))
        print("saved", name)

    async def go(self, hash_, wait=4.0):
        await self.js(f"location.hash = '{hash_}'")
        await asyncio.sleep(wait)


CLICK = """(() => { const b=[...document.querySelectorAll('button')].find(x=>x.textContent.trim().startsWith('%s')); if(b){b.click(); return true} return false })()"""


async def main():
    OUT.mkdir(exist_ok=True)
    api("/scenario/load", {"scenario": "normal", "seed": 7})
    prof = tempfile.mkdtemp()
    proc = subprocess.Popen([CHROME, "--headless=new", f"--remote-debugging-port={PORT}", f"--user-data-dir={prof}",
                             "--window-size=1440,900", "--hide-scrollbars", "about:blank"])
    try:
        for _ in range(50):
            try:
                tabs = json.loads(urllib.request.urlopen(f"http://127.0.0.1:{PORT}/json", timeout=2).read())
                page_tab = next(t for t in tabs if t["type"] == "page")
                break
            except Exception:
                time.sleep(0.2)
        async with websockets.connect(page_tab["webSocketDebuggerUrl"], max_size=2**26) as ws:
            p = Page(ws)
            await p.cmd("Emulation.setDeviceMetricsOverride", width=1440, height=900, deviceScaleFactor=2, mobile=False)
            await p.cmd("Page.navigate", url=APP + "/#/command")
            await asyncio.sleep(5)
            await p.shot("command_calm")
            await p.go("#/surface", 5)
            await p.shot("surface")
            await p.go("#/preflight", 4)
            assert await p.js(CLICK % "Analyse")
            await asyncio.sleep(3)
            await p.shot("preflight_pass")
            api("/scenario/inject", {"kind": "vol_shock", "underlying": "BTC"})
            api("/scenario/step", {"n": 18})
            await asyncio.sleep(2)
            assert await p.js(CLICK % "Analyse")
            await asyncio.sleep(3)
            await p.shot("preflight_block")
            await p.js("[...document.querySelectorAll('h3')].find(h=>h.textContent.startsWith('Before vs'))?.closest('section')?.scrollIntoView({block:'end'})")
            await asyncio.sleep(1)
            await p.shot("preflight_compare")
            await p.js("[...document.querySelectorAll('h3')].find(h=>h.textContent.startsWith('Which features'))?.scrollIntoView({block:'start'})")
            await asyncio.sleep(1)
            await p.shot("preflight_explain")
            await p.go("#/command", 5)
            await p.shot("command_stress")
            await p.go("#/liquidity", 5)
            await p.shot("liquidity_stress")
            await p.go("#/replay", 6)
            await p.js("[...document.querySelectorAll('h3')].find(h=>h.textContent.startsWith('Validation'))?.scrollIntoView({block:'start'})")
            await asyncio.sleep(2)
            await p.shot("validation")
    finally:
        proc.terminate()


if __name__ == "__main__":
    asyncio.run(main())
