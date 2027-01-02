import {
  extractScraperCollisionBaseTagName,
  isScraperCollisionTagName,
  isScraperJunkTagName,
} from './sitemap';

const JUNK_ANIME_TAG_TOKENS = new Set(['add', 'remove']);
const MATCHED_TAG_PARENS_PATTERN = /[(（][^()（）]*[)）]/gu;
const ANY_TAG_PAREN_CHAR_PATTERN = /[()（）]/u;
const ALL_TAG_PAREN_CHARS_PATTERN = /[()（）]/gu;

export function hasTagParentheses(value: string | null | undefined): boolean {
  return ANY_TAG_PAREN_CHAR_PATTERN.test(value ?? '');
}

export function isJunkAnimeTagName(value: string | null | undefined): boolean {
  const normalized = (value ?? '').replace(/\\n/g, ' ').trim().toLowerCase();
  return !normalized || JUNK_ANIME_TAG_TOKENS.has(normalized);
}

/**
 * Strip half-width `(...)` and full-width `（...）` parenthesized segments (including nested
 * or mismatched pairs), collapse whitespace, and discard empty or scraper UI junk tokens
 * (`add`, `remove`, case-insensitive).
 */
export function stripTagParentheses(value: string | null | undefined): string {
  if (!value) return '';
  let current = value.replace(/\\n/g, ' ');
  while (/[(（][^()（）]*[)）]/u.test(current)) {
    current = current.replace(MATCHED_TAG_PARENS_PATTERN, ' ');
  }
  current = current.replace(ALL_TAG_PAREN_CHARS_PATTERN, ' ').replace(/\s+/gu, ' ').trim();
  if (!current || JUNK_ANIME_TAG_TOKENS.has(current.toLowerCase())) {
    return '';
  }
  return current;
}

export const normalizeAnimeTagDisplayName = stripTagParentheses;

function shouldPreferTagCandidate(
  candidate: { id: number; rawName: string; cleanName: string },
  current: { id: number; rawName: string; cleanName: string },
): boolean {
  const candidateNoParens = !hasTagParentheses(candidate.rawName);
  const currentNoParens = !hasTagParentheses(current.rawName);
  if (candidateNoParens !== currentNoParens) {
    return candidateNoParens;
  }
  const candidateExact = candidate.rawName.trim() === candidate.cleanName;
  const currentExact = current.rawName.trim() === current.cleanName;
  if (candidateExact !== currentExact) {
    return candidateExact;
  }
  return candidate.id < current.id;
}

/**
 * Normalize every tag's `name` to a parentheses-free display name, drop empty/junk entries,
 * and deduplicate case-insensitively (preferring a row whose raw name had no parentheses,
 * else exact clean match, else lowest `id`).
 */
export function normalizeAnimeTags<T extends { id: number; name: string }>(
  tags: readonly T[] | null | undefined,
): T[] {
  if (!tags?.length) return [];

  type Slot = {
    index: number;
    id: number;
    rawName: string;
    cleanName: string;
    item: T;
  };

  const byKey = new Map<string, Slot>();
  const ordered: Array<T | undefined> = [];

  for (const tag of tags) {
    const cleanName = stripTagParentheses(tag.name);
    if (!cleanName) continue;
    const key = cleanName.toLowerCase();
    const normalizedItem: T = { ...tag, name: cleanName };
    const existing = byKey.get(key);
    if (!existing) {
      const index = ordered.length;
      ordered.push(normalizedItem);
      byKey.set(key, {
        index,
        id: tag.id,
        rawName: tag.name,
        cleanName,
        item: normalizedItem,
      });
      continue;
    }

    if (
      shouldPreferTagCandidate(
        { id: tag.id, rawName: tag.name, cleanName },
        existing,
      )
    ) {
      ordered[existing.index] = normalizedItem;
      byKey.set(key, {
        index: existing.index,
        id: tag.id,
        rawName: tag.name,
        cleanName,
        item: normalizedItem,
      });
    }
  }

  return ordered.filter((item): item is T => item !== undefined);
}

/**
 * Clean & deduplicate anime tags for `/watch/[id]` and map each tag chip's `id` to its
 * canonical base unnumbered tag ID from `catalogTags` when one exists (falling back to
 * `tag.id` when only a numbered row like `丸子頭 (1)` exists).
 */
