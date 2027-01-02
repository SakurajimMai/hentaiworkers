"""Unit tests for Hanime crawler tag normalization and UNIQUE KEY resilience."""

from __future__ import annotations

import importlib
import sys
import types
import unittest
from unittest import mock

try:
    from .tag_utils import (
        MAX_TAG_NAME_LENGTH,
        is_duplicate_key_error,
        normalize_anime_tag,
        normalize_anime_tags,
    )
except ImportError:
    from tag_utils import (
        MAX_TAG_NAME_LENGTH,
        is_duplicate_key_error,
        normalize_anime_tag,
        normalize_anime_tags,
    )


def _load_unified_crawler_class():
    """Import UnifiedCrawler even in bare stdlib environments without scraper wheels."""
    fake_modules: dict[str, types.ModuleType] = {}

    for mod_name in ("cloudscraper", "bs4", "lxml", "pymysql"):
        if mod_name not in sys.modules:
            fake_modules[mod_name] = types.ModuleType(mod_name)

    if "cloudscraper" in fake_modules:
        fake_modules["cloudscraper"].create_scraper = lambda: mock.MagicMock()
    if "bs4" in fake_modules:
        fake_modules["bs4"].BeautifulSoup = mock.MagicMock()
    if "lxml" in fake_modules:
        fake_modules["lxml"].html = mock.MagicMock()

    if "selenium" not in sys.modules:
        selenium_mod = types.ModuleType("selenium")
        webdriver_mod = types.ModuleType("selenium.webdriver")
        chrome_mod = types.ModuleType("selenium.webdriver.chrome")
        service_mod = types.ModuleType("selenium.webdriver.chrome.service")
        options_mod = types.ModuleType("selenium.webdriver.chrome.options")
        service_mod.Service = mock.MagicMock()
        options_mod.Options = mock.MagicMock()
        selenium_mod.webdriver = webdriver_mod
        fake_modules.update(
            {
                "selenium": selenium_mod,
                "selenium.webdriver": webdriver_mod,
                "selenium.webdriver.chrome": chrome_mod,
                "selenium.webdriver.chrome.service": service_mod,
                "selenium.webdriver.chrome.options": options_mod,
            }
        )

    module_name = (
        f"{__package__}.unified_crawler" if __package__ else "unified_crawler"
    )
    with mock.patch.dict(sys.modules, fake_modules):
        sys.modules.pop(module_name, None)
        mod = importlib.import_module(module_name)
        return mod


class FakeDuplicateKeyError(Exception):
    """Simulates pymysql.err.IntegrityError(1062, "Duplicate entry ...")."""


