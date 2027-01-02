package de.ixacg.animestream.ui.navigation

internal const val MANGA_DETAIL_ROUTE = "manga-detail/{mangaId}"

internal fun shouldPopToPreviousMangaDetail(
    previousRoute: String?,
    previousMangaId: Long?,
    targetMangaId: Long,
): Boolean =
    previousRoute == MANGA_DETAIL_ROUTE &&
        previousMangaId != null &&
        previousMangaId == targetMangaId
