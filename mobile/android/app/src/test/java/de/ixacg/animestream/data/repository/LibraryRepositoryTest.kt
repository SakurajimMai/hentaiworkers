package de.ixacg.animestream.data.repository

import android.content.Context
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import de.ixacg.animestream.core.database.LibraryDatabase
import de.ixacg.animestream.core.network.ApiClient
import de.ixacg.animestream.core.network.SessionCookieStore
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

@RunWith(RobolectricTestRunner::class)
class LibraryRepositoryTest {
    private lateinit var context: Context
    private lateinit var database: LibraryDatabase
    private lateinit var server: MockWebServer

    @Before
    fun setUp() {
        context = ApplicationProvider.getApplicationContext()
        database = Room.inMemoryDatabaseBuilder(context, LibraryDatabase::class.java).build()
        server = MockWebServer()
        server.start()
    }

    @After
    fun tearDown() {
        database.close()
        server.shutdown()
    }

    @Test
    fun `animeWatchProgress queries single anime endpoint directly even beyond fifty history items`() =
        runTest {
            val repository = createAuthenticatedLibraryRepository()
            server.enqueue(
                MockResponse()
                    .setHeader("Content-Type", "application/json")
                    .setBody(
                        """
                        {
                          "data": {
                            "userId": 1,
                            "animeId": 150,
                            "episodeId": null,
                            "positionSeconds": 612,
                            "durationSeconds": 1500,
                            "completed": false,
                            "firstWatchedAt": "2026-08-01T00:00:00.000Z",
                            "lastWatchedAt": "2026-08-01T00:10:12.000Z",
                            "updatedAt": "2026-08-01T00:10:12.000Z"
                          }
                        }
                        """.trimIndent(),
                    ),
            )

            val progress = repository.animeWatchProgress(150L)
            val progressRequest = requireNotNull(server.takeRequest(2, TimeUnit.SECONDS))

            assertEquals("/api/me/watch-progress/150", progressRequest.path)
            assertNotNull(progress)
            assertEquals(150L, progress?.animeId)
            assertEquals(612L, progress?.positionSeconds)
            assertEquals(1500L, progress?.durationSeconds)
            assertFalse(progress?.completed ?: true)
        }

    @Test
    fun `animeWatchProgress returns null when server data is null or viewer is signed out`() =
        runTest {
            val cookies = SessionCookieStore(context, server.url("/"), backgroundScope)
            cookies.clear()
            val api = ApiClient.create(cookies, server.url("/").toString())
            val signedOutSession = SessionRepository(api, cookies)
            signedOutSession.hydrate()
            val signedOutRepository = LibraryRepository(database, api, signedOutSession)

            assertNull(signedOutRepository.animeWatchProgress(150L))
            assertEquals(0, server.requestCount)

            val signedInRepository = createAuthenticatedLibraryRepository()
            val countAfterLogin = server.requestCount
            assertNull(signedInRepository.animeWatchProgress(0L))
            assertEquals(countAfterLogin, server.requestCount)

            server.enqueue(
                MockResponse()
                    .setHeader("Content-Type", "application/json")
                    .setBody("""{"data":null}"""),
            )
            assertNull(signedInRepository.animeWatchProgress(204L))
            val request = requireNotNull(server.takeRequest(2, TimeUnit.SECONDS))
            assertEquals("/api/me/watch-progress/204", request.path)
        }

    @Test
    fun `animeWatchProgress returns null on server error instead of failing player launch`() =
        runTest {
            val repository = createAuthenticatedLibraryRepository()
            server.enqueue(MockResponse().setResponseCode(503).setBody("unavailable"))

            assertNull(repository.animeWatchProgress(77L))
            val request = requireNotNull(server.takeRequest(2, TimeUnit.SECONDS))
            assertEquals("/api/me/watch-progress/77", request.path)
        }

    private suspend fun TestScope.createAuthenticatedLibraryRepository(): LibraryRepository {
        val cookies = SessionCookieStore(context, server.url("/"), backgroundScope)
        cookies.clear()
        cookies.importLegacyCookie("animestream_session=test-token")
        val api = ApiClient.create(cookies, server.url("/").toString())
        val session = SessionRepository(api, cookies)
        server.enqueue(
            MockResponse()
                .setHeader("Content-Type", "application/json")
                .setBody("""{"user":{"id":1,"username":"mei","role":"user"}}"""),
        )
        session.hydrate()
        requireNotNull(server.takeRequest(2, TimeUnit.SECONDS))
        return LibraryRepository(database, api, session)
    }
}
