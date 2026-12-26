package de.ixacg.animestream.ui.components

import okhttp3.HttpUrl.Companion.toHttpUrlOrNull

/**
 * Tells a plain image creative apart from one that needs a browser.
 *
 * An `<img>` pasted into the admin feed slot carries no script, no frame and no size, so putting
 * it in a WebView buys nothing and costs the app its own image pipeline: cache, redirects and the
 * headers every poster already loads with. Creatives that do run code
 * (alliance snippets, iframes, `document.write`) stay on [HtmlAd].
 */
object FeedAdCreative {
    data class ImageCreative(
        val imageUrl: String,
        val linkHref: String? = null,
    )

    private val EXECUTABLE = Regex("""<\s*(script|iframe|ins|video|audio|embed|object|svg)\b""", RegexOption.IGNORE_CASE)
    private val IMAGE_TAG = Regex("""<\s*img\b[^>]*>""", RegexOption.IGNORE_CASE)
    private val ANCHOR_TAG = Regex("""<\s*a\b[^>]*>""", RegexOption.IGNORE_CASE)
    private val WRAPPER_TAG = Regex("""</?\s*(a|p|div|span|center|figure)\b[^>]*>""", RegexOption.IGNORE_CASE)
    private val SOURCE = Regex("""(?<![\w-])src\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))""", RegexOption.IGNORE_CASE)
    private val HREF = Regex("""(?<![\w-])href\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))""", RegexOption.IGNORE_CASE)

    /**
     * Normalized image address and optional HTTP(S) click target of a single-image creative,
     * or null when the creative carries code, text, or layout that belongs in a WebView.
     */
    fun imageCreative(html: String): ImageCreative? {
        val creative = html.trim()
        if (creative.isEmpty() || EXECUTABLE.containsMatchIn(creative)) return null
        val images = IMAGE_TAG.findAll(creative).toList()
        if (images.size != 1) return null
        // Text or extra markup around the image means the creative is a layout, not just a picture.
        val remainder = creative.replace(IMAGE_TAG, "").replace(WRAPPER_TAG, "").trim()
        if (remainder.isNotEmpty()) return null
        val imageUrl = extractHttpUrl(SOURCE, images.first().value) ?: return null
        val linkHref =
            ANCHOR_TAG.findAll(creative)
                .mapNotNull { anchor -> extractHttpUrl(HREF, anchor.value) }
                .firstOrNull()
        return ImageCreative(imageUrl = imageUrl, linkHref = linkHref)
    }

    /**
     * The address of a creative that is a single image, optionally inside a link or block wrapper,
     * or null when the creative carries anything else and belongs in a WebView.
     */
    fun imageUrl(html: String): String? = imageCreative(html)?.imageUrl

    /**
     * Resolves a feed card click target, preferring a configured slot `href` over an outer
     * `<a href>` wrapper and rejecting non-HTTP(S) schemes.
     */
    fun resolveClickUrl(
        slotHref: String,
        creative: ImageCreative? = null,
    ): String? =
        slotHref.trim()
            .ifBlank { creative?.linkHref.orEmpty() }
            .trim()
            .toHttpUrlOrNull()
            ?.toString()

    private fun extractHttpUrl(
        pattern: Regex,
        tag: String,
    ): String? {
        val match = pattern.find(tag) ?: return null
        val quoted = match.groupValues.drop(1).firstOrNull(String::isNotEmpty).orEmpty().trim()
        if (quoted.isEmpty()) return null
        return decodeHtmlEntities(quoted).toHttpUrlOrNull()?.toString()
    }

    private fun decodeHtmlEntities(value: String): String =
        value
            .replace("&amp;", "&", ignoreCase = true)
            .replace("&#38;", "&")
            .replace("&#x26;", "&", ignoreCase = true)
}
