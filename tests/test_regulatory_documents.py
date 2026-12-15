from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import pytest

from app import regulatory_documents as docs
from app.feeds import FEED_REGISTRY
from app.rss_transport import FeedFetchError

NOW = datetime(2026, 12, 15, 16, tzinfo=timezone.utc)
FTC, NEWS, CASE = docs.CHANNELS


def entry(source, title="Proposed order", offset=0, slug="sample"):
    return {"link": "https://" + source.host + source.path + slug,
            "title": title, source.date_field + "_parsed": (NOW - timedelta(hours=offset)).utctimetuple()}


@pytest.mark.parametrize("source", docs.CHANNELS)
def test_source_scope_and_date_basis(source):
    rows = [entry(source, "Same title", 2), entry(source, "Same title", 1, "second"),
            entry(source, "Correction &amp; update", 0, "sample/"), entry(source, offset=-1, slug="future")]
    out = docs.parse_documents(source, rows, NOW)
    assert [x.title for x in out] == ["Correction & update", "Same title"]
    assert out[0].at == NOW
    wrong = entry(source)
    wrong["updated_parsed" if source == FTC else "published_parsed"] = wrong.pop(source.date_field+"_parsed")
    assert not docs.parse_documents(source, [wrong], NOW)


@pytest.mark.parametrize("url", [
    "https://www.gov.uk.evil.example/government/news/report",
    "https://www.gov.uk@evil.example/government/news/report",
    "https://www.gov.uk/government/news/../reports", "javascript:alert(1)",
    "https://www.gov.uk/cma-cases/deal", "/government/news/news",
    "http://www.gov.uk/government/news/report", "https://www.gov.uk/government/news/",
    "https://www.gov.uk/government/news/test?next=anything",
])
def test_rejects_non_document_urls(url):
    assert not docs.parse_documents(NEWS, [dict(entry(NEWS), link=url)], NOW)


def test_bad_records_and_limits():
    rows = [dict(entry(FTC), published_parsed="invalid"), {}, dict(entry(FTC), title=" ")]
    rows.extend(entry(FTC, offset=i, slug=str(i)) for i in range(10, 0, -1))
    assert [d.url[-1] for d in docs.parse_documents(FTC, rows, NOW)] == list("12345")


def test_independent_channels_backoff_and_original_expiry(monkeypatch):
    cache = docs.DocumentCache()
    calls = []
    fail = set()

    def fetch(url, **kwargs):
        calls.append(url)
        source = next(c for c in docs.CHANNELS if c.url == url)
        if source in fail:
            raise FeedFetchError("denied", retry_seconds=86400)
        return SimpleNamespace(entries=[entry(source)])

    monkeypatch.setattr(docs, "read_feed", fetch)
    fail.add(CASE)
    snapshot = cache.snapshot(NOW)
    assert [s.status for s in snapshot] == ["ok", "ok", "unavailable"]
    assert cache.snapshot(NOW + timedelta(minutes=14)) == snapshot and len(calls) == 3
    fail.add(NEWS)
    refreshed = cache.snapshot(NOW + timedelta(minutes=16))
    assert len(calls) == 5
    assert [s.status for s in refreshed] == ["ok", "stale", "unavailable"]
    assert refreshed[1].checked_at == NOW and refreshed[1].documents == snapshot[1].documents
    expired = cache.snapshot(NOW + timedelta(days=1))
    assert expired[1].status == "unavailable" and not expired[1].documents
    fail.clear()
    assert all(s.status == "ok" for s in cache.snapshot(NOW + timedelta(days=3)))


def test_concurrent_reads_and_isolation(monkeypatch):
    calls = []
    cache = docs.DocumentCache()

    def fetch(url, **kwargs):
        calls.append(url)
        source = next(c for c in docs.CHANNELS if c.url == url)
        return SimpleNamespace(entries=[entry(source, "Same merger in every channel")])

    monkeypatch.setattr(docs, "read_feed", fetch)
    with ThreadPoolExecutor(4) as pool:
        snapshots = list(pool.map(cache.snapshot, [NOW] * 8))
    assert len(calls) == 3
    assert all(s == snapshots[0] for s in snapshots)
    assert [s.authority for s in snapshots[0]] == ["FTC", "CMA", "CMA"]
    assert len({s.documents[0].url for s in snapshots[0]}) == 3
    assert not {url for _, url, _ in FEED_REGISTRY}.intersection(calls)
