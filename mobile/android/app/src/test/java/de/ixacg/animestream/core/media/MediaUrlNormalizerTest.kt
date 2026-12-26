package de.ixacg.animestream.core.media

import okhttp3.HttpUrl.Companion.toHttpUrl
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class MediaUrlNormalizerTest {
    @Test
    fun `validates and canonicalizes configured API origins`() {
        assertEquals("https://example.com", MediaUrlNormalizer.validatedOrigin(" https://example.com/api?q=1#fragment "))
        assertNull(MediaUrlNormalizer.validatedOrigin("ftp://example.com"))
        assertNull(MediaUrlNormalizer.validatedOrigin("not a URL"))
        assertNull(MediaUrlNormalizer.validatedOrigin(null))
    }

    @Test
    fun `build injected origin is already a canonical https origin`() {
        assertEquals(MediaUrlNormalizer.origin, MediaUrlNormalizer.validatedOrigin(MediaUrlNormalizer.origin))
        assertTrue(MediaUrlNormalizer.origin.startsWith("http"))
    }

    @Test
    fun `keeps images and videos on the host they name, including hosts under the site's domain`() {
        val siteDomain = MediaUrlNormalizer.origin.substringAfter("://").substringBefore(':').substringAfter('.')
        val stored =
            listOf(
                "https://image.$siteDomain/file/1787838438761_1111765.jpg?width=900",
                "https://static.$siteDomain/2025/01/a%20b/a%20b.mp4",
                "${MediaUrlNormalizer.origin}/ads/banner.jpg",
                "https://static.other.example/cover.jpg",
            )
        for (url in stored) {
            assertEquals(url, MediaUrlNormalizer.normalize(url))
            assertEquals(url, MediaUrlNormalizer.normalize("  $url  "))
        }
        for (raw in listOf(null, "", "   ", "not a url", "ftp://image.example/a.jpg")) {
            assertNull(MediaUrlNormalizer.normalize(raw))
        }
    }

    @Test
    fun `filters empty and invalid media entries`() {
        assertEquals(
            listOf("https://static.other.example/one.jpg", "https://static.other.example/two.jpg"),
            MediaUrlNormalizer.split(
                "https://static.other.example/one.jpg, invalid value, https://static.other.example/two.jpg",
            ),
        )
        assertNull(MediaUrlNormalizer.normalize("javascript:alert(1)"))
    }

    @Test
    fun `preserves comma parameters inside CDN URLs while splitting distinct entries`() {
        val singleCdn = "https://img.example.com/cdn-cgi/image/w=800,q=85,format=auto/page1.webp"
        assertEquals(
            listOf(singleCdn),
            MediaUrlNormalizer.split(singleCdn),
        )

        val secondCdn = "https://res.cloudinary.com/demo/image/upload/c_fill,w_400,h_600/page2.webp"
        val thirdCdn = "https://img.example.com/cover.webp?size=800,1200"
        assertEquals(
            listOf(singleCdn, secondCdn, thirdCdn),
            MediaUrlNormalizer.split("$singleCdn,$secondCdn, $thirdCdn"),
        )
        assertEquals(
            listOf(singleCdn, secondCdn, thirdCdn),
            MediaUrlNormalizer.split("$singleCdn\n$secondCdn | $thirdCdn; $singleCdn"),
        )
    }

    @Test
    fun `image headers send mobile browser user agent and prevent https referer downgrade`() {
        val httpsOrigin = "https://www.ixacg.de/".toHttpUrl()
        val httpOrigin = "http://10.0.2.2:3000/".toHttpUrl()
        val httpsImage = "https://img.example.com/cdn-cgi/image/w=800,q=85/page1.webp".toHttpUrl()
        val httpImage = "http://legacy.example.com/page1.jpg".toHttpUrl()

        val httpsHeaders = MediaUrlNormalizer.imageHeaders(requestUrl = httpsImage, originUrl = httpsOrigin)
        assertEquals("https://www.ixacg.de/", httpsHeaders["Referer"])
        assertEquals(MediaUrlNormalizer.MOBILE_BROWSER_USER_AGENT, httpsHeaders["User-Agent"])
        assertFalse(httpsHeaders["User-Agent"].orEmpty().startsWith("okhttp"))

        val downgradedHeaders = MediaUrlNormalizer.imageHeaders(requestUrl = httpImage, originUrl = httpsOrigin)
        assertNull(downgradedHeaders["Referer"])
        assertEquals(MediaUrlNormalizer.MOBILE_BROWSER_USER_AGENT, downgradedHeaders["User-Agent"])

        val matchingHttpHeaders = MediaUrlNormalizer.imageHeaders(requestUrl = httpImage, originUrl = httpOrigin)
        assertEquals("http://10.0.2.2:3000/", matchingHttpHeaders["Referer"])
    }
}
