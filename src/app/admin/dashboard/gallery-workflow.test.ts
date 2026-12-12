import { describe, expect, it, vi } from "vitest";
import type { AdminGalleryItem } from "@/lib/gallery";
import { moveToPosition, sourceFileError } from "./gallery-workflow";

function items() {
  return ["a", "b", "c", "d"].map(slug => ({ slug } as AdminGalleryItem));
}

describe("gallery ordering through existing guarded adjacent moves", () => {
  it.each([["d", 0, "up"], ["a", 3, "down"]] as const)("moves %s to %s sequentially", async (slug, target, direction) => {
    let current = items();
    const move = vi.fn(async (value: string, moveDirection: "up" | "down") => {
      const position = current.findIndex(item => item.slug === value);
      const next = [...current];
      const [item] = next.splice(position, 1);
      next.splice(position + (moveDirection === "up" ? -1 : 1), 0, item);
      current = next;
      return next;
    });
    const result = await moveToPosition(current, slug, target, move);
    expect(result[target].slug).toBe(slug);
    expect(move.mock.calls).toEqual(Array.from({ length: 3 }, () => [slug, direction]));
  });
  it("does not write for unchanged, missing or invalid destinations", async () => {
    const move = vi.fn();
    for (const [slug, target] of [["a", 0], ["missing", 1], ["a", -1], ["a", 4], ["a", NaN]] as const) {
      await moveToPosition(items(), slug, target, move);
    }
    expect(move).not.toHaveBeenCalled();
  });
  it("stops immediately after an uncertain response instead of retrying a non-idempotent move", async () => {
    const move = vi.fn().mockResolvedValueOnce([items()[0], items()[1], items()[3], items()[2]]).mockRejectedValueOnce(new Error("offline"));
    await expect(moveToPosition(items(), "d", 0, move)).rejects.toThrow("offline");
    expect(move).toHaveBeenCalledTimes(2);
  });
  it("bounds the work if concurrent edits or a stale server response prevents progress", async () => {
    const move = vi.fn().mockResolvedValue(items());
    await expect(moveToPosition(items(), "d", 0, move)).rejects.toThrow("gallery changed");
    expect(move).toHaveBeenCalledTimes(4);
  });
});

describe("upload preparation", () => {
  it("accepts MOV/MP4 including the 5 GiB boundary", () => {
    expect(sourceFileError({ name: "Master.MOV", size: 5 * 1024 ** 3 })).toBe("");
    expect(sourceFileError({ name: "clip.mp4", size: 1 })).toBe("");
  });
  it("rejects unsupported, empty and oversized sources before allocating an upload", () => {
    expect(sourceFileError({ name: "clip.webm", size: 1 })).toContain("MOV or MP4");
    expect(sourceFileError({ name: "clip.mov", size: 0 })).toContain("empty");
    expect(sourceFileError({ name: "clip.mp4", size: 5 * 1024 ** 3 + 1 })).toContain("exceeds");
  });
});
