const normalized = (text: string) =>
  text
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

// Bind the action to a unique named object in the current owner's actual message.
// A tool argument, a pasted instruction or an earlier chat turn is never consent.
export function requestedItem(
  text: string,
  action: "complete" | "snooze" | "dismiss",
  items: readonly { title: string; ref: string }[],
) {
  if (text.length > 300 || /[\n\r?¿:;<>“”‘’«»"'\x60]/.test(text)) return;
  const command = normalized(text)
    .replace(/^(?:por favor|please) /, "")
    .replace(/ (?:por favor|please)$/, "");
  if (
    /\b(?:no|not|si|if|nunca|never|luego|despues|manana|tomorrow|later|when|cuando|excepto|unless|pero|but)\b/.test(
      command,
    )
  )
    return;
  let target: string | undefined;
  if (action === "complete") {
    target =
      command.match(
        /^(?:marca|marcar|da) (?:como |por )?(?:hech[oa]|completad[oa]|terminad[oa]) (.+)$/,
      )?.[1] ??
      command.match(
        /^(?:marca|marcar|da|mark) (.+?) (?:como |por |as )?(?:hech[oa]|completad[oa]|terminad[oa]|done|complete|completed)$/,
      )?.[1] ??
      command.match(
        /^(?:completa|complete|cierra|close|ya termine|ya complete|i finished|i completed) (.+)$/,
      )?.[1];
  } else if (action === "dismiss") {
    target = command.match(/^(?:descarta|descartar|oculta|dismiss|hide) (.+)$/)?.[1];
  } else {
    target = command
      .match(/^(?:aplaza|pospon|snooze|postpone) (.+)$/)?.[1]
      ?.replace(/ (?:por |for )?(?:dos|two|2) (?:horas|hours)$/, "");
    if (target && /\b(?:horas?|hours?|minutes?|minutos?|days?|dias?)\b/.test(target)) return;
  }
  if (!target) return;
  const object = target
    .replace(
      /^(?:(?:el|la|the) )?(?:seguimiento|pendiente|tarea|follow up|task) (?:de |sobre |for |about )?/,
      "",
    )
    .replace(/^(?:el|la|las|los|the) /, "");
  if (
    object.length < 3 ||
    /^(?:todo|todos|todas|all|this|that|esto|eso|pendiente|seguimiento)$/.test(object)
  )
    return;
  const matches = items.filter((item) =>
    (" " + normalized(item.title) + " ").includes(" " + object + " "),
  );
  return matches.length === 1 ? matches[0]!.ref : undefined;
}
