"""SEC transport deadlines preserve materiality, identity and cached evidence."""
from datetime import datetime, timezone
from threading import Event, Lock

import feedparser
import httpx
import pytest

from app import feeds
from app.rss_transport import FeedFetchError

ATOM = b'''<feed xmlns="http://www.w3.org/2005/Atom"><title>Filings</title>
<entry><title>8-K</title><link href="https://www.sec.gov/Archives/fixture"/>
<summary>Item 2.02: Results of Operations and Financial Condition</summary>
<updated>2026-11-19T12:00:00Z</updated></entry></feed>'''


@pytest.fixture
def sec(monkeypatch):
    original_parse = feedparser.parse
    def parse_bytes(value, **kwargs):
        if isinstance(value, str) and value.startswith("http"):
            pytest.fail("unbounded URL parser used")
        return original_parse(value, **kwargs)
    monkeypatch.setattr(feedparser, "parse", parse_bytes)
    monkeypatch.setattr(feeds, "_sec_user_agent", lambda: "Argus Market Intelligence ops@example.org")
    monkeypatch.setattr(feeds, "_SEC_WATCHLIST", {"NVDA": "1", "MSFT": "2", "IBM": "3"})
    return feeds.FeedManager()


def test_sec_uses_bounded_transport_with_real_configured_identity(sec, monkeypatch):
    calls = []
    monkeypatch.setattr(feedparser, "parse", lambda *a, **kw: pytest.fail("unbounded URL parser used"))
    # Use an already parsed fixture so the patched parser forbids only runtime calls.
    parsed = {"entries": []}
    from types import SimpleNamespace
    monkeypatch.setattr(feeds, "read_feed", lambda url, **kw: (calls.append((url, kw)) or SimpleNamespace(**parsed)))
    sec._fetch_sec_watchlist()
    assert len(calls) == 3
    assert all(0 < c[1]["timeout_seconds"] <= 4 for c in calls)
    assert all(c[1]["user_agent"] == "Argus Market Intelligence ops@example.org" for c in calls)


def test_budget_exhaustion_returns_cached_rows_and_rotates_next_attempt(sec, monkeypatch):
    clock = [100.0]
    monkeypatch.setattr(feeds.time, "monotonic", lambda: clock[0])
    monkeypatch.setattr(feeds, "_SEC_BATCH_BUDGET_SECONDS", 5.0, raising=False)
    calls = []
    stale = feeds.FeedItem(title="retained", url="https://fixture.test/retained", source="SEC Filings", category="Company")
    for cik in ["1", "2", "3"]:
        sec._cache[feeds._SEC_8K_ATOM_URL.format(cik=cik)] = (0, [stale])
    def fail(url, **kw):
        calls.append(url)
        clock[0] += 6
        raise FeedFetchError("RSS request timed out", 60)
    monkeypatch.setattr(feeds, "read_feed", fail)
    out = sec._fetch_sec_watchlist()
    assert len(calls) == 1 and len(out) == 3
    assert "budget" in sec.fetch_errors["SEC:MSFT"]
    sec._fetch_sec_watchlist()
    assert calls[1] == feeds._SEC_8K_ATOM_URL.format(cik="2")


def test_material_filings_and_urls_unchanged_and_fresh_cache_skips_network(sec, monkeypatch):
    calls = []
    def read(url, **kw):
        calls.append(url)
        return feedparser.parse(ATOM)
    monkeypatch.setattr(feeds, "read_feed", read)
    out = sec._fetch_sec_watchlist()
    assert len(out) == 3
    assert out[0].title == "NVDA 8-K — Results of Operations and Financial Condition"
    assert out[0].url == "https://www.sec.gov/Archives/fixture"
    assert out[0].affected_entities == ["NVDA"]
    assert sec._fetch_sec_watchlist() == out
    assert len(calls) == 3


def test_access_failure_is_visible_and_backoff_preserves_stale_cache(sec, monkeypatch):
    clock = [100.0]
    monkeypatch.setattr(feeds.time, "monotonic", lambda: clock[0])
    monkeypatch.setattr(feeds.time, "sleep", lambda seconds: clock.__setitem__(0, clock[0] + seconds))
    calls = []
    stale = feeds.FeedItem(title="retained", url="https://fixture.test/retained", source="SEC Filings", category="Company")
    cached_url = feeds._SEC_8K_ATOM_URL.format(cik="1")
    sec._cache[cached_url] = (0, [stale])
    def denied(url, **kw):
        calls.append(url)
        raise FeedFetchError("HTTP 403: publisher access denied", 3600)
    monkeypatch.setattr(feeds, "read_feed", denied)
    assert sec._fetch_sec_watchlist() == [stale]
    assert len(calls) == 3 and len(sec.fetch_errors) == 3
    sec.fetch_errors.clear()
    assert sec._fetch_sec_watchlist(force_refresh=True) == [stale]
    assert len(calls) == 3 and "403" in sec.fetch_errors["SEC:NVDA"]
    assert sec._cache[cached_url][0] == 0
    clock[0] += 3601
    monkeypatch.setattr(feeds, "read_feed", lambda *a, **kw: feedparser.parse(ATOM))
    assert len(sec._fetch_sec_watchlist()) == 3
    assert sec.fetch_errors == {} and sec._retry_after == {}


