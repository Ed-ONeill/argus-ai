import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/reference/prices/route";
import { normalizeEodhdEod } from "../normalize/eodhdPrices";
import { fetchSeries, seriesTiming } from "../hooks/useSeries";
import { DAY_CACHE_MS, RETRY_MS } from "../dailyClose";

const { getUser, provider } = vi.hoisted(() => ({ getUser: vi.fn(), provider: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: () => ({ auth: { getUser } }) }));
vi.mock("@/lib/platform/wiring", () => ({ ensureProvidersWired: () => ({fetchDomain: provider}) }));

const at = (time: string) => vi.setSystemTime(new Date("2026-12-14T" + time + "Z"));
function request(symbol: string) {
  return GET(new Request("http://localhost/api/reference/prices?symbol=" + symbol));
}
const read = async (symbol: string) => (await request(symbol)).json();
function supply(date: string) {
  provider.mockImplementationOnce(async (_: string, {symbol}: {symbol:string}) => ({
    data: normalizeEodhdEod([{date, close: 100}], symbol, "US", new Date().toISOString()), absent:false,
  }));
}

beforeEach(() => {
  vi.useFakeTimers();
  at("20:45");
  getUser.mockResolvedValue({data:{user:{id:expect.getState().currentTestName}}});
  provider.mockResolvedValue({absent:true, data:null, reason:"unavailable"});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
  vi.useRealTimers();
});

describe("paid daily price refresh", () => {
  it("updates the label for free at close and reads again when the bar is due", async () => {
    supply("2026-12-11");
    const first = await read("SPY");
    expect(first.quality.closeState).toBe("previous");
    expect(first.refreshAt).toBe(Date.parse("2026-12-14T21:00Z"));
    const state = { data:first, dataUpdatedAt:Date.now(), status:"success" };
    expect(seriesTiming.staleTime({state})).toBe(900000);
    at("20:59");
    expect(seriesTiming.refetchInterval({state})).toBe(60000);
    at("21:00");
    expect(await read("SPY")).toMatchObject({
      cacheHit:true, quality:{closeState:"awaiting"}, refreshAt:Date.parse("2026-12-14T21:15Z"),
    });
    expect(provider).toHaveBeenCalledTimes(1);
    expect(getUser).toHaveBeenCalledTimes(1);
    at("21:15");
    supply("2026-12-14");
    const published = await read("SPY");
    expect(published.quality).toEqual(published.series.quality);
    expect(published.quality.closeState).toBe("latest");
    expect(published.refreshAt).toBe(Date.now() + DAY_CACHE_MS);
    expect(provider).toHaveBeenCalledTimes(2);
    expect(getUser).toHaveBeenCalledTimes(2);
  });

  it("labels an overdue bar and limits extra paid retries", async () => {
    at("21:16");
    for (let i = 0; i < 3; i++) {
      supply("2026-12-11");
      const data = await read("TLT");
      expect(data).toMatchObject({stale:true, quality:{closeState:"late", freshness:"stale"}});
      expect(data.refreshAt).toBe(Date.now() + (i < 2 ? RETRY_MS : DAY_CACHE_MS));
      expect((await read("TLT")).cacheHit).toBe(true);
      vi.advanceTimersByTime(RETRY_MS);
    }
    expect(provider).toHaveBeenCalledTimes(3);
  });

  it("never rolls back a close, hides failed refreshes or extends fallback life", async () => {
    at("21:30");
    supply("2026-12-14");
    await read("USO");
    vi.advanceTimersByTime(DAY_CACHE_MS);
    supply("2026-12-11");
    const old = await read("USO");
    expect(old).toMatchObject({stale:true, quality:{grade:"STALE", closeState:"fallback"}});
    expect(old.series.points[0].t).toBe("2026-12-14");
    expect((await read("USO")).quality).toEqual(old.quality);
    expect(provider).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(3 * DAY_CACHE_MS - 1000);
    expect((await read("USO")).quality.closeState).toBe("fallback");
    vi.advanceTimersByTime(1000);
    expect(await read("USO")).toMatchObject({absent:true, series:null});
  });

  it("keeps authentication and quota gates on misses", async () => {
    getUser.mockResolvedValueOnce({data:{user:null}});
    expect((await request("QQQ")).status).toBe(401);
    expect(provider).not.toHaveBeenCalled();
    for (let i=0; i<80; i++) await request("EMPTY" + i);
    expect((await request("QQQ")).status).toBe(429);
    expect(provider).toHaveBeenCalledTimes(80);
  });
  it("shares one paid read across simultaneous authenticated requests", async () => {
    supply("2026-12-11");
    const responses = await Promise.all([read("XLK"), read("XLK"), read("XLK")]);
    expect(provider).toHaveBeenCalledTimes(1);
    expect(responses.every(res => res.quality.closeState === "previous")).toBe(true);
  });
  it("bounds the refresh interval even when the client clock is ahead", async () => {
    const checkedAt = Date.now() - 3_600_000;
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({checkedAt, refreshAt:checkedAt + 60_000})));
    const data = await fetchSeries("SPY", {});
    expect(data.refreshAt).toBe(Date.now() + 60_000);
  });
  it("backs off after client network errors", () => {
    expect(seriesTiming.refetchInterval({state:{dataUpdatedAt:Date.now(),status:"error"}})).toBe(RETRY_MS);
  });
});
