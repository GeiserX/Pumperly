import { describe, expect, it } from "vitest";
import { moveItem } from "./reorder";

describe("moveItem", () => {
  const list = ["a", "b", "c", "d"] as const;

  it("moves an item forward", () => {
    expect(moveItem(list, 0, 2)).toEqual(["b", "c", "a", "d"]);
  });

  it("moves an item backward", () => {
    expect(moveItem(list, 3, 1)).toEqual(["a", "d", "b", "c"]);
  });

  it("moves the last item to the front", () => {
    expect(moveItem(list, 3, 0)).toEqual(["d", "a", "b", "c"]);
  });

  it.each([[1, 1], [-1, 2], [0, 4]])("returns an unchanged copy for %i → %i", (from, to) => {
    const result = moveItem(list, from, to);
    expect(result).toEqual(list);
    expect(result).not.toBe(list);
  });
});
