"""Path 1 paraphrase recall, separate from theme matching and event persistence.

The BBC/FT inputs retain public fields from authenticated cycle-3067 (Dec 1,
2026); signal scores are synthetic harness values. They are development
regressions, not new human benchmark labels.
Other examples are explicitly synthetic. Different categories and an empty
salient vocabulary isolate Path 1 in pair checks.
"""

from copy import deepcopy
from datetime import datetime, timedelta, timezone
from itertools import permutations

import pytest

from app.clustering import _should_cluster, cluster_items
from app.events import build_market_events
from app.feeds import FeedItem


@pytest.fixture
def hearing_pair():
    return [
        FeedItem(
            title="Jensen Huang tells US Congress he doesn't believe he gave "
                  "sensitive information to alleged China spy",
            snippet="The Nvidia CEO is facing questions from members of two "
                    "congressional committees on Capitol Hill.",
            url="https://www.bbc.co.uk/news/articles/cj5y12ge4rd3o?at_medium=RSS&at_campaign=rss",
            source="BBC World", category="Geopolitical",
            published_dt=datetime(2026, 12, 1, 19, 4, 12, tzinfo=timezone.utc),
            affected_entities=["NVDA"], signal_score=75,
        ),
        FeedItem(
            title="Huang says he did not give sensitive information to suspected Chinese spy",
            snippet="Nvidia chief to tell US Congress he did not believe the woman "
                    "he had an affair with was an intelligence asset",
            url="https://www.ft.com/content/b13343d9-0394-4a01-b904-4ac3cb0236a7?syn-25a6b1a6=1",
            source="FT Companies", category="Markets",
            published_dt=datetime(2026, 12, 1, 17, 20, 27, tzinfo=timezone.utc),
            affected_entities=["NVDA"], signal_score=75,
        ),
    ]


def assert_pair(pair, expected):
    a, b = pair
    assert _should_cluster(a, b) is expected
    assert _should_cluster(b, a) is expected


def test_captured_cross_category_paraphrase_merges_through_path1(hearing_pair):
    assert_pair(hearing_pair, True)


def test_captured_primary_keeps_existing_related_report_when_ft_joins(hearing_pair):
    nikkei = FeedItem(
        title="Nvidia's Jensen Huang denies knowing of Alice Huang's alleged China links",
        snippet="",
        url="https://asia.nikkei.com/business/tech/semiconductors/nvidia-s-jensen-huang-denies-knowing-of-alice-huang-s-alleged-china-links",
        source="Nikkei Asia", category="Geopolitical", published_dt=None,
        affected_entities=["NVDA"], signal_score=75,
    )
    # Captured primary ordering. Nikkei remains a Path 3 match, not evidence
    # that the new Path 1 route accepts an undated, excerpt-free report.
    articles = [*hearing_pair, nikkei]
    clusters = cluster_items(articles)
    assert len(clusters) == 1 and clusters[0].story_count == 3
    event = build_market_events(clusters, [],
                                now=datetime(2026, 12, 1, 21, tzinfo=timezone.utc))[0]
    assert {e.url for e in event.evidence} == {i.url for i in articles}
    assert event.source_count == event.corroboration_count == 3


def test_paraphrase_memberships_and_counts_reach_api_without_mutating_inputs(hearing_pair):
    from api.routes.feed import _build_response
    from app.processed_cache import ProcessedFeed

    # Third report is synthetic: same publisher, distinct URL, same event.
    third = deepcopy(hearing_pair[1])
    third.url = "https://fixtures.test/ft-hearing-update"
    articles = [*hearing_pair, third]
    before = deepcopy(articles)
    for order in permutations(articles):
        clusters = cluster_items(list(order))
        assert len(clusters) == 1
        assert clusters[0].story_count == 3
        events = build_market_events(clusters, [], now=datetime(2026, 12, 1, 21, tzinfo=timezone.utc))
        entry = ProcessedFeed(items=articles, top_stories={}, market_take="", errors={},
                              promo_excluded=0, debug_log=[], clusters=clusters, events=events)
        response = _build_response(entry, age=0)
        assert len(response.events) == 1
        event = response.events[0]
        assert {e.url for e in event.evidence} == {i.url for i in articles}
        assert len(event.evidence) == 3
        assert event.source_count == event.corroboration_count == 2
    assert articles == before


