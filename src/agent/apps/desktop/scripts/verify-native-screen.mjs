import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { _electron } from "@playwright/test";
import { build } from "esbuild";

assert.equal(process.platform, "win32", "Run on an interactive Windows desktop.");
const desktop = fileURLToPath(new URL("..", import.meta.url));
const dist = path.join(desktop, "dist");
await mkdir(dist, { recursive: true });
const temp = await mkdtemp(path.join(dist, "native-screen-proof-"));
let desktopApp;
try {
  const entry = path.join(temp, "fixture.mjs");
  await build({
    stdin: {
      resolveDir: desktop, loader: "ts", contents: `
        import assert from "node:assert/strict";
        import { setTimeout as delay } from "node:timers/promises";
        import { app, BrowserWindow, nativeImage, powerSaveBlocker, screen } from "electron";
        import { createWindowsSessionCheck, windowsNativeScreenSource } from "./src/windows-native-screen.ts";
        import { createWindowsScreenInput } from "./src/windows-screen-input.ts";

        app.setPath("userData", ${JSON.stringify(path.join(temp, "profile"))});
        globalThis.runNativeScreenProof = async () => {
          await app.whenReady();
          const unlocked = createWindowsSessionCheck();
          assert.ok(unlocked(), "Windows console session is locked or inactive");
          const awake = powerSaveBlocker.start("prevent-display-sleep");
          const display = screen.getPrimaryDisplay().bounds;
          const win = new BrowserWindow({
            width: 420, height: 250, frame: false, show: false, alwaysOnTop: true,
            x: display.x + Math.round((display.width - 420) / 2),
            y: display.y + Math.round((display.height - 250) / 2),
            webPreferences: { sandbox: true, contextIsolation: true },
          });
          const markup = '<body style="margin:0;background:#008d45"><input id="field" autocomplete="off" style="position:absolute;top:90px;left:100px;width:200px;height:45px">';
          await win.loadURL("data:text/html;charset=UTF-8," + encodeURIComponent(markup));
          win.show();
          win.focus();
          const source = windowsNativeScreenSource(createWindowsScreenInput(), unlocked);
          const bounds = win.getContentBounds();
          const at = (x, y) => ({ x: (bounds.x + x - display.x) / (display.width - 1), y: (bounds.y + y - display.y) / (display.height - 1) });
          async function screenPixels() {
            const { jpeg } = await source.capture();
            assert.ok(jpeg, "Windows did not return a primary display image");
            const image = nativeImage.createFromBuffer(Buffer.from(jpeg, "base64"));
            const { width, height } = image.getSize();
            const point = at(25, 25);
            const x = Math.round(point.x * (width - 1)), y = Math.round(point.y * (height - 1));
            const offset = 4 * (y * width + x);
            const data = image.toBitmap();
            return { data, width, height, x, y, sample: data.subarray(offset, offset + 3) };
          }
          const sample = async pred => {
            for (let count = 0; count < 8; count++) {
              await delay(150);
              if (pred((await screenPixels()).sample)) return;
            }
            const frame = await screenPixels();
            let first;
            for (let offset = 0; offset < frame.data.length && !first; offset += 4) {
              if (pred(frame.data.subarray(offset, offset + 3))) {
                const index = offset / 4;
                first = { x: index % frame.width, y: Math.floor(index / frame.width) };
              }
            }
            const color = await win.webContents.executeJavaScript("getComputedStyle(document.body).backgroundColor");
            throw new Error("Primary display did not show the test window color at the expected point " + JSON.stringify({
              display, bounds, focused: win.isFocused(), color, first,
              frame: { width: frame.width, height: frame.height, x: frame.x, y: frame.y, sample: [...frame.sample] },
            }));
          };
          await sample(([b, g, r]) => g > 110 && r < 55 && b < 100);
          await win.webContents.executeJavaScript('document.body.style.background="#004afa"');
          await sample(([b, g, r]) => b > 185 && g < 125 && r < 55);
          assert.ok(win.isFocused(), "The fixture window lost focus");
          assert.ok(source.input({ kind: "click", ...at(150, 110), button: "left", count: 1 }));
          await delay(200);
          assert.equal(await win.webContents.executeJavaScript("document.activeElement.id"), "field");
          assert.ok(win.isFocused(), "The fixture window lost focus before keyboard input");
          assert.ok(source.input({ kind: "key", key: "a", code: "KeyA", shift: false, alt: false, control: false }));
          await delay(150);
          assert.equal(await win.webContents.executeJavaScript("field.value"), "a");
          powerSaveBlocker.stop(awake);
          return { screenChanges: true, pointer: true, keyboard: true };
        };`,
    },
    outfile: entry, bundle: true, platform: "node", format: "esm", target: "node22",
    external: ["electron", "koffi"],
  });
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  desktopApp = await _electron.launch({ args: [entry], env, timeout: 25_000 });
  const proof = await desktopApp.evaluate(() => globalThis.runNativeScreenProof());
  assert.deepEqual(proof, { screenChanges: true, pointer: true, keyboard: true });
  console.log(JSON.stringify(proof));
} finally {
  await desktopApp?.close();
  assert.equal(path.dirname(path.resolve(temp)), path.resolve(dist));
  await rm(temp, { recursive: true, force: true, maxRetries: 2 });
}
