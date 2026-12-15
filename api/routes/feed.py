"""
api/routes/feed.py — Feed, Top Stories, and Today's Take endpoints

All responses are served from the ProcessedFeedCache populated by the background
refresh daemon.  Page loads never block on feed fetching or summarization.

Stale-while-revalidate: if the cache is warming, callers receive the previous
snapshot immediately (is_stale=True) and poll again after the refresh completes.

For filter combos not pre-warmed by the background job, the pipeline runs
inline on first call and the result is cached for subsequent calls.
"""

from __future__ import annotations

import logging
import time
from typing import Any

from fastapi import APIRouter, Query, BackgroundTasks
from pydantic import BaseModel

from app.feeds           import FeedItem, FEED_REGISTRY, category_breakdown, source_breakdown
from app.config          import settings
from app.feed_health import snapshot_is_stale
from app.regulatory_documents import Group as RegulatoryGroup, regulatory_documents
from app.processed_cache import ProcessedFeed, feed_cache, make_cache_key
from app.background      import refresher, run_pipeline, WARM_TARGETS
from app.clustering      import StoryCluster, WhatMattersNowItem as _WMNItem
from app.summarizer      import MarketBrief

from app.top_stories import _select_top_stories
from app.theme_graph import ThemeIntelligence as _ThemeIntelligence, IndustryActivation as _IndustryActivation

log = logging.getLogger(__name__)

router = APIRouter()


# ── Response models ───────────────────────────────────────────────────────────

class MarketBriefSchema(BaseModel):
    primary_driver:    str
    market_regime:     str
    assets_impacted:   list[str]
    narrative_shift:   str
    trade_implication: str
    risk_scenario:     str
    confidence:        int

class FeedItemSchema(BaseModel):
    id:                str
    title:             str
    url:               str
    source:            str
    category:          str
    published:         str
    signal_score:      float
    signal_strength:   str        # "strong" | "medium" | "weak"
    affected_entities: list[str]
    summary:           str
    why_it_matters:    str
    impact:            str
    snippet:           str
    # OP4.0 — canonical timestamps (additive; B2/C2 fix). Distinct meanings:
    # published_ts = publisher's publication time; fetched_at = when Argus
    # first observed the URL. Both ISO-8601 UTC; null when honestly unknown —
    # the frontend must never fabricate a substitute.
    published_ts:      str | None = None
    fetched_at:        str | None = None

    @classmethod
    def from_item(cls, item: FeedItem) -> "FeedItemSchema":
        import hashlib
        from app.treasury_identity import item_identity_text
        item_id = hashlib.md5(
            item_identity_text(item).encode("utf-8", errors="ignore")
        ).hexdigest()
        fetched = getattr(item, "fetched_at", None)
        return cls(
            id=item_id,
            title=item.title,
            url=item.url,
            source=item.source,
            category=item.category,
            published=item.published or "",
            signal_score=round(item.signal_score, 1),
            signal_strength=item.signal_strength,
            affected_entities=item.affected_entities,
            summary=item.summary,
            why_it_matters=item.why_it_matters,
            impact=item.impact,
            snippet=item.snippet,
            published_ts=item.published_dt.isoformat() if item.published_dt else None,
            fetched_at=fetched.isoformat() if fetched else None,
        )


class TopStoriesSchema(BaseModel):
    top_deal:        FeedItemSchema | None
    top_macro:       FeedItemSchema | None
    top_single_name: FeedItemSchema | None
    top_price_move:  FeedItemSchema | None
    top_policy_risk: FeedItemSchema | None


class FeedResponse(BaseModel):
    items:              list[FeedItemSchema]
    top_stories:        TopStoriesSchema
    market_take:        str
    total:              int
    sources:            list[str]
    category_breakdown: dict[str, int]
    source_breakdown:   dict[str, dict[str, int]]
    promo_excluded:     int
    errors:             dict[str, str]
    top_stories_debug:  list[str]
    # Clustering layer
    clusters:           list[StoryClusterSchema]
    what_matters_now:   list[WhatMattersNowItemSchema]
    # Structured intelligence brief (None while being generated for the first time)
    market_brief:       MarketBriefSchema | None = None
    # Sector intelligence (None until first pipeline run completes)
    sector_data:        SectorDataSchema | None = None
    # Theme intelligence graph (empty until first pipeline run)
    theme_intelligence: list[ThemeIntelligenceSchema] = []
    # Industry activation signals (empty until first pipeline run)
    industry_activation: list[IndustryActivationSchema] = []
    # Market Events (F1) — ranked editorial units; empty until first pipeline run
    events:             list["MarketEventSchema"] = []
    # Canonical Explanations (IRE-1) — one per admitted event, keyed by event id.
    # The reasoning contract every consumer reads instead of computing its own.
    explanations:       dict[str, "ExplanationSchema"] = {}
    # Cache metadata
    is_stale:           bool
    generated_at:       str
    cache_age_seconds:  float


