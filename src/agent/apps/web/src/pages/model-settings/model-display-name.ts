const managedNames = new Map([
  ["vast/muse", "Muse Glimmer 1.5 30B"],
  ["vast/qwen4-35b-a3b", "Qwen4 35B A3B"],
  ["antseed/deepseek-v4-flash", "DeepSeek V4 Flash"],
]);

/** Display aliases only. Keep the route intact for search, selection and billing. */
export function modelDisplayName(id: string, label?: string | null): string {
  const route = /^mycellios\/managed\/(vast|antseed)\/(.+)$/.exec(id);
  if (route) {
    const [, source, slug = ""] = route;
    const host = source === "vast" ? "Mycellios" : "AntSeed";
    const name = label?.trim().replace(/\s*·\s*(Vast\.ai|Mycellios|AntSeed)$/i, "");
    const title = name && name !== id && name !== slug && name !== source + "/" + slug
      ? name
      : managedNames.get(source + "/" + slug) ?? slug.replace(/[-_]+/g, " ").replace(/(^|\s)[a-z]/g, word => word.toUpperCase());
    return `${title} · ${host}`;
  }
  if (label && label !== id) return label;
  if (id === "agent-credit-lab-qwen3-1.7b") return "Qwen3 1.7B (lab)";
  return label || id;
}
