// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { MarketPulse } from "@/components/brief/MarketPulse";
import { MarketSummary } from "@/components/brief/MarketSummary";
import { MarketLandscape } from "@/components/feed/MarketLandscape";
import { normalizeEodhdEod } from "@/lib/platform/normalize/eodhdPrices";

const { useSeries } = vi.hoisted(() => ({ useSeries: vi.fn() }));
vi.mock("@/lib/platform/hooks/useSeries", () => ({ useSeries }));
vi.mock("@/lib/platform/chart", () => ({ ArgusChart: () => null }));
afterEach(cleanup);

it.each([
  ["2026-12-14T20:30Z", "Previous close"],
  ["2026-12-14T21:10Z", "Awaiting new close"],
  ["2026-12-14T21:16Z", "Stale close"],
  ["2026-12-12T18:00Z", "Last trading session"],
])("Home and Feed show the same SPY session and status at %s", (now, label) => {
  const spy = normalizeEodhdEod([{date:"2026-12-10",close:100},{date:"2026-12-11",close:101}], "SPY", "US", now);
  useSeries.mockImplementation((symbol: string) => ({series:symbol === "SPY" ? spy : null}));
  render(<>
    <MarketPulse />
    <MarketSummary live={true} sessionLabel="Open" />
    <MarketLandscape feed={undefined} onFocus={() => undefined} />
  </>);
  expect(screen.getAllByText(label)).toHaveLength(2);
  expect(screen.getByText("Session · 2026-12-11")).toBeTruthy();
  expect(screen.getByText("Dec 11")).toBeTruthy();
  expect(screen.getByLabelText("Market summary").textContent).toContain("+1.0% (2026-12-11, " + label.toLowerCase() + ")");
  expect(screen.getByText("+1.0%")).toBeTruthy();
  expect(screen.queryByText(/live quote/i)).toBeNull();
});