class RelatedStorySchema(BaseModel):
    """Lightweight payload for related stories inside a cluster."""
    id:              str
    title:           str
    url:             str
    source:          str
    published:       str
    published_ts:    str    # ISO-8601 for client-side timeline sort
    signal_strength: str

    @classmethod
    def from_item(cls, item: FeedItem) -> "RelatedStorySchema":
        import hashlib
        from app.treasury_identity import item_identity_text
        return cls(
            id=hashlib.md5(item_identity_text(item).encode("utf-8", errors="ignore")).hexdigest()[:12],
            title=item.title,
            url=item.url,
            source=item.source,
            published=item.published or "",
            published_ts=item.published_dt.isoformat() if item.published_dt else "",
            signal_strength=item.signal_strength,
        )


class StoryClusterSchema(BaseModel):
    id:            str
    primary:       FeedItemSchema
    related:       list[RelatedStorySchema]
    cluster_score: float
    theme_label:   str
    story_count:   int


class WhatMattersNowItemSchema(BaseModel):
    rank:             int
    cluster:          StoryClusterSchema
    reason:           str
    thesis:           str
    wmn_label:        str
    source_count:     int = 0
    confirming_count: int = 0
    sector_count:     int = 0


class SectorIntelligenceSchema(BaseModel):
    name:             str
    signal_score:     float
    signal_count:     int
    impact_sentiment: str
    top_entity:       str | None
    top_story_title:  str | None
    top_story_url:    str | None
    regime_alignment: str


class IndustrySignalSchema(BaseModel):
    name:               str
    sector:             str
    signal_score:       float
    signal_count:       int
    top_entity:         str | None
    momentum_direction: str       = "neutral"
    primary_drivers:    list[str] = []
    narrative:          str       = ""
    regime_alignment:   str       = "neutral"
    top_story_title:    str | None = None
    top_story_url:      str | None = None


class RotationSignalSchema(BaseModel):
    from_sector: str
    to_sector:   str
    confidence:  float
    reason:      str
    pattern:     str


class SectorDataSchema(BaseModel):
    sectors:          list[SectorIntelligenceSchema]
    industries:       list[IndustrySignalSchema]
    rotation_signals: list[RotationSignalSchema]
    dominant_sector:  str | None
    generated_at:     str    # ISO-8601
    derived_regime:   str    = ""  # Phase 5: deterministic extended regime label


class ThemeIntelligenceSchema(BaseModel):
    id:                       str
    name:                     str
    description:              str
    signal_strength:          str
    confidence:               int
    momentum_direction:       str
    related_industries:       list[str]       = []
    related_assets:           list[str]       = []
    related_macro_factors:    list[str]       = []
    contributing_cluster_ids: list[str]       = []
    contributing_story_count: int             = 0
    second_order_effects:     list[str]       = []
    podcast_topics:           list[str]       = []
    last_updated:             str             = ""
    # Phase 5: weighted relationship graph + confidence + momentum
    relationship_weights:     dict[str, dict] = {}
    confidence_label:         str             = ""
    signal_quality:           str             = "speculative"
    evidence_count:           int             = 0
    persistence_score:        int             = 0
    volatility_score:         int             = 0
    cross_category_confirmed: bool            = False
    momentum_label:           str             = "emerging"
    momentum_delta:           int             = 0
    persistence_cycles:       int             = 0
    # Phase 8: competition, causal reasoning, breadth
    competition_penalty:      float           = 0.0
    causal_narrative:         str             = ""
    breadth_score:            int             = 0
    persistence_days:         float           = 0.0
    # Thematic Intelligence Memory — UI-ready facts from persistent theme memory
    # (status, sessions-in-state, first-seen, confirmations, conviction trend,
    # historical sector/ticker links). Additive + optional; None until the theme
    # has memory. Frontend may ignore it until the memory UI is built.
    memory:                   dict | None     = None


class IndustryActivationSchema(BaseModel):
    industry:            str
    score:               int
    sentiment:           str
    active_story_count:  int
    related_theme_ids:   list[str] = []
    related_theme_names: list[str] = []
    related_assets:      list[str] = []
    momentum_label:      str       = "emerging"
    confidence_label:    str       = "Developing"


class EventEvidenceSchema(BaseModel):
    """One article inside a Market Event — evidence, not a feed unit."""
    source:    str
    title:     str
    url:       str
    published: str | None = None
    tier:      int = 4
    kind:      str = "news"   # sec_filing | transcript | ir_release | news
    qualified: bool = False   # counts toward corroboration


