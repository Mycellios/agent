// A presentation preference, never a permission or a substitute for API billing checks.
// Android embeds this build. The iOS store shell sets the flag before hosted scripts run.
export function isStoreApp(): boolean {
  return import.meta.env.VITE_STORE_PACKAGE === "android" ||
    (typeof window !== "undefined" && Reflect.get(window, "__mycelliosStore") === true);
}
