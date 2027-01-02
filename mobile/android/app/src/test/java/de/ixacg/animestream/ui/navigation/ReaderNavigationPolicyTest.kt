package de.ixacg.animestream.ui.navigation

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ReaderNavigationPolicyTest {
    @Test
    fun `pops back when previous entry is the same manga detail`() {
        assertTrue(
            shouldPopToPreviousMangaDetail(
                previousRoute = "manga-detail/{mangaId}",
                previousMangaId = 18L,
                targetMangaId = 18L,
            ),
        )
    }

    @Test
    fun `navigates forward when entered directly from library history or catalog`() {
        assertFalse(
            shouldPopToPreviousMangaDetail(
                previousRoute = "library",
                previousMangaId = null,
                targetMangaId = 18L,
            ),
        )
        assertFalse(
            shouldPopToPreviousMangaDetail(
                previousRoute = "home",
                previousMangaId = null,
                targetMangaId = 18L,
            ),
        )
        assertFalse(
            shouldPopToPreviousMangaDetail(
                previousRoute = "manga",
                previousMangaId = null,
                targetMangaId = 18L,
            ),
        )
        assertFalse(
            shouldPopToPreviousMangaDetail(
                previousRoute = "library",
                previousMangaId = 18L,
                targetMangaId = 18L,
            ),
        )
    }

    @Test
    fun `navigates forward when previous entry is a different manga detail`() {
        assertFalse(
            shouldPopToPreviousMangaDetail(
                previousRoute = "manga-detail/{mangaId}",
                previousMangaId = 18L,
                targetMangaId = 42L,
            ),
        )
        assertFalse(
            shouldPopToPreviousMangaDetail(
                previousRoute = "manga-detail/{mangaId}",
                previousMangaId = null,
                targetMangaId = 18L,
            ),
        )
    }

    @Test
    fun `navigates forward when entered from a deep link without a previous entry`() {
        assertFalse(
            shouldPopToPreviousMangaDetail(
                previousRoute = null,
                previousMangaId = null,
                targetMangaId = 18L,
            ),
        )
    }
}