class MarketEventSchema(BaseModel):
    """F1 — the canonical Market Event. id == StoryCluster.id, which is also
    the id themes and the institutional archive record as evidence refs."""
    id:                  str
    title:               str
    event_type:          str
    first_seen:          str
    last_updated:        str
    corroboration_count: int
    source_count:        int
    evidence:            list[EventEvidenceSchema] = []
    companies:           list[str] = []
    companies_direct:    list[str] = []   # named by the event itself (strict subset)
    industries:          list[str] = []
    theme_ids:           list[str] = []
    confidence:          int = 0
    editorial_score:     float = 0.0
    why_it_matters:      str = ""
    # LEGACY (IRE-1): prose transmission, retained for compatibility only.
    transmission:        str | None = None
    # IRE-1: typed transmission chain — recorded/curated hops with rel UIDs.
    transmission_chain:  list[dict[str, Any]] = []
    dominant:            bool = False
    developing:          bool = False
    reporting_period:    str | None = None   # earnings: "Q1".."Q4" | "FY" when stated
    merged_event_ids:    list[str] = []      # cluster ids folded into this event
    # OP2.2 (Sprint 4) — durable identity: ev_ + opaque ULID, stable across
    # cycles ("" when identity is off / warm runs). cycles_observed counts
    # full-feed cycles this identity has been observed (OP2.3).
    uid:                 str = ""
    cycles_observed:     int = 0


class ExplanationSectionSchema(BaseModel):
    """One status-wrapped section of a canonical Explanation (IRE-1)."""
    status: str            # available | insufficient_evidence | not_applicable |
                           # conflicting | unavailable | gated | unchanged | developing
    data:   dict[str, Any] = {}
    note:   str = ""


class ExplanationSchema(BaseModel):
    """IRE-1 — the canonical backend Explanation for one admitted event
    (ARGUS_INSTITUTIONAL_REASONING_ENGINE_V1). Consumers read these sections;
    they never compute their own reasoning."""
    event_id:       str
    event_uid:      str
    schema_version: int
    engine_version: str
    sections:       dict[str, ExplanationSectionSchema]
    provenance:     dict[str, Any] = {}
    content_hash:   str = ""


class FeedStatusResponse(BaseModel):
    cache_keys:    list[str]
    warm_targets:  list[dict[str, Any]]
    entries: list[dict[str, Any]]
    # Read-only production-feed diagnostics (observability only). Counts,
    # statuses, and timestamps — never source content or secrets.
    diagnostics: dict[str, Any] | None = None


class FeedFreshnessResponse(BaseModel):
    generated_at:      str    # ISO-8601; empty string if cache is cold
    is_stale:          bool
    cache_age_seconds: float
    item_count:        int


class SourceInfo(BaseModel):
    name:     str
    category: str


# ── Helpers ───────────────────────────────────────────────────────────────────

def _cluster_to_schema(c: StoryCluster) -> StoryClusterSchema:
    return StoryClusterSchema(
        id=c.id,
        primary=FeedItemSchema.from_item(c.primary),
        related=[RelatedStorySchema.from_item(r) for r in c.related],
        cluster_score=round(c.cluster_score, 4),
        theme_label=c.theme_label,
        story_count=c.story_count,
    )


