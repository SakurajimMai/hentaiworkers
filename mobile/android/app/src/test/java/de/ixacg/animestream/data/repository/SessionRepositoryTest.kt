package de.ixacg.animestream.data.repository

import android.content.Context
import androidx.test.core.app.ApplicationProvider
import de.ixacg.animestream.core.network.ApiClient
import de.ixacg.animestream.core.network.SessionCookieStore
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.test.runTest
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

@RunWith(RobolectricTestRunner::class)
class SessionRepositoryTest {
    private lateinit var context: Context
    private lateinit var server: MockWebServer

    @Before
    fun setUp() {
        context = ApplicationProvider.getApplicationContext()
        server = MockWebServer()
        server.start()
    }

    @After
    fun tearDown() {
        runCatching { server.shutdown() }
    }

    @Test
    fun `hydrate clears dead persisted session cookie when me returns null user`() =
        runTest {
            val cookies = SessionCookieStore(context, server.url("/"), backgroundScope)
            cookies.clear()
            cookies.importLegacyCookie("animestream_session=expired-token")
            val api = ApiClient.create(cookies, server.url("/").toString())
            val repository = SessionRepository(api, cookies)
            server.enqueue(
                MockResponse()
                    .setHeader("Content-Type", "application/json")
                    .setBody("""{"user":null}"""),
            )

            repository.hydrate()
            val meRequest = requireNotNull(server.takeRequest(2, TimeUnit.SECONDS))

            assertEquals("/api/me", meRequest.path)
            assertEquals("animestream_session=expired-token", meRequest.getHeader("Cookie"))
            assertTrue(repository.state.value.ready)
            assertNull(repository.state.value.user)
            assertFalse(cookies.hasSessionCookie())

            val restartedCookies = SessionCookieStore(context, server.url("/"), backgroundScope)
            val restartedApi = ApiClient.create(restartedCookies, server.url("/").toString())
            val restartedRepository = SessionRepository(restartedApi, restartedCookies)
            restartedRepository.hydrate()

            assertFalse(restartedCookies.hasSessionCookie())
            assertEquals(1, server.requestCount)

            server.enqueue(
                MockResponse()
                    .setHeader("Content-Type", "application/json")
                    .setBody("""[]"""),
            )
            restartedApi.tags(limit = 5)
            val tagsRequest = requireNotNull(server.takeRequest(2, TimeUnit.SECONDS))
            assertNull(tagsRequest.getHeader("Cookie"))
        }

    @Test
    fun `hydrate preserves persisted session cookie on server 5xx error`() =
        runTest {
            val cookies = SessionCookieStore(context, server.url("/"), backgroundScope)
            cookies.clear()
            cookies.importLegacyCookie("animestream_session=valid-but-503")
            val repository = SessionRepository(ApiClient.create(cookies, server.url("/").toString()), cookies)
            server.enqueue(MockResponse().setResponseCode(503).setBody("unavailable"))

            repository.hydrate()

            assertTrue(repository.state.value.ready)
            assertNull(repository.state.value.user)
            assertTrue(cookies.hasSessionCookie())

            val restartedCookies = SessionCookieStore(context, server.url("/"), backgroundScope)
            restartedCookies.hydrate()
            assertEquals("animestream_session=valid-but-503", restartedCookies.currentHeader())
        }

    @Test
    fun `hydrate preserves persisted session cookie on transport failure`() =
        runTest {
            val origin = server.url("/")
            val cookies = SessionCookieStore(context, origin, backgroundScope)
            cookies.clear()
            cookies.importLegacyCookie("animestream_session=valid-but-offline")
            val repository = SessionRepository(ApiClient.create(cookies, origin.toString()), cookies)
            server.shutdown()

            repository.hydrate()

            assertTrue(repository.state.value.ready)
            assertNull(repository.state.value.user)
            assertTrue(cookies.hasSessionCookie())

            val restartedCookies = SessionCookieStore(context, origin, backgroundScope)
            restartedCookies.hydrate()
            assertEquals("animestream_session=valid-but-offline", restartedCookies.currentHeader())
        }

    @Test
    fun `hydrate retains cookie and populates user when session is active`() =
        runTest {
            val cookies = SessionCookieStore(context, server.url("/"), backgroundScope)
            cookies.clear()
            cookies.importLegacyCookie("animestream_session=active-token")
            val repository = SessionRepository(ApiClient.create(cookies, server.url("/").toString()), cookies)
            server.enqueue(
                MockResponse()
                    .setHeader("Content-Type", "application/json")
                    .setBody("""{"user":{"id":9,"username":"sakura","role":"user"}}"""),
            )

            repository.hydrate()

            assertTrue(repository.state.value.ready)
            assertEquals("sakura", repository.state.value.user?.username)
            assertTrue(cookies.hasSessionCookie())
        }
}