def test_request_pacing_and_remaining_budget(sec, monkeypatch):
    clock = [100.0]
    monkeypatch.setattr(feeds.time, "monotonic", lambda: clock[0])
    monkeypatch.setattr(feeds.time, "sleep", lambda seconds: clock.__setitem__(0, clock[0] + seconds))
    monkeypatch.setattr(feeds, "_SEC_BATCH_BUDGET_SECONDS", 0.25)
    calls = []
    def read(url, **kw):
        calls.append((clock[0], kw["timeout_seconds"]))
        return feedparser.parse(ATOM)
    monkeypatch.setattr(feeds, "read_feed", read)
    assert len(sec._fetch_sec_watchlist()) == 3
    assert [row[0] for row in calls] == pytest.approx([100, 100.11, 100.22])
    assert [row[1] for row in calls] == pytest.approx([0.25, 0.14, 0.03])


def test_materiality_filter_still_rejects_routine_filings(sec, monkeypatch):
    routine = ATOM.replace(b"Item 2.02", b"Item 9.01")
    monkeypatch.setattr(feeds, "read_feed", lambda *a, **kw: feedparser.parse(routine))
    assert sec._fetch_sec_watchlist() == []
    assert sec.fetch_errors == {}


def test_slow_issuers_do_not_starve_tail_or_reorder_evidence(sec, monkeypatch):
    # Same rotation and failure positions as the twelve-issuer incident.
    order = "NVDA MSFT AMZN META GOOGL AVGO TSLA NEE CEG KKR BX APO".split()
    watch = {ticker: str(i) for i, ticker in enumerate(order)}
    monkeypatch.setattr(feeds, "_SEC_WATCHLIST", watch)
    sec._sec_cursor = order.index("AVGO")
    urls = {feeds._SEC_8K_ATOM_URL.format(cik=cik): t for t, cik in watch.items()}
    slow = {"TSLA", "NEE", "APO", "NVDA", "MSFT"}
    # Hold the first two slow downloads until a third request makes progress.
    released = Event()
    lock = Lock()
    active = peak = 0
    calls = []

    def read(url, **kw):
        nonlocal active, peak
        ticker = urls[url]
        with lock:
            calls.append(ticker)
            active += 1
            peak = max(peak, active)
        try:
            if ticker in {"TSLA", "NEE"} and not released.wait(2):
                raise RuntimeError("healthy issuer blocked behind slow issuers")
            if ticker == "CEG":
                released.set()
            if ticker in slow:
                reason = "RSS download exceeded time budget" if ticker == "TSLA" else "RSS request timed out"
                raise FeedFetchError(reason)
            return feedparser.parse(ATOM.replace(b"fixture", ticker.encode()))
        finally:
            with lock:
                active -= 1

    monkeypatch.setattr(feeds, "read_feed", read)
    out = sec._fetch_sec_watchlist()
    assert peak == 3
    assert calls == order[5:] + order[:5]
    assert set(sec.fetch_errors) == {f"SEC:{ticker}" for ticker in slow}
    assert "download exceeded" in sec.fetch_errors["SEC:TSLA"]
    assert all("timed out" in sec.fetch_errors[f"SEC:{t}"] for t in slow - {"TSLA"})
    expected = "AVGO CEG KKR BX AMZN META GOOGL".split()
    assert [item.affected_entities for item in out] == [[t] for t in expected]
    for item, ticker in zip(out, expected):
        assert item.url == f"https://www.sec.gov/Archives/{ticker}"
        assert item.title == f"{ticker} 8-K — Results of Operations and Financial Condition"
        assert item.snippet == f"SEC 8-K filing by {ticker}: Item 2.02 Results of Operations"
        assert (item.source, item.category) == ("SEC Filings", "Company")
        assert item.published_dt == datetime(2026, 11, 19, 12, tzinfo=timezone.utc)


