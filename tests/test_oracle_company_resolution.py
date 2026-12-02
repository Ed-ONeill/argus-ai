"""Oracle/Buffett name-sense regression; independent of clustering and themes.

Retained inputs are title/snippet excerpts from the authenticated December 1
feed. Synthetic controls are marked explicitly; these are not benchmark labels.
"""

from copy import deepcopy
from datetime import datetime, timezone

import pytest

from app.clustering import StoryCluster
from app.companies import resolve_companies
from app.events import build_market_events
from app.feeds import FeedItem, _extract_entities
from app.theme_graph import ThemeIntelligence


NOW = datetime(2026, 12, 1, 23, 58, tzinfo=timezone.utc)
BLOOMBERG = (
    "Warren Buffett, ‘Oracle’ to Generations of Investors, Dies at 96",
    "Warren Buffett, the superstar investor whose eye for underappreciated companies "
    "made him a billionaire many times over and a folk hero to stock pickers "
    "everywhere, has died. He was 96.",
)
MARKETWATCH = (
    "Warren Buffett, the world’s best-known investor and former chairman of "
    "Berkshire Hathaway, dies at 96",
    "Known as the “Oracle of Omaha” for his closely followed pronouncements on "
    "markets and investing as well as his folksy demeanor and practical lifestyle "
    "tips, Buffett is seen as perhaps the most successful investor of the past "
    "six decades or more.",
)
CNBC = (
    "Warren Buffett, the billionaire sage of investing, dies at age 96",
    "An affable tycoon and philanthropist, Warren Buffett became one of the "
    "world's richest and most respected investors.",
)
EPITHETS = [
    pytest.param(*BLOOMBERG, id="retained-bloomberg-headline"),
    pytest.param(BLOOMBERG[0].replace("Generations", "Legions"),
                 BLOOMBERG[1].replace("superstar", "masterful"),
                 id="retained-updated-headline"),
    pytest.param(*MARKETWATCH, id="retained-marketwatch-snippet"),
    pytest.param('Buffett, the "Oracle of Omaha", speaks to investors', "",
                 id="synthetic-straight-quotes"),
    pytest.param("The ORACLE OF OMAHA discusses markets", "",
                 id="synthetic-upper-case"),
]


@pytest.mark.parametrize("title,snippet", EPITHETS)
@pytest.mark.parametrize("hints", [[], ["ORCL"]], ids=["no-hints", "prior-orcl-hint"])
def test_buffett_epithet_does_not_resolve_to_oracle(title, snippet, hints):
    assert "ORCL" not in resolve_companies(f"{title} {snippet}", entities=hints)
    item = FeedItem(title=title, snippet=snippet, source="Bloomberg Markets",
                    category="Markets", url="https://example.com/nickname")
    assert "ORCL" not in _extract_entities(item)


@pytest.mark.parametrize("text", [
    "Oracle reports higher cloud revenue",
    "Oracle Corporation announces a new database product",
    "‘Oracle’ reports higher cloud revenue",
    '"Oracle" reports higher cloud revenue',
    "$ORCL reports higher cloud revenue",
    "Oracle (ORCL) reports higher cloud revenue",
    "ORCL reports higher cloud revenue",
    "Buffett discusses Oracle earnings",
    "The Oracle of Omaha discusses Oracle earnings",
    "Oracle earnings draw comment from the Oracle of Omaha",
    "The Oracle of Omaha discusses $ORCL shares",
    "The Oracle of Omaha discusses ORCL shares",
    "Buffett, ‘Oracle’ to Generations of Investors, discusses Oracle Corporation",
    "Buffett, the Oracle of Omaha, discusses Microsoft and Oracle",
])
@pytest.mark.parametrize("hints", [[], ["ORCL"]], ids=["no-hints", "orcl-hint"])
def test_synthetic_genuine_oracle_mentions_survive(text, hints):
    assert "ORCL" in resolve_companies(text, entities=hints)
    item = FeedItem(title=text, source="Bloomberg Markets", category="Markets",
                    url="https://example.com/company")
    assert "ORCL" in _extract_entities(item)


def test_oracle_hint_requires_current_text_support_even_after_headline_changes():
    # A previous extraction must not turn into independent evidence once the
    # source headline drops the nickname. Other hint contracts remain unchanged.
    assert resolve_companies(" ".join(CNBC), entities=["ORCL", "MSFT"]) == ["MSFT"]
    assert resolve_companies("", entities=["ORCL"]) == []
    assert resolve_companies("Oracle revenue rises", entities=["ORCL"]) == ["ORCL"]


@pytest.mark.parametrize("stale_hint", [False, True])
@pytest.mark.parametrize("linked_theme", [False, True])
def test_event_direct_companies_corrected_without_changing_evidence(stale_hint, linked_theme):
    # Fixed membership deliberately bypasses clustering. A prelinked theme is
    # preserved as context, never promoted to a directly named company.
    members = [FeedItem(title=title, snippet=snippet, source=source,
                       category="Markets", url=f"https://example.com/{i}",
                       published_dt=NOW, signal_score=75)
               for i, ((title, snippet), source) in enumerate([
                   (BLOOMBERG, "Bloomberg Markets"), (CNBC, "CNBC Companies")])]
    for member in members:
        member.affected_entities = _extract_entities(member)
    if stale_hint:
        members[0].affected_entities = ["ORCL"]
    before = deepcopy(members)
    cluster = StoryCluster(id="buffett-fixed-membership", primary=members[0],
                           related=members[1:], cluster_score=0.75,
                           theme_label="", story_count=2)
    themes = [ThemeIntelligence(
        id="fixed-theme", name="Fixed theme", description="", confidence=70,
        signal_strength="strong", momentum_direction="bullish",
        related_assets=["ORCL", "MSFT"], related_industries=["Software"],
        contributing_cluster_ids=[cluster.id], causal_narrative="",
    )] if linked_theme else []
    theme_before = deepcopy(themes)
    (event,) = build_market_events([cluster], themes, now=NOW)
    assert event.companies_direct == []
    assert event.companies == (["ORCL", "MSFT"] if linked_theme else [])
    assert event.theme_ids == (["fixed-theme"] if linked_theme else [])
    assert event.source_count == event.corroboration_count == 2
    assert [(e.title, e.source, e.url, e.qualified) for e in event.evidence] == [
        (m.title, m.source, m.url, True) for m in members]
    assert members == before
    assert themes == theme_before


def test_genuine_oracle_in_another_event_member_remains_direct():
    members = [FeedItem(title=title, source=source, category="Markets",
                       url=f"https://example.com/{i}", published_dt=NOW)
               for i, (title, source) in enumerate([
                   ("The Oracle of Omaha discusses technology investments", "Bloomberg Markets"),
                   ("Buffett discusses Oracle Corporation", "CNBC Companies")])]
    cluster = StoryCluster(id="mixed-fixed-membership", primary=members[0],
                           related=members[1:], cluster_score=0.75,
                           theme_label="", story_count=2)
    (event,) = build_market_events([cluster], [], now=NOW)
    assert event.companies_direct == ["ORCL"]
    assert event.source_count == event.corroboration_count == 2
