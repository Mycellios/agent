// A presentation preference, never a permission or a substitute for API billing checks.
// Android embeds this build. The iOS store shell sets the flag before hosted scripts run.
export function isStoreApp(): boolean {
  return import.meta.env.VITE_STORE_PACKAGE === "android" ||
    (typeof window !== "undefined" && Reflect.get(window, "__mycelliosStore") === true);
}

// Stored failures can include the same advice in plain text, a provider response
// or a backup model's diagnostics. Only change known product copy at display time.
export function storeErrorText(text: string): string {
  if (!isStoreApp()) return text;
  return text
    .replaceAll(" Add Credits or choose the free model.", " Choose the free model.")
    .replaceAll(" Add credits in Billing or connect your own API key.", " Connect your own API key.")
    .replaceAll("Connect your own API key in Models or choose Mycellios credits in Billing.", "Connect your own API key in Models.")
    .replaceAll(" Add Credits in Mycellios to continue.", "")
    .replaceAll(" Add Credits in Billing.", "")
    .replaceAll(" Add credits to continue.", "")
    .replaceAll("Add Mycellios Credits in Billing to use them here.", "Not enough Mycellios Credits.")
    .replaceAll(" Ask the person to add Credits; do not retry automatically.", " Do not retry automatically.");
}

// Defense in depth for both packaged and hosted clients, including scoped RPCs.
// Spending an existing balance and switching to one's own key remain available.
export function assertStoreRequest(path: readonly string[], input: unknown): void {
  if (!isStoreApp()) return;
  const procedure = path.join("/");
  if (
    /^(billing|mycelliosApiBilling)\/(checkout|portal|purchaseCredits|setMonthlyCredits)$/.test(procedure) ||
    (procedure === "models/mycelliosMedia" && typeof input === "object" && input !== null &&
      "action" in input && input.action === "checkout")
  ) throw new Error("This operation is unavailable in the store app.");
}
