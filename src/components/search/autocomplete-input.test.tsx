import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createRef, useState } from "react";
import { AutocompleteInput, type AutocompleteRef } from "./autocomplete-input";
import type { PhotonResult } from "@/lib/photon";

vi.mock("@/lib/i18n", () => ({ useI18n: () => ({ t: (k: string) => k }) }));

const RESULT: PhotonResult = {
  name: "Madrid",
  city: "Madrid",
  state: "Comunidad de Madrid",
  coordinates: [-3.7, 40.4],
} as PhotonResult;

// Controlled wrapper mirroring how SearchPanel drives the input: onSelect feeds
// the formatted label back into `value` (as handleDestSelect/handleOriginSelect do).
function Harness({
  mapCenter,
  withLocation,
  onLocationSelect,
  onSelect,
}: {
  mapCenter?: [number, number];
  withLocation?: boolean;
  onLocationSelect?: () => void;
  onSelect?: (r: PhotonResult) => void;
}) {
  const [value, setValue] = useState("");
  return (
    <AutocompleteInput
      mapCenter={mapCenter}
      placeholder="dest"
      value={value}
      onChange={setValue}
      onSelect={(r) => {
        setValue(`${r.name}, ${r.city}`);
        onSelect?.(r);
      }}
      {...(withLocation
        ? { locationLabel: "My location", onLocationSelect: onLocationSelect ?? (() => {}) }
        : {})}
    />
  );
}

describe("AutocompleteInput — dropdown closes on selection", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => [RESULT] }));
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("limits the map centre sent for suggestions to one decimal place", async () => {
    render(<Harness mapCenter={[-3.77654, 40.41234]} />);
    await userEvent.setup().type(screen.getByPlaceholderText("dest"), "Mad");
    await screen.findByText("Madrid");
    const params = new URL(String(vi.mocked(fetch).mock.calls[0][0]), window.location.href).searchParams;
    expect(params.get("lon")).toBe("-3.8");
    expect(params.get("lat")).toBe("40.4");
  });

  // user-event drives real pointer + focus semantics, so it exercises the
  // onMouseDown preventDefault (which keeps focus on the input) — the regression
  // surface fireEvent cannot reach.
  it("selects My location with ArrowDown and Enter on an empty origin", async () => {
    const user = userEvent.setup();
    const onLocationSelect = vi.fn();
    render(<Harness withLocation onLocationSelect={onLocationSelect} />);
    await user.click(screen.getByPlaceholderText("dest"));
    await user.keyboard("{ArrowDown}{Enter}");
    expect(onLocationSelect).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("My location")).not.toBeInTheDocument();
  });

  it("leaves navigation and confirmation to the IME during composition", async () => {
    const user = userEvent.setup();
    const onLocationSelect = vi.fn();
    render(<Harness withLocation onLocationSelect={onLocationSelect} />);
    const input = screen.getByPlaceholderText("dest");
    await user.type(input, "あ");
    fireEvent.keyDown(input, { key: "ArrowDown", isComposing: true });
    fireEvent.keyDown(input, { key: "Enter", isComposing: true });
    expect(onLocationSelect).not.toHaveBeenCalled();
    expect(input).toHaveFocus();
    expect(screen.queryByRole("option", { selected: true })).toBeNull();
    await user.keyboard("{ArrowDown}");
    expect(fireEvent.keyDown(input, { key: "Enter", isComposing: true })).toBe(true);
    expect(onLocationSelect).not.toHaveBeenCalled();
    await user.keyboard("{Enter}");
    expect(onLocationSelect).toHaveBeenCalledTimes(1);
  });

  it("navigates between My location and results and closes both on selection", async () => {
    const user = userEvent.setup();
    const onLocationSelect = vi.fn();
    const onSelect = vi.fn();
    render(<Harness withLocation onLocationSelect={onLocationSelect} onSelect={onSelect} />);
    await user.type(screen.getByPlaceholderText("dest"), "Mad");
    await screen.findByText("Madrid");
    await user.keyboard("{ArrowDown}{ArrowDown}");
    expect(screen.getByRole("option", { selected: true })).toHaveTextContent("Madrid");
    expect(screen.getByRole("option", { selected: true })).toHaveClass("bg-emerald-50");
    await user.keyboard("{ArrowUp}");
    expect(screen.getByRole("option", { selected: true })).toHaveTextContent("My location");
    expect(screen.getByRole("option", { selected: true })).toHaveClass("bg-emerald-50");
    await user.keyboard("{Enter}");
    expect(onLocationSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).not.toHaveBeenCalled();
    expect(screen.queryByText("Madrid")).not.toBeInTheDocument();
  });

  it("dismisses suggestions after clicking My location", async () => {
    const user = userEvent.setup();
    render(<Harness withLocation />);
    await user.type(screen.getByPlaceholderText("dest"), "Mad");
    await screen.findByText("Madrid");
    await user.click(screen.getByText("My location"));
    expect(screen.queryByText("Madrid")).not.toBeInTheDocument();
  });

  it("does not accept a highlighted result after the query changes", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(<Harness onSelect={onSelect} />);
    await user.type(screen.getByPlaceholderText("dest"), "Mad");
    await screen.findByText("Madrid");
    await user.keyboard("{ArrowDown}x{Enter}");
    expect(onSelect).not.toHaveBeenCalled();
    expect(screen.queryByText("Madrid")).not.toBeInTheDocument();
  });

  it("hides the suggestion list after a result is picked (destination)", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(<Harness onSelect={onSelect} />);
    const input = screen.getByPlaceholderText("dest");

    await user.type(input, "Mad");
    const option = await screen.findByText("Madrid", {}, { timeout: 2000 });

    await user.click(option);
    expect(onSelect).toHaveBeenCalledTimes(1);

    await waitFor(() => {
      expect(screen.queryByText("Comunidad de Madrid")).not.toBeInTheDocument();
    });
  });

  it("hides the suggestion list after a result is picked (origin with My location)", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(<Harness withLocation onSelect={onSelect} />);
    const input = screen.getByPlaceholderText("dest");

    await user.type(input, "Mad");
    const option = await screen.findByText("Madrid", {}, { timeout: 2000 });

    await user.click(option);
    expect(onSelect).toHaveBeenCalledTimes(1);

    // Neither the geocoded suggestion nor the "My location" row should remain
    // (the input stays focused due to preventDefault, so the location branch
    // must NOT re-open once a value is set).
    await waitFor(() => {
      expect(screen.queryByText("Comunidad de Madrid")).not.toBeInTheDocument();
      expect(screen.queryByText("My location")).not.toBeInTheDocument();
    });
  });
});

