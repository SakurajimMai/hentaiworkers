package de.ixacg.animestream.data.repository

import android.content.Context
import androidx.test.core.app.ApplicationProvider
import de.ixacg.animestream.core.model.AndroidUpdateManifest
import de.ixacg.animestream.core.network.AnimeStreamApi
import de.ixacg.animestream.core.network.ApiClient
import de.ixacg.animestream.core.network.SessionCookieStore
import kotlinx.coroutines.delay
import kotlinx.coroutines.test.runTest
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

@RunWith(RobolectricTestRunner::class)
class UpdateRepositoryTest {
    private companion object {
        const val REPOSITORY = "example-owner/example-app"
    }

    private lateinit var context: Context
    private lateinit var store: UpdateCheckStore
    private lateinit var server: MockWebServer

    @Before
    fun setUp() {
        context = ApplicationProvider.getApplicationContext()
        store = UpdateCheckStore(context)
        server = MockWebServer()
        server.start()
    }

    @After
    fun tearDown() {
        server.shutdown()
    }

    @Test
    fun `update timeout exceeds server 5s github fetch window`() {
        assertEquals(10_000L, UpdateRepository.UPDATE_TIMEOUT_MS)
    }

    @Test
    fun `cold cache update response taking 5_5s succeeds instead of entering failure backoff`() =
        runTest {
            store.clearForTest()
            enqueueManifest(versionCode = 68)
            val cookies = SessionCookieStore(context, server.url("/"), backgroundScope)
            val baseApi = ApiClient.create(cookies, server.url("/").toString())
            // Decode over MockWebServer outside withTimeout so TestCoroutineScheduler does not
            // fast-forward virtual time to 10s while awaiting OkHttp's real-thread callback.
            val wireManifest = baseApi.androidUpdate()
            val delayedApi =
                object : AnimeStreamApi by baseApi {
                    override suspend fun androidUpdate(): AndroidUpdateManifest {
                        delay(5_500L)
                        return wireManifest
                    }
                }
            val repository =
                UpdateRepository(
                    api = delayedApi,
                    store = store,
                    supportedAbis = listOf("arm64-v8a"),
                    now = { 50_000_000L },
                    repository = REPOSITORY,
                )

            val result = repository.check(currentVersionCode = 67)

            assertEquals(1, server.requestCount)
            assertTrue(result is UpdateCheckResult.Available)
            assertEquals(68, (result as UpdateCheckResult.Available).update.versionCode)
            assertEquals(0L, store.snapshot().lastFailureAt)
        }

    @Test
    fun `update request exceeding 10s times out and records 6h failure backoff`() =
        runTest {
            store.clearForTest()
            val checkedAt = 80_000_000L
            val cookies = SessionCookieStore(context, server.url("/"), backgroundScope)
            val baseApi = ApiClient.create(cookies, server.url("/").toString())
            val hungApi =
                object : AnimeStreamApi by baseApi {
                    override suspend fun androidUpdate(): AndroidUpdateManifest {
                        delay(10_500L)
                        return baseApi.androidUpdate()
                    }
                }
            val repository =
                UpdateRepository(
                    api = hungApi,
                    store = store,
                    supportedAbis = listOf("arm64-v8a"),
                    now = { checkedAt },
                    repository = REPOSITORY,
                )

            val firstResult = repository.check(currentVersionCode = 67)
            val automaticFollowUp = repository.check(currentVersionCode = 67)

            assertEquals(UpdateCheckResult.Failed, firstResult)
            assertEquals(checkedAt, store.snapshot().lastFailureAt)
            assertEquals(UpdateCheckResult.Skipped, automaticFollowUp)
            assertEquals(0, server.requestCount)
        }

    private fun enqueueManifest(versionCode: Int) {
        val releaseTag = "build-$versionCode"
        val releaseOrigin = "https://github.com/$REPOSITORY/releases"
        val sha256 = "a".repeat(64)
        val apks =
            listOf("arm64-v8a", "armeabi-v7a", "x86_64", "x86", "universal")
                .joinToString(",") { abi ->
                    val name = "AnimeStream-$versionCode-$abi.apk"
                    """"$abi":{"name":"$name","url":"$releaseOrigin/download/$releaseTag/$name","size":16000000,"sha256":"$sha256"}"""
                }
        server.enqueue(
            MockResponse()
                .setHeader("Content-Type", "application/json")
                .setBody(
                    """
                    {
                      "schemaVersion": 1,
                      "packageName": "de.ixacg.animestream",
                      "versionCode": $versionCode,
                      "releaseTag": "$releaseTag",
                      "releaseName": "AnimeStream Build $versionCode",
                      "publishedAt": "2026-08-31T00:00:00Z",
                      "releasePageUrl": "$releaseOrigin/tag/$releaseTag",
                      "apks": {$apks},
                      "checksums": {
                        "name": "SHA256SUMS",
                        "url": "$releaseOrigin/download/$releaseTag/SHA256SUMS",
                        "size": 500,
                        "sha256": "$sha256"
                      }
                    }
                    """.trimIndent(),
                ),
        )
    }
}
