import { expect, it } from "vitest";
import { demoVideoToolInputSchema, isPublicSiteHost as serverIsPublicSiteHost } from "@mycellios/adapters/demo-video-tool";
import { fromJson, isPublicSiteHost, siteIssue, toInput, validate } from "./demo-studio-model";

const scene = (extra: object) => JSON.stringify({ url: "https://example.com", scenes: [{ caption: "Hi", ...extra }] });
const HOSTS = [
  "example.com", "sub.example.co.uk", "localhost", "a.localhost", "printer.local", "db.internal", "metadata.goog", "metadata.google.internal", "METADATA.GOOG.",
  "8.8.8.8", "1.1.1.1", "10.0.0.1", "127.0.0.1", "169.254.169.254", "100.64.0.1", "100.100.100.200", "172.16.5.5", "172.32.0.1", "192.168.1.1",
  "192.88.99.1", "192.0.0.8", "198.18.0.1", "198.20.0.1", "224.0.0.1", "240.0.0.1", "0.0.0.0", "255.255.255.255", "203.0.113.9",
  "[::1]", "[2001:4860:4860::8888]", "[2002::1]", "[fd00::1]", "[fe80::1]", "[2001:db8::1]", "[3fff::1]", "intranet",
];
it("the web's public-site rule agrees with the service's on the same hosts", () => {
  for (const host of HOSTS) {
    const name = new URL("https://" + host + "/").hostname;
    expect({ host, web: isPublicSiteHost(name) }).toEqual({ host, web: serverIsPublicSiteHost(name) });
    const webOk = siteIssue("https://" + host + "/") === null;
    const serverOk = demoVideoToolInputSchema.safeParse({ url: "https://" + host + "/", scenes: [{ caption: "x" }] }).success;
    expect({ host, webOk }).toEqual({ host, webOk: serverOk });
  }
});
it.each([
  ["an unknown scene field", scene({ storage: { a: 1 } }), "scene_field"],
  ["zoom beyond 4", scene({ zoom: 99 }), "scene_field"],
  ["a non-boolean motion", scene({ motion: "yes" }), "scene_field"],
  ["a wait beyond 15 s", scene({ actions: [{ wait: 999_999 }] }), "actions"],
  ["more than 24 actions", scene({ actions: Array.from({ length: 25 }, () => ({ wait: 1 })) }), "actions"],
  ["an unknown action", scene({ actions: [{ teleport: "#a" }] }), "actions"],
  ["an action with two verbs", scene({ actions: [{ click: "#a", hover: "#b" }] }), "actions"],
  ["a type action without text", scene({ actions: [{ type: { selector: "#a" } }] }), "actions"],
  ["a zero ms timing", scene({ actions: [{ click: "#a", ms: 0 }] }), "actions"],
])("rejects %s like the service would", (_name, json, error) => {
  expect(fromJson(json)).toEqual({ error });
});
it("rejects a non-boolean voice instead of coercing it", () => {
  expect(fromJson(JSON.stringify({ url: "https://example.com", voice: "true", scenes: [{ caption: "x" }] }))).toEqual({ error: "voice" });
});
it("every screenplay the editor accepts is one the service schema accepts", () => {
  const valid = [
    scene({ zoom: 2, motion: true, focus: "#a", url: "/pricing", voiceover: "Hello", actions: [{ click: "#a", ms: 500 }, { move: { x: 1, y: 2 } }, { scroll: 300 },
      { scroll: "#b", after: 10 }, { type: { selector: "#q", text: "hi", submit: true } }, { press: "Enter", selector: "#q" }, { wait: 1000 }, { hover: "#c", focus: "#d" }] }),
  ];
  for (const json of valid) {
    const parsed = fromJson(json);
    expect("form" in parsed).toBe(true);
    if ("form" in parsed) {
      expect(validate(parsed.form)).toEqual([]);
      expect(demoVideoToolInputSchema.safeParse(toInput(parsed.form)).success).toBe(true);
    }
  }
});

it("accepts a press action whatever the order of its keys, like the service", () => {
  const scene = (action: Record<string, unknown>) => JSON.stringify({ url: "https://example.com", scenes: [{ caption: "Search", actions: [action] }] });
  for (const action of [{ selector: "#q", press: "Enter" }, { press: "Enter", selector: "#q" }]) {
    const read = fromJson(scene(action));
    expect(read).not.toHaveProperty("error");
    expect(demoVideoToolInputSchema.safeParse(JSON.parse(scene(action))).success).toBe(true);
  }
});