function place(name: string, city: string | null, state: string | null, lon = 1, lat = 2): PhotonResult {
  return { name, city, state, country: "Spain", coordinates: [lon, lat] };
}

function okResponse(data: PhotonResult[]) {
  return { ok: true, status: 200, json: async () => data };
}

describe("AutocompleteInput — failed, empty and slow searches", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("says the search failed and offers Retry when the request is rejected", async () => {
    const fetchMock = vi.fn().mockRejectedValueOnce(new TypeError("Failed to fetch"));
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    render(<Harness />);
    await user.type(screen.getByPlaceholderText("dest"), "Town A");

    expect(await screen.findByText("search.failed", {}, { timeout: 2000 })).toBeInTheDocument();
    expect(screen.queryByText("search.noResults")).not.toBeInTheDocument();

    // Retry after the network is back lists the place.
    fetchMock.mockResolvedValueOnce(okResponse([place("Town A", null, "Region A")]));
    await user.click(screen.getByRole("button", { name: "search.retry" }));
    expect(await screen.findByText("Town A", { selector: "span" })).toBeInTheDocument();
    expect(screen.queryByText("search.failed")).not.toBeInTheDocument();
  });

  it("returns focus to the input so keyboard Retry can show suggestions", async () => {
    vi.stubGlobal("fetch", vi.fn()
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce(okResponse([place("Town A", null, null)])));
    const user = userEvent.setup();
    render(<Harness />);
    const input = screen.getByRole("combobox");
    await user.type(input, "Tow");
    const retry = await screen.findByRole("button", { name: "search.retry" });
    await user.tab();
    expect(retry).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(await screen.findByRole("option")).toHaveTextContent("Town A");
    expect(input).toHaveFocus();
  });

  it("says the search failed when the server answers 500", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status: 500, json: async () => ({}) }));
    const user = userEvent.setup();
    render(<Harness />);
    await user.type(screen.getByPlaceholderText("dest"), "Town A");

    expect(await screen.findByText("search.failed", {}, { timeout: 2000 })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "search.retry" })).toBeInTheDocument();
    expect(screen.queryByText("search.noResults")).not.toBeInTheDocument();
  });

  it("says no results only for a real empty answer", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(okResponse([])));
    const user = userEvent.setup();
    render(<Harness />);
    await user.type(screen.getByPlaceholderText("dest"), "Qqqq");

    expect(await screen.findByText("search.noResults", {}, { timeout: 2000 })).toBeInTheDocument();
    expect(screen.queryByText("search.failed")).not.toBeInTheDocument();
  });

  it("shows a searching cue while a request is slow", async () => {
    let resolve: (v: unknown) => void = () => {};
    vi.stubGlobal("fetch", vi.fn().mockReturnValue(new Promise((r) => { resolve = r; })));
    const user = userEvent.setup();
    render(<Harness />);
    await user.type(screen.getByPlaceholderText("dest"), "Town A");

    expect(await screen.findByText("search.searching", {}, { timeout: 2000 })).toBeInTheDocument();
    resolve(okResponse([place("Town A", null, "Region A")]));
    await waitFor(() => expect(screen.queryByText("search.searching")).not.toBeInTheDocument());
  });
});