def _build_response(entry: ProcessedFeed, age: float) -> FeedResponse:
    """Convert a ProcessedFeed cache entry into a FeedResponse."""
    items   = entry.items
    schemas = [FeedItemSchema.from_item(i) for i in items]

    def _s(key: str) -> FeedItemSchema | None:
        it = entry.top_stories.get(key)
        return FeedItemSchema.from_item(it) if it else None

    cluster_schemas = [_cluster_to_schema(c) for c in (entry.clusters or [])]
    wmn_schemas     = [
        WhatMattersNowItemSchema(
            rank=w.rank,
            cluster=_cluster_to_schema(w.cluster),
            reason=w.reason,
            thesis=w.thesis,
            wmn_label=w.wmn_label,   # ontology theme name only; no generated fallback
            source_count=getattr(w, "source_count", 0),
            confirming_count=getattr(w, "confirming_count", 0),
            sector_count=getattr(w, "sector_count", 0),
        )
        for w in (entry.what_matters_now or [])
    ]

    log.info(
        "[feed] _build_response  market_take=%s  market_brief=%s",
        "EMPTY" if not entry.market_take else "OK",
        "OK" if getattr(entry, "market_brief", None) else "None",
    )

    brief = getattr(entry, "market_brief", None)
    brief_schema = MarketBriefSchema(
        primary_driver    = brief.primary_driver,
        market_regime     = brief.market_regime,
        assets_impacted   = brief.assets_impacted,
        narrative_shift   = brief.narrative_shift,
        trade_implication = brief.trade_implication,
        risk_scenario     = brief.risk_scenario,
        confidence        = brief.confidence,
    ) if brief else None

    sd = getattr(entry, "sector_data", None)
    sector_schema: SectorDataSchema | None = None
    if sd is not None:
        sector_schema = SectorDataSchema(
            sectors=[
                SectorIntelligenceSchema(
                    name             = s.name,
                    signal_score     = s.signal_score,
                    signal_count     = s.signal_count,
                    impact_sentiment = s.impact_sentiment,
                    top_entity       = s.top_entity,
                    top_story_title  = s.top_story_title,
                    top_story_url    = s.top_story_url,
                    regime_alignment = s.regime_alignment,
                )
                for s in sd.sectors
            ],
            industries=[
                IndustrySignalSchema(
                    name               = i.name,
                    sector             = i.sector,
                    signal_score       = i.signal_score,
                    signal_count       = i.signal_count,
                    top_entity         = i.top_entity,
                    momentum_direction = getattr(i, "momentum_direction", "neutral"),
                    primary_drivers    = getattr(i, "primary_drivers",    []),
                    narrative          = getattr(i, "narrative",          ""),
                    regime_alignment   = getattr(i, "regime_alignment",   "neutral"),
                    top_story_title    = getattr(i, "top_story_title",    None),
                    top_story_url      = getattr(i, "top_story_url",      None),
                )
                for i in sd.industries
            ],
            rotation_signals=[
                RotationSignalSchema(
                    from_sector = r.from_sector,
                    to_sector   = r.to_sector,
                    confidence  = r.confidence,
                    reason      = r.reason,
                    pattern     = r.pattern,
                )
                for r in sd.rotation_signals
            ],
            dominant_sector = sd.dominant_sector,
            generated_at    = sd.generated_at.isoformat(),
            derived_regime  = getattr(sd, "derived_regime", ""),
        )

    def _theme_mem_summary(theme_id: str) -> dict | None:
        """Safely attach persistent-memory facts; never break the feed if memory
        is unavailable for any reason."""
        try:
            from app.theme_memory import summarize_theme
            return summarize_theme(theme_id)
        except Exception:
            return None

    raw_themes = getattr(entry, "theme_intelligence", []) or []
    theme_schemas = [
        ThemeIntelligenceSchema(
            id                       = t.id,
            name                     = t.name,
            description              = t.description,
            signal_strength          = t.signal_strength,
            confidence               = t.confidence,
            momentum_direction       = t.momentum_direction,
            related_industries       = t.related_industries,
            related_assets           = t.related_assets,
            related_macro_factors    = t.related_macro_factors,
            contributing_cluster_ids = t.contributing_cluster_ids,
            contributing_story_count = t.contributing_story_count,
            second_order_effects     = t.second_order_effects,
            podcast_topics           = t.podcast_topics,
            last_updated             = t.last_updated,
            # Phase 5 fields (getattr with defaults for old pickled objects)
            relationship_weights     = getattr(t, "relationship_weights",     {}),
            confidence_label         = getattr(t, "confidence_label",         ""),
            signal_quality           = getattr(t, "signal_quality",           "speculative"),
            evidence_count           = getattr(t, "evidence_count",           0),
            persistence_score        = getattr(t, "persistence_score",        0),
            volatility_score         = getattr(t, "volatility_score",         0),
            cross_category_confirmed = getattr(t, "cross_category_confirmed", False),
            momentum_label           = getattr(t, "momentum_label",           "emerging"),
            momentum_delta           = getattr(t, "momentum_delta",           0),
            persistence_cycles       = getattr(t, "persistence_cycles",       0),
            # Phase 8
            competition_penalty      = getattr(t, "competition_penalty",      0.0),
            causal_narrative         = getattr(t, "causal_narrative",         ""),
            breadth_score            = getattr(t, "breadth_score",            0),
            persistence_days         = getattr(t, "persistence_days",         0.0),
            memory                   = _theme_mem_summary(t.id),
        )
        for t in raw_themes
    ]

    raw_activations = getattr(entry, "industry_activation", []) or []
    activation_schemas = [
        IndustryActivationSchema(
            industry            = ia.industry,
            score               = ia.score,
            sentiment           = ia.sentiment,
            active_story_count  = ia.active_story_count,
            related_theme_ids   = ia.related_theme_ids,
            related_theme_names = ia.related_theme_names,
            related_assets      = ia.related_assets,
            momentum_label      = ia.momentum_label,
            confidence_label    = ia.confidence_label,
        )
        for ia in raw_activations
    ]

    raw_events = getattr(entry, "events", []) or []
    event_schemas = [
        MarketEventSchema(
            id                  = ev.id,
            title               = ev.title,
            event_type          = ev.event_type,
            first_seen          = ev.first_seen,
            last_updated        = ev.last_updated,
            corroboration_count = ev.corroboration_count,
            source_count        = ev.source_count,
            evidence            = [
                EventEvidenceSchema(
                    source=e.source, title=e.title, url=e.url,
                    published=e.published, tier=e.tier,
                    kind=getattr(e, "kind", "news"),
                    qualified=getattr(e, "qualified", False),
                )
                for e in ev.evidence
            ],
            companies           = ev.companies,
            companies_direct    = getattr(ev, "companies_direct", []),
            industries          = ev.industries,
            theme_ids           = ev.theme_ids,
            confidence          = ev.confidence,
            editorial_score     = ev.editorial_score,
            why_it_matters      = ev.why_it_matters,
            transmission        = ev.transmission,
            transmission_chain  = getattr(ev, "transmission_chain", []) or [],
            dominant            = ev.dominant,
            developing          = ev.developing,
            reporting_period    = getattr(ev, "reporting_period", None),
            merged_event_ids    = getattr(ev, "merged_event_ids", []),
            uid                 = getattr(ev, "uid", "") or "",
            cycles_observed     = int(getattr(ev, "cycles_observed", 0) or 0),
        )
        for ev in raw_events
    ]

    log.info(
        "[feed] _build_response  themes=%d  activations=%d  active_industries=%d  scored_sectors=%d",
        len(raw_themes),
        len(raw_activations),
        sum(1 for ia in raw_activations if ia.score > 0),
        sum(1 for s in (sd.sectors if sd else []) if s.signal_score > 0),
    )

    return FeedResponse(
        items=schemas,
        top_stories=TopStoriesSchema(
            top_deal=_s("Top Deal"),
            top_macro=_s("Top Macro Story"),
            top_single_name=_s("Top Single Name"),
            top_price_move=_s("Top Price Move"),
            top_policy_risk=_s("Top Policy / Risk"),
        ),
        market_take=entry.market_take,
        market_brief=brief_schema,
        sector_data=sector_schema,
        theme_intelligence=theme_schemas,
        industry_activation=activation_schemas,
        total=len(items),
        sources=sorted({i.source for i in items}),
        category_breakdown=category_breakdown(items),
        source_breakdown=source_breakdown(items),
        promo_excluded=entry.promo_excluded,
        errors=entry.errors,
        top_stories_debug=entry.debug_log,
        clusters=cluster_schemas,
        what_matters_now=wmn_schemas,
        events=event_schemas,
        explanations=getattr(entry, "explanations", None) or {},
        is_stale=snapshot_is_stale(entry),
        generated_at=entry.generated_at.isoformat(),
        cache_age_seconds=round(age, 1),
    )


