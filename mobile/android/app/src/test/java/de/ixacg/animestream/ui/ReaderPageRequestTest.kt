package de.ixacg.animestream.ui

import android.app.Application
import android.content.Context
import android.graphics.Bitmap
import android.graphics.Color
import androidx.test.core.app.ApplicationProvider
import coil.ImageLoader
import coil.annotation.ExperimentalCoilApi
import coil.decode.DataSource
import coil.disk.DiskCache
import coil.memory.MemoryCache
import coil.request.CachePolicy
import coil.request.ErrorResult
import coil.request.SuccessResult
import de.ixacg.animestream.reader.ReaderImageSingleFlight
import de.ixacg.animestream.reader.buildReaderPageImageRequest
import java.io.ByteArrayOutputStream
import java.util.concurrent.Executors
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import kotlinx.coroutines.withTimeout
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okio.Buffer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@OptIn(ExperimentalCoroutinesApi::class, ExperimentalCoilApi::class)
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [28], application = Application::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class ReaderPageRequestTest {
    @get:Rule
    val temporaryFolder = TemporaryFolder()

    private val mainDispatcher = Executors.newSingleThreadExecutor().asCoroutineDispatcher()
    private lateinit var context: Context
    private lateinit var server: MockWebServer
    private lateinit var client: OkHttpClient
    private lateinit var imageLoader: ImageLoader

    @Before
    fun setUp() {
        Dispatchers.setMain(mainDispatcher)
        context = ApplicationProvider.getApplicationContext()
        server = MockWebServer()
        server.start()
        client = OkHttpClient.Builder().build()
        imageLoader =
            ImageLoader.Builder(context)
                .okHttpClient(client)
                .diskCache(DiskCache.Builder().directory(temporaryFolder.newFolder("reader-retry-cache")).build())
                .memoryCache(MemoryCache.Builder(context).maxSizeBytes(8 * 1024 * 1024).build())
                .allowHardware(false)
                .networkObserverEnabled(false)
                .respectCacheHeaders(false)
                .components { add(ReaderImageSingleFlight.Factory()) }
                .build()
    }

    @After
    fun tearDown() {
        imageLoader.shutdown()
        client.dispatcher.cancelAll()
        client.connectionPool.evictAll()
        client.dispatcher.executorService.shutdown()
        server.shutdown()
        Dispatchers.resetMain()
        mainDispatcher.close()
    }

    @Test
    fun `initial request wires preview placeholder memory key and enables disk cache`() {
        val imageUrl = server.url("/page-0.png").toString()
        val previewKey = "reader-preview:8:1:0:$imageUrl"

        val initial =
            buildReaderPageImageRequest(
                context = context,
                imageUrl = imageUrl,
                previewMemoryCacheKey = previewKey,
                retry = 0,
            )
        val retried =
            buildReaderPageImageRequest(
                context = context,
                imageUrl = imageUrl,
                previewMemoryCacheKey = previewKey,
                retry = 1,
            )

        assertEquals(MemoryCache.Key(previewKey), initial.placeholderMemoryCacheKey)
        assertEquals(CachePolicy.ENABLED, initial.diskCachePolicy)
        assertEquals(MemoryCache.Key(previewKey), retried.placeholderMemoryCacheKey)
        assertEquals(CachePolicy.WRITE_ONLY, retried.diskCachePolicy)
    }

    @Test
    fun `page retry bypasses and overwrites a corrupt disk cache entry`() =
        runBlocking {
            withTimeout(10_000) {
                val imageUrl = server.url("/corrupt-then-valid.png").toString()
                val previewKey = "reader-preview:8:1:0:$imageUrl"
                server.enqueue(
                    MockResponse()
                        .setResponseCode(200)
                        .setHeader("Content-Type", "image/png")
                        .setBody("not-a-valid-png"),
                )
                server.enqueue(
                    MockResponse()
                        .setResponseCode(200)
                        .setHeader("Content-Type", "image/png")
                        .setBody(Buffer().write(validPng())),
                )

                val firstAttempt =
                    imageLoader.execute(
                        buildReaderPageImageRequest(
                            context = context,
                            imageUrl = imageUrl,
                            previewMemoryCacheKey = previewKey,
                            retry = 0,
                        ),
                    )
                assertTrue(firstAttempt is ErrorResult)
                assertEquals(1, server.requestCount)

                val cachedCorruptAttempt =
                    imageLoader.execute(
                        buildReaderPageImageRequest(
                            context = context,
                            imageUrl = imageUrl,
                            previewMemoryCacheKey = previewKey,
                            retry = 0,
                        ),
                    )
                assertTrue(cachedCorruptAttempt is ErrorResult)
                assertEquals(1, server.requestCount)

                val retryAttempt =
                    imageLoader.execute(
                        buildReaderPageImageRequest(
                            context = context,
                            imageUrl = imageUrl,
                            previewMemoryCacheKey = previewKey,
                            retry = 1,
                        ),
                    )
                assertTrue(retryAttempt is SuccessResult)
                assertEquals(DataSource.NETWORK, (retryAttempt as SuccessResult).dataSource)
                assertEquals(2, server.requestCount)

                imageLoader.memoryCache?.clear()
                val subsequentDiskRead =
                    imageLoader.execute(
                        buildReaderPageImageRequest(
                            context = context,
                            imageUrl = imageUrl,
                            previewMemoryCacheKey = previewKey,
                            retry = 0,
                        ),
                    )
                assertTrue(subsequentDiskRead is SuccessResult)
                assertEquals(DataSource.DISK, (subsequentDiskRead as SuccessResult).dataSource)
                assertEquals(2, server.requestCount)
            }
        }

    private fun validPng(): ByteArray {
        val bitmap = Bitmap.createBitmap(32, 48, Bitmap.Config.ARGB_8888)
        bitmap.eraseColor(Color.rgb(30, 140, 90))
        return ByteArrayOutputStream().use { output ->
            check(bitmap.compress(Bitmap.CompressFormat.PNG, 100, output))
            bitmap.recycle()
            output.toByteArray()
        }
    }
}
