import { calendarEnd, usSessionClock, usTradingDay } from "../marketSession";
import type { DataQuality } from "./quality";
import type { PriceSeries } from "./types/prices";

type State = NonNullable<DataQuality["closeState"]>;
export const DAY_CACHE_MS = 6 * 60 * 60_000;
export const RETRY_MS = 15 * 60_000;
// NYSE/Nasdaq EOD publication window. Applies to the US equity/ETF universe.
// https://eodhd.com/financial-apis/api-for-historical-data-and-volumes
const PUBLICATION_MS = 15 * 60_000;

export function validDay(date: string) {
  return /^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(Date.parse(date))
    && new Date(date).toISOString().slice(0, 10) === date;
}

interface Window {
  through: string;
  expected?: string;
  state: State;
  nextCheck?: number; // re-label without a paid request
  nextFetch?: number; // invalidate pre-publication cache
}

export function dailyWindow(exchange: string, now: number, to?: string): Window {
  const utcDay = new Date(now).toISOString().slice(0, 10);
  const midnight = Date.parse(utcDay);
  let window: Window;
  if (exchange === "US") {
    const { today, day, closeAt, previous } = usSessionClock(new Date(now));
    const due = closeAt + PUBLICATION_MS;
    const ended = day && now >= closeAt;
    const through = ended ? today : previous;
    if (today < "2026-01-01" || today > calendarEnd) {
      window = { through, state: "unverified" };
    } else {
      window = {
        through, expected: day && now >= due ? today : previous,
        state: !day ? "closed" : !ended ? "previous" : now < due ? "awaiting" : "latest",
        nextCheck: day && !ended ? closeAt : undefined,
        nextFetch: day && now < due ? due : undefined,
      };
    }
  } else {
    // A current UTC day can be partial on /eod. Do not impose US sessions
    // on crypto or claim timeliness for an exchange without a calendar.
    const prior = new Date(midnight - 1).toISOString().slice(0, 10);
    window = exchange === "CC"
      ? { through: prior, expected: prior, state: "latest", nextFetch: midnight + 86_400_000 }
      : { through: exchange === "FOREX" ? prior : utcDay, state: "unverified" };
  }
  if (to && validDay(to) && to < window.through) {
    return { through: to, state: "historical" };
  }
  return window;
}

export function validBar(date: string, exchange: string, window: Window) {
  return validDay(date) && date <= window.through && (exchange !== "US" || usTradingDay(date));
}

export function closeQuality(asOf: string, window: Window, now: number, failed = false): DataQuality {
  const date = asOf.slice(0, 10);
  const closeState = failed ? "fallback"
    : window.expected && date < window.expected ? "late"
    : window.state === "awaiting" && date === window.through ? "latest" : window.state;
  return {
    source: "eodhd", updatedAt: asOf, grade: failed ? "STALE" : "DELAYED",
    // Age of the date key for compatibility. Never used as publication latency.
    delayMs: Math.max(0, now - Date.parse(asOf)),
    freshness: failed || closeState === "late" ? "stale" : "delayed", closeState,
  };
}

const labels: Record<State, string> = {
  previous: "Previous close", latest: "Latest close", closed: "Last trading session",
  awaiting: "Awaiting new close", historical: "Historical close", unverified: "Dated close",
  late: "Stale close", fallback: "Stale · refresh failed",
};

export function closeLabel(quality: DataQuality) {
  return quality.closeState ? labels[quality.closeState] : undefined;
}

export function describeClose(series: PriceSeries | null) {
  if (!series) return "Close unavailable";
  const label = closeLabel(series.quality) ?? (series.quality.freshness === "stale" ? "Stale close" : "Daily close");
  return label + " · " + series.asOf.slice(0, 10);
}