describe("AutocompleteInput — duplicate rows", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("lists identical places once", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(okResponse([
      place("City A", null, "Region A", 1, 1),
      place("City A", null, "Region A", 2, 2),
      place("City A", null, "Region A", 3, 3),
      place("City A Airport", "City A", "Region A", 4, 4),
    ])));
    const user = userEvent.setup();
    render(<Harness />);
    await user.type(screen.getByPlaceholderText("dest"), "City A");

    await screen.findByText("City A Airport", {}, { timeout: 2000 });
    expect(screen.getAllByRole("option")).toHaveLength(2);
  });
});

describe("AutocompleteInput — Enter picks only a matching place", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("does not pick an unrelated top suggestion and asks to pick one", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(okResponse([
      place("Museum B", "City B", "Region B"),
      place("Gate C", "City B", "Region B"),
    ])));
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(<Harness onSelect={onSelect} />);
    const input = screen.getByPlaceholderText("dest");
    await user.type(input, "Alcala de Enares");
    await screen.findByText("Museum B", {}, { timeout: 2000 });

    await user.keyboard("{Enter}");
    expect(onSelect).not.toHaveBeenCalled();
    const hint = screen.getByRole("status");
    expect(hint).toHaveTextContent("search.pickSuggestion");
    expect(screen.getByRole("listbox")).not.toContainElement(hint);
    expect(screen.getByText("Museum B")).toBeInTheDocument();
  });

  it("picks the top suggestion when its name matches the typed text without accents", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(okResponse([
      place("València", null, "Comunitat Valenciana"),
      place("Valence", null, "Region C"),
    ])));
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(<Harness onSelect={onSelect} />);
    await user.type(screen.getByPlaceholderText("dest"), "Valencia");
    await screen.findByText("Valence", {}, { timeout: 2000 });

    await user.keyboard("{Enter}");
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect.mock.calls[0][0].name).toBe("València");
  });

  it("imperative geocode returns null for an unrelated top hit and a match otherwise", async () => {
    const fetchMock = vi.fn().mockResolvedValue(okResponse([place("Museum B", "City B", "Region B")]));
    vi.stubGlobal("fetch", fetchMock);
    const ref = createRef<AutocompleteRef>();
    render(<AutocompleteInput ref={ref} placeholder="dest" value="" onChange={() => {}} onSelect={() => {}} />);

    let got: PhotonResult | null = null;
    await act(async () => { got = await ref.current!.geocode("Alcala de Enares"); });
    expect(got).toBeNull();

    fetchMock.mockResolvedValue(okResponse([place("València", null, "Comunitat Valenciana")]));
    await act(async () => { got = await ref.current!.geocode("valencia"); });
    expect(got).not.toBeNull();
  });
});

describe("AutocompleteInput — keyboard closes after a pick", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("blurs the input once a place is picked", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(okResponse([RESULT])));
    const user = userEvent.setup();
    render(<Harness />);
    const input = screen.getByPlaceholderText("dest");
    await user.type(input, "Mad");
    await user.click(await screen.findByText("Madrid", {}, { timeout: 2000 }));

    expect(document.activeElement).not.toBe(input);
  });
});

// Mirrors SearchPanel: Return with the list closed runs the parent's handler,
// which calls the imperative geocode() of the same input.
function EnterHarness({ onMatch }: { onMatch?: (r: PhotonResult) => void }) {
  const [value, setValue] = useState("");
  const ref = createRef<AutocompleteRef>();
  return (
    <AutocompleteInput
      ref={ref}
      placeholder="dest"
      value={value}
      onChange={setValue}
      onSelect={() => {}}
      onEnter={async () => {
        const r = await ref.current?.geocode(value);
        if (r) onMatch?.(r);
      }}
    />
  );
}

