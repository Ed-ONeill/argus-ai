"use client";

import { useContext, useState } from "react";
import Link from "next/link";
import type { FeedResponse } from "@/lib/types";
import type { SavedItemVM } from "@/lib/savedIntel";
import { sanitizeCopy } from "@/lib/utils";
import { readReview } from "@/lib/researchReview";
import { companyDirectory, tickerInfo } from "@/lib/tickerMetadata";
import { nextCheck, organizations } from "@/lib/reporting";
import { companyCoverage, coverageState, priorCoverage } from "@/lib/watchReporting";
import { Tools, WatchButton } from "./ResearchTools";
import { ResearchReview } from "./ResearchReview";

const directory = companyDirectory();
function FindCompany() {
  const [input, setInput] = useState("");
  const term = input.trim().toLowerCase();
  const tickers = directory.filter(d => d.symbol.toLowerCase().startsWith(term) ||
    d.name.toLowerCase().includes(term)).sort((a, b) => Number(b.symbol.toLowerCase() === term) - Number(a.symbol.toLowerCase() === term));
  const names = organizations.filter(name => name.toLowerCase().includes(term));
  return <div className="mt-4">
    <input aria-label="Find a company to watch" placeholder="Find a company or ticker to watch" type="search" value={input}
      onChange={e => setInput(e.target.value)} className="w-full rounded-lg border border-edge bg-surface px-3 py-2 text-sm" />
    {term && <ul className="divide-y divide-edge">
      {names.map(name => <li key={name} className="flex items-center justify-between gap-3 py-2 text-xs">Headline mentions<WatchButton name={name} organization /></li>)}
      {tickers.slice(0, 6).map(d => <li key={d.symbol} className="flex items-center justify-between gap-3 py-2 text-xs">
        <Link href={"/company/" + d.symbol}>{d.name}</Link><WatchButton name={d.symbol} />
      </li>)}
      {!tickers.length && !names.length && <li className="py-2 text-xs">No match in the company directory.</li>}
    </ul>}
  </div>;
}

export function WatchBrief({ feed, failed, items }: { feed?: FeedResponse; failed?: boolean; items?: SavedItemVM[] }) {
  const tools = useContext(Tools);
  if (!tools) return null;
  const { watch, state } = tools;
  const detailed = !!items;
  const names = [
    ...watch.watchlist.filter(w => w.type === "ticker").map(w => ({ name: w.id.toUpperCase(), org: false })),
    ...organizations.filter(name => state.rows.some(r => r.key === "monitor:" + name)).map(name => ({ name, org: true })),
  ];
  const status = coverageState(feed, failed);
  const available = status === "Available" || status === "Partial";
  if (watch.isPending || state.isLoading) return <p role="status" className="text-xs">Loading your watchlist…</p>;
  if (watch.isError || !state.ready) return <p role="alert" className="text-xs">Your watchlist or review history is unavailable. Reload to retry.</p>;
  if (!detailed && !names.length) return <Link href="/saved" className="block mb-6 text-sm text-accent">Watch a company and track new reporting in Saved →</Link>;
  const rows = names.map(({ name, org }) => {
    const key = (org ? "organization:" : "company:") + name;
    const value = state.rows.find(r => r.key === "review:" + key)?.value;
    const review = readReview(value);
    const before = review ? priorCoverage(value) : null;
    const matches = companyCoverage(available ? feed : undefined, name, org, before);
    const headlines = matches.filter(m => m.headline);
    const changes = headlines.filter(m => m.added.length);
    const lead = before ? changes[0] : headlines[0];
    const profile = items?.find(i => i.key.toUpperCase() === key.toUpperCase());
    const subject = profile ?? { key, conviction: null, status: null, risk: null, watch: null, latestChange: null };
    const summary = !available ? "Comparison unavailable" : !headlines.length ? "No matching headline in this snapshot"
      : !before ? "First review" : changes.length ? changes.length + (changes.length === 1 ? " new or updated story" : " new or updated stories")
      : headlines.some(h => !h.event.evidence?.some(r => r.url)) ? "Source links missing" : "No additional headline reports in this snapshot";
    return { key, org, name, matches, lead, review, subject, summary, changes: changes.length };
  }).sort((a, b) => b.changes - a.changes || Number(!!b.lead) - Number(!!a.lead));

  return <section className="mb-7 rounded-2xl border border-edge bg-surface px-5 py-5 text-ink">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="font-serif text-2xl">Companies you follow</h2>
      {!detailed && <Link className="text-xs text-accent" href="/saved">Review in Saved →</Link>}
    </div>
    {detailed && <FindCompany />}
    {!!names.length && <p className="my-3 text-xs leading-relaxed text-ink-muted">
      {status} coverage{status !== "Unavailable" && feed && " · " + new Date(feed.generated_at).toLocaleString()}.
      {status === "Partial" && " Some sources failed to refresh."}
      {available ? " Changes compare report links with your last saved review. Supporting mentions appear in Saved." : " A fresh feed is needed to compare reports."}
    </p>}
    {(detailed ? rows : rows.slice(0, 5)).map(({ name, key, org, summary, review, subject, matches, lead }) => {
      const visible = detailed ? matches : lead ? [lead] : [];
      return <article key={key} className="border-t border-edge py-4 space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-sm font-semibold">{org ? name : <Link href={"/company/" + encodeURIComponent(name)}>{tickerInfo(name)?.name ?? name}</Link>}
            <span className="ml-2 text-xs font-normal text-ink-muted">{summary}</span>
          </div>
          {detailed && <WatchButton name={name} organization={org} />}
        </div>
        {!detailed && review?.question && <p className="text-xs text-ink-secondary">Your question · {review.question}</p>}
        {visible.map(({ event, when, headline, change, added }) => {
          const doc = event.evidence?.find(r => added.includes(r.url)) ?? event.evidence?.[0];
          return <div key={event.id} className="space-y-1 py-1">
            <p className="text-xs text-ink-muted">{headline ? change : "Mention in supporting coverage"} · {when ? "Latest report " + new Date(when).toLocaleDateString() : "Date unavailable"}</p>
            <Link className="block font-serif text-lg leading-snug hover:text-accent" href={"/event/" + encodeURIComponent(event.id)}>{sanitizeCopy(event.title)}</Link>
            {doc && /^https?:\/\//i.test(doc.url) && <a href={doc.url} target="_blank" rel="noopener noreferrer" className="text-xs text-accent">{doc.source} ↗</a>}
            {headline && nextCheck(event) && <p className="text-sm text-ink-secondary">{nextCheck(event)}</p>}
          </div>;
        })}
        {detailed && <ResearchReview item={{ ...subject, live: available }} reports={matches.map(m => m.event)} />}
      </article>;
    })}
    {!detailed && rows.length > 5 && <Link href="/saved" className="text-xs text-accent">All {rows.length} companies →</Link>}
  </section>;
}