def test_sec_shares_one_client_and_applies_each_remaining_timeout(sec, monkeypatch):
    clock = [100.0]
    monkeypatch.setattr(feeds.time, "monotonic", lambda: clock[0])
    monkeypatch.setattr(feeds.time, "sleep", lambda delay: clock.__setitem__(0, clock[0] + delay))
    monkeypatch.setattr(feeds, "_SEC_BATCH_BUDGET_SECONDS", 0.25)
    original_client = httpx.Client
    clients, requests = [], []

    def respond(request):
        requests.append(request)
        return httpx.Response(200, content=ATOM)

    def client(**kwargs):
        clients.append(original_client(transport=httpx.MockTransport(respond), **kwargs))
        return clients[-1]

    monkeypatch.setattr(httpx, "Client", client)
    rows = sec._fetch_sec_watchlist()
    assert len(rows) == 3 and not sec.fetch_errors
    assert sec._fetch_sec_watchlist() == rows
    assert len(clients) == 1 and clients[0].is_closed
    assert len(requests) == 3
    for request, timeout in zip(requests, [0.25, 0.14, 0.03]):
        assert request.headers["user-agent"] == "Argus Market Intelligence ops@example.org"
        assert all(value == pytest.approx(timeout) for value in request.extensions["timeout"].values())


def test_sec_rechecks_clock_after_early_wake_and_oversleep(sec, monkeypatch, caplog):
    clock = [100.0]
    sleeps = iter([0.10, 0.01, 0.20])
    monkeypatch.setattr(feeds.time, "monotonic", lambda: clock[0])
    monkeypatch.setattr(feeds.time, "sleep", lambda delay: clock.__setitem__(0, clock[0] + next(sleeps)))
    monkeypatch.setattr(feeds, "_SEC_BATCH_BUDGET_SECONDS", 0.25)
    calls = []
    parsed = feedparser.parse(ATOM)

    def read(url, **kw):
        calls.append(clock[0])
        return parsed

    monkeypatch.setattr(feeds, "read_feed", read)
    with caplog.at_level("INFO", logger=feeds.__name__):
        assert len(sec._fetch_sec_watchlist()) == 2
    assert calls == pytest.approx([100.0, 100.11])
    assert sec._sec_cursor == 2
    assert sec.fetch_errors == {"SEC:IBM": "SEC batch time budget exhausted"}
    assert "IBM=deferred(last_success_age=none)" in caplog.text


def test_sec_mixed_outcomes_keep_age_backoff_and_empty_success_distinct(sec, monkeypatch, caplog):
    monkeypatch.setattr(feeds.time, "time", lambda: 1000.0)
    stale = feeds.FeedItem(title="old", url="https://fixture.test/old", source="SEC Filings", category="Company")
    first, second, third = [feeds._SEC_8K_ATOM_URL.format(cik=cik) for cik in ("1", "2", "3")]
    sec._cache[first] = (100.0, [stale])
    sec._cache[second] = (200.0, [stale])
    calls = []

    def read(url, **kw):
        calls.append(url)
        if url == first:
            raise FeedFetchError("HTTP 429: publisher rate limit", 1200)
        if url == second:
            return feedparser.parse(ATOM.replace(b"Item 2.02", b"Item 9.01"))
        return feedparser.parse(ATOM)

    monkeypatch.setattr(feeds, "read_feed", read)
    with caplog.at_level("INFO", logger=feeds.__name__):
        rows = sec._fetch_sec_watchlist()
        assert sec._fetch_sec_watchlist() == rows
    assert calls == [first, second, third]
    assert len(rows) == 2 and rows[0] is stale and rows[1].affected_entities == ["IBM"]
    assert sec._cache[first] == (100.0, [stale])
    assert sec._cache[second] == (1000.0, [])
    assert sec.fetch_errors == {"SEC:NVDA": "HTTP 429: publisher rate limit"}
    assert "NVDA=failed(last_success_age=900s)" in caplog.text
    assert "NVDA=backoff(last_success_age=900s)" in caplog.text
    assert "MSFT=empty(last_success_age=0s)" in caplog.text
    assert "IBM=fetched(last_success_age=0s)" in caplog.text
    assert "IBM=cached(last_success_age=0s)" in caplog.text


def test_sec_client_setup_failure_keeps_cached_filings_and_sanitizes_error(sec, monkeypatch, caplog):
    old = feeds.FeedItem(title="old", url="https://fixture.test/old", source="SEC Filings", category="Company")
    url = feeds._SEC_8K_ATOM_URL.format(cik="1")
    sec._cache[url] = (0, [old])

    def fail(timeout):
        raise OSError("private configuration detail")

    monkeypatch.setattr(feeds, "feed_client", fail)
    assert sec._fetch_sec_watchlist() == [old]
    assert sec._cache[url][0] == 0
    assert sec.fetch_errors == {f"SEC:{t}": "OSError" for t in feeds._SEC_WATCHLIST}
    assert "private configuration detail" not in caplog.text
    assert sec._sec_cursor == 0
