import { statfs } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import type { LocalModelInfo, LocalModelsStatus } from "@mycellios/contracts";

const MiB = 1024 ** 2;
const GiB = 1024 ** 3;
type Resources = {
  availableRam: number;
  availableDisk?: number;
  /** Missing engine archive and the unpacked service, in bytes. */
  engine?: { bytes: number; executable: { bytes: number } };
};

/** Before the first install the profile's models directory may not exist yet. */
export async function localDiskBytes(directory: string): Promise<number | undefined> {
  let path = resolve(directory);
  for (;;) {
    try {
      const { bavail, bsize } = await statfs(path);
      return bavail * bsize;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT" || dirname(path) === path) return undefined;
      path = dirname(path);
    }
  }
}

/** Estimate headroom for the 16k context, weights, service and work buffers.
 * Count shared GPU memory only once. A resident model already occupies its working set. */
function fitsMemory(model: LocalModelInfo, hardware: LocalModelsStatus["hardware"], available: number) {
  const gpu = hardware.gpu;
  const ram = Math.min(hardware.memoryMiB * MiB * (gpu ? 0.6 : 0.5), available * 0.85);
  const required = Math.ceil(model.bytes * 1.2) + GiB;
  if (gpu?.kind === "discrete") {
    const vram = Math.min(gpu.memoryMiB, gpu.freeMiB ?? gpu.memoryMiB) * MiB * 0.85;
    return ram >= GiB && vram >= required;
  }
  return ram >= required;
}

/** Prefer a usable local installation, then the larger fast model. Under the
 * speed floor, take the faster of the acceptable alternatives. Never cross engines. */
export function selectMagnitude(
  { hardware, models, loaded }: Pick<LocalModelsStatus, "hardware" | "models" | "loaded">,
  { availableRam, availableDisk, engine }: Resources,
): LocalModelsStatus["magnitudeAuto"] {
  const candidates = models.filter((model) => {
    if (model.engine !== "magnitude" || model.fit === "too-large" || model.fit === "very-slow") return false;
    if (model.installed && !model.speed.measured) return false;
    if (model.installed && loaded === model.id) return true;
    if (!fitsMemory(model, hardware, availableRam)) return false;
    if (model.installed) return true;
    // Reserve space for both the archive and staging during extraction, including
    // the runtime libraries and planner catalog, plus scratch space for tuning.
    const engineBytes = engine ? engine.bytes + engine.executable.bytes + 160 * MiB : 0;
    return availableDisk !== undefined && availableDisk >= model.bytes + engineBytes + 512 * MiB;
  });
  candidates.sort((a, b) =>
    Number(b.installed) - Number(a.installed) ||
    Number(b.fit === "fast") - Number(a.fit === "fast") ||
    (a.fit === "fast" ? b.bytes - a.bytes : b.speed.generation - a.speed.generation) ||
    a.id.localeCompare(b.id));
  const best = candidates[0];
  return best ? { modelId: best.id, downloadBytes: best.installed ? 0 : best.bytes + (engine?.bytes ?? 0) } : null;
}