class FakeTagDatabaseCursor:
    """In-memory cursor simulating MariaDB UNIQUE KEY constraints on tags & anime_tags."""

    def __init__(
        self,
        *,
        simulate_concurrent_tag_insert_ignore: bool = False,
        simulate_duplicate_exception_on_tag: bool = False,
        simulate_duplicate_exception_on_link: bool = False,
    ) -> None:
        self.simulate_concurrent_tag_insert_ignore = (
            simulate_concurrent_tag_insert_ignore
        )
        self.simulate_duplicate_exception_on_tag = simulate_duplicate_exception_on_tag
        self.simulate_duplicate_exception_on_link = simulate_duplicate_exception_on_link

        self.categories: dict[str, int] = {"里番": 1}
        # Folded tag name -> (id, stored_name)
        self.tags_by_folded: dict[str, tuple[int, str]] = {}
        self.anime_tags: set[tuple[int, int]] = set()
        self.next_anime_id = 100
        self.next_tag_id = 10
        self.lastrowid = 0
        self.rowcount = 0
        self._result: list[tuple[object, ...]] = []
        self._concurrent_raced_tags: set[str] = set()

    def execute(self, sql: str, params: tuple[object, ...] = ()) -> int:
        normalized_sql = " ".join(sql.split())
        self._result = []
        self.lastrowid = 0
        self.rowcount = 0

        if normalized_sql.startswith("SELECT id FROM categories WHERE name = %s"):
            cat_name = str(params[0])
            if cat_name in self.categories:
                self._result = [(self.categories[cat_name],)]
                self.rowcount = 1
            return self.rowcount

        if normalized_sql.startswith("INSERT INTO animes"):
            self.next_anime_id += 1
            self.lastrowid = self.next_anime_id
            self.rowcount = 1
            return self.rowcount

        if normalized_sql.startswith("SELECT id FROM tags WHERE name = %s"):
            folded = str(params[0]).casefold()
            # On initial unlocked SELECT, optionally hide row once to simulate a race
            if (
                "LOCK IN SHARE MODE" not in normalized_sql
                and (
                    self.simulate_concurrent_tag_insert_ignore
                    or self.simulate_duplicate_exception_on_tag
                )
                and folded not in self._concurrent_raced_tags
            ):
                return 0
            if folded in self.tags_by_folded:
                self._result = [(self.tags_by_folded[folded][0],)]
                self.rowcount = 1
            return self.rowcount

        if normalized_sql.startswith("INSERT IGNORE INTO tags (name) VALUES (%s)"):
            tag_name = str(params[0])
            folded = tag_name.casefold()

            if (
                self.simulate_concurrent_tag_insert_ignore
                or self.simulate_duplicate_exception_on_tag
            ) and folded not in self._concurrent_raced_tags:
                self._concurrent_raced_tags.add(folded)
                if folded not in self.tags_by_folded:
                    self.next_tag_id += 1
                    self.tags_by_folded[folded] = (self.next_tag_id, tag_name)
                if self.simulate_duplicate_exception_on_tag:
                    raise FakeDuplicateKeyError(
                        1062, f"Duplicate entry '{tag_name}' for key 'tags_name_uidx'"
                    )
                # INSERT IGNORE suppresses 1062 and sets lastrowid=0, rowcount=0
                self.lastrowid = 0
                self.rowcount = 0
                return 0

            if folded in self.tags_by_folded:
                self.lastrowid = 0
                self.rowcount = 0
                return 0

            self.next_tag_id += 1
            self.tags_by_folded[folded] = (self.next_tag_id, tag_name)
            self.lastrowid = self.next_tag_id
            self.rowcount = 1
            return 1

        if normalized_sql.startswith(
            "INSERT IGNORE INTO anime_tags (anime_id, tag_id) VALUES (%s, %s)"
        ):
            pair = (int(params[0]), int(params[1]))
            if pair in self.anime_tags:
                if self.simulate_duplicate_exception_on_link:
                    raise FakeDuplicateKeyError(
                        1062,
                        f"Duplicate entry '{pair[0]}-{pair[1]}' for key 'anime_tags_anime_tag_uidx'",
                    )
                self.rowcount = 0
                return 0
            self.anime_tags.add(pair)
            self.rowcount = 1
            return 1

        raise AssertionError(f"Unexpected SQL in test: {normalized_sql}")

    def fetchone(self):
        return self._result[0] if self._result else None


class FakeConnection:
    def __init__(self, cursor: FakeTagDatabaseCursor) -> None:
        self._cursor = cursor
        self.committed = False
        self.rolled_back = False
        self.closed = False

    def cursor(self) -> FakeTagDatabaseCursor:
        return self._cursor

    def commit(self) -> None:
        self.committed = True

    def rollback(self) -> None:
        self.rolled_back = True

    def close(self) -> None:
        self.closed = True


