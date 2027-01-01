import { expect, it } from "vitest";
import { composioAppForQuery, loadComposioApps, searchComposioApps } from "./catalog";

it("lists the whole Composio directory with names and addresses", async () => {
  const apps = await loadComposioApps();
  expect(apps.length).toBeGreaterThan(1000);
  expect(apps.find((app) => app.slug === "googlesheets")).toEqual({ slug: "googlesheets", name: "Google Sheets" });
  expect(new Set(apps.map((app) => app.slug)).size).toBe(apps.length);
});

it("finds mail and calendar providers by purpose without choosing a provider for the owner", async () => {
  const apps = await loadComposioApps();
  const first = (query: string) =>
    searchComposioApps(apps, query)
      .slice(0, 3)
      .map((app) => app.name);
  for (const query of ["Correo electrónico", "correo", "email", "mail"])
    expect(first(query)).toEqual(["Gmail", "Outlook", "Zoho Mail"]);
  for (const query of ["Calendario", "Agenda", "calendar"])
    expect(first(query)).toEqual(["Google Calendar", "Outlook", "Zoho Calendar"]);
  expect(searchComposioApps(apps, "correo")).toEqual(searchComposioApps(apps, "Mail"));
  expect(searchComposioApps(apps, "correo").some((app) => app.name.includes("Procore"))).toBe(
    false,
  );
  expect(searchComposioApps(apps, "calendario").some((app) => app.slug === "calendly")).toBe(true);
  expect(searchComposioApps(apps, "Procore")).not.toHaveLength(0);
  expect(composioAppForQuery("mail")).toBeNull();
  expect(composioAppForQuery("calendar")).toBeNull();
  expect(composioAppForQuery("Gmail")).toBe("Gmail");
  expect(searchComposioApps([{ slug: "outlook", name: "Outlook" }], "correo")).toHaveLength(1);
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
