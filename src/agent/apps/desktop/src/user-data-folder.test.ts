import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import { userDataFolder } from "./user-data-folder.js";

it("keeps the installer's data folder and gives the Microsoft Store package another one", () => {
  expect(userDataFolder(false)).toBe("Mycellios Agent");
  expect(userDataFolder(true)).toBe("Mycellios Store");
  const main = readFileSync(path.join(import.meta.dirname, "main.ts"), "utf8");
  expect(main).toContain(
    'app.setPath("userData", path.join(app.getPath("appData"), userDataFolder(storeBuild)));',
  );
});