@pytest.mark.parametrize("left,right,excerpt", [
    ("Tesla says it recalled electric vehicles after unexpected battery fires during testing",
     "Regulators investigate Tesla move to recall electric vehicles over battery fires",
     "The recall investigation is being conducted in Norway."),
    ("Microsoft lawyers filed patent infringement litigation against the cloud rival",
     "Rival responds as Microsoft prepares to file patent infringement complaint over cloud software",
     "The dispute will be heard in Delaware."),
])
def test_synthetic_paraphrases_beyond_hearing(left, right, excerpt, hearing_pair):
    a, b = hearing_pair
    a.title, b.title = left, right
    a.snippet = b.snippet = excerpt
    a.affected_entities = b.affected_entities = ["TSLA" if "Tesla" in left else "MSFT"]
    assert_pair([a, b], True)


@pytest.mark.parametrize("change", [
    "no_excerpts", "company_boilerplate", "different_objects", "different_incidents",
    "snippet_only", "different_entities", "bridge_entity", "different_numbers",
    "missing_time", "outside_window", "generic_context", "context_beyond_excerpt",
    "generated_summary_only",
])
def test_paraphrase_route_fails_closed_without_event_support(change, hearing_pair):
    a, b = hearing_pair
    if change == "no_excerpts":
        a.snippet = b.snippet = ""
    elif change == "company_boilerplate":
        a.snippet = b.snippet = "Nvidia is a global technology company."
    elif change == "generic_context":
        a.snippet = b.snippet = "China markets on Tuesday."
    elif change == "context_beyond_excerpt":
        a.snippet = b.snippet = " " * 500 + "Congress"
    elif change == "generated_summary_only":
        a.snippet = b.snippet = ""
        a.summary = b.summary = "The hearing took place in Congress."
    elif change == "different_objects":
        b.title = "Huang says he did not give advanced chips to suspected Chinese spy"
    elif change == "different_incidents":
        b.title = "Huang says he did not give sensitive information to rival chipmakers"
    elif change == "snippet_only":
        a.title = "Nvidia partners with Cerebras on software"
        b.title = "Nvidia faces questions about export laws"
        a.snippet = b.snippet = hearing_pair[0].snippet + " give sensitive information to a spy in Congress"
    elif change == "different_entities":
        b.affected_entities = ["AMD"]
    elif change == "bridge_entity":
        b.affected_entities = ["NVDA", "MSFT"]
    elif change == "different_numbers":
        a.title += " in 2024"
        b.title += " in 2026"
    elif change == "missing_time":
        b.published_dt = None
    elif change == "outside_window":
        b.published_dt = a.published_dt + timedelta(hours=6, seconds=1)
    assert_pair([a, b], False)


def test_paraphrase_six_hour_boundary(hearing_pair):
    a, b = hearing_pair
    b.published_dt = a.published_dt + timedelta(hours=6)
    assert_pair([a, b], True)


def test_same_occurrence_does_not_assert_claim_agreement(hearing_pair):
    a, b = hearing_pair
    # Synthetic opposing account of the same alleged act. Association must not
    # remove the negation/attribution or pretend the source claims agree.
    b.title = "Huang admits he gave sensitive information to suspected Chinese spy"
    before = deepcopy(hearing_pair)
    assert_pair(hearing_pair, True)
    event = build_market_events(cluster_items(hearing_pair), [],
                                now=datetime(2026, 12, 1, 21, tzinfo=timezone.utc))[0]
    assert {e.title for e in event.evidence} == {a.title, b.title}
    assert hearing_pair == before


def test_existing_lexical_merge_without_excerpt_or_timestamp_is_unchanged(hearing_pair):
    a, b = hearing_pair
    b.title = a.title
    a.snippet = b.snippet = ""
    b.published_dt = None
    assert_pair(hearing_pair, True)


def test_unrelated_same_company_story_stays_separate_in_every_order(hearing_pair):
    # Retained title/excerpt/category/timestamp from the same production cycle.
    partnership = FeedItem(
        title="Nvidia Collaborates with Longtime Chip Rival Cerebras",
        snippet="Nvidia said Tuesday it is working with Cerebras, a rival AI server "
                "chip designer so that software developers can use both chips "
                "simultaneously to power AI applications involving coding and "
                "scientific and financial analysis. The move is another example "
                "of Nvidia’s push to partner with rival ...",
        url="https://www.theinformation.com/briefings/nvidia-collaborates-longtime-chip-rival-cerebras",
        source="The Information", category="Markets",
        published_dt=datetime(2026, 12, 1, 17, 9, 49, tzinfo=timezone.utc),
        affected_entities=["NVDA", "Semiconductors"], signal_score=75,
    )
    before = deepcopy([*hearing_pair, partnership])
    for order in permutations([*hearing_pair, partnership]):
        clusters = cluster_items(list(order))
        memberships = {frozenset([c.primary.url, *(i.url for i in c.related)]) for c in clusters}
        assert memberships == {frozenset(i.url for i in hearing_pair), frozenset([partnership.url])}
    assert [*hearing_pair, partnership] == before
