import { expect, it } from "vitest";
import { diveAttempts } from "./dive-trials.js";

it("allows repeated Dev sessions without consuming the hosted pilot allowance", () => {
  const dev = diveAttempts("preview");
  const hosted = diveAttempts();
  for (let n = 0; n < 25; n++) {
    expect(dev.available()).toBe(true);
    expect(dev.reserve()).toBe(true);
    expect(hosted.available()).toBe(n < 10);
    expect(hosted.reserve()).toBe(n < 10);
  }
});
