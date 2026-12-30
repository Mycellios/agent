import { ARTIFACT_NAME_MAX_LENGTH, ATTACHMENT_MAX_COUNT } from "@mycellios/contracts";
import { describe, expect, it } from "vitest";
import { selectAttachments } from "./attachment-selection";

function file(name: string, size = 2, type = "application/octet-stream") {
  return new File([new Uint8Array(size)], name, { type, lastModified: 1200 });
}

describe("selectAttachments", () => {
  it("keeps valid files on both sides of an oversized one, including unknown formats", () => {
    const first = file("first.txt");
    const last = file("budget.custom");
    const { accepted, notice } = selectAttachments([first, file("large.pdf", 6), last], 0, 5);
    expect(accepted).toEqual([first, last]);
    expect(notice).toMatchObject({
      accepted: 2,
      skipped: [{ name: "large.pdf", reason: "size" }],
      maxBytes: 5,
    });
  });

  it("counts only accepted files towards the remaining slots", () => {
    const only = file("fits", 5);
    const { accepted, notice } = selectAttachments(
      [file("empty", 0), only, file("extra")],
      ATTACHMENT_MAX_COUNT - 1,
      5,
    );
    expect(accepted).toEqual([only]);
    expect(notice?.skipped).toEqual([
      { name: "empty", reason: "empty" },
      { name: "extra", reason: "count" },
    ]);
  });

  it("rejects names outside the upload contract without losing other files", () => {
    const max = "a".repeat(ARTIFACT_NAME_MAX_LENGTH);
    const { accepted, notice } = selectAttachments([file(max), file(`${max}a`), file("")], 0, 5);
    expect(accepted.map((item) => item.name)).toEqual([max]);
    expect(notice?.skipped.map((item) => item.reason)).toEqual(["name", "name"]);
  });

  it("gives large JPEG and PNG files a chance to shrink, preserving animated originals", () => {
    const photo = file("photo.jpg", 8, "image/jpeg");
    const diagram = file("diagram.png", 9, "image/png");
    const animation = file("animation.webp", 10, "image/webp");
    const { accepted, notice } = selectAttachments([photo, animation, diagram], 0, 5);
    expect(accepted).toEqual([photo, diagram]);
    expect(notice?.skipped).toEqual([{ name: "animation.webp", reason: "size" }]);
  });

  it("honours the separate task limit and does not promise compression for raw uploads", () => {
    const { accepted, notice } = selectAttachments(
      [file("large.jpg", 10, "image/jpeg"), file("one"), file("two")],
      9,
      5,
      { maxCount: 10, prepareImages: false },
    );
    expect(accepted.map((item) => item.name)).toEqual(["one"]);
    expect(notice?.skipped.map((item) => item.reason)).toEqual(["size", "count"]);
  });

  it("clears the hint for a clean batch and explains a complete rejection", () => {
    const valid = file("one");
    expect(selectAttachments([valid], 0, 5).notice).toBeNull();
    expect(selectAttachments([valid], ATTACHMENT_MAX_COUNT, 5)).toMatchObject({
      accepted: [],
      notice: { accepted: 0, skipped: [{ name: "one", reason: "count" }] },
    });
  });
});
