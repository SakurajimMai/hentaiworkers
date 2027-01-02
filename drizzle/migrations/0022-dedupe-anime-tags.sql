-- Deduplicate parenthesized scraper collision tags (e.g. `JK (1)`, `口交 (2)`, `丸子頭（1）`),
-- delete scraper UI button tokens (`add`, `remove`) and empty-after-stripping tags, repoint
-- `anime_tags` onto each group's canonical tag id, rename orphan numbered tags (e.g. `丸子頭 (1)` -> `丸子頭`),
-- and enforce unique indexes on `tags(name)` and `anime_tags(anime_id, tag_id)`.
-- Idempotent: safe to re-run on an already-cleaned MariaDB database.

START TRANSACTION;

DROP TEMPORARY TABLE IF EXISTS `_tag_dedupe_stage`;
CREATE TEMPORARY TABLE `_tag_dedupe_stage` AS
SELECT
  t.`id`,
  t.`name` AS `raw_name`,
  TRIM(
    REGEXP_REPLACE(
      REGEXP_REPLACE(
        REGEXP_REPLACE(
          REGEXP_REPLACE(
            REGEXP_REPLACE(t.`name`, '[(（][^()（）]*[)）]', ' '),
            '[(（][^()（）]*[)）]', ' '
          ),
          '[(（][^()（）]*[)）]', ' '
        ),
        '[()（）]', ' '
      ),
      '[[:space:]]+', ' '
    )
  ) AS `clean_name`
FROM `tags` t;

-- (a) & (b) Delete `anime_tags` links and `tags` rows for scraper UI junk (`add`, `remove`)
-- or tags whose normalized parentheses-free name is empty.
DELETE at
FROM `anime_tags` at
INNER JOIN `_tag_dedupe_stage` s ON s.`id` = at.`tag_id`
WHERE LOWER(TRIM(s.`raw_name`)) IN ('add', 'remove')
   OR s.`clean_name` = ''
   OR LOWER(s.`clean_name`) IN ('add', 'remove');

DELETE t
FROM `tags` t
INNER JOIN `_tag_dedupe_stage` s ON s.`id` = t.`id`
WHERE LOWER(TRIM(s.`raw_name`)) IN ('add', 'remove')
   OR s.`clean_name` = ''
   OR LOWER(s.`clean_name`) IN ('add', 'remove');

DELETE FROM `_tag_dedupe_stage`
WHERE LOWER(TRIM(`raw_name`)) IN ('add', 'remove')
   OR `clean_name` = ''
   OR LOWER(`clean_name`) IN ('add', 'remove');

-- (c) Pick one canonical `id` per normalized `clean_name` group (under the `tags.name` column collation),
-- preferring the row whose current `name` already equals the clean normalized name, else `MIN(id)`.
DROP TEMPORARY TABLE IF EXISTS `_tag_canonical_winners`;
CREATE TEMPORARY TABLE `_tag_canonical_winners` AS
SELECT
  ranked.`id` AS `canonical_id`,
  ranked.`clean_name` AS `canonical_name`
FROM (
  SELECT
    s.`id`,
    s.`clean_name`,
    ROW_NUMBER() OVER (
      PARTITION BY s.`clean_name`
      ORDER BY
        (BINARY s.`raw_name` = BINARY s.`clean_name`) DESC,
        (s.`raw_name` = s.`clean_name` AND s.`raw_name` NOT REGEXP '[()（）]') DESC,
        (s.`raw_name` NOT REGEXP '[()（）]') DESC,
        s.`id` ASC
    ) AS `rn`
  FROM `_tag_dedupe_stage` s
) ranked
WHERE ranked.`rn` = 1;

DROP TEMPORARY TABLE IF EXISTS `_tag_canonical_map`;
CREATE TEMPORARY TABLE `_tag_canonical_map` (
  `tag_id` INT NOT NULL PRIMARY KEY,
  `canonical_id` INT NOT NULL,
  `canonical_name` VARCHAR(100) NOT NULL,
  KEY `idx_canonical_id` (`canonical_id`)
) AS
SELECT
  s.`id` AS `tag_id`,
  w.`canonical_id`,
  w.`canonical_name`
FROM `_tag_dedupe_stage` s
INNER JOIN `_tag_canonical_winners` w
  ON w.`canonical_name` = s.`clean_name`;

-- Deduplicate any pre-existing duplicate `(anime_id, tag_id)` rows before repointing.
DELETE dup
FROM `anime_tags` dup
INNER JOIN `anime_tags` keep_row
  ON keep_row.`anime_id` = dup.`anime_id`
 AND keep_row.`tag_id` = dup.`tag_id`
 AND keep_row.`id` < dup.`id`;

-- Insert missing `(anime_id, canonical_id)` links grouped by `(anime_id, canonical_id)` so
-- multiple sibling collision tags on the same anime never violate unique constraints.
INSERT INTO `anime_tags` (`anime_id`, `tag_id`, `created_at`, `updated_at`)
SELECT
  at.`anime_id`,
  m.`canonical_id`,
  MIN(at.`created_at`),
  MAX(at.`updated_at`)
FROM `anime_tags` at
INNER JOIN `_tag_canonical_map` m ON m.`tag_id` = at.`tag_id`
LEFT JOIN `anime_tags` existing
  ON existing.`anime_id` = at.`anime_id`
 AND existing.`tag_id` = m.`canonical_id`
WHERE m.`tag_id` <> m.`canonical_id`
  AND existing.`id` IS NULL
GROUP BY at.`anime_id`, m.`canonical_id`;

-- Remove redundant `anime_tags` links and duplicate `tags` rows before renaming canonical rows.
DELETE at
FROM `anime_tags` at
INNER JOIN `_tag_canonical_map` m ON m.`tag_id` = at.`tag_id`
WHERE m.`tag_id` <> m.`canonical_id`;

DELETE t
FROM `tags` t
INNER JOIN `_tag_canonical_map` m ON m.`tag_id` = t.`id`
WHERE m.`tag_id` <> m.`canonical_id`;

-- Rename canonical rows that still carried parentheses or stray whitespace (e.g. `丸子頭 (1)` -> `丸子頭`).
UPDATE `tags` t
INNER JOIN `_tag_canonical_map` m ON m.`tag_id` = t.`id`
SET
  t.`name` = m.`canonical_name`,
  t.`updated_at` = CURRENT_TIMESTAMP
WHERE m.`tag_id` = m.`canonical_id`
  AND BINARY t.`name` <> BINARY m.`canonical_name`;

DROP TEMPORARY TABLE IF EXISTS `_tag_canonical_map`;
DROP TEMPORARY TABLE IF EXISTS `_tag_canonical_winners`;
DROP TEMPORARY TABLE IF EXISTS `_tag_dedupe_stage`;

COMMIT;

-- (d) Enforce unique constraints so duplicate tags and duplicate anime-tag links can never recur.
ALTER TABLE `tags`
  ADD UNIQUE INDEX IF NOT EXISTS `tags_name_uidx` (`name`);

ALTER TABLE `anime_tags`
  ADD UNIQUE INDEX IF NOT EXISTS `anime_tags_anime_tag_uidx` (`anime_id`, `tag_id`);