def _run_inline(
    categories: str,
    sources:    str,
    fresh_only: bool,
) -> ProcessedFeed:
    """
    Run the pipeline synchronously (blocking) for filter combos not pre-warmed.
    Result is written to the cache so subsequent calls are instant.
    """
    key = make_cache_key(categories, sources, fresh_only)
    log.info("[api] cold-start inline pipeline  key=%s", key)
    t0 = time.perf_counter()
    from app.request_budget import feed_recompute_budget
    with feed_recompute_budget.acquire():
        entry = run_pipeline(categories=categories, sources=sources, fresh_only=fresh_only)
        feed_cache.set(key, entry)
    log.info("[api] inline pipeline done in %.2fs", time.perf_counter() - t0)
    return entry


# ── Endpoints ─────────────────────────────────────────────────────────────────

@router.get("/regulators/", response_model=list[RegulatoryGroup])
def list_regulatory_documents() -> list[RegulatoryGroup]:
    """Independent, cached documents. No feed refresh or evidence mutation."""
    return regulatory_documents.snapshot()


@router.get("/sources/", response_model=list[SourceInfo])
def list_sources() -> list[SourceInfo]:
    """All registered feed sources."""
    return [SourceInfo(name=name, category=cat) for name, _, cat in FEED_REGISTRY]


