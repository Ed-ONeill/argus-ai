import { describe, expect, it } from "vitest";
import { planAdaptiveHero } from "../adaptiveHero";
import { buildHero, buildEventView } from "../eventView";
import { buildEventDossier } from "../intel/dossier";
import { getLiveDevelopments } from "../sectorIntelligence";
import { getInfluentialEntities } from "../industryIntelligence";
import { buildSupport, buildBreakConditions } from "../workstationView";
import { etfWindowStart } from "../marketBrief";
import { buildDrawerView, type DrawerInputs } from "../drawerView";
import { buildTopStories } from "../topStories";
import { buildFeedStream } from "../feedStream";
import { otherReporting } from "../editorialSelection";
import { sourceArticle, namedOrganizations, nextCheck } from "../reporting";
import { companyCoverage, checkpoint, coverageState, priorCoverage } from "../watchReporting";
import { tickerInfo } from "../tickerMetadata";
import type { FeedResponse, MarketEvent } from "../types";
import type { IntelligenceProfile } from "../intelligenceProfile";
import type { IndustryConfig } from "../industryConfig";

const title = "Oracle’s  earnings — what comes next";
const report = { title, url: "https://example.org/oracle", source: "Wire", kind: "news", published: "2026-12-14T15:00:00Z" };
const article = { ...report, id: "a", snippet: "Google and Meta are partners.", published_ts: report.published, published: "6m ago", affected_entities: ["ORCL"] };
const base = { title, id: "e", uid: "stable", event_type: "earnings", evidence: [report], companies_direct: ["ORCL"],
  source_count: 1, theme_ids: [], editorial_score: 8, industries: [], companies: ["ORCL"] } as unknown as MarketEvent;
function feed(events: MarketEvent[] = [base]) {
  return { events, items: [{ ...article }], clusters: [{ id: "e", primary: { ...article }, related: [], cluster_score: 55 }], generated_at: report.published } as unknown as FeedResponse;
}

