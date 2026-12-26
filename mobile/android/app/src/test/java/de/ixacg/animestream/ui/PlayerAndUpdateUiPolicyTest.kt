package de.ixacg.animestream.ui

import de.ixacg.animestream.core.model.AndroidUpdateApk
import de.ixacg.animestream.data.repository.AvailableUpdate
import de.ixacg.animestream.data.repository.UpdateCheckResult
import de.ixacg.animestream.player.resolveRetryResumePositionMs
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Test

class PlayerAndUpdateUiPolicyTest {
    @Test
    fun `player retry preserves the furthest reached or saved playback position`() {
        assertEquals(
            420_000L,
            resolveRetryResumePositionMs(
                playerCurrentPositionMs = 420_000L,
                lastPolledPositionMs = 419_600L,
                savedResumePositionMs = 0L,
            ),
        )
        assertEquals(
            600_000L,
            resolveRetryResumePositionMs(
                playerCurrentPositionMs = 0L,
                lastPolledPositionMs = 0L,
                savedResumePositionMs = 600_000L,
            ),
        )
        assertEquals(
            0L,
            resolveRetryResumePositionMs(
                playerCurrentPositionMs = -1L,
                lastPolledPositionMs = -50L,
                savedResumePositionMs = 0L,
            ),
        )
    }

    @Test
    fun `manual update check surfaces unconfigured repository message while automatic check stays silent`() {
        val manual =
            reduceUpdateCheckResult(
                previous = AppUpdateState(checking = true),
                result = UpdateCheckResult.Skipped,
                force = true,
                versionCode = 42,
                releaseOriginConfigured = false,
            )
        assertFalse(manual.checking)
        assertEquals(UPDATE_UNCONFIGURED_MESSAGE, manual.message)

        val automatic =
            reduceUpdateCheckResult(
                previous = AppUpdateState(checking = true),
                result = UpdateCheckResult.Skipped,
                force = false,
                versionCode = 42,
                releaseOriginConfigured = false,
            )
        assertFalse(automatic.checking)
        assertNull(automatic.message)
    }

    @Test
    fun `update check reducer reports current failed and available states`() {
        val current =
            reduceUpdateCheckResult(
                previous = AppUpdateState(checking = true),
                result = UpdateCheckResult.Current,
                force = true,
                versionCode = 55,
                releaseOriginConfigured = true,
            )
        assertFalse(current.checking)
        assertEquals("已是最新版本（Build 55）", current.message)

        val failed =
            reduceUpdateCheckResult(
                previous = AppUpdateState(checking = true),
                result = UpdateCheckResult.Failed,
                force = true,
                versionCode = 55,
                releaseOriginConfigured = true,
            )
        assertFalse(failed.checking)
        assertEquals(UPDATE_CHECK_FAILED_MESSAGE, failed.message)

        val sampleUpdate =
            AvailableUpdate(
                versionCode = 56,
                releaseName = "2.0.1",
                releasePageUrl = "https://github.com/example/repo/releases/tag/build-56",
                abi = "arm64-v8a",
                apk =
                    AndroidUpdateApk(
                        name = "AnimeStream-56-arm64-v8a.apk",
                        url = "https://github.com/example/repo/releases/download/build-56/AnimeStream-56-arm64-v8a.apk",
                        size = 1024L,
                        sha256 = "a".repeat(64),
                    ),
            )
        val available =
            reduceUpdateCheckResult(
                previous = AppUpdateState(checking = true, message = "stale"),
                result = UpdateCheckResult.Available(sampleUpdate),
                force = true,
                versionCode = 55,
                releaseOriginConfigured = true,
            )
        assertFalse(available.checking)
        assertEquals(sampleUpdate, available.available)
        assertNull(available.message)
    }
}