@router.get("/status", response_model=FeedStatusResponse)
def feed_status() -> FeedStatusResponse:
    """Cache health — ages, item counts, error counts per warm target."""
    warm = [
        {"categories": c, "sources": s, "fresh_only": f}
        for c, s, f in WARM_TARGETS
    ]
    entries_info: list[dict[str, Any]] = []
    for c, s, f in WARM_TARGETS:
        key   = make_cache_key(c, s, f)
        entry = feed_cache.get(key)
        age   = feed_cache.age_seconds(key)
        if entry:
            entries_info.append({
                "key":             key,
                "categories":      c or "(all)",
                "items":           len(entry.items),
                "errors":          len(entry.errors),
                "is_refreshing":   entry.is_refreshing,
                "generated_at":    entry.generated_at.isoformat(),
                "age_seconds":     round(age or 0, 1),
            })
        else:
            entries_info.append({
                "key":        key,
                "categories": c or "(all)",
                "status":     "cold",
            })
    return FeedStatusResponse(
        cache_keys=[make_cache_key(c, s, f) for c, s, f in WARM_TARGETS],
        warm_targets=warm,
        entries=entries_info,
        diagnostics=_build_diagnostics(),
    )


def _build_diagnostics() -> dict[str, Any]:
    """Assemble the read-only, sanitized diagnostics record. Each warm target
    carries its OWN attempt/success/failure/persistence (finding 3) merged with
    the live cache entry; the refresher section holds only genuinely global
    state (thread liveness + loop-fatal error)."""
    from app.diagnostics import diagnostics
    targets: list[dict[str, Any]] = []
    refresher: dict[str, Any] = {"thread_alive": diagnostics.refresher_alive(),
                                 "last_error": None}
    for c, s, f in WARM_TARGETS:
        key = make_cache_key(c, s, f)
        rec = diagnostics.status_for(key)
        # If the diagnostics store itself failed, status_for returns an explicit
        # unavailable fallback. Preserve it verbatim — do NOT reconstruct the
        # target as a normal record full of nulls (that would read as a healthy
        # but idle target and mask the outage).
        if rec.get("diagnostics_available") is False:
            targets.append({
                "key": key,
                "target": (c or "(all)"),
                "diagnostics_available": False,
                "diagnostics_error": rec.get("diagnostics_error"),
            })
            continue
        refresher["last_error"] = rec.get("refresher_last_error")
        entry = feed_cache.get(key)
        gen_iso = entry.generated_at.isoformat() if entry else None
        age = feed_cache.age_seconds(key)
        attempt = rec.get("last_attempt_at")
        targets.append({
            "key": key,
            "target": (c or "(all)"),
            "diagnostics_available": True,
            # cache liveness
            "cache_generated_at": gen_iso,
            "cache_age_seconds": round(age, 1) if age is not None else None,
            "is_refreshing": entry.is_refreshing if entry else None,
            "cache_predates_last_refresh": bool(gen_iso and attempt and gen_iso < attempt),
            # per-target supervision (independent of other targets)
            "last_attempt_at": rec.get("last_attempt_at"),
            "last_success_at": rec.get("last_success_at"),
            "last_cycle_started_id": rec.get("last_cycle_started_id"),
            "last_cycle_completed_id": rec.get("last_cycle_completed_id"),
            "last_attempt_succeeded": rec.get("last_attempt_succeeded"),
            "last_error": rec.get("last_error"),
            "published_at": rec.get("published_at"),
            # persistence health per sink (finding 7)
            "persistence": rec.get("persistence"),
            # compatibility load (finding 2)
            "cache_loaded_from_disk": rec.get("cache_loaded_from_disk"),
            "cache_schema_compatible": rec.get("cache_schema_compatible"),
            "compatibility_fields_cleared": rec.get("compatibility_fields_cleared"),
            "compatibility_clear_reasons": rec.get("compatibility_clear_reasons"),
            "cache_load": rec.get("cache_load"),
            # last cycle produced for this target
            "cycle": rec.get("cycle"),
        })
    return {"refresher": refresher, "targets": targets}


