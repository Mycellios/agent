import { describe, expect, it } from "vitest";
import { killSwitchOn, optInSwitchOn } from "./operator-switch.js";

describe("operator switches", () => {
  it("keeps a kill switch on unless it is explicitly 0, false or off", () => {
    for (const value of [undefined, "", "  ", "1", "true", "yes", "on", "anything"])
      expect(killSwitchOn(value)).toBe(true);
    for (const value of ["0", "false", "off", " FALSE ", "Off", " 0 "])
      expect(killSwitchOn(value)).toBe(false);
  });

  it("keeps an opt-in switch off unless it is explicitly 1 or true", () => {
    for (const value of [undefined, "", "0", "false", "off", "yes", "on"])
      expect(optInSwitchOn(value)).toBe(false);
    for (const value of ["1", "true", " TRUE ", " 1 "]) expect(optInSwitchOn(value)).toBe(true);
  });
});