function deferredFetch() {
  const calls: { resolve: (v: unknown) => void; reject: (e: unknown) => void }[] = [];
  const fn = vi.fn(() => new Promise((resolve, reject) => { calls.push({ resolve, reject }); }));
  return { fn, calls };
}

describe("AutocompleteInput — Return while a search is still running", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("clears the searching cue and closes the keyboard when Return finds the place", async () => {
    const { fn, calls } = deferredFetch();
    vi.stubGlobal("fetch", fn);
    const user = userEvent.setup();
    const onMatch = vi.fn();
    render(<EnterHarness onMatch={onMatch} />);
    const input = screen.getByPlaceholderText("dest");
    await user.type(input, "Town A");
    expect(await screen.findByText("search.searching", {}, { timeout: 2000 })).toBeInTheDocument();

    await user.keyboard("{Enter}");
    await waitFor(() => expect(calls).toHaveLength(2));
    await act(async () => {
      calls[1].resolve(okResponse([place("Town A", null, "Region A")]));
      calls[0].resolve(okResponse([place("Town A", null, "Region A")]));
    });

    await waitFor(() => expect(onMatch).toHaveBeenCalledTimes(1));
    expect(screen.queryByText("search.searching")).not.toBeInTheDocument();
    expect(document.activeElement).not.toBe(input);
  });

  it("shows the searching cue while a Return search is slow", async () => {
    const { fn } = deferredFetch();
    vi.stubGlobal("fetch", fn);
    const user = userEvent.setup();
    render(<EnterHarness />);
    // Return lands before the 300 ms debounce, so only the Return search runs.
    await user.type(screen.getByPlaceholderText("dest"), "Town A{Enter}");

    await act(async () => { await new Promise((r) => setTimeout(r, 1000)); });
    expect(fn).toHaveBeenCalledTimes(1);
    expect(screen.getByText("search.searching")).toBeInTheDocument();
  });

  it("shows the failure with Retry when the Return search fails", async () => {
    const { fn, calls } = deferredFetch();
    vi.stubGlobal("fetch", fn);
    const user = userEvent.setup();
    render(<EnterHarness />);
    await user.type(screen.getByPlaceholderText("dest"), "Town A");
    expect(await screen.findByText("search.searching", {}, { timeout: 2000 })).toBeInTheDocument();

    await user.keyboard("{Enter}");
    await waitFor(() => expect(calls).toHaveLength(2));
    await act(async () => {
      calls[1].reject(new TypeError("Failed to fetch"));
      calls[0].reject(new TypeError("Failed to fetch"));
    });

    expect(await screen.findByText("search.failed")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "search.retry" })).toBeInTheDocument();
    expect(screen.queryByText("search.searching")).not.toBeInTheDocument();
  });
});

// Like SearchPanel: the parent owns the text, its × button clears it, and its
// Return handler calls the imperative geocode() of the same input.
function ClearHarness({
  initial = "",
  onGeocoded,
}: {
  initial?: string;
  onGeocoded?: (r: PhotonResult | null) => void;
}) {
  const [value, setValue] = useState(initial);
  const ref = createRef<AutocompleteRef>();
  return (
    <>
      <AutocompleteInput ref={ref} placeholder="dest" value={value} onChange={setValue} onSelect={() => {}} />
      <button type="button" onClick={() => setValue("")}>clear</button>
      <button type="button" onClick={() => setValue("Town B")}>swap</button>
      <button type="button" onClick={async () => onGeocoded?.((await ref.current?.geocode("Town A")) ?? null)}>
        go
      </button>
    </>
  );
}

describe("AutocompleteInput — focus changes", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("keeps suggestions after keyboard Done until an outside press", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(okResponse([place("Town A", null, null)])));
    const user = userEvent.setup();
    render(<Harness />);
    const input = screen.getByRole("combobox");
    await user.type(input, "Tow");
    await screen.findByRole("option");

    // Dismissing the on-screen keyboard blurs without a new focus target.
    act(() => input.blur());
    expect(screen.getByRole("option")).toHaveTextContent("Town A");
    await user.click(document.body);
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
  });

  it("closes on Tab and discards old suggestions when the parent swaps the text", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(okResponse([place("Town A", null, null)])));
    const user = userEvent.setup();
    render(<ClearHarness />);
    const input = screen.getByRole("combobox");
    await user.type(input, "Tow");
    await screen.findByRole("option");
    await user.tab();
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "swap" }));
    await user.click(input);
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    await user.keyboard("{ArrowDown}{Enter}");
    expect(input).toHaveValue("Town B");
  });

  it("waits for refocus before showing a response that arrives after Tab", async () => {
    const { fn, calls } = deferredFetch();
    vi.stubGlobal("fetch", fn);
    const user = userEvent.setup();
    render(<ClearHarness />);
    const input = screen.getByRole("combobox");
    await user.type(input, "Tow");
    await waitFor(() => expect(calls).toHaveLength(1));
    await user.tab();
    expect(input).not.toHaveFocus();
    await act(async () => { calls[0].resolve(okResponse([place("Town A", null, null)])); });

    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    await user.click(input);
    expect(screen.getByRole("option")).toHaveTextContent("Town A");
  });
});