class TagNormalizationUnitTests(unittest.TestCase):
    def test_strips_half_width_and_full_width_vote_counts(self) -> None:
        self.assertEqual(normalize_anime_tag("JK (1)"), "JK")
        self.assertEqual(normalize_anime_tag("口交 (2)"), "口交")
        self.assertEqual(normalize_anime_tag("處女 (1)"), "處女")
        self.assertEqual(normalize_anime_tag("丸子頭 (1)"), "丸子頭")
        self.assertEqual(normalize_anime_tag("丸子頭（1）"), "丸子頭")
        self.assertEqual(normalize_anime_tag("# 雷火劍 (12)"), "# 雷火劍")

    def test_strips_nested_and_multiple_parenthesized_segments(self) -> None:
        self.assertEqual(normalize_anime_tag("NTR (寝取られ (1))"), "NTR")
        self.assertEqual(normalize_anime_tag("巨乳（外層 (2)）"), "巨乳")
        self.assertEqual(normalize_anime_tag("(新) 純愛 (3)"), "純愛")
        self.assertEqual(normalize_anime_tag("(1)"), "")
        self.assertEqual(normalize_anime_tag("（2）"), "")
        self.assertEqual(normalize_anime_tag("((1))"), "")

    def test_collapses_whitespace_and_filters_ui_junk_tokens(self) -> None:
        self.assertEqual(normalize_anime_tag("  # \u3000\xa0雷火劍 \n "), "# 雷火劍")
        for junk in ("", "   ", "add", "remove", "ADD", "Remove", " add ", "remove (1)"):
            with self.subTest(junk=junk):
                self.assertEqual(normalize_anime_tag(junk), "")

    def test_enforces_varchar_100_limit_after_stripping_suffix(self) -> None:
        exact_100 = "あ" * MAX_TAG_NAME_LENGTH
        self.assertEqual(normalize_anime_tag(f"{exact_100} (99)"), exact_100)
        too_long = "あ" * (MAX_TAG_NAME_LENGTH + 1)
        self.assertEqual(normalize_anime_tag(too_long), "")

    def test_deduplicates_case_insensitively_preserving_first_order(self) -> None:
        self.assertEqual(
            normalize_anime_tags(["JK", "JK (1)", "jk (2)", "add", "remove"]),
            ["JK"],
        )
        self.assertEqual(
            normalize_anime_tags(
                [
                    "口交 (2)",
                    "JK (1)",
                    "丸子頭（1）",
                    "jk (3)",
                    "口交",
                    "ADD",
                    "Remove",
                    "(1)",
                    "# 雷火劍 (4)",
                ]
            ),
            ["口交", "JK", "丸子頭", "# 雷火劍"],
        )

    def test_handles_non_list_inputs_safely(self) -> None:
        self.assertEqual(normalize_anime_tags(None), [])
        self.assertEqual(normalize_anime_tags(False), [])
        self.assertEqual(normalize_anime_tags(b"JK (1)"), [])
        self.assertEqual(normalize_anime_tags("JK (1)"), ["JK"])

    def test_detects_mysql_duplicate_key_errors(self) -> None:
        self.assertTrue(
            is_duplicate_key_error(
                FakeDuplicateKeyError(1062, "Duplicate entry 'JK' for key 'tags_name_uidx'")
            )
        )
        self.assertTrue(
            is_duplicate_key_error(RuntimeError("Duplicate entry '1-2' for key 'PRIMARY'"))
        )
        self.assertFalse(is_duplicate_key_error(RuntimeError("Connection lost")))


