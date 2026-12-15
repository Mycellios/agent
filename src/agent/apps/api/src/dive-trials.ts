import { writeFileSync } from "node:fs";
import { join } from "node:path";

// Reserve before opening the provider socket, even if the process subsequently
// crashes. The preview data directory is isolated and owned by Desktop.
export function reserveDiveTrial(directory: string): boolean {
  for (let slot = 1; slot <= 10; slot++) {
    try {
      writeFileSync(join(directory, "dive-trial-" + slot), "", { flag: "wx", mode: 0o600 });
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") return false;
    }
  }
  return false;
}
