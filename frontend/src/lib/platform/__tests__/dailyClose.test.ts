import { describe, expect, it } from "vitest";
import { normalizeEodhdEod } from "../normalize/eodhdPrices";
import { isLive } from "../quality";
import { qualityBadge } from "../chart/presentation";
import { describeClose, dailyWindow } from "../dailyClose";
import { etfObservation, buildMarketBrief } from "../../marketBrief";
import { verifiedIndustryQuote } from "../../industryTape";

function bar(date: string, now: string, exchange = "US", to?: string) {
  return normalizeEodhdEod([{ date, close: 54 }], "SPY", exchange, now, to);
}
describe("daily closes reflect the last complete trading session", () => {
  it.each([
    ["2026-12-14", "2026-12-14T23:54Z", "latest"],
    ["2026-12-14", "2026-12-14T21:01Z", "latest"],
    ["2026-12-11", "2026-12-14T20:59Z", "previous"],
    ["2026-12-11", "2026-12-14T21:14:59Z", "awaiting"],
    ["2026-12-11", "2026-12-14T21:15Z", "late"],
    ["2026-12-11", "2026-12-12T12:30Z", "closed"],
    ["2026-12-10", "2026-12-13T12:30Z", "late"],
    ["2026-12-24", "2026-12-25T16:30Z", "closed"],
    ["2026-12-23", "2026-12-24T18:08Z", "awaiting"],
    ["2026-12-23", "2026-12-24T18:15Z", "late"],
    ["2027-03-12", "2027-03-15T20:10Z", "awaiting"],
    ["2027-03-25", "2027-03-26T18:30Z", "closed"],
    ["2028-06-30", "2028-07-03T17:15Z", "late"],
    ["2028-07-03", "2028-07-04T22:00Z", "closed"],
    ["2028-12-29", "2029-01-02T22:00Z", "unverified"],
  ])("%s at %s is %s", (date, now, state) => {
    const series = bar(date, now)!;
    expect(series.quality.closeState).toBe(state);
    expect(series.quality.freshness).toBe(state === "late" ? "stale" : "delayed");
    expect(describeClose(series)).toContain(date);
    expect(isLive(series.quality)).toBe(false);
    expect(qualityBadge(series.quality)?.live).toBe(false);
  });
  it("rejects invalid, incomplete, non-session and future data", () => {
    const time = "2026-12-14T20:30Z";
    for (const date of ["2026-12-14", "2026-12-15", "2026-12-13", "2026-11-26", "2026-02-30", "invalid"]) {
      expect(bar(date, time)).toBeNull();
    }
    expect(bar("2026-12-11", "invalid")).toBeNull();
    expect(normalizeEodhdEod([{date: "2026-12-11", close: null}], "SPY", "US", time)).toBeNull();
  });
  it("treats an explicitly bounded history as history", () => {
    const s = bar("2026-12-11", "2026-12-15T17:30Z", "US", "2026-12-11")!;
    expect(s.quality.closeState).toBe("historical");
    expect(bar("2026-12-14", "2026-12-15T17:30Z", "US", "2026-12-11")).toBeNull();
  });
  it("does not apply the US calendar to other instruments", () => {
    const time = "2026-12-14T01:00Z";
    expect(bar("2026-12-14", time, "CC")).toBeNull();
    expect(bar("2026-12-14", time, "FOREX")).toBeNull();
    expect(bar("2026-12-13", time, "CC")?.quality.closeState).toBe("latest");
    expect(bar("2026-12-12", time, "CC")?.quality.closeState).toBe("late");
    expect(bar("2026-12-11", time, "LSE")?.quality.closeState).toBe("unverified");
    expect(dailyWindow("CC", Date.parse(time)).nextFetch).toBe(Date.parse("2026-12-15T00:00Z"));
  });
  it("uses a consistent date and move in ETF summaries, charts and industry tapes", () => {
    const s = normalizeEodhdEod([{date:"2026-12-11", close:100}, {date:"2026-12-14", close:101}],
      "SPY", "US", "2026-12-14T23:54Z")!;
    const index = etfObservation(s, "SPY", "SPY");
    const expected = { asOf:"2026-12-14", stale:false, status:"Latest close", pct:1 };
    expect(index).toMatchObject(expected);
    expect(verifiedIndustryQuote("SPY", s)).toMatchObject(expected);
    expect(qualityBadge(s.quality)?.label).toBe("Latest close");
    const brief = buildMarketBrief({ index, rates:null, oil:null, topStory:null, sessionLabel:null, live:true });
    expect(brief).toContain("SPY +1.0% (2026-12-14, latest close)");
  });
});