describe("IQ1 executive briefing", () => {
  it.each(["GOOGL,META,ORCL", "GOOGL,ORCL,META", "META,GOOGL,ORCL", "META,ORCL,GOOGL", "ORCL,GOOGL,META", "ORCL,META,GOOGL"])("charts the subject in any order %s", order => {
    const ev = { ...base, companies_direct: order.split(",") };
    expect(planAdaptiveHero(feed([ev])).instrument?.symbol).toBe("ORCL");
    expect(buildHero(ev).visualization).toMatchObject({ symbol: "ORCL" });
    expect(buildTopStories(feed([ev]))[0].companies).toEqual(order.split(","));
  });
  it("omits unsupported and ambiguous charts and shares the daily reference", () => {
    for (const companies_direct of [[], ["ORCL", "MSFT"], ["Unlisted firm"]]) {
      const ev = { ...base, title: "Microsoft and Oracle announce partnership", companies_direct };
      expect(planAdaptiveHero(feed([ev])).instrument).toBeNull();
      expect(buildHero(ev).visualization.kind).toBe("none");
    }
    const macro = { ...base, title: "Inflation slows", event_type: "macro" as const };
    expect(buildHero(macro).visualization).toMatchObject({ symbol: planAdaptiveHero(feed([macro])).instrument!.symbol });
    expect(etfWindowStart(new Date("2026-12-14T23:01:23Z"))).toBe("2026-08-16");
    expect(buildHero({ ...base, event_type: "market_event", title: "An interview" }).visualization.kind).toBe("none");
  });
  it("joins before formatting and never borrows a snippet from a different report", () => {
    const f = feed();
    const view = () => buildEventView(buildEventDossier("e", f), f)?.evidence?.items[0];
    expect(view()?.excerpt).toBe(article.snippet);
    expect(sourceArticle(f, base)?.id).toBe("a");
    f.items[0] = { ...f.items[0], source: "Other" };
    f.clusters[0].primary = { ...f.items[0], title: "Different", source: report.source };
    expect(view()?.excerpt).toBeUndefined();
    expect(sourceArticle(f, base)).toBeUndefined();
  });
  it.each(["Senators call for an end to Nvidia export licenses", "Nvidia files a revised forecast"])("preserves the actor and action in %s", headline => {
    const f = feed();
    Object.assign(f.clusters[0].primary, { title: headline, affected_entities: ["NVDA"], why_it_matters: "This compels Nvidia to reassess its forecasts." });
    const result = getInfluentialEntities({ keyAssets: ["NVDA"] } as IndustryConfig, f.clusters, [], null, [], []);
    expect(result[0]).toMatchObject({ headline, report: { url: report.url, date: "2026-12-14", source: "Wire" } });
    if (/licenses/.test(headline)) expect(nextCheck({ ...base, title: headline })).toContain("licensing authority");
  });
  it("treats the production Nvidia policy request as an unresolved licensing decision on every surface", () => {
    const title = "Senators push for an immediate halt of Nvidia AI chip sales to China and Southeast Asia";
    const event = { ...base, title, event_type: "market_event" as const, companies_direct: ["NVDA"] };
    expect(nextCheck(event)).toContain("Has the licensing authority acted?");
    expect(buildTopStories(feed([event]))[0].check).toBe(nextCheck(event));
    expect(nextCheck({ ...event, title: "Nvidia reports quarterly sales growth" })).toContain("guidance");
  });
  it.each(["Sales of existing homes fall", "Music licensing talks", "A conversation on the IPO pipeline", "Credit investors discuss concentration", "Nvidia CEO speaks to Congress"])("avoids a question on weak signals alone for %s", title => {
    expect(nextCheck({ ...base, event_type: "policy", title })).toBeNull();
  });
  it.each(["<br>", "&lt;br&gt;", "&amp;lt;br /&amp;gt;"])("cleans filing breaks %s and excludes uppercase sector labels from company rows", br => {
    const f = feed();
    const title = "AVGO 8-K" + br + "Item 8.01";
    Object.assign(f.clusters[0].primary, { title, affected_entities: ["AVGO", "SEMICONDUCTORS"] });
    const entities = getInfluentialEntities({ keyAssets: ["AVGO"] } as IndustryConfig, f.clusters, [], null, ["SEMICONDUCTORS"], []);
    expect(entities.map(e => e.name)).toEqual(["AVGO"]);
    expect(entities[0].headline).toBe("AVGO 8-K · Item 8.01");
    expect(f.clusters[0].primary.title).toBe(title);
  });
  it("uses the same dated primary report in company rows and industry excerpts", () => {
    const f = feed();
    const primary = f.clusters[0].primary;
    primary.title = "Senators push for an immediate halt of Nvidia AI chip sales";
    primary.snippet = "Four senators called for an end to certain export licenses.";
    primary.affected_entities = ["NVDA"];
    primary.why_it_matters = "This compels Nvidia to reassess its export strategies and revenue forecasts.";
    const [company] = getInfluentialEntities({ keyAssets: ["NVDA"] } as IndustryConfig, f.clusters, [], null, [], []);
    expect(company.report).toMatchObject({ headline: primary.title, date: "2026-12-14", source: "Wire", url: report.url });
    expect(getLiveDevelopments([...f.clusters, ...f.clusters])).toEqual([{ ...company.report, excerpt: primary.snippet }]);
  });
  it("never fills missing source text or dates from an analysis, cluster label or relative age", () => {
    const f = feed();
    const cl = f.clusters[0];
    cl.theme_label = "An inferred theme";
    Object.assign(cl.primary, { why_it_matters: "This forces an earnings revision.", published_ts: null });
    expect(getLiveDevelopments([cl])[0].date).toBeNull();
    for (const snippet of ["", "  ", cl.primary.title]) {
      cl.primary.snippet = snippet;
      expect(getLiveDevelopments([cl])).toEqual([]);
    }
    cl.primary.snippet = "An excerpt";
    cl.primary.url = "";
    expect(getLiveDevelopments([cl])).toEqual([]);
  });
  it("keeps thin support separate from active contradictions", () => {
    const p = { evidence: { data: { supporting: [{ pages: ["Markets"] }] } }, risks: { data: { weakening: [], contradictions: [{ kind: "low_diversity", detail: "one surface" }] } }, evolution: { status: "unavailable" } } as unknown as IntelligenceProfile;
    expect(buildSupport(p)?.level).toBe("Thin");
    expect(buildSupport(p)?.against.join(" ")).not.toContain("contradiction");
    expect(buildBreakConditions(p)).toBeNull();
  });
  it("excludes contextual events and theme filings and sorts real dates across offsets", () => {
    const input = { context: { id: "MSFT", label: "Microsoft", kind: "company" }, market: null, deals: [], episodes: [],
      themes: [{ id: "t", related_assets: ["MSFT"], contributing_cluster_ids: ["unrelated"] }],
      events: [{ ...base, companies: ["MSFT"], theme_ids: ["t"] }],
      clusters: [{ id: "unrelated", primary: article }],
    } as unknown as DrawerInputs;
    expect(buildDrawerView(input)?.stories).toHaveLength(0);
    input.events.push({ ...base, id: "ms", companies_direct: ["MSFT"], evidence: [
      { ...base.evidence[0], kind: "sec_filing", published: "2025-01-01T00:00:00Z" },
      { ...base.evidence[0], published: "2026-12-14T14:00:00-05:00", url: "https://example.org/2" }] });
    input.clusters.push(...["2026-12-14T17:00:00Z", null].map((date, i) => ({ id: String(i),
      primary: { ...feed().items[0], affected_entities: ["MSFT"], published: "41d ago", published_ts: date } } as DrawerInputs["clusters"][number])));
    const stories = buildDrawerView(input)!.stories;
    expect(stories.map(s => s.id)).toEqual(["ms", "0", "1"]);
    expect(stories[0].docs[0].kind).toBe("filing");
    expect(stories[2].whenISO).toBeNull();
  });
  it.each(["Play Connections: DealBook Edition", "Call for entries: awards", "My wife says we cannot afford it", "Man pleads guilty to subway murder"])("keeps %s accessible without displacing business reporting", headline => {
    const noise = { ...base, id: "other", title: headline, event_type: "market_event" as const, companies_direct: [], editorial_score: 100 };
    const f = feed([noise, base]);
    expect(buildTopStories(f).map(s => s.id)).toEqual(["e"]);
    expect(buildFeedStream(f)[0]).toMatchObject({ id: "other", secondary: true });
    expect(otherReporting({ ...noise, event_type: "policy" })).toBe(false);
    expect(otherReporting({ ...noise, companies_direct: ["NVDA"] })).toBe(false);
    expect(otherReporting({ ...noise, evidence: [{ ...base.evidence[0], kind: "sec_filing" }] })).toBe(false);
    expect(otherReporting({ ...noise, title: "Specialist lender raises funding" })).toBe(false);
  });
  it("separates a headline organization from an incidental ticker and contextual assets", () => {
    const e = { ...base, title: "Anthropic’s public debut looms", companies_direct: ["NVDA"], companies: ["NVDA", "NEE"] };
    expect(planAdaptiveHero(feed([e])).instrument).toBeNull();
    for (const title of ["Anthropic’s stock rises", "Meta pauses new stock plan", "UK inflation slows", "China plans summit"]) {
      expect(buildHero({ ...e, event_type: "market_event", title }).visualization.kind).toBe("none");
    }
    expect(companyCoverage(feed([e]), "Anthropic", true, null)[0].headline).toBe(true);
    expect(companyCoverage(feed([e]), "NVDA", false, null)[0].headline).toBe(false);
    expect(companyCoverage(feed([e]), "NEE", false, null)).toEqual([]);
    expect(namedOrganizations({ ...e, title: "Palo Alto Networks to acquire Applied Compute" })).toEqual(["Applied Compute", "Palo Alto Networks"]);
    expect(tickerInfo("IBM")?.name).toMatch(/International Business Machines/);
  });
  it("distinguishes new links, repeats, unavailable, partial and quiet snapshots", () => {
    const before = checkpoint([], checkpoint([base], null));
    expect(priorCoverage({ version: 1, coverage: before })).toEqual(before);
    expect(priorCoverage({ version: 1, coverage: [null] })).toBeNull();
    const read = (e: MarketEvent) => companyCoverage(feed([e]), "ORCL", false, before)[0];
    expect(read({ ...base, uid: "another" }).added).toEqual([]);
    expect(read({ ...base, evidence: [{ ...base.evidence[0], url: "https://example.org/new" }] }).change).toBe("Additional reporting");
    expect(coverageState(undefined)).toBe("Unavailable");
    expect(coverageState(feed([]))).toBe("Available");
    expect(coverageState({ ...feed(), is_stale: true })).toBe("Stale");
    expect(coverageState({ ...feed(), errors: { Wire: "offline" } })).toBe("Partial");
  });
});
