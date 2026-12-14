"""Read-only smoke test for the built Portal, using the actual CDN, no XR emulation."""
from pathlib import Path
import argparse
from urllib.parse import urlparse
from playwright.sync_api import sync_playwright

CASES = {
    "window-room": ("/ar/spz/window-room.spz", 1379445),
    "window-room-glb": ("/ar/glb/window-room/world.glb", None),
    "suturwraith": ("/ar/spz/suturwraith-full.spz", 31956),
    "suturwraith-ply": ("/ar/ply/suturwraith_splat_full.ply", 39919),
}


def check(browser, base, output, mobile):
    size = (390, 844) if mobile else (1280, 800)
    page = browser.new_page(viewport=dict(zip(("width", "height"), size)),
                            is_mobile=mobile, has_touch=mobile)
    page.set_default_timeout(90000)
    errors, requests = [], []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("response", lambda r: requests.append((urlparse(r.url).path, r.status)))
    page.goto(base, wait_until="domcontentloaded")
    page.locator('.scene-card[data-scene="window-room"]').wait_for()
    assert page.locator(".scene-card").count() >= 10
    assert not any(path.endswith((".spz", ".ply")) for path, _ in requests)
    for key, (resource, points) in CASES.items():
        page.goto(base + "?scene=" + key, wait_until="domcontentloaded")
        page.locator("#start-ar").wait_for(state="visible")
        assert page.locator("#scene-selector").input_value() == key
        assert (resource, 200) in requests, (key, requests)
        page.wait_for_timeout(1600)
        state = page.evaluate("window.__portalDebug.dump()")
        assert state["preview"] and not state["stencilEnabled"]
        assert state.get("points") == points
        page.screenshot(path=str(output / f"{key}-{size[0]}.jpg"), quality=92)
        if state["subject"] == "room":
            page.click("#turn")
            assert page.inner_text("#turn") == "看窗边"
        page.click("#back-scenes")
        page.locator("#scene-carousel").wait_for()
    assert not errors, errors
    print("OK", size, page.evaluate("window.__buildId"))
    page.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("url", help="Portal base URL including scheme")
    parser.add_argument("--output", type=Path, default=Path("temp/checks"))
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    with sync_playwright() as pw:
        chrome = pw.chromium.launch(channel="chrome", args=["--enable-unsafe-swiftshader"])
        for touch in (False, True):
            check(chrome, args.url.rstrip("/") + "/", args.output, touch)
        chrome.close()
