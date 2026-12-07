"""Zero-API-key DuckDuckGo/DDGS web search and clean web page fetcher."""

import asyncio
import html
import re
from typing import List, Tuple
from urllib.parse import parse_qs, unquote, urlparse
import httpx

from aiterm.privacy.guard import PrivacyGuard

_HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
        "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
    ),
    "Accept-Language": "en-US,en;q=0.9",
}

WEB_SEARCH_RE = re.compile(r"<web_search>([\s\S]*?)</web_search>", re.IGNORECASE)
FETCH_URL_RE = re.compile(r"<fetch_url>([\s\S]*?)</fetch_url>", re.IGNORECASE)


def extract_web_search_queries(text: str) -> List[str]:
    cleaned = re.sub(r"<think>[\s\S]*?</think>", "", text, flags=re.IGNORECASE)
    return [m.group(1).strip() for m in WEB_SEARCH_RE.finditer(cleaned) if m.group(1).strip()]


def extract_fetch_urls(text: str) -> List[str]:
    cleaned = re.sub(r"<think>[\s\S]*?</think>", "", text, flags=re.IGNORECASE)
    return [m.group(1).strip() for m in FETCH_URL_RE.finditer(cleaned) if m.group(1).strip()]


def _unwrap_ddg_url(raw_href: str) -> str:
    href = html.unescape(raw_href).strip()
    if href.startswith("//"):
        href = "https:" + href
    parsed = urlparse(href)
    if "duckduckgo.com" in parsed.netloc and parsed.path.startswith("/l/"):
        qs = parse_qs(parsed.query)
        if "uddg" in qs and qs["uddg"]:
            return unquote(qs["uddg"][0])
    return href


def _strip_tags(raw_html: str) -> str:
    text = re.sub(r"<[^>]+>", " ", raw_html)
    text = html.unescape(text)
    return re.sub(r"\s+", " ", text).strip()


def _parse_ddg_html(body: str, max_results: int) -> List[Tuple[str, str, str]]:
    results: List[Tuple[str, str, str]] = []
    # Match result links + snippets from html.duckduckgo.com
    link_re = re.compile(
        r'<a[^>]*class="[^"]*result__a[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)</a>',
        re.IGNORECASE,
    )
    snippet_re = re.compile(
        r'<a[^>]*class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)</a>|'
        r'<div[^>]*class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)</div>',
        re.IGNORECASE,
    )
    links = list(link_re.finditer(body))
    snippets = list(snippet_re.finditer(body))

    for idx, m in enumerate(links[:max_results]):
        url = _unwrap_ddg_url(m.group(1))
        title = _strip_tags(m.group(2))
        snippet = ""
        if idx < len(snippets):
            raw_snip = snippets[idx].group(1) or snippets[idx].group(2) or ""
            snippet = _strip_tags(raw_snip)
        if title and url:
            results.append((title, url, snippet))
    return results


def _parse_ddg_lite(body: str, max_results: int) -> List[Tuple[str, str, str]]:
    results: List[Tuple[str, str, str]] = []
    link_re = re.compile(
        r'<a[^>]*class="[^"]*result-link[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)</a>',
        re.IGNORECASE,
    )
    snip_re = re.compile(
        r'<td[^>]*class="[^"]*result-snippet[^"]*"[^>]*>([\s\S]*?)</td>',
        re.IGNORECASE,
    )
    links = list(link_re.finditer(body))
    snips = list(snip_re.finditer(body))
    for idx, m in enumerate(links[:max_results]):
        url = _unwrap_ddg_url(m.group(1))
        title = _strip_tags(m.group(2))
        snippet = _strip_tags(snips[idx].group(1)) if idx < len(snips) else ""
        if title and url:
            results.append((title, url, snippet))
    return results