@router.get("/", response_model=FeedResponse)
def get_feed(
    background_tasks: BackgroundTasks,
    categories:       str  = Query(default="", max_length=256, description="Comma-separated category filter"),
    sources:          str  = Query(default="", max_length=1024, description="Comma-separated source filter"),
    fresh_only:       bool = Query(default=False, description="Only show items from last 48h"),
    force_refresh:    bool = Query(default=False, description="Run pipeline synchronously and return fresh data"),
    refresh:          bool = Query(default=False, description="Alias for force_refresh (?refresh=true)"),
    use_ai:           bool = Query(default=True,  description="(ignored — background job always uses AI)"),
    model_name:       str  = Query(default="",    description="(ignored — model set via settings)"),
) -> FeedResponse:
    """
    Return the fully-processed feed from cache.  Responses are instant.

    If force_refresh=True or refresh=True, the full pipeline runs synchronously
    on this request and the fresh result is written to cache before returning.
    The response will have is_stale=False and a current generated_at timestamp.

    For filter combos not pre-warmed, the pipeline runs inline on first call
    and is cached for all subsequent calls.
    """
    t0  = time.perf_counter()
    key = make_cache_key(categories, sources, fresh_only)

    do_refresh = force_refresh or refresh

    if do_refresh:
        log.info("[feed] refresh=true forcing synchronous recompute  key=%s", key)
        try:
            # _run_inline is the proven cold-start path: run_pipeline + feed_cache.set
            entry = _run_inline(categories, sources, fresh_only)
            age   = 0.0
            raw_themes      = getattr(entry, "theme_intelligence",  []) or []
            raw_activations = getattr(entry, "industry_activation", []) or []
            log.info(
                "[feed] recomputed  themes=%d  activations=%d  active_industries=%d  is_stale=False",
                len(raw_themes),
                len(raw_activations),
                sum(1 for ia in raw_activations if ia.score > 0),
            )
        except Exception as exc:
            from fastapi import HTTPException
            if isinstance(exc, HTTPException):
                raise
            log.exception(
                "[feed] refresh pipeline FAILED  key=%s  error=%r — falling back to cache",
                key, exc,
            )
            # Fall back to whatever is in cache rather than returning a bare 500.
            entry = feed_cache.get(key)
            if entry is None:
                from fastapi import HTTPException
                raise HTTPException(
                    status_code=503,
                    detail="Refresh is temporarily unavailable and no cached feed is ready.",
                )
            age = feed_cache.age_seconds(key) or 0.0
            log.info("[feed] serving stale cache after refresh failure  key=%s  age=%.0fs", key, age)
    else:
        entry = feed_cache.get(key)
        age   = feed_cache.age_seconds(key) or 0.0

        if entry is None:
            # Cold-start: run inline and cache (only happens for non-warm combos)
            entry = _run_inline(categories, sources, fresh_only)
            age   = 0.0

        log.info(
            "[feed] returning cache  key=%s  age=%.0fs  stale=%s",
            key, age, entry.is_refreshing,
        )

    log.info(
        "[feed] GET /feed/ served in %.3fs  key=%s  items=%d  age=%.0fs  stale=%s",
        time.perf_counter() - t0, key, len(entry.items), age, entry.is_refreshing,
    )
    return _build_response(entry, age)


@router.get("/freshness/", response_model=FeedFreshnessResponse)
def feed_freshness(
    categories: str  = Query(default=""),
    sources:    str  = Query(default=""),
    fresh_only: bool = Query(default=False),
) -> FeedFreshnessResponse:
    """
    Lightweight polling endpoint — returns only freshness metadata, no feed data.
    Frontend polls this every 60 s to detect new stories without transferring full payload.
    """
    key   = make_cache_key(categories, sources, fresh_only)
    entry = feed_cache.get(key)
    age   = feed_cache.age_seconds(key) or 0.0
    if entry is None:
        return FeedFreshnessResponse(
            generated_at="",
            is_stale=True,
            cache_age_seconds=0.0,
            item_count=0,
        )
    return FeedFreshnessResponse(
        generated_at=entry.generated_at.isoformat(),
        is_stale=snapshot_is_stale(entry),
        cache_age_seconds=round(age, 1),
        item_count=len(entry.items),
    )


# ── Activation debug endpoint ─────────────────────────────────────────────────

