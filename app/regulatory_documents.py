"""Original regulator documents, deliberately outside the event evidence pipeline."""

from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from html import unescape
import logging
import re
from threading import Lock
from typing import Literal
from urllib.parse import urlsplit

from app.rss_transport import FeedFetchError, read_feed

log = logging.getLogger(__name__)


@dataclass(frozen=True)
class Channel:
    key: str
    authority: str
    url: str
    host: str
    path: str
    date_field: Literal["published", "updated"]


CHANNELS = (
    Channel("ftc_releases", "FTC", "https://www.ftc.gov/feeds/press-release-competition.xml",
            "www.ftc.gov", "/news-events/news/press-releases/", "published"),
    Channel("cma_news", "CMA",
            "https://www.gov.uk/search/news-and-communications.atom?"
            "organisations%5B%5D=competition-and-markets-authority",
            "www.gov.uk", "/government/news/", "updated"),
    Channel("cma_cases", "CMA", "https://www.gov.uk/cma-cases.atom?case_type%5B%5D=mergers",
            "www.gov.uk", "/cma-cases/", "updated"),
)


@dataclass(frozen=True)
class Document:
    title: str
    url: str
    at: datetime


@dataclass(frozen=True)
class Group:
    key: str
    authority: str
    date_field: Literal["published", "updated"]
    status: Literal["ok", "stale", "unavailable"]
    checked_at: datetime | None
    documents: tuple[Document, ...]


def _official_link(source: Channel, link: str) -> bool:
    if not link.isascii() or not link.isprintable():
        return False
    try:
        parsed = urlsplit(link)
    except ValueError:
        return False
    return (parsed.scheme == "https" and parsed.netloc == source.host
            and not parsed.query and not parsed.fragment
            and parsed.path.startswith(source.path)
            and bool(re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9/-]*", parsed.path[len(source.path):])))


def parse_documents(source: Channel, entries: list, now: datetime) -> tuple[Document, ...]:
    """Keep one version per official page. Two pages with similar titles stay separate."""
    pages: dict[str, Document] = {}
    for entry in entries[:100]:
        link = entry.get("link")
        title = entry.get("title")
        if not isinstance(link, str) or not isinstance(title, str) or not _official_link(source, link):
            continue
        title = " ".join(unescape(re.sub("<[^>]*>", "", title)).split())
        if not title or len(title) > 500:
            continue
        try:
            # feedparser normalizes parsed times to UTC. Never use retrieval
            # time or substitute a case modification for an announcement.
            parts = entry.get(source.date_field + "_parsed")
            at = datetime(*parts[:6], tzinfo=timezone.utc)
        except (TypeError, ValueError, OverflowError):
            continue
        if at > now:
            continue
        key = link.rstrip("/")
        if key not in pages or pages[key].at < at:
            pages[key] = Document(title, link, at)
    return tuple(sorted(pages.values(), key=lambda d: d.at, reverse=True)[:5])


class DocumentCache:
    """Three fixed endpoints. A per-channel lock shares concurrent cache misses."""

    def __init__(self):
        self._locks = {c.key: Lock() for c in CHANNELS}
        self._entries: dict[str, tuple[datetime, Group]] = {}
        self._pool = ThreadPoolExecutor(max_workers=len(CHANNELS), thread_name_prefix="regulators")

    def _get(self, source: Channel, now: datetime) -> Group:
        with self._locks[source.key]:
            prior = self._entries.get(source.key)
            if prior and prior[0] > now:
                if prior[1].checked_at and now - prior[1].checked_at >= timedelta(hours=24):
                    return Group(source.key, source.authority, source.date_field,
                                 "unavailable", None, ())
                return prior[1]
            retry = 300
            try:
                feed = read_feed(source.url, timeout_seconds=5)
                documents = parse_documents(source, feed.entries, now)
                if not documents:
                    raise FeedFetchError("No usable regulator documents")
            except Exception as exc:
                if isinstance(exc, FeedFetchError):
                    retry = exc.retry_seconds
                log.warning("Regulator feed unavailable %s (%s)", source.key, type(exc).__name__)
                last = prior[1] if prior else None
                if last and last.checked_at and now - last.checked_at < timedelta(hours=24):
                    group = Group(source.key, source.authority, source.date_field,
                                  "stale", last.checked_at, last.documents)
                else:
                    group = Group(source.key, source.authority, source.date_field,
                                  "unavailable", None, ())
            else:
                retry = 900
                group = Group(source.key, source.authority, source.date_field, "ok", now, documents)
            self._entries[source.key] = (now + timedelta(seconds=retry), group)
            return group

    def snapshot(self, now: datetime | None = None) -> list[Group]:
        stamp = now or datetime.now(timezone.utc)
        jobs = [self._pool.submit(self._get, c, stamp) for c in CHANNELS]
        return [job.result() for job in jobs]


regulatory_documents = DocumentCache()
