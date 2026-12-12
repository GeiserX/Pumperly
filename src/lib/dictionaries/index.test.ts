import { expect, it, vi } from "vitest";
import { loadDictionary } from "./index";

vi.mock("./fr", () => { throw new Error("Chunk unavailable"); });

it("loads the requested dictionary when available", async () => {
  expect((await loadDictionary("en"))["search.origin"]).toBe("Origin");
});

it("uses Spanish when the requested import fails", async () => {
  expect((await loadDictionary("fr"))["search.origin"]).toBe("Origen");
});

it("returns an empty dictionary when Spanish is unavailable too", async () => {
  vi.doMock("./es", () => { throw new Error("Offline"); });
  try {
    expect(await loadDictionary("fr")).toEqual({});
    expect(await loadDictionary("es")).toEqual({});
  } finally {
    vi.doUnmock("./es");
  }
});
