// app/api/reference/prices/route.ts — Stage 1A: canonical historical prices (server).
//
// Holds the EODHD key server-side; the client never sees it. Serves through the platform
// resolver (EODHD /eod), with a route-level cache + stale-fallback (the proven pattern):
// on provider failure, last-known data is served LABELED stale; if there is none, the
// response is honest absence — never a fabricated series. Observations/health stay
// internal and are never returned.
//
// COST GUARD (H5): the underlying EODHD key is METERED/paid. A cache HIT is free and served
// ungated. A cache MISS may spend the paid quota, so it requires an authenticated user AND is
// per-user rate limited — this closes the open quota/cost-abuse exposure without slowing the
// common cache-hit path. (This route is excluded from the auth middleware, so the gate lives here.)

import { NextResponse } from "next/server";
import { ensureProvidersWired } from "@/lib/platform/wiring";
import { createClient } from "@/lib/supabase/server";
import { closeQuality, dailyWindow, DAY_CACHE_MS, RETRY_MS } from "@/lib/platform/dailyClose";
import type { DomainResult } from "@/lib/platform/domain";
import type { PriceSeries } from "@/lib/platform/types/prices";

export const dynamic = "force-dynamic";

const STALE_TTL_MS = 24 * 60 * 60 * 1000; // serve stale up to 24h on failure

interface Entry {
  series: PriceSeries;
  storedAt: number;
  refreshAt: number;
  failed: boolean;
  retries: number;
}
const cache = new Map<string, Entry>();
const pending = new Map<string, Promise<DomainResult<PriceSeries>>>();

function serve(entry: Entry, now: number, to: string | undefined, cacheHit: boolean) {
  const window = dailyWindow(entry.series.exchange, now, to);
  const quality = closeQuality(entry.series.asOf, window, now, entry.failed);
  const refreshAt = Math.min(entry.refreshAt, window.nextCheck ?? Infinity);
  return NextResponse.json({
    series: { ...entry.series, quality }, quality, absent: false, refreshAt, checkedAt: now,
    ...(cacheHit && { cacheHit }), ...(quality.freshness === "stale" && { stale: true }),
  });
}

// Per-user sliding-window limit on the PAID (cache-miss) path. Generous enough for a normal first
// page load (a dozen-plus symbols, then 6h-cached), tight enough to stop a loop from burning the
// metered key. In-memory per instance (resets on deploy) — a cost backstop layered on the auth gate.
const RL_WINDOW_MS = 60_000;
const RL_MAX = 80;
const hits = new Map<string, number[]>();
function rateLimited(userId: string, now: number): boolean {
  const recent = (hits.get(userId) ?? []).filter((t) => now - t < RL_WINDOW_MS);
  recent.push(now);
  hits.set(userId, recent);
  return recent.length > RL_MAX;
}

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const symbol = (searchParams.get("symbol") ?? "").trim().toUpperCase();
  const exchange = (searchParams.get("exchange") ?? "US").trim().toUpperCase();
  const from = searchParams.get("from") ?? undefined;
  const to = searchParams.get("to") ?? undefined;

  if (!symbol) {
    return NextResponse.json({ series: null, absent: true, reason: "no_symbol" }, { status: 400 });
  }

  const key = `${symbol}.${exchange}:${from ?? ""}:${to ?? ""}`;
  const now = Date.now();
  const cached = cache.get(key);

  // Fresh cache hit — free, served without gating.
  if (cached && now < cached.refreshAt) {
    return serve(cached, now, to, true);
  }

  // Cache miss => this request may spend the metered EODHD key. Require a real user, then rate-limit.
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) {
    return NextResponse.json({ series: null, absent: true, reason: "unauthenticated" }, { status: 401 });
  }
  if (rateLimited(user.id, now)) {
    return NextResponse.json({ series: null, absent: true, reason: "rate_limited" }, { status: 429 });
  }

  // Several tabs may reach the same publication deadline simultaneously.
  const ready = cache.get(key);
  if (ready && Date.now() < ready.refreshAt) return serve(ready, Date.now(), to, true);
  let request = pending.get(key);
  if (!request) {
    request = ensureProvidersWired().fetchDomain<PriceSeries>("historical_prices", { symbol, exchange, from, to })
      .finally(() => pending.delete(key));
    pending.set(key, request);
  }
  const result = await request;

  const readAt = Date.now();
  const current = cache.get(key);
  if (current && readAt < current.refreshAt) return serve(current, readAt, to, true);
  const window = dailyWindow(exchange, readAt, to);
  const valid = !result.absent && result.data && (!current || result.data.asOf >= current.series.asOf);
  const series = valid ? result.data : current?.series;
  const storedAt = valid ? readAt : current?.storedAt;
  if (!series || storedAt == null || readAt - storedAt >= STALE_TTL_MS) {
    cache.delete(key);
    return NextResponse.json({ series: null, quality: null, absent: true, reason: result.absent ? result.reason : "older_data",
      checkedAt: readAt, refreshAt: Math.min(readAt + DAY_CACHE_MS, window.nextFetch ?? Infinity) });
  }

  // Limit extra paid reads to two short retries per missed close, then
  // resume the normal cadence. Never extend fallback lifetime on failure.
  const behind = !valid || closeQuality(series.asOf, window, readAt).closeState === "late";
  const retries = behind ? (current?.retries ?? 0) + 1 : 0;
  const refreshAt = Math.min(
    readAt + (behind && retries <= 2 ? RETRY_MS : DAY_CACHE_MS),
    window.nextFetch ?? Infinity,
    storedAt + STALE_TTL_MS,
  );
  const entry = { series, storedAt, failed: !valid, refreshAt, retries };
  cache.set(key, entry);
  return serve(entry, readAt, to, false);
}
