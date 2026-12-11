import { afterEach, expect, it, vi } from "vitest";
vi.mock("@lingui/react/macro", () => ({ useLingui: () => ({ t: (parts: TemplateStringsArray) => parts.join("") }) }));
import { FIRST_PARTY_APPS, matchingFirstPartyApps } from "./FirstPartyApps";

afterEach(() => vi.unstubAllEnvs());
it("lists Demo Studio as a trusted first-party app by default", () => {
  expect(FIRST_PARTY_APPS.map(app => app.id)).toContain("demo-studio");
  expect(matchingFirstPartyApps("demo").map(app => app.id)).toEqual(["demo-studio"]);
});
it("hides the Demo Studio card when it or the Store is switched off", () => {
  vi.stubEnv("VITE_MYCELLIOS_DEMO_STUDIO", "false");
  expect(matchingFirstPartyApps("").map(app => app.id)).not.toContain("demo-studio");
  vi.unstubAllEnvs(); vi.stubEnv("VITE_MYCELLIOS_HIFA_STORE", "false");
  expect(matchingFirstPartyApps("").map(app => app.id)).not.toContain("demo-studio");
});