async def web_search(query: str, max_results: int = 6, timeout: float = 15.0) -> str:
    """Search the web via DDGS (DuckDuckGo & zero-API-key multi-engine auto fallback)."""
    clean_q = query.strip()
    if not clean_q:
        return "Empty search query."

    results: List[Tuple[str, str, str]] = []

    # 1. Primary: ddgs library (multi-engine auto fallback, zero API key required)
    try:
        def _run_ddgs() -> List[Tuple[str, str, str]]:
            from ddgs import DDGS
            items = list(DDGS().text(clean_q, max_results=max_results, backend="auto"))
            return [
                (
                    str(r.get("title") or "").strip(),
                    str(r.get("href") or r.get("link") or "").strip(),
                    str(r.get("body") or r.get("snippet") or "").strip(),
                )
                for r in items
                if r.get("title") and (r.get("href") or r.get("link"))
            ]

        results = await asyncio.wait_for(asyncio.to_thread(_run_ddgs), timeout=timeout)
    except Exception:
        results = []

    # 2. Fallback: direct DuckDuckGo HTML / Lite endpoints
    if not results:
        async with httpx.AsyncClient(headers=_HEADERS, follow_redirects=True, timeout=timeout) as client:
            try:
                resp = await client.post("https://html.duckduckgo.com/html/", data={"q": clean_q})
                if resp.status_code == 200:
                    results = _parse_ddg_html(resp.text, max_results)
            except Exception:
                pass
            if not results:
                try:
                    resp = await client.post("https://lite.duckduckgo.com/lite/", data={"q": clean_q})
                    if resp.status_code == 200:
                        results = _parse_ddg_lite(resp.text, max_results)
                except Exception as exc:
                    return f"Web search failed: {exc}"

    if not results:
        return f"No web results found for '{clean_q}'."

    lines = [f"Web search results for: {clean_q}\n"]
    for i, (title, url, snippet) in enumerate(results, 1):
        lines.append(f"{i}. {title}")
        lines.append(f"   URL: {url}")
        if snippet:
            lines.append(f"   {snippet}")
    return PrivacyGuard.redact_credentials("\n".join(lines))


def _rewrite_github_blob_url(url: str) -> str:
    """Rewrite GitHub /blob/ URLs to raw.githubusercontent.com for clean text fetching."""
    m = re.match(r"^https?://github\.com/([^/]+)/([^/]+)/blob/(.+)$", url.strip())
    if m:
        return f"https://raw.githubusercontent.com/{m.group(1)}/{m.group(2)}/{m.group(3)}"
    return url.strip()


def html_to_clean_text(raw_html: str) -> str:
    """Strip scripts, styles, navigation boilerplate, and HTML tags into readable text."""
    text = re.sub(
        r"<(?:script|style|noscript|svg|nav|header|footer|aside)[^>]*>[\s\S]*?</(?:script|style|noscript|svg|nav|header|footer|aside)>",
        " ",
        raw_html,
        flags=re.IGNORECASE,
    )
    text = re.sub(r"</(?:p|div|li|tr|h[1-6]|pre|blockquote|br)\s*>", "\n", text, flags=re.IGNORECASE)
    text = re.sub(r"<br\s*/?>", "\n", text, flags=re.IGNORECASE)
    text = re.sub(r"<[^>]+>", " ", text)
    text = html.unescape(text)
    lines = [re.sub(r"[ \t]+", " ", ln).strip() for ln in text.splitlines()]
    lines = [ln for ln in lines if ln]
    return "\n".join(lines)


async def web_fetch(url: str, max_chars: int = 12000, timeout: float = 18.0) -> str:
    """Fetch a webpage or raw doc URL cleanly without requiring any API key."""
    target = _rewrite_github_blob_url(url)
    if not re.match(r"^https?://", target, re.IGNORECASE):
        return f"Invalid URL (must start with http:// or https://): {url}"

    try:
        async with httpx.AsyncClient(headers=_HEADERS, follow_redirects=True, timeout=timeout) as client:
            resp = await client.get(target)
            resp.raise_for_status()
            ctype = resp.headers.get("content-type", "").lower()
            raw = resp.text
    except Exception as exc:
        return f"Failed to fetch {target}: {exc}"

    if "html" in ctype or "<html" in raw[:500].lower():
        cleaned = html_to_clean_text(raw)
    else:
        cleaned = raw.strip()

    if len(cleaned) > max_chars:
        cleaned = cleaned[:max_chars] + "\n... [content truncated]"

    return PrivacyGuard.redact_credentials(f"URL: {target}\n\n{cleaned}")
