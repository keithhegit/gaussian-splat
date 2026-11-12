# Mobile 3D viewer (`/m`)

A phone-first Gaussian splat viewer next to the existing AR portal. It is a plain **3D orbit viewer** with an
**optional WebXR entry** — it does not use the portal door / stencil mask, and hit-test is never required.

| Page | File | What it is |
| --- | --- | --- |
| `/` | `index.html` + `src/main.ts` | Portal: carousel → loading → "Enter AR" (immersive-ar + hit-test). Unchanged, except for the "手机预览 Mobile" link and the catalog import. |
| `/mobile.html`, `/m`, `/mobile` | `mobile.html` + `src/mobile/*` | Mobile viewer. |

## Using it

1. Open `/m` (or `/mobile.html`). Pick a scene from the list (thumbnail, title, approximate size).
2. A progress bar shows file name, approximate size and download progress, then "正在解析…" while the splat is built.
3. Controls: **one finger = orbit**, **pinch = dolly/zoom**, **two fingers = pan**. Mouse works too (left = orbit,
   wheel = zoom, right = pan). "翻转" flips the scene upside-down (many captures are Y-down), "重置" re-frames it.
4. "‹ 返回" goes back to the list (also the browser/Android back button) and disposes the viewer.

Query parameters (handy for tests and sharing):

| Param | Meaning |
| --- | --- |
| `?scene=<key>` | Auto-load a catalog scene, e.g. `/m?scene=planet`. |
| `?url=<https-url>` | Load a custom splat. **https only.** `.spz`, `.ply`, `.ksplat`, `.splat` are accepted (by extension). |
| `&format=ply\|splat\|ksplat\|spz` | Force the format when the URL has no usable extension. |

The server must send CORS (`Access-Control-Allow-Origin`) for custom URLs. The R2 bucket already does.

### Routes on Cloudflare Pages

`public/_redirects` is copied to `dist/` by Vite:

```
/m        /mobile.html  200   # rewrite
/m/       /m            301
/mobile/  /mobile       301
```

The page uses relative asset URLs (`base: './'`), so it must not be served from a path with a trailing slash — hence the
redirects for `/m/` and `/mobile/`. `/mobile` and `/mobile.html` are served natively by Pages (clean URLs).
`_redirects` only has an effect on Cloudflare Pages; locally `tests/serve-dist.mjs` emulates these simple rules
for the e2e tests. This was **not verified on a real Pages deployment** (no access from this environment).

## Performance defaults (phones)

Same renderer options as the portal where they overlap; verified against `@mkkellogg/gaussian-splats-3d@0.4.7`.