@router.get("/activation-debug")
def activation_debug() -> dict:
    """
    Returns raw theme + industry activation data. READ-ONLY.

    This endpoint no longer mutates state. It previously accepted ?refresh=true,
    which re-ran extraction and wrote the (possibly empty) results back onto the
    shared global cache entry — a state-changing GET that any authenticated user,
    or a cross-site CSRF navigation via the cookie→Bearer proxy fallback, could
    use to blank out themes/industries for everyone (and a partial upstream
    failure silently persisted []). Removed for that reason.

    Full feed refresh remains available through the main feed endpoint. Its
    failure and cache-replacement behavior is outside this endpoint's read-only
    contract and is tracked separately in the security-hardening backlog.

    Returned fields:
      data_source         — always "cached" (read-only)
      cache_age_seconds   — age of the underlying cache entry
      cluster_count       — total clusters available for extraction
      theme_count         — themes that passed the activation threshold
      industry_count      — all industries (12 total when pipeline runs)
      active_industry_count — industries with score > 0
      scored_clusters[]   — first 5 clusters with per-theme scores (debug)
    """
    import re as _re
    from datetime import datetime, timezone as _tz
    from app.processed_cache import feed_cache, make_cache_key
    from app.theme_graph import THEME_CATALOG, _PUNCT_RE

    key   = make_cache_key("", "", False)
    entry = feed_cache.get(key)
    if entry is None:
        return {"error": "cache cold — pipeline has not run yet"}

    clusters = getattr(entry, "clusters", []) or []
    age_s = feed_cache.age_seconds(key) or 0.0
    data_source = "cached"

    # Read-only: report whatever the background pipeline last wrote. This
    # endpoint never mutates the shared cache (see docstring).
    themes      = getattr(entry, "theme_intelligence", []) or []
    activations = getattr(entry, "industry_activation", []) or []

    sector_data = getattr(entry, "sector_data", None)

    theme_list = [
        {
            "id":            t.id,
            "name":          t.name,
            "confidence":    t.confidence,
            "strength":      t.signal_strength,
            "industries":    t.related_industries,
            "cluster_count": len(t.contributing_cluster_ids),
            "story_count":   t.contributing_story_count,
            "momentum":      t.momentum_label,
        }
        for t in themes
    ]

    industry_list = [
        {
            "industry":   ia.industry,
            "score":      ia.score,
            "sentiment":  ia.sentiment,
            "stories":    ia.active_story_count,
            "themes":     ia.related_theme_names,
            "assets":     ia.related_assets,
            "momentum":   ia.momentum_label,
            "confidence": ia.confidence_label,
        }
        for ia in activations
    ]

    sector_list = [
        {
            "name":      s.name,
            "score":     s.signal_score,
            "count":     s.signal_count,
            "sentiment": s.impact_sentiment,
            "align":     s.regime_alignment,
        }
        for s in (sector_data.sectors if sector_data else [])
    ]

    # Per-cluster scoring breakdown for first 5 clusters — shows exactly
    # what each cluster scores for each theme (entity hits + keyword hits).
    scored_clusters = []
    for c in clusters[:5]:
        p         = c.primary
        title     = (getattr(p, "title",   "") or "")
        snippet   = (getattr(p, "snippet", "") or "")
        entities  = getattr(p, "affected_entities", []) or []
        ent_upper = {e.upper() for e in entities}
        title_n   = " " + _PUNCT_RE.sub(" ", title.lower())   + " "
        snippet_n = " " + _PUNCT_RE.sub(" ", snippet.lower()) + " "

        theme_scores: dict[str, dict] = {}
        for theme_id, cfg in THEME_CATALOG.items():
            te  = cfg["entities"]
            raw = 0.0
            # Entity exact match
            e_hits = sum(1 for e in te if e.upper() in ent_upper)
            # Entity text-scan
            for tkr in te:
                if f" {tkr.lower()} " in title_n or f" {tkr.lower()} " in snippet_n:
                    e_hits += 1
                    break
            raw += min(e_hits * 3.0, 9.0)
            # Keyword match (normalized)
            kw_hits = 0
            kw_score = 0.0
            matched_kws: list[str] = []
            for kw in cfg["keywords"]:
                if kw_hits >= 3:
                    break
                kw_p = f" {_PUNCT_RE.sub(' ', kw.lower())} "
                if kw_p in title_n:
                    kw_score += 2.0; kw_hits += 1; matched_kws.append(kw)
                elif kw_p in snippet_n:
                    kw_score += 1.0; kw_hits += 1; matched_kws.append(kw)
            raw += kw_score
            if raw > 0:
                theme_scores[theme_id] = {"raw": round(raw, 1), "kws": matched_kws, "e_hits": e_hits}

        scored_clusters.append({
            "title":        title[:120],
            "entities":     entities,
            "title_norm":   title_n.strip()[:120],
            "theme_scores": theme_scores,
        })

    # Sample clusters (non-scored) for items 6-10
    sample_clusters = []
    for c in clusters[:10]:
        p = c.primary
        sample_clusters.append({
            "id":              c.id,
            "title":           (getattr(p, "title", "") or "")[:120],
            "source":          getattr(p, "source", ""),
            "category":        getattr(p, "category", ""),
            "signal_score":    getattr(p, "signal_score", 0),
            "signal_strength": getattr(p, "signal_strength", ""),
            "entities":        getattr(p, "affected_entities", []),
            "cluster_score":   c.cluster_score,
            "story_count":     c.story_count,
        })

    return {
        "data_source":           data_source,
        "generated_at":          entry.generated_at.isoformat(),
        "cache_age_seconds":     round(age_s, 1),
        "cluster_count":         len(clusters),
        "item_count":            len(entry.items),
        "theme_count":           len(themes),
        "themes":                theme_list,
        "industry_count":        len(activations),
        "active_industry_count": sum(1 for ia in activations if ia.score > 0),
        "industries":            industry_list,
        "sector_count":          len(sector_list),
        "active_sector_count":   sum(1 for s in sector_list if s["score"] > 0),
        "sectors":               sector_list,
        "sample_clusters":       sample_clusters,
        "scored_clusters":       scored_clusters,
        "regime":                getattr(sector_data, "derived_regime", "") if sector_data else "",
    }
