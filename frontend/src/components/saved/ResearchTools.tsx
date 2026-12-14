"use client";

import { createContext, useContext, useState, type ReactNode } from "react";
import Link from "next/link";
import { QueryClientContext } from "@tanstack/react-query";
import { useSaved } from "@/hooks/useSaved";
import { useWatchlist } from "@/hooks/useWatchlist";
import { useResearchState } from "@/hooks/useResearchState";
import { useAuth } from "@/context/AuthContext";
import { namedOrganizations, sourceArticle } from "@/lib/reporting";
import { directCompanies } from "@/lib/eventPresentation";
import type { FeedItem, FeedResponse } from "@/lib/types";

function useTools() {
  const saved = useSaved();
  const watch = useWatchlist();
  const state = useResearchState();
  return { saved, watch, state };
}
export const Tools = createContext<ReturnType<typeof useTools> | null>(null);

function Connected({ children }: { children: ReactNode }) {
  return <Tools.Provider value={useTools()}>{children}</Tools.Provider>;
}
function Scoped({ children }: { children: ReactNode }) {
  const { user, loading, invalidatingSession } = useAuth();
  if (loading || invalidatingSession) return children;
  return <Connected key={user?.id ?? "local"}>{children}</Connected>;
}
// Static previews without an account/query provider remain read-only.
export function ResearchTools({ children }: { children: ReactNode }) {
  return useContext(QueryClientContext) ? <Scoped>{children}</Scoped> : children;
}

const style = "rounded-full border border-edge px-3 py-1.5 text-xs text-accent hover:border-accent disabled:opacity-60";
export function WatchButton({ name, organization = false }: { name: string; organization?: boolean }) {
  const tools = useContext(Tools);
  const [failed, setFailed] = useState(false);
  if (!tools) return null;
  const { watch, state } = tools;
  const key = "monitor:" + name;
  const active = organization ? state.rows.some(r => r.key === key) : watch.isWatched(name);
  const unavailable = organization ? !state.ready : watch.isPending || watch.isError;
  const pending = organization ? state.isSaving : !!watch.savingId;
  const error = organization ? failed : watch.failedId === name;
  if (unavailable) return <span className="text-xs text-ink-muted">{(organization ? state.isLoading : watch.isPending) ? "Loading watchlist…" : "Watchlist unavailable"}</span>;
  return <>
    <button type="button" className={style} disabled={pending} aria-pressed={active} onClick={() => {
      if (!organization) return watch.toggleItem(name, "ticker");
      setFailed(false);
      void (active ? state.remove(key) : state.put(key, { version: 1 })).catch(() => setFailed(true));
    }}>{active ? "Watching" : "Watch"} {name}</button>
    {error && <span role="alert" className="text-xs">Couldn’t update your watchlist. Try again.</span>}
  </>;
}

export function SaveButton({ article }: { article: FeedItem }) {
  const tools = useContext(Tools);
  if (!tools) return null;
  const { saved } = tools;
  if (saved.isPending || saved.isError) return <span className="text-xs">{saved.isError ? "Bookmarks unavailable" : "Loading bookmarks…"}</span>;
  const active = saved.isSaved(article.id);
  return <>
    <button type="button" className={style} disabled={!!saved.savingId} aria-pressed={active}
      title={article.title} onClick={() => saved.toggleSave(article)}>
      {saved.savingId === article.id ? "Updating…" : active ? "Remove bookmark" : "Save report"}
    </button>
    {saved.failedId === article.id && <span role="alert" className="text-xs">Couldn’t update this bookmark. Try again.</span>}
  </>;
}

export function StoryTools({ feed, id }: { feed?: FeedResponse; id: string }) {
  const tools = useContext(Tools);
  if (!tools || !feed) return null;
  const e = feed.events?.find(ev => ev.id === id);
  const article = e ? sourceArticle(feed, e) : feed.items?.find(item => item.id === id);
  const tickers = e ? directCompanies(e).filter(name => /^[A-Z]{1,5}$/.test(name)) : [];
  const orgs = e ? namedOrganizations(e) : [];
  if (!article && !tickers.length && !orgs.length) return null;
  return <div className="mt-2 flex flex-wrap items-center gap-2">
    {article && <SaveButton article={article} />}
    {tickers.map(name => <WatchButton key={name} name={name} />)}
    {orgs.map(name => <WatchButton key={name} name={name} organization />)}
    {article && tools.saved.isSaved(article.id) && <Link className="text-xs text-accent" href="/saved">Open Saved →</Link>}
  </div>;
}
