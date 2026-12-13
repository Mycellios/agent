/**
 * Brings the roster's selected row into view after navigation, such as choosing a
 * search result, without moving anything the row is already visible inside.
 */
export function revealActiveRosterRow(root: ParentNode | null | undefined): void {
  const row = root?.querySelector<HTMLElement>('[data-roster-active="true"]');
  row?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
}
