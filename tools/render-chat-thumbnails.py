"""Rebuild the gallery artwork using the shipped chat renderer (Playwright + Chromium)."""

import base64
import json
import os
from pathlib import Path

from playwright.sync_api import sync_playwright


ROOT = Path(__file__).resolve().parents[1]
CHAT = ROOT / "src-tauri/overlay/chat"
FONTS = ROOT / "src-tauri/fonts"
OUTPUT = ROOT / "src/components/ChatOverlay/thumbnails"
CATALOG = json.loads((CHAT / "catalog.json").read_text())


def font_data(theme):
    faces = []
    for font in json.loads((FONTS / "manifest.json").read_text()):
        family = font["family"]
        if family != "Jost" and family.lower() not in theme.lower():
            continue
        for face in font["faces"]:
            data = base64.b64encode((FONTS / face["file"]).read_bytes()).decode()
            faces.append({"family": family, "weight": face["weight"], "style": face["style"], "data": data})
    return json.dumps(faces)


def sample(name, color, text, index):
    return {"id": str(index), "timestamp": 1733173320000 + index * 1000, "kind": "message",
            "user": {"id": str(index), "login": name, "name": name, "color": color, "badges": []},
            "fragments": [{"type": "text", "text": text}]}


def render(page, cdp, preset):
    folder = CHAT / "presets" / preset["id"]
    code = {}
    for key, file in (("frame", "frame.html"), ("html", "row.html"), ("css", "style.css"), ("js", "script.js")):
        code[key] = (folder / file).read_text() if (folder / file).is_file() else ""
    frame = ((CHAT / "frame.html").read_text().replace("/*__FONTS__*/", "")
             .replace("/*__FONT_DATA__*/", font_data(code["css"]))
             .replace("/*__BASE__*/", (CHAT / "frame.css").read_text())
             .replace("/*__FRAME__*/", (CHAT / "frame.js").read_text()))
    options = {**CATALOG["defaults"], **preset.get("settings", {}), "motion": False}
    options["themeOptions"] = {c["key"]: options[c["key"]] for c in preset.get("controls", [])}
    rows = [sample("Мира", "#b39af8", "Слышите сову?", 1), sample("Норд", "#69decc", "Вижу огни у реки!", 2),
            sample("Лиса", "#ff9476", "Пойдём через мост?", 3)][-options["maxRows"]:]
    page.set_content('<style>body{margin:0;background:#262a34}iframe{display:block;width:100vw;height:100vh;border:0}</style>')
    page.evaluate("""({frame, init}) => new Promise((resolve, reject) => {
        const el = document.createElement('iframe');
        const ready = event => {
            if (event.source !== el.contentWindow || event.data.type !== 'ready') return;
            window.removeEventListener('message', ready);
            const channel = new MessageChannel();
            channel.port1.onmessage = ({data}) => {
                if (data.type === 'connected') channel.port1.postMessage(init);
                if (data.type === 'error') reject(Error(data.text));
                if (data.type === 'applied') { channel.port1.close(); resolve(); }
            };
            event.source.postMessage({studio:'chat-presets-v1',type:'connect'}, '*', [channel.port2]);
        };
        window.addEventListener('message', ready);
        el.srcdoc = frame;
        document.body.append(el);
    })""", {"frame": frame, "init": {"type": "init", "theme": code, "options": options,
                                     "rows": rows, "assets": {}, "imageOrigins": []}})
    child = page.frames[1]
    child.evaluate("document.fonts.ready.then(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))))")
    assert child.locator('#log > :last-child [data-slot="message"]').is_visible(), preset["id"]
    shot = cdp.send("Page.captureScreenshot", {"format": "webp", "quality": 92})
    (OUTPUT / (preset["id"] + ".webp")).write_bytes(base64.b64decode(shot["data"]))


if __name__ == "__main__":
    OUTPUT.mkdir(exist_ok=True)
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=os.environ.get("CHROME"))
        page = browser.new_page(viewport={"width": 400, "height": 220}, timezone_id="UTC")
        cdp = page.context.new_cdp_session(page)
        for preset in CATALOG["presets"]:
            render(page, cdp, preset)
        browser.close()
