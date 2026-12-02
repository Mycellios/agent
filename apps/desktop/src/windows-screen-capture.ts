import { createRequire } from "node:module";

type Rect = { x: number; y: number; width: number; height: number };
type Size = { width: number; height: number };

export function createWindowsScreenCapture() {
  const koffi: typeof import("koffi") = createRequire(import.meta.url)("koffi");
  const user32 = koffi.load("user32.dll");
  const gdi32 = koffi.load("gdi32.dll");
  const info = koffi.struct({
    size: "uint32_t", width: "long", height: "long", planes: "uint16_t", bitCount: "uint16_t",
    compression: "uint32_t", sizeImage: "uint32_t", xPixelsPerMeter: "long", yPixelsPerMeter: "long",
    colorsUsed: "uint32_t", colorsImportant: "uint32_t",
  });
  const getDC = user32.func("uintptr_t __stdcall GetDC(uintptr_t window)");
  const releaseDC = user32.func("int __stdcall ReleaseDC(uintptr_t window, uintptr_t dc)");
  const createDC = gdi32.func("uintptr_t __stdcall CreateCompatibleDC(uintptr_t dc)");
  const deleteDC = gdi32.func("int __stdcall DeleteDC(uintptr_t dc)");
  const createBitmap = gdi32.func("uintptr_t __stdcall CreateCompatibleBitmap(uintptr_t dc, int width, int height)");
  const deleteObject = gdi32.func("int __stdcall DeleteObject(uintptr_t object)");
  const select = gdi32.func("uintptr_t __stdcall SelectObject(uintptr_t dc, uintptr_t object)");
  const stretch = gdi32.func("int __stdcall StretchBlt(uintptr_t dest, int destX, int destY, int destW, int destH, uintptr_t src, int srcX, int srcY, int srcW, int srcH, uint32_t rop)");
  const pixels = gdi32.func("__stdcall", "GetDIBits", "int", [
    "uintptr_t", "uintptr_t", "uint32_t", "uint32_t", "void *", koffi.inout(koffi.pointer(info)), "uint32_t",
  ]);

  return (source: Rect, target: Size): Buffer | undefined => {
    const { width, height } = target;
    const desktop = getDC(0);
    if (!desktop) return;
    let memory = 0;
    let bitmap = 0;
    try {
      memory = createDC(desktop);
      bitmap = createBitmap(desktop, width, height);
      if (!memory || !bitmap) return;
      const previous = select(memory, bitmap);
      if (!previous) return;
      let copied: number;
      try {
        // SRCCOPY | CAPTUREBLT includes layered windows from the chosen monitor rectangle.
        copied = stretch(memory, 0, 0, width, height, desktop, source.x, source.y, source.width, source.height, 0x40cc0020);
      } finally {
        select(memory, previous);
      }
      if (!copied) return;
      const data = Buffer.alloc(width * height * 4);
      const header = {
        size: koffi.sizeof(info), width, height: -height, planes: 1, bitCount: 32, compression: 0,
        sizeImage: 0, xPixelsPerMeter: 0, yPixelsPerMeter: 0, colorsUsed: 0, colorsImportant: 0,
      };
      if (pixels(memory, bitmap, 0, height, data, header, 0) !== height) return;
      // GDI leaves alpha unset. A fully black frame can be a powered-off or inaccessible desktop.
      let visible = false;
      for (let i = 3; i < data.length; i += 4) {
        data[i] = 255;
        visible ||= data[i - 3]! > 8 || data[i - 2]! > 8 || data[i - 1]! > 8;
      }
      return visible ? data : undefined;
    } finally {
      if (bitmap) deleteObject(bitmap);
      if (memory) deleteDC(memory);
      releaseDC(0, desktop);
    }
  };
}
