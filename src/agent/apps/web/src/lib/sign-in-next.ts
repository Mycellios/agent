/**
 * Destinations that survive sign-in. Only fixed, first-party app paths are
 * accepted so a crafted `next` value can never redirect elsewhere.
 */
const DESTINATIONS = {
  "dev-pair": "/app?dev-pair=1",
  "/integrations/setup": "/integrations/setup",
  "api-keys": "/app?settings=api-keys",
  "api-plan": "/app?settings=api-plan",
  "api-usage": "/app?settings=api-usage",
  models: "/app?settings=models",
  profile: "/app?settings=profile",
} as const;

export type SignInNext = keyof typeof DESTINATIONS;

/** The `next` value to carry through sign-in for a protected location, if any. */
export function signInNextFor(pathname: string, search: string): SignInNext | null {
  if (pathname !== "/app") return null;
  const params = new URLSearchParams(search);
  if (params.get("dev-pair") === "1") return "dev-pair";
  const section = params.get("settings");
  return section === "models" || section === "api-keys" || section === "api-plan" || section === "api-usage" || section === "profile"
    ? section
    : null;
}

/** Where a signed-in user lands for a `next` value; unknown values use the app. */
export function signInDestination(next: string | null): string {
  return next !== null && Object.hasOwn(DESTINATIONS, next)
    ? DESTINATIONS[next as SignInNext]
    : "/app";
}
