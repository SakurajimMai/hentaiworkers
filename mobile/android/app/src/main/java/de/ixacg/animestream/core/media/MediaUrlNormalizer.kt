package de.ixacg.animestream.core.media

import de.ixacg.animestream.BuildConfig
import java.net.URI
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull

object MediaUrlNormalizer {
    private const val IMAGE_ACCEPT = "image/avif,image/webp,image/apng,image/*,*/*;q=0.8"
    internal const val MOBILE_BROWSER_USER_AGENT =
        "Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36"
    private val ENTRY_DELIMITER =
        Regex("""[\r\n|;]+|^\s*,+|,+\s*$|,+\s+|,+(?=[A-Za-z][A-Za-z0-9+.-]*://)""")

    /**
     * Site origin injected at build time (`ANIMESTREAM_API_BASE_URL`). Gradle validates the value;
     * re-validating here keeps a broken injection from silently pointing the app anywhere else.
     */
    val origin: String =
        requireNotNull(validatedOrigin(BuildConfig.API_BASE_URL)) {
            "API_BASE_URL must be an absolute HTTP(S) origin"
        }

    private val defaultOriginUrl: HttpUrl = "$origin/".toHttpUrl()

    /** Canonical `scheme://host[:port]` for a configured origin, or null when it is not an HTTP(S) origin. */
    fun validatedOrigin(raw: String?): String? =
        raw.orEmpty().trim().trimEnd('/').toHttpUrlOrNull()
            ?.newBuilder()
            ?.encodedPath("/")
            ?.query(null)
            ?.fragment(null)
            ?.build()
            ?.toString()
            ?.trimEnd('/')

    /** A usable absolute http(s) address for [raw], left on the host it names. */
    fun normalize(raw: String?): String? {
        val value = raw?.trim().orEmpty()
        if (value.isBlank()) return null
        return value.toHttpUrlOrNull()?.toString()
            ?: runCatching { URI(value).toASCIIString().toHttpUrlOrNull()?.toString() }.getOrNull()
    }

    fun split(raw: String?): List<String> =
        raw.orEmpty()
            .split(ENTRY_DELIMITER)
            .mapNotNull(::normalize)
            .distinct()

    fun shouldAttachOriginReferer(
        requestUrl: HttpUrl,
        originUrl: HttpUrl = defaultOriginUrl,
    ): Boolean = requestUrl.isHttps || requestUrl.scheme.equals(originUrl.scheme, ignoreCase = true)

    fun imageHeaders(
        requestUrl: HttpUrl? = null,
        originUrl: HttpUrl = defaultOriginUrl,
    ): Map<String, String> =
        buildMap {
            put("Accept", IMAGE_ACCEPT)
            put("User-Agent", MOBILE_BROWSER_USER_AGENT)
            if (requestUrl == null || shouldAttachOriginReferer(requestUrl, originUrl)) {
                val canonicalOrigin =
                    originUrl.newBuilder()
                        .encodedPath("/")
                        .query(null)
                        .fragment(null)
                        .build()
                        .toString()
                put("Referer", canonicalOrigin)
            }
        }

    fun mediaHeaders(): Map<String, String> =
        mapOf(
            "Accept" to "*/*",
            "Referer" to "$origin/",
            "User-Agent" to "AnimeStream-Android",
        )
}
