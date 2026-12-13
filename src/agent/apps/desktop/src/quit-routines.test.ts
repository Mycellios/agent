import { expect, it, vi } from "vitest";
import { createDesktopQuitGuard } from "./quit-with-active-work.js";
import { QUIT_ROUTINES_WINDOW_MS, quitRoutinesPrompt, routinesDueSoon } from "./quit-routines.js";

const now = Date.parse("2026-12-05T10:00:00.000Z");
const hours = (n: number) => now + n * 3_600_000;

it("counts each routine due within 12 hours once", () => {
  expect(routinesDueSoon([
    [hours(1), hours(2), hours(3)],
    [hours(11.9)],
    [hours(12.5), hours(30)],
    [hours(-1)],
    [],
  ], now)).toBe(2);
  expect(routinesDueSoon([[now + QUIT_ROUTINES_WINDOW_MS]], now)).toBe(1);
  expect(routinesDueSoon([], now)).toBe(0);
});

it("names the PC and the count in English and Spanish", () => {
  expect(quitRoutinesPrompt(3, "MAC", false, true)).toEqual({
    message: "MAC has 3 routines in the next 12 hours.",
    detail: "If you quit, they wait until Mycellios is open on this computer again.",
    buttons: ["Keep Running in Background", "Quit", "Cancel"],
    defaultId: 0,
    cancelId: 2,
  });
  const spanish = quitRoutinesPrompt(1, undefined, true, false);
  expect(spanish.message).toBe("Este ordenador tiene 1 rutina en las próximas 12 horas.");
  expect(spanish.buttons).toEqual(["Mantener Mycellios abierto", "Salir de todos modos"]);
  expect(spanish.cancelId).toBe(0);
});

it("asks before quitting only while routines are due, through the shared quit guard", async () => {
  let routines: number[][] = [];
  const confirm = vi.fn(async () => true);
  const quit = vi.fn();
  const deferQuit = createDesktopQuitGuard({ busy: () => routinesDueSoon(routines, now) > 0, confirm, quit });

  expect(deferQuit()).toBe(false);
  routines = [[hours(4)]];
  expect(deferQuit()).toBe(true);
  await vi.waitFor(() => expect(quit).toHaveBeenCalledOnce());
});
