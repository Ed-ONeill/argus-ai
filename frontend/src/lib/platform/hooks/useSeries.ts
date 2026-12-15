"use client";

// platform/hooks/useSeries.ts — the reusable, product-agnostic price-series primitive
// (DX3.2 domain 1). One hook every surface reuses unchanged — Brief, Feed, Drawer,
// Entity, Explorer, Markets, and the future Workstation (Workstation Reuse Law). It
// speaks only to the server route (key stays server-side) and surfaces DataQuality so
// consumers can label delayed/stale and honor honest absence.

import { DAY_CACHE_MS, RETRY_MS } from "../dailyClose";
import { useQuery } from "@tanstack/react-query";
import type { DataQuality } from "@/lib/platform/quality";
import type { PriceSeries } from "@/lib/platform/types/prices";

export interface SeriesResponse {
  series: PriceSeries | null;
  quality: DataQuality | null;
  absent: boolean;
  stale?: boolean;
  refreshAt?: number;
  checkedAt?: number;
  reason?: string;
}

export interface UseSeriesOptions {
  exchange?: string;
  from?: string;   // YYYY-MM-DD
  to?: string;
  enabled?: boolean;
}

export interface UseSeriesResult {
  series: PriceSeries | null;
  quality: DataQuality | null;
  absent: boolean;
  stale: boolean;
  isLoading: boolean;
  isError: boolean;
  refetch: () => void;
}

// The canonical price-query path. Exported so multi-symbol consumers (useSeriesBatch) reuse
// the SAME cache key + fetch — never a second cache or provider.
export function seriesQueryKey(symbol: string | null | undefined, opts: UseSeriesOptions = {}) {
  return ["reference", "prices", symbol, opts.exchange ?? "US", opts.from ?? "", opts.to ?? ""] as const;
}

export async function fetchSeries(symbol: string, opts: UseSeriesOptions): Promise<SeriesResponse> {
  const qs = new URLSearchParams({ symbol });
  if (opts.exchange) qs.set("exchange", opts.exchange);
  if (opts.from) qs.set("from", opts.from);
  if (opts.to) qs.set("to", opts.to);
  const res = await fetch(`/api/reference/prices?${qs.toString()}`);
  const body: SeriesResponse = await res.json();
  // Translate the server deadline to the device clock. A clock running
  // ahead must not cause a tight refetch loop.
  if (body.refreshAt && body.checkedAt) {
    body.refreshAt = Date.now() + Math.max(0, body.refreshAt - body.checkedAt);
  }
  return body;
}

type SeriesQuery = { state: { data?: SeriesResponse; dataUpdatedAt: number; status: string } };

// Recheck an open tab when a close becomes due, including after tab sleep.
// No polling loop on auth errors, provider absence, or network failure.
export const seriesTiming = {
  refetchOnWindowFocus: true,
  refetchOnReconnect: true,
  staleTime: ({ state }: SeriesQuery) => state.status === "error" ? 0
    : state.data?.refreshAt ? Math.max(0, state.data.refreshAt - state.dataUpdatedAt) : DAY_CACHE_MS,
  refetchInterval: ({ state }: SeriesQuery) => state.status === "error" ? RETRY_MS
    : state.data?.refreshAt ? Math.max(1000, state.data.refreshAt - Date.now()) : DAY_CACHE_MS,
};

export function useSeries(symbol: string | null | undefined, opts: UseSeriesOptions = {}): UseSeriesResult {
  const enabled = (opts.enabled ?? true) && !!symbol;
  const q = useQuery<SeriesResponse>({
    queryKey: seriesQueryKey(symbol, opts),
    queryFn: () => fetchSeries(symbol as string, opts),
    enabled,
    ...seriesTiming,
  });

  return {
    series: q.isError ? null : q.data?.series ?? null,
    quality: q.isError ? null : q.data?.quality ?? null,
    absent: q.isError || (q.data?.absent ?? !enabled),   // honest absence until loaded / when disabled
    stale: !!q.data?.stale || q.data?.quality?.freshness === "stale",
    isLoading: q.isLoading && enabled,
    isError: q.isError,
    refetch: () => void q.refetch(),
  };
}

/** Alias — the concrete price flavor of the generic series primitive. */
export const usePrices = useSeries;
