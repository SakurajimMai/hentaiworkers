"""Pure-Python tag normalization and DB duplicate-key helpers for Hanime crawler."""

from __future__ import annotations

import re
from collections.abc import Iterable

MAX_TAG_NAME_LENGTH = 100

# Material Icon ligature names and UI action tokens rendered inside Hanime1.me tag bars
DISALLOWED_TAG_TOKENS = frozenset({"add", "remove"})

# Matches an innermost parenthesized segment using half-width () or full-width （）
_INNERMOST_PARENS_RE = re.compile(r"[(\uff08][^()\uff08\uff09]*[)\uff09]")
_WHITESPACE_RE = re.compile(r"\s+")


def normalize_anime_tag(raw_tag: object) -> str:
    """Normalize a single scraped anime tag string.

    - Strips all half-width ``(...)`` and full-width ``（...）`` parenthesized
      segments (looping to handle nested or multiple parenthesized groups).
    - Collapses internal whitespace runs to a single space and strips edges.
    - Returns ``""`` for empty results, Material Icon / UI junk tokens
      (``add``, ``remove``, case-insensitive), or names exceeding ``VARCHAR(100)``.
    """
    if raw_tag is None or isinstance(raw_tag, (bool, bytes)):
        return ""

    current = str(raw_tag)
    if not current:
        return ""

    while True:
        next_value = _INNERMOST_PARENS_RE.sub("", current)
        if next_value == current:
            break
        current = next_value

    cleaned = _WHITESPACE_RE.sub(" ", current).strip()
    if not cleaned:
        return ""

    if cleaned.casefold() in DISALLOWED_TAG_TOKENS:
        return ""

    if len(cleaned) > MAX_TAG_NAME_LENGTH:
        return ""

    return cleaned


def normalize_anime_tags(raw_tags: object) -> list[str]:
    """Sanitize, filter, and case-insensitively deduplicate scraped anime tags.

    Preserves the first-seen order and casing of each normalized tag name.
    For example::

        normalize_anime_tags(['JK', 'JK (1)', 'jk (2)', 'add', 'remove']) == ['JK']
    """
    if raw_tags is None or isinstance(raw_tags, (bool, bytes)):
        return []

    if isinstance(raw_tags, str):
        candidates: Iterable[object] = (raw_tags,)
    elif isinstance(raw_tags, Iterable):
        candidates = raw_tags
    else:
        return []

    deduped: list[str] = []
    seen_folded: set[str] = set()

    for raw_item in candidates:
        cleaned = normalize_anime_tag(raw_item)
        if not cleaned:
            continue
        folded = cleaned.casefold()
        if folded in seen_folded:
            continue
        seen_folded.add(folded)
        deduped.append(cleaned)

    return deduped


def is_duplicate_key_error(exc: BaseException) -> bool:
    """Return True if a DB exception represents a MySQL/MariaDB UNIQUE KEY conflict (errno 1062)."""
    args = getattr(exc, "args", ())
    if args and args[0] == 1062:
        return True
    message = str(exc).lower()
    return "duplicate entry" in message or ("1062" in message and "duplicate" in message)