describe("AutocompleteInput — late answers cannot jump ahead", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("a Return search answers null when the person typed something else before it came back", async () => {
    const { fn, calls } = deferredFetch();
    vi.stubGlobal("fetch", fn);
    const user = userEvent.setup();
    const onGeocoded = vi.fn();
    render(<ClearHarness onGeocoded={onGeocoded} />);

    await user.click(screen.getByRole("button", { name: "go" }));
    await waitFor(() => expect(calls).toHaveLength(1));
    // The person retypes before the slow answer for the old text arrives.
    await user.type(screen.getByPlaceholderText("dest"), "Town B");
    await act(async () => { calls[0].resolve(okResponse([place("Town A", null, "Region A")])); });

    await waitFor(() => expect(onGeocoded).toHaveBeenCalledTimes(1));
    expect(onGeocoded).toHaveBeenCalledWith(null);
  });

  it("a Return search answers null when the person adds a character to the text it was searching", async () => {
    const { fn, calls } = deferredFetch();
    vi.stubGlobal("fetch", fn);
    const user = userEvent.setup();
    const onGeocoded = vi.fn();
    render(<ClearHarness initial="Town A" onGeocoded={onGeocoded} />);
    const input = screen.getByPlaceholderText("dest");

    await user.click(screen.getByRole("button", { name: "go" }));
    await waitFor(() => expect(calls).toHaveLength(1));
    // The text stays 2+ characters, so only the keystroke itself makes the
    // Return search stale; the answer lands before the typed search starts.
    await user.type(input, "B");
    expect(input).toHaveValue("Town AB");
    await act(async () => { calls[0].resolve(okResponse([place("Town A", null, "Region A")])); });

    await waitFor(() => expect(onGeocoded).toHaveBeenCalledTimes(1));
    expect(onGeocoded).toHaveBeenCalledWith(null);
    expect(calls).toHaveLength(1);
  });

  it("keeps the list closed when the field is cleared while a search is in flight", async () => {
    const { fn, calls } = deferredFetch();
    vi.stubGlobal("fetch", fn);
    const user = userEvent.setup();
    render(<ClearHarness />);
    const input = screen.getByPlaceholderText("dest");

    await user.type(input, "Tow");
    await waitFor(() => expect(calls).toHaveLength(1));
    await user.click(screen.getByRole("button", { name: "clear" }));
    expect(input).toHaveValue("");
    await act(async () => { calls[0].resolve(okResponse([place("Town A", null, "Region A")])); });

    expect(screen.queryByText("Town A")).not.toBeInTheDocument();
    expect(screen.queryByRole("option")).not.toBeInTheDocument();
    expect(screen.queryByText("search.searching")).not.toBeInTheDocument();
  });

  it("does not start the pending search when the field is cleared before it runs", async () => {
    const { fn } = deferredFetch();
    vi.stubGlobal("fetch", fn);
    const user = userEvent.setup();
    render(<ClearHarness />);

    await user.type(screen.getByPlaceholderText("dest"), "Tow");
    await user.click(screen.getByRole("button", { name: "clear" }));
    await act(async () => { await new Promise((r) => setTimeout(r, 500)); });

    expect(fn).not.toHaveBeenCalled();
  });
});

describe("AutocompleteInput — no iOS zoom on focus", () => {
  // iOS zooms the page into a focused field under 16 px; a landscape phone is
  // wider than the `sm` breakpoint, so the field must stay text-base everywhere.
  it.each([false, true])("keeps the field at 16 px at every width (bare=%s)", (bare) => {
    render(
      <AutocompleteInput placeholder="dest" value="" onChange={() => {}} onSelect={() => {}} bare={bare} />,
    );
    const cls = screen.getByPlaceholderText("dest").className;
    expect(cls).toMatch(/(^| )text-base( |$)/);
    expect(cls).not.toMatch(/(^| )\w+:text-(xs|sm)( |$)/);
  });
});
