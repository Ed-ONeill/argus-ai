import type { FeedResponse, MarketEvent } from "./types";
import { headlineTickers } from "./eventSubject";
import { latestReportTime } from "./eventPresentation";
import { namedOrganizations } from "./reporting";

type Entry = { id: string; urls: string[] };

export function priorCoverage(value?: Record<string, unknown>): Entry[] | null {
  if (!Array.isArray(value?.coverage) || value.version !== 1) return null;
  return value.coverage.every(x => x && typeof x.id === "string" &&
    Array.isArray(x.urls) && x.urls.every((url: unknown) => typeof url === "string"))
    ? value.coverage as Entry[] : null;
}

function entry(event: MarketEvent): Entry {
  return { id: event.uid || event.id, urls: [...new Set((event.evidence ?? []).map(r => r.url).filter(Boolean))] };
}

// Keep a bounded record across rolling feed windows. Reappearing IDs and
// re-keyed stories with the same URLs are not fresh reports.
export function checkpoint(events: MarketEvent[], before: Entry[] | null) {
  const history = new Map<string, Entry>();
  for (const current of [...events.map(entry), ...(before ?? [])]) {
    const known = history.get(current.id);
    if (!known && history.size >= 80) continue;
    const urls = [...new Set([...(known?.urls ?? []), ...current.urls])].slice(0, 16);
    history.set(current.id, { id: current.id, urls });
  }
  return [...history.values()];
}

export function companyCoverage(feed: FeedResponse | undefined, name: string, organization: boolean, before: Entry[] | null) {
  const known = new Set(before?.flatMap(r => r.urls));
  const ids = new Set(before?.map(r => r.id));
  const matches = (feed?.events ?? []).filter(e => organization
    ? namedOrganizations(e).includes(name)
    : e.companies_direct?.includes(name));
  return matches.map(event => {
    const { id, urls } = entry(event);
    const headline = organization || headlineTickers(event).includes(name);
    const added = urls.filter(url => !known.has(url));
    const change = !before ? "Current coverage" : added.length ?
      ids.has(id) || added.length < urls.length ? "Additional reporting" : "New to this review"
      : urls.length ? "Previously recorded" : "No source link to compare";
    return { event, headline, change, added: before ? added : [], when: latestReportTime(event) };
  }).sort((a, b) => Number(b.headline) - Number(a.headline) ||
    Number(!!b.added.length) - Number(!!a.added.length) ||
    (Date.parse(b.when ?? "") || 0) - (Date.parse(a.when ?? "") || 0));
}

export function coverageState(feed?: FeedResponse, failed = false) {
  if (failed || !feed || !Array.isArray(feed.events) || !Number.isFinite(Date.parse(feed.generated_at))) return "Unavailable";
  if (feed.is_stale) return "Stale";
  if (Object.keys(feed.errors ?? {}).length) return "Partial";
  return "Available";
}
