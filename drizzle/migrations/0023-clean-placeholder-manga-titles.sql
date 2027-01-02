-- Clean trailing source-URL promo tails (e.g. `绅士漫画源：https://www.wnacg.com/... ♥️ 点击观看 ♠️`)
-- from `mangas.title` and `manga_chapters.title`, repair affected `mangas.slug` values when non-colliding,
-- and hide any remaining raw source-key placeholder works (e.g. `wnacg:416589`) via `is_published = 0`
-- so broken scrapes never appear in public listings, search, or sitemaps.
-- Idempotent: safe to re-run on an already-cleaned MariaDB / MySQL 8 database.

START TRANSACTION;

-- (a) Strip trailing source-URL promo tails from `mangas.title`.
UPDATE `mangas` m
SET
  m.`title` = TRIM(
    REGEXP_REPLACE(
      REGEXP_REPLACE(
        m.`title`,
        '[[:space:]]*(绅士漫画源|紳士漫畫源|漫画源|漫畫源|图源|圖源|来源|來源)[[:space:]]*[:：][[:space:]]*https?://[^[:space:]]+.*$',
        ''
      ),
      '(^[-_|[:space:]]+|[-_|[:space:]]+$)',
      ''
    )
  ),
  m.`updated_at` = CURRENT_TIMESTAMP
WHERE m.`title` REGEXP '(绅士漫画源|紳士漫畫源|漫画源|漫畫源|图源|圖源|来源|來源)[[:space:]]*[:：][[:space:]]*https?://'
  AND TRIM(
    REGEXP_REPLACE(
      REGEXP_REPLACE(
        m.`title`,
        '[[:space:]]*(绅士漫画源|紳士漫畫源|漫画源|漫畫源|图源|圖源|来源|來源)[[:space:]]*[:：][[:space:]]*https?://[^[:space:]]+.*$',
        ''
      ),
      '(^[-_|[:space:]]+|[-_|[:space:]]+$)',
      ''
    )
  ) <> '';

-- (b) Strip trailing source-URL promo tails from `manga_chapters.title`.
UPDATE `manga_chapters` c
SET
  c.`title` = TRIM(
    REGEXP_REPLACE(
      REGEXP_REPLACE(
        c.`title`,
        '[[:space:]]*(绅士漫画源|紳士漫畫源|漫画源|漫畫源|图源|圖源|来源|來源)[[:space:]]*[:：][[:space:]]*https?://[^[:space:]]+.*$',
        ''
      ),
      '(^[-_|[:space:]]+|[-_|[:space:]]+$)',
      ''
    )
  ),
  c.`updated_at` = CURRENT_TIMESTAMP
WHERE c.`title` IS NOT NULL
  AND c.`title` REGEXP '(绅士漫画源|紳士漫畫源|漫画源|漫畫源|图源|圖源|来源|來源)[[:space:]]*[:：][[:space:]]*https?://'
  AND TRIM(
    REGEXP_REPLACE(
      REGEXP_REPLACE(
        c.`title`,
        '[[:space:]]*(绅士漫画源|紳士漫畫源|漫画源|漫畫源|图源|圖源|来源|來源)[[:space:]]*[:：][[:space:]]*https?://[^[:space:]]+.*$',
        ''
      ),
      '(^[-_|[:space:]]+|[-_|[:space:]]+$)',
      ''
    )
  ) <> '';

-- (c) Clean `mangas.slug` values that absorbed trailing `-绅士漫画源https-...` promo suffixes when the stripped slug is unique.
UPDATE `mangas` m
LEFT JOIN `mangas` collision
  ON collision.`id` <> m.`id`
 AND collision.`slug` = REGEXP_REPLACE(
      m.`slug`,
      '-(绅士漫画源|紳士漫畫源|漫画源|漫畫源|图源|圖源|来源|來源)https?-[a-z0-9-]*$',
      ''
    )
SET
  m.`slug` = REGEXP_REPLACE(
    m.`slug`,
    '-(绅士漫画源|紳士漫畫源|漫画源|漫畫源|图源|圖源|来源|來源)https?-[a-z0-9-]*$',
    ''
  ),
  m.`updated_at` = CURRENT_TIMESTAMP
WHERE m.`slug` REGEXP '-(绅士漫画源|紳士漫畫源|漫画源|漫畫源|图源|圖源|来源|來源)https?-[a-z0-9-]*$'
  AND REGEXP_REPLACE(
        m.`slug`,
        '-(绅士漫画源|紳士漫畫源|漫画源|漫畫源|图源|圖源|来源|來源)https?-[a-z0-9-]*$',
        ''
      ) <> ''
  AND collision.`id` IS NULL;

-- (d) Hide any remaining raw source-key placeholder works (e.g. `wnacg:416589`) from public listings/search/sitemaps.
UPDATE `mangas` m
LEFT JOIN `manga_chapters` c ON c.`manga_id` = m.`id`
SET
  m.`is_published` = 0,
  m.`updated_at` = CURRENT_TIMESTAMP
WHERE m.`is_published` <> 0
  AND (
    LOWER(TRIM(m.`title`)) REGEXP '^(wnacg|jm|18comic|ehentai|exhentai|nhentai|hitomi|pixiv|tg|telegram)[[:space:]]*[:：][[:space:]]*[a-z0-9_:-]+$'
    OR (c.`source_key` IS NOT NULL AND TRIM(c.`source_key`) <> '' AND LOWER(TRIM(m.`title`)) = LOWER(TRIM(c.`source_key`)))
  );

COMMIT;
