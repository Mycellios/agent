/** Store launch default; an operator may still explicitly pause it. */
export function hifaStoreEnabled(): boolean {
  return import.meta.env.VITE_MYCELLIOS_HIFA_STORE !== "false";
}

/** Demo Studio is a catalog app; an operator may hide its card. The service itself stays opt-in on the API. */
export function demoStudioEnabled(): boolean {
  return hifaStoreEnabled() && import.meta.env.VITE_MYCELLIOS_DEMO_STUDIO !== "false";
}
