/** Hidden or closed dialogs may remain mounted without interrupting the user. */
export function hasOpenDialog(include: (dialog: Element) => boolean = () => true): boolean {
  return Array.from(document.querySelectorAll('[role="dialog"], [role="alertdialog"], dialog[open]'))
    .some(dialog => include(dialog) && isVisible(dialog));
}

function isVisible(dialog: Element): boolean {
  if (dialog.closest("dialog:not([open]), [hidden]")) return false;
  const view = dialog.ownerDocument.defaultView;
  if (!view) return true;
  const visibility = view.getComputedStyle(dialog).visibility;
  if (visibility === "hidden" || visibility === "collapse") return false;
  for (let element: Element | null = dialog; element; element = element.parentElement) {
    if (view.getComputedStyle(element).display === "none") return false;
  }
  return true;
}
