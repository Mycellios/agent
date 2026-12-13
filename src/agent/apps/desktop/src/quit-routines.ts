/**
 * The quit warning for routines (specs/pc-away-work/spec.md §7): quitting Desktop with routines of
 * the Micos homed on this PC due soon asks first, since they wait until the app is open again.
 */
export const QUIT_ROUTINES_WINDOW_MS = 12 * 3_600_000;

/** How many routines run within the window from `now`; each routine counts once. */
export function routinesDueSoon(routines: readonly (readonly number[])[], now: number, window = QUIT_ROUTINES_WINDOW_MS): number {
  return routines.filter(times => times.some(time => time > now && time <= now + window)).length;
}

export interface QuitRoutinesPrompt {
  message: string;
  detail: string;
  buttons: string[];
  defaultId: number;
  cancelId: number;
}

/**
 * The question, in the app's language. With `offerBackground` the first button keeps Desktop in
 * the background, the second quits and the third cancels; otherwise the first keeps it open and
 * the second quits.
 */
export function quitRoutinesPrompt(count: number, deviceName: string | undefined, spanish: boolean, offerBackground: boolean): QuitRoutinesPrompt {
  const name = deviceName?.trim() || (spanish ? "Este ordenador" : "This computer");
  const message = spanish
    ? `${name} tiene ${count === 1 ? "1 rutina" : `${count} rutinas`} en las próximas 12 horas.`
    : `${name} has ${count === 1 ? "1 routine" : `${count} routines`} in the next 12 hours.`;
  const detail = spanish
    ? "Si sales, esperarán hasta que vuelvas a abrir Mycellios en este ordenador."
    : "If you quit, they wait until Mycellios is open on this computer again.";
  const buttons = offerBackground
    ? (spanish ? ["Seguir en segundo plano", "Salir", "Cancelar"] : ["Keep Running in Background", "Quit", "Cancel"])
    : (spanish ? ["Mantener Mycellios abierto", "Salir de todos modos"] : ["Keep Mycellios open", "Quit anyway"]);
  return { message, detail, buttons, defaultId: 0, cancelId: offerBackground ? 2 : 0 };
}
