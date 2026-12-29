import { isBotAvatarValue } from "@mycellios/contracts";
import { BotAvatar } from "@mycellios/ui-web";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";

const sheets = new Map<string, Promise<string>>();
function embeddedSheet(href: string): Promise<string> {
  if (/^data:image\/(png|webp);base64,/.test(href)) return Promise.resolve(href);
  const url = new URL(href, location.href);
  if (url.origin !== location.origin || !/\.(png|webp)$/i.test(url.pathname))
    throw new Error("Unknown sheet");
  const cached = sheets.get(href);
  if (cached) return cached;
  const sheet = fetch(url, { mode: "same-origin", redirect: "error" }).then(async (response) => {
    if (!response.ok) throw new Error("Missing sheet");
    const blob = await response.blob();
    if (!/^image\/(png|webp)$/.test(blob.type)) throw new Error("Invalid sheet");
    return new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });
  });
  sheets.set(href, sheet);
  void sheet.catch(() => sheets.delete(href));
  return sheet;
}

/** Snapshot the actual idle chat SVG, including its crop, filters and eye layers. */
export async function renderNotificationAvatar(
  identity: string,
  color: string,
): Promise<string | undefined> {
  if (!color.startsWith("#") || !isBotAvatarValue(color)) return;
  const holder = document.createElement("div");
  const root = createRoot(holder);
  const size = 96;
  let svg: SVGSVGElement | undefined;
  try {
    flushSync(() => root.render(<BotAvatar identity={identity} color={color} size={size} />));
    const avatar = holder.firstElementChild;
    const body = avatar instanceof SVGSVGElement ? avatar : avatar?.querySelector("svg:last-child");
    if (!(body instanceof SVGSVGElement)) return;
    svg = body.cloneNode(true) as SVGSVGElement;
  } finally {
    root.unmount();
  }
  await Promise.all(
    Array.from(svg.querySelectorAll("image"), async (image) => {
      image.setAttribute("href", await embeddedSheet(image.href.baseVal));
    }),
  );
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  const image = new Image();
  image.src =
    "data:image/svg+xml;charset=utf-8," +
    encodeURIComponent(new XMLSerializer().serializeToString(svg));
  await image.decode();
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.drawImage(image, 0, 0);
  return canvas.toDataURL("image/png");
}
