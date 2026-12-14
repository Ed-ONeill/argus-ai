import type { MarketEvent } from "./types";

// A narrow discovery filter. Publisher quality and stored rankings are untouched.
// Always preserve named issuers, filings, multi-label coverage and policy/macro events.
export function otherReporting(event: MarketEvent) {
  if (event.event_type !== "market_event" || event.companies_direct?.length || event.source_count > 1 ||
      event.evidence?.some(r => r.kind !== "news")) return false;
  const title = event.title;
  if (/\b(earnings|revenue|tariff|inflation|rates?|regulator|shares?|stock|ipo|bonds?|securities|fed|bankruptcy|tender|dividend|merger|acquisition|liability|fraud|insider trading|corporate)\b/i.test(title)) return false;
  return /^(?:call for entries\b|play (?:connections|crossword|sudoku)\b)/i.test(title) ||
    (/\bmy (?:wife|husband|partner|sister|parents)\b/i.test(title) && /\b(?:estate|air miles|free money|afford it)\b/i.test(title)) ||
    (/\b(?:subway|murder|manslaughter)\b/i.test(title) && /\b(?:plea|pleads?|pleaded|pled|guilty|sentenced)\b/i.test(title));
}

export function marketStories(events: MarketEvent[]) {
  return events.filter(e => !otherReporting(e)).sort((a, b) => (b.editorial_score ?? 0) - (a.editorial_score ?? 0));
}