class UnifiedCrawlerTagIntegrationTests(unittest.TestCase):
    def _build_crawler(self, fake_conn: FakeConnection | None = None):
        uc_mod = _load_unified_crawler_class()
        crawler = uc_mod.UnifiedCrawler.__new__(uc_mod.UnifiedCrawler)
        crawler.config = {"web_access": {}}
        crawler.DOWNLOAD_DIR = "/tmp/downloads"
        crawler.headers = {}
        crawler.logger = mock.MagicMock()
        crawler.strip_brackets = uc_mod.UnifiedCrawler.strip_brackets.__get__(crawler)
        crawler.extract_collection = lambda _title: None
        crawler.get_db_connection = lambda: fake_conn
        return uc_mod, crawler

    def test_scrape_hanime_info_normalizes_and_deduplicates_html_tags(self) -> None:
        uc_mod, crawler = self._build_crawler()

        fake_tree = mock.MagicMock()

        def fake_xpath(expr: str):
            if expr == '//div[text()="標籤"]/following-sibling::a/text()':
                # First selector returns only UI junk -> should continue to next selector
                return ["add", "remove"]
            if expr == '//div[contains(@class, "tags")]//a/text()':
                return ["JK (1)", "口交 (2)", "丸子頭（1）", "jk (3)", "add", "remove"]
            if expr == '//*[@id="shareBtn-title"]/text()':
                return ["テスト作品"]
            return []

        fake_tree.xpath.side_effect = fake_xpath
        fake_response = mock.MagicMock()
        fake_response.content = b"<html></html>"
        crawler.scraper = mock.MagicMock()
        crawler.scraper.get.return_value = fake_response

        with mock.patch.object(uc_mod.html, "fromstring", return_value=fake_tree):
            info = crawler.scrape_hanime_info("2859")

        self.assertEqual(info["tag"], ["JK", "口交", "丸子頭"])
        self.assertEqual(info["genre"], ["JK", "口交", "丸子頭"])

    def test_save_video_to_db_guards_dirty_tags_and_handles_insert_ignore_race(self) -> None:
        cursor = FakeTagDatabaseCursor(simulate_concurrent_tag_insert_ignore=True)
        conn = FakeConnection(cursor)
        _, crawler = self._build_crawler(conn)

        saved = crawler.save_video_to_db(
            {
                "title": "テスト作品",
                "tagline": "测试作品",
                "year": "2026",
                "tag": [
                    "JK (1)",
                    "JK",
                    "jk (2)",
                    "口交 (2)",
                    "丸子頭（1）",
                    "add",
                    "remove",
                ],
            },
            "/tmp/downloads/2026/01/test/test.mp4",
            "/tmp/downloads/2026/01/test/fanart.jpg",
        )

        self.assertTrue(saved)
        self.assertTrue(conn.committed)
        self.assertFalse(conn.rolled_back)
        stored_names = [entry[1] for entry in cursor.tags_by_folded.values()]
        self.assertEqual(stored_names, ["JK", "口交", "丸子頭"])
        self.assertEqual(len(cursor.anime_tags), 3)

    def test_save_video_to_db_recovers_from_1062_duplicate_key_exceptions(self) -> None:
        cursor = FakeTagDatabaseCursor(
            simulate_duplicate_exception_on_tag=True,
            simulate_duplicate_exception_on_link=True,
        )
        # Pre-seed an existing anime_tags link for the first tag ID (11) on anime_id 101
        cursor.anime_tags.add((101, 11))
        conn = FakeConnection(cursor)
        _, crawler = self._build_crawler(conn)

        saved = crawler.save_video_to_db(
            {
                "title": "テスト作品2",
                "tagline": "测试作品2",
                "year": "2026",
                "tag": ["JK (1)", "口交 (2)", "add"],
            },
            "/tmp/downloads/2026/01/test2/test2.mp4",
        )

        self.assertTrue(saved)
        self.assertTrue(conn.committed)
        self.assertFalse(conn.rolled_back)
        stored_names = [entry[1] for entry in cursor.tags_by_folded.values()]
        self.assertEqual(stored_names, ["JK", "口交"])
        self.assertEqual(cursor.anime_tags, {(101, 11), (101, 12)})

    def test_generate_nfo_sanitizes_tags_and_genres(self) -> None:
        _, crawler = self._build_crawler()
        nfo = crawler.generate_nfo(
            {
                "title": "テスト",
                "tag": ["JK (1)", "丸子頭（1）", "jk", "add", "remove"],
            }
        )
        self.assertIn("<tag>JK</tag>", nfo)
        self.assertIn("<tag>丸子頭</tag>", nfo)
        self.assertNotIn("JK (1)", nfo)
        self.assertNotIn("<tag>add</tag>", nfo)
        self.assertNotIn("<tag>remove</tag>", nfo)


if __name__ == "__main__":
    unittest.main()