export function resolveWatchDisplayTags<T extends { id: number; name: string }>(
  animeTags: readonly T[] | null | undefined,
  catalogTags?: readonly { id: number; name: string }[] | null,
): T[] {
  const cleaned = normalizeAnimeTags(animeTags);
  if (!cleaned.length || !catalogTags?.length) return cleaned;

  const canonicalBaseIdByKey = new Map<string, number>();
  for (const candidate of catalogTags) {
    if (hasTagParentheses(candidate.name) || isScraperCollisionTagName(candidate.name)) {
      continue;
    }
    const cleanName = stripTagParentheses(candidate.name);
    if (!cleanName) continue;
    const key = cleanName.toLowerCase();
    const prevId = canonicalBaseIdByKey.get(key);
    if (prevId === undefined || candidate.id < prevId) {
      canonicalBaseIdByKey.set(key, candidate.id);
    }
  }

  if (canonicalBaseIdByKey.size === 0) return cleaned;

  return cleaned.map((tag) => {
    const canonicalId = canonicalBaseIdByKey.get(tag.name.toLowerCase());
    return canonicalId !== undefined && canonicalId !== tag.id
      ? { ...tag, id: canonicalId }
      : tag;
  });
}

/**
 * Given a target `tagId` and all known `tags` rows, return every sibling `tags.id` whose
 * parentheses-free display name matches the target tag's display name (case-insensitively).
 * Junk/empty or unknown tags return `[targetTagId]` so distinct junk tokens never merge.
 */
export function resolveSiblingTagIds(
  targetTagId: number,
  allTags: readonly { id: number; name: string }[],
): number[] {
  const target = allTags.find((tag) => tag.id === targetTagId);
  if (!target) return [targetTagId];

  const normalizedTarget = stripTagParentheses(target.name);
  if (!normalizedTarget) return [targetTagId];

  const targetKey = normalizedTarget.toLowerCase();
  const matchedIds = new Set<number>([targetTagId]);
  for (const candidate of allTags) {
    if (stripTagParentheses(candidate.name).toLowerCase() === targetKey) {
      matchedIds.add(candidate.id);
    }
  }
  return [...matchedIds];
}

export type ResolvedBrowseTag = Readonly<{
  name: string;
  isJunk: boolean;
  isCollision: boolean;
  canonicalTagId?: number;
}>;

/**
 * Resolve `/browse?tag=<id>` display name and SEO canonicalization state from raw catalog tags.
 * Numbered/parenthesized collision tags keep `isCollision: true` (`noindex, follow`) and point
 * `canonicalTagId` to the clean base tag when one exists, while always exposing a clean
 * parentheses-free display `name`.
 */
export function resolveBrowseTagFromList(
  tagId: number | undefined,
  allTags: readonly { id: number; name: string }[],
): ResolvedBrowseTag | null {
  if (!tagId || !Number.isFinite(tagId) || tagId <= 0) return null;
  const matched = allTags.find((tag) => tag.id === tagId);
  if (!matched) return null;

  const trimmedName = matched.name.replace(/\\n/g, ' ').replace(/\s+/g, ' ').trim();
  const cleanName = stripTagParentheses(trimmedName);
  if (!cleanName || isScraperJunkTagName(trimmedName)) {
    return { name: '', isJunk: true, isCollision: false };
  }

  const key = cleanName.toLowerCase();
  let baseTag: { id: number; name: string } | undefined;
  for (const candidate of allTags) {
    if (hasTagParentheses(candidate.name) || isScraperCollisionTagName(candidate.name)) {
      continue;
    }
    if (stripTagParentheses(candidate.name).toLowerCase() !== key) continue;
    if (!baseTag || candidate.id < baseTag.id) {
      baseTag = candidate;
    }
  }

  const collisionBase = extractScraperCollisionBaseTagName(trimmedName);
  if (collisionBase || hasTagParentheses(trimmedName)) {
    return {
      name: cleanName,
      isJunk: false,
      isCollision: true,
      canonicalTagId: baseTag?.id,
    };
  }

  if (baseTag && baseTag.id !== matched.id) {
    return {
      name: cleanName,
      isJunk: false,
      isCollision: true,
      canonicalTagId: baseTag.id,
    };
  }

  return {
    name: cleanName,
    isJunk: false,
    isCollision: false,
    canonicalTagId: matched.id,
  };
}
