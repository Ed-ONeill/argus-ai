"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ArrowUpRight } from "lucide-react";
import { useAuth } from "@/context/AuthContext";
import { apiGet } from "@/lib/api";
import { authedQueryState } from "@/lib/authGate";

const channels = {
  ftc_releases: { label: "FTC · Competition releases", prefix: "https://www.ftc.gov/news-events/news/press-releases/" },
  cma_news: { label: "CMA · News", prefix: "https://www.gov.uk/government/news/" },
  cma_cases: { label: "CMA · Merger inquiries", prefix: "https://www.gov.uk/cma-cases/" },
} as const;

interface Group {
  key: keyof typeof channels;
  authority: "FTC" | "CMA";
  date_field: "published" | "updated";
  checked_at: string | null;
  status: "ok" | "stale" | "unavailable";
  documents: { url: string; title: string; at: string }[];
}

const date = new Intl.DateTimeFormat("en-US", {
  month: "short", day: "numeric", year: "numeric", timeZone: "UTC",
});

function Channel({ channel, group, expanded }: {
  channel: keyof typeof channels; group?: Group; expanded: boolean;
}) {
  const { label, prefix } = channels[channel];
  const items = group?.documents.filter(item =>
    item.url.startsWith(prefix) && Number.isFinite(Date.parse(item.at))) ?? [];
  return (
    <div className="min-w-0">
      <h3 className="text-xs font-semibold text-cyan-200">{label}</h3>
      {group?.status === "stale" && <p className="mt-2 text-xs text-amber-300">Refresh failed · showing saved documents</p>}
      {group && group.status !== "unavailable" && items.length ? (
        <ul className="divide-y divide-edge-subtle">
          {items.slice(0, expanded ? 5 : 1).map(item => (
            <li key={item.url} className="pt-2 pb-3 last:pb-0">
              <a href={item.url} target="_blank" rel="noopener noreferrer" className="group flex items-start gap-2 text-sm leading-snug text-ink hover:text-cyan-200">
                <span className="flex-1 break-words">{item.title}</span>
                <ArrowUpRight aria-hidden size={14} className="mt-0.5 shrink-0 text-ink-muted group-hover:text-cyan-200" />
              </a>
              <time dateTime={item.at} className="mt-1 block text-[11px] text-ink-secondary">
                {group.date_field === "published" ? "Published" : "Updated"} {date.format(new Date(item.at))}
              </time>
            </li>
          ))}
        </ul>
      ) : <p className="mt-2 text-xs text-ink-muted">Documents unavailable</p>}
    </div>
  );
}

export function RegulatoryDocuments() {
  const { authReady, accessToken, invalidatingSession } = useAuth();
  const { enabled } = authedQueryState({ authReady, accessToken, invalidatingSession });
  const [expanded, setExpanded] = useState(false);
  const { data, isError, isPending } = useQuery({
    queryKey: ["regulatory-documents"],
    queryFn: () => apiGet<Group[]>("/feed/regulators/"),
    enabled, staleTime: 5 * 60_000, refetchInterval: 15 * 60_000,
    refetchOnWindowFocus: true, retry: false,
  });
  if (!enabled) return null;
  return (
    <section className="discovery-panel px-5 py-5 sm:px-6" aria-label="Regulatory documents">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-serif text-xl text-ink">Regulatory documents</h2>
        {!isError && data?.some(g => g.documents.length > 1) && (
          <button type="button" onClick={() => setExpanded(!expanded)} aria-expanded={expanded}
            className="text-xs font-medium text-cyan-200 hover:underline">
            {expanded ? "Show fewer" : "More documents"}
          </button>
        )}
      </div>
      {isPending ? <p className="mt-2 text-xs text-ink-muted">Checking regulator updates…</p>
        : isError || !data ? <p className="mt-2 text-xs text-ink-muted">Regulatory documents are temporarily unavailable.</p>
        : <>
          <p className="mt-1 text-xs leading-relaxed text-ink-secondary">Original US and UK sources. Case updates can include procedural changes. These documents are separate from event source counts.</p>
          <div className="mt-4 grid gap-5 sm:grid-cols-3 sm:gap-7">
            {(Object.keys(channels) as (keyof typeof channels)[]).map(key => (
              <Channel key={key} channel={key} group={data.find(g => g.key === key)} expanded={expanded} />
            ))}
          </div>
        </>}
    </section>
  );
}