* `sharedMemoryForWorkers: false` (no COOP/COEP headers on Pages), `gpuAcceleratedSort: false` (library recommendation for that case)
* `halfPrecisionCovariancesOnGPU: true`, `antialiased: false`
* `sphericalHarmonicsDegree`: `0` on phones, `1` on desktop
* `progressiveLoad: true` for `.ply/.splat/.ksplat`; if it throws, the load is retried once without it. `.spz` cannot be loaded progressively by the library.
* `renderer.setPixelRatio(min(devicePixelRatio, 1.5))`, `1.25` on low-end phones (≤4 GB / ≤4 cores); `antialias: false` on phones
* `frustumCulled = false` on the splat mesh; rendering pauses while the tab is hidden; the previous viewer is disposed when switching scenes.
* **Download is done by `src/mobile/download.ts`**, not by the library: the library derives its progress from `Content-Length`, which
  browsers hide from cross-origin pages unless the server sends `Access-Control-Expose-Headers: Content-Length` (R2 does not), so its bar would stay at 0%.
  We stream the bytes ourselves (falling back to the catalog's approximate size as the total), then hand a `blob:` URL to the library.
  Cost: the file is held in memory twice briefly (~30 MB blob + ArrayBuffer) during parsing.

## WebXR support matrix

The page probes `navigator.xr.isSessionSupported('immersive-vr' | 'immersive-ar')` after a splat is loaded and only shows the
buttons that are supported. If neither is, it shows: *iOS Safari 不支持沉浸式 WebXR，可用单指旋转、双指缩放在 3D 中查看；如需 AR 请用 Android Chrome（需 ARCore）或 Meta Quest 浏览器 / 支持 WebXR 的眼镜。*

| Platform | 3D orbit | "进入 VR" | "进入 AR" | Notes |
| --- | --- | --- | --- | --- |
| Android Chrome (ARCore + Google Play Services for AR) | yes | if a VR runtime exists | yes | Hit-test used if granted; dom-overlay keeps the exit button on screen. |
| Meta Quest Browser | yes | yes | yes (passthrough, device dependent) | Placed 2 m ahead, ~3 m wide (VR) / 1.5 m (AR). |
| Apple Vision Pro (Safari) | yes | expected (`immersive-vr`) | no | Detected by capability, **not tested on hardware**. |
| iOS / iPadOS Safari (iPhone) | yes | no | no | No WebXR for immersive sessions → touch fallback + message above. |
| Desktop Chrome/Edge | yes (mouse) | with a headset runtime | no | |

Behaviour details:

* `requestSession` is called synchronously from the click handler (user gesture). `renderer.xr.setReferenceSpaceType('local-floor')` is preferred;
  if the runtime rejects `local-floor` it falls back to `local` (the portal learned this lesson on WebXR Viewer).
* **AR**: optional features `local-floor`, `hit-test`, `dom-overlay` (nothing required). The splat is first placed 1.5 m in front of the start pose,
  then snapped to the first hit-test result when available; tap re-places it on the current hit.
* **VR**: placed 2 m in front, scaled to ~3 m, resting on the floor (`local`: assumes 1.2 m eye height).
* On session end the touch-orbit camera is restored. If `requestSession` fails the error text is shown and the buttons stay usable.

## Catalog vs R2

The scene list is **hardcoded** in [`src/scenes.ts`](src/scenes.ts). The public R2 bucket has no list API (prefixes return 0-byte objects),
and there is no bucket binding, manifest or Pages Function, so the app cannot discover files by itself. `src/scenes.ts` is the single source of
truth for both the portal (`XRManager`) and the mobile page; `public/scenes.json` mirrors it for external consumers
(`npm run gen:scenes`; a unit test fails if they drift).

The portal carousel cards in `index.html` are static HTML and must also match the catalog (a unit test checks keys, titles, thumbs and the `<select>` options).

### Add a new scene

1. Upload the splat to R2, e.g. `https://glb.keithhe.com/ar/spz/<key>.spz`, and a thumbnail at `.../ar/spz/pic/<key>.png` (optional; the mobile list falls back to a gradient).
2. Add `spz('<key>', '<Title>', <bytes from HEAD Content-Length>)` to `SCENES` in `src/scenes.ts` (pass `{ withThumb: false }` if there is no thumbnail,
   or `{ file: '<other-file-name>' }` if the file name differs from the key).
3. Add a matching `.scene-card` in `index.html` (`data-scene="<key>"`, same title; omit `--scene-bg` if no thumb) and an `<option>` in `#scene-selector`.
4. `npm run gen:scenes` (Node ≥ 22.6) and commit `public/scenes.json`.
5. `npm run test:unit` verifies the catalog, the portal HTML and `scenes.json` agree.

Not in the catalog on purpose: the door folder (`/ar/door/*.spz`, `door-*.glb` — portal only).

## Tests

```bash
npm run test:unit   # catalog / params / device profile / XR detection / download progress (no browser)
npm run test:e2e    # builds, serves dist/ on :4399, runs Playwright on "iPhone 13" and "Pixel 7" (Chromium)
npm test            # both
npx playwright install chromium   # once
```

* Nothing downloads the real ~30 MB splats: `tests/fixtures/tiny.ply` and `tiny.spz` (300 gaussians, regenerate with `npm run gen:fixture`)
  are served through Playwright route interception (`?url=https://fixtures.test/tiny.ply`, and a tiny `.spz` standing in for a catalog URL).
* Both device projects run in **Chromium** (only Chromium is installed): they emulate viewport, DPR, touch and UA, not Safari/WebKit.
  The iPhone project uses an iOS 17 UA because Playwright's built-in "iPhone 13" UA (iOS 15) makes the library pick a legacy sorter build that never finishes in Chromium.
* WebXR is a **mock** (`tests/e2e/helpers.ts → installXRMock`): fake `navigator.xr` + a minimal session that three.js accepts. It verifies capability
  probing, gesture-time `requestSession`, local-floor fallback, placement, hit-test snapping, exit/restore and error handling — not real headset rendering.
* Screenshots of the catalog and the loaded viewer for both devices are written to `tests/screenshots/`.
