import { expect, it } from "vitest";
import { loadComposioApps, searchComposioApps } from "./catalog";

it("lists the whole Composio directory with names and addresses", async () => {
  const apps = await loadComposioApps();
  expect(apps.length).toBeGreaterThan(1000);
  expect(apps.find((app) => app.slug === "googlesheets")).toEqual({ slug: "googlesheets", name: "Google Sheets" });
  expect(new Set(apps.map((app) => app.slug)).size).toBe(apps.length);
});

it("finds apps by name, address, accents and typed shorthand, closest first", async () => {
  const apps = await loadComposioApps();
  const names = (query: string) => searchComposioApps(apps, query).map((app) => app.name);
  expect(names("sheets")[0]).toBe("Google Sheets");
  expect(names("gsheet")[0]).toBe("Google Sheets");
  expect(names("GMAIL")[0]).toBe("Gmail");
  expect(names("google sheets")).toContain("Google Sheets");
  expect(names("g")).toEqual([]);
  expect(names("zzzzqqqq")).toEqual([]);
  // MCP variants rank after the app of the same name.
  const slack = searchComposioApps(apps, "slack").map((app) => app.slug);
  expect(slack[0]).toBe("slack");
});
