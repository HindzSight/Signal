package com.signal.foldershare

import fi.iki.elonen.NanoHTTPD
import fi.iki.elonen.NanoHTTPD.Response.Status
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.io.FilterInputStream
import java.io.InputStream
import java.io.OutputStream
import java.net.URLEncoder
import java.security.MessageDigest
import java.nio.channels.Channels
import java.nio.file.Files
import java.nio.file.NoSuchFileException
import java.nio.file.Path
import java.util.concurrent.ArrayBlockingQueue
import java.util.stream.Collectors
import java.util.concurrent.TimeUnit
import java.util.zip.Deflater
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream
import kotlin.concurrent.thread

// Kotlin port of the HTTP routes in src/server.js. Same URLs and responses, so
// the React dashboard (frontend/dist) and the recipient page run unchanged.

private val LOCAL_HOSTS = setOf("127.0.0.1", "localhost", "[::1]")
private val STATIC_MIME = mapOf("html" to "text/html", "js" to "text/javascript", "css" to "text/css", "svg" to "image/svg+xml",
    "png" to "image/png", "ico" to "image/x-icon", "json" to "application/json", "woff2" to "font/woff2", "woff" to "font/woff")
private val MIME = mapOf("jpg" to "image/jpeg", "jpeg" to "image/jpeg", "png" to "image/png", "gif" to "image/gif", "webp" to "image/webp",
    "mp4" to "video/mp4", "mov" to "video/quicktime", "mp3" to "audio/mpeg", "pdf" to "application/pdf", "zip" to "application/zip", "txt" to "text/plain")
private val SHARE_ROUTE = Regex("^/s/([^/]+)(?:/(.*))?$")

private class FileEntry(val relative: String, val absolute: Path, val size: Long)

private fun json(status: Status, value: Any) = NanoHTTPD.newFixedLengthResponse(status, "application/json; charset=utf-8", value.toString()).noStore()
private fun html(status: Status, value: String) = NanoHTTPD.newFixedLengthResponse(status, "text/html; charset=utf-8", value).noStore()
private fun text(status: Status, value: String) = NanoHTTPD.newFixedLengthResponse(status, "text/plain; charset=utf-8", value)
private fun NanoHTTPD.Response.noStore() = apply { addHeader("Cache-Control", "no-store") }
private fun escapeHtml(s: String) = s.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace("\"", "&quot;").replace("'", "&#39;")
private fun encodeComponent(s: String) = URLEncoder.encode(s, "UTF-8").replace("+", "%20")
private fun attachment(name: String) = "attachment; filename*=UTF-8''${encodeComponent(name)}"
private fun extension(name: String) = name.substringAfterLast('.', "").lowercase()

/**
 * @param assets opens a dashboard/recipient asset by relative path ("index.html", "assets/x.js", "style.css"), or null.
 * @param localToken when set, the local dashboard and /api need cookie `signal_local=<token>`. Other apps on the
 *   phone can reach 127.0.0.1 too, and this server can read all of storage, so they must not drive it.
 * @param pickDirectory blocks while the user picks a folder; returns its path or null.
 */
class ShareServer(
    val manager: ShareManager,
    private val assets: (String) -> InputStream?,
    private val localToken: String?,
    private val pickDirectory: () -> String?,
) : NanoHTTPD("127.0.0.1", 0) {

    fun begin(): Int {
        start(SOCKET_READ_TIMEOUT, true)
        manager.tunnelTarget = "http://127.0.0.1:$listeningPort"
        return listeningPort
    }

    fun shutdown() {
        manager.stopAll()
        stop()
    }

    // NanoHTTPD gzips text/* by default, which would buffer the SSE stream.
    override fun useGzipWhenAccepted(r: Response) = false

    override fun serve(session: IHTTPSession): Response {
        val host = session.headers["host"].orEmpty().lowercase().replace(Regex(":\\d+$"), "")
        // A page on another site can still send requests to 127.0.0.1, but can't fake Origin.
        val origin = session.headers["origin"]
        val localOrigin = origin == null || runCatching { java.net.URI(origin).host?.lowercase() }.getOrNull()
            .let { it == "127.0.0.1" || it == "localhost" || it == "[::1]" }
        val isLocal = host in LOCAL_HOSTS && localOrigin &&
            (localToken == null || MessageDigest.isEqual(session.cookies.read("signal_local")?.toByteArray(), localToken.toByteArray()))
        // Read every request body up front. NanoHTTPD doesn't skip unread bodies,
        // so leftover bytes on cloudflared's kept-alive connection would be parsed
        // as the next request.
        val body = try {
            readBody(session)
        } catch (e: IllegalArgumentException) {
            return text(Status.PAYLOAD_TOO_LARGE, "Request body too large").apply { closeConnection(true) }
        }
        return try {
            route(session, body, isLocal)
        } catch (e: NoSuchFileException) {
            text(Status.NOT_FOUND, "File not found")
        } catch (e: Exception) {
            // Recipients get a generic message: errors can contain the sender's local paths.
            json(Status.BAD_REQUEST, JSONObject().put("error", if (isLocal) e.message ?: "Request failed" else "Request failed"))
        }
    }

    private fun route(session: IHTTPSession, body: ByteArray, isLocal: Boolean): Response {
        val uri = session.uri

        if (uri == "/style.css") return asset("style.css")
        if (uri == "/public-recipient.js") return asset("public-recipient.js")
        if (isLocal) {
            if (uri == "/") return asset("index.html")
            if (uri.startsWith("/assets/")) return asset(uri.removePrefix("/"))
            api(session, uri, body)?.let { return it }
        }
        val match = SHARE_ROUTE.find(uri) ?: return text(Status.NOT_FOUND, "Not found")
        return shareRequest(session, match.groupValues[1], match.groupValues[2], body)
    }

    private fun asset(path: String): Response {
        if (path.split('/').any { it == ".." }) return text(Status.NOT_FOUND, "Not found")
        val stream = assets(path) ?: return text(Status.NOT_FOUND, "Not found")
        val type = STATIC_MIME[extension(path)] ?: "application/octet-stream"
        return newChunkedResponse(Status.OK, "$type; charset=utf-8", stream).apply {
            addHeader("Cache-Control", if (path.startsWith("assets/")) "public, max-age=31536000, immutable" else "no-store")
        }
    }

    private fun api(session: IHTTPSession, uri: String, body: ByteArray): Response? {
        val method = session.method
        if (uri == "/api/health") return json(Status.OK, JSONObject().put("cloudflared", manager.cloudflaredAvailable()))
        if (uri == "/api/select-folder" && method == Method.POST) return json(Status.OK, JSONObject().put("folderPath", pickDirectory() ?: JSONObject.NULL))
        if (uri == "/api/shares" && method == Method.GET) return json(Status.OK, manager.list())
        Regex("^/api/shares/([^/]+)/credentials$").find(uri)?.let {
            if (method == Method.GET) return manager.credentials(it.groupValues[1])?.let { c -> json(Status.OK, c) }
                ?: json(Status.NOT_FOUND, JSONObject().put("error", "Share not found"))
        }
        if (uri.startsWith("/api/shares/") && method == Method.DELETE) {
            val stopped = manager.stop(uri.substringAfterLast('/'))
            return json(if (stopped) Status.OK else Status.NOT_FOUND, JSONObject().put("stopped", stopped))
        }
        if (uri == "/api/shares" && method == Method.POST) {
            // Always UTF-8: NanoHTTPD's own parser would read a charset-less JSON body as ASCII.
            val request = JSONObject(String(body, Charsets.UTF_8).ifBlank { "{}" })
            return json(Status.CREATED, manager.create(request.getString("folderPath"), request.optDouble("expiresInHours", 24.0)))
        }
        if (uri == "/api/events") {
            val stream = EventStream(keepAlive = true)
            val listener = { snapshot: String -> if (stream.closed) Unit else stream.offer("data: $snapshot\n\n") }
            manager.listeners += listener
            stream.onClose = { manager.listeners -= listener }
            listener(manager.list())
            return newChunkedResponse(Status.OK, "text/event-stream", stream).apply { addHeader("Cache-Control", "no-cache") }
        }
        return null
    }

    private fun shareRequest(session: IHTTPSession, id: String, rest: String, body: ByteArray): Response {
        val share = manager.get(id) ?: return text(Status.NOT_FOUND, "This share is no longer available.")
        val authed = manager.validSession(session.cookies.read("share_$id"), id)
        if (rest == "" && session.method == Method.GET) return html(Status.OK, recipientPage(share, authed))
        if (rest == "auth" && session.method == Method.POST) {
            // Failed attempts are limited per visitor IP (cloudflared passes the real
            // one in cf-connecting-ip), so a guessing stranger can't lock out the recipient.
            val visitor = session.headers["cf-connecting-ip"] ?: session.remoteIpAddress ?: "unknown"
            if (!share.allowAuthAttempt(visitor))
                return html(Status.TOO_MANY_REQUESTS, recipientPage(share, false, "Too many attempts. Try again in a few minutes."))
            val passcode = formField(body, "passcode").orEmpty()
            if (!verifyPasscode(passcode, share.passcodeHash)) {
                share.recordAuthFailure(visitor)
                return html(Status.UNAUTHORIZED, recipientPage(share, false, "Incorrect passcode. Please try again."))
            }
            share.clearAuthFailures(visitor)
            return newFixedLengthResponse(Status.REDIRECT_SEE_OTHER, "text/plain", "").apply {
                addHeader("Location", "/s/$id")
                addHeader("Set-Cookie", "share_$id=${manager.signedSession(id)}; Path=/s/$id; HttpOnly; SameSite=Lax; Max-Age=${12 * 60 * 60}")
            }
        }
        if (!authed) return text(Status.UNAUTHORIZED, "Passcode required")
        if (rest == "tree" && session.method == Method.GET) return json(Status.OK, tree(share, share.root, ""))
        // NanoHTTPD has already percent-decoded the URI.
        if (rest.startsWith("file/") && (session.method == Method.GET || session.method == Method.HEAD))
            return streamFile(session, share, rest.removePrefix("file/"))
        if (rest == "zip" && session.method == Method.GET) return streamZip(share, session.parameters["paths"]?.firstOrNull())
        return text(Status.NOT_FOUND, "Not found")
    }

    private fun recipientPage(share: Share, authenticated: Boolean, error: String = ""): String {
        val name = escapeHtml(share.name)
        val data = if (authenticated)
            "<script>window.SHARE=${JSONObject().put("id", share.id).put("name", share.name).toString().replace("<", "\\u003c")}</script><script type=\"module\" src=\"/public-recipient.js\"></script>"
        else "<section class=\"recipient-card\"><div class=\"recipient-icon\">FS</div><p class=\"eyebrow\">SIGNAL &middot; SECURE TRANSFER</p><h1>$name</h1><p class=\"recipient-copy\">This folder is protected. Enter the passcode the sender shared with you to view and download files.</p><form method=\"post\" action=\"/s/${share.id}/auth\"><label class=\"field\"><span>Passcode</span><input name=\"passcode\" type=\"password\" autocomplete=\"current-password\" placeholder=\"XXXX-XXXX-XXXX\" required autofocus></label>${if (error.isNotEmpty()) "<p class=\"recipient-error\">${escapeHtml(error)}</p>" else ""}<button class=\"button primary recipient-submit\">Open secure folder</button></form><p class=\"recipient-note\">The sender can stop this share at any time.</p></section>"
        return "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width\"><title>$name</title><link rel=\"preconnect\" href=\"https://fonts.googleapis.com\"><link rel=\"preconnect\" href=\"https://fonts.gstatic.com\" crossorigin><link href=\"https://fonts.googleapis.com/css2?family=Bricolage+Grotesque:opsz,wght@12..96,400..800&family=Hanken+Grotesk:wght@400;500;600;700&family=JetBrains+Mono:wght@400;500;600;700&display=swap\" rel=\"stylesheet\"><link rel=\"stylesheet\" href=\"/style.css\"></head><body class=\"recipient-body\"><main class=\"recipient\">$data</main></body></html>"
    }

    // A folder Android won't let us read (e.g. Android/data) is left out rather
    // than failing the whole listing.
    private fun children(dir: Path): List<Path> = try {
        Files.list(dir).use { s -> s.collect(Collectors.toList()) }.filterNot(Files::isSymbolicLink).sortedWith(compareBy(String.CASE_INSENSITIVE_ORDER) { it.fileName.toString() })
    } catch (e: NoSuchFileException) {
        throw e
    } catch (e: java.io.IOException) {
        emptyList()
    } catch (e: java.io.UncheckedIOException) {
        emptyList()
    }

    private fun tree(share: Share, dir: Path, prefix: String): JSONArray = JSONArray(children(dir).mapNotNull { p ->
        val name = p.fileName.toString()
        val relative = if (prefix.isEmpty()) name else "$prefix/$name"
        when {
            Files.isDirectory(p) -> JSONObject().put("name", name).put("path", relative).put("type", "directory").put("children", tree(share, p, relative))
            Files.isRegularFile(p) -> JSONObject().put("name", name).put("path", relative).put("type", "file").put("size", Files.size(p))
            else -> null
        }
    })

    private fun collectInto(dir: Path, prefix: String, out: MutableList<FileEntry>) {
        for (p in children(dir)) {
            val relative = if (prefix.isEmpty()) p.fileName.toString() else "$prefix/${p.fileName}"
            if (Files.isDirectory(p)) collectInto(p, relative, out)
            else if (Files.isRegularFile(p)) out += FileEntry(relative, p, Files.size(p))
        }
    }

    private fun streamFile(session: IHTTPSession, share: Share, relative: String): Response {
        val file = resolveShared(share.root, share.rootReal, relative)
        if (!Files.isRegularFile(file)) return text(Status.NOT_FOUND, "Not a file")
        val size = Files.size(file)
        val range = parseRange(session.headers["range"], size)
            ?: return newFixedLengthResponse(Status.RANGE_NOT_SATISFIABLE, "text/plain", "").apply { addHeader("Content-Range", "bytes */$size") }
        val (start, end, partial) = range
        val length = end - start + 1
        val name = file.fileName.toString()
        val body = if (session.method == Method.HEAD) ByteArrayInputStream(ByteArray(0)) else {
            val transfer = Transfer(randomToken(9), relative, size)
            manager.updateTransfer(share, transfer, force = true)
            // Seek, don't skip: on Android skip() on a file stream reads and discards.
            ProgressStream(Channels.newInputStream(Files.newByteChannel(file).position(start)), length, share, transfer)
        }
        return newFixedLengthResponse(if (partial) Status.PARTIAL_CONTENT else Status.OK, MIME[extension(name)] ?: "application/octet-stream", body, length).apply {
            addHeader("Accept-Ranges", "bytes")
            addHeader("Content-Disposition", attachment(name))
            if (partial) addHeader("Content-Range", "bytes $start-$end/$size")
        }
    }

    private fun streamZip(share: Share, pathsParam: String?): Response {
        val entries = if (pathsParam.isNullOrEmpty()) mutableListOf<FileEntry>().also { collectInto(share.root, "", it) } else {
            val requested = try { JSONArray(pathsParam) } catch (e: Exception) { null }
            if (requested == null || requested.length() == 0 || (0 until requested.length()).any { requested.opt(it) !is String })
                return json(Status.BAD_REQUEST, JSONObject().put("error", "Invalid paths parameter"))
            val seen = HashSet<Path>()
            (0 until requested.length()).flatMap { i ->
                val absolute = resolveShared(share.root, share.rootReal, requested.getString(i))
                // Name entries by their real place in the share ("a/../b.txt" -> "b.txt").
                val relative = share.rootReal.relativize(absolute).joinToString("/")
                when {
                    Files.isRegularFile(absolute) -> listOf(FileEntry(relative, absolute, Files.size(absolute)))
                    Files.isDirectory(absolute) -> mutableListOf<FileEntry>().also { collectInto(absolute, relative, it) }
                    else -> emptyList()
                }
            }.filter { seen.add(it.absolute) }
        }
        if (entries.isEmpty()) return text(Status.NOT_FOUND, "No files to download")

        val zipName = "${share.name}.zip"
        val transfer = Transfer(randomToken(9), zipName, entries.sumOf { it.size })
        manager.updateTransfer(share, transfer, force = true)
        val stream = EventStream(capacity = 16)
        stream.onClose = {
            if (transfer.status == "active") { transfer.status = "cancelled"; manager.updateTransfer(share, transfer, force = true) }
        }
        // Store-only deflate: media rarely compresses, and it streams without
        // reading each file twice for a CRC up front.
        thread(name = "zip-${transfer.id}", isDaemon = true) {
            try {
                ZipOutputStream(object : OutputStream() {
                    override fun write(b: Int) = write(byteArrayOf(b.toByte()), 0, 1)
                    override fun write(b: ByteArray, off: Int, len: Int) {
                        if (!stream.put(b.copyOfRange(off, off + len))) throw java.io.IOException("Client went away")
                        transfer.bytesSent += len
                        transfer.percent = if (transfer.size > 0) minOf(99, (transfer.bytesSent * 100 / transfer.size).toInt()) else 0
                        transfer.speed = transfer.bytesSent * 1000 / maxOf(1000, System.currentTimeMillis() - transfer.startedAt)
                        manager.updateTransfer(share, transfer)
                    }
                }.buffered(64 * 1024)).use { zip ->
                    zip.setLevel(Deflater.NO_COMPRESSION)
                    for (entry in entries) {
                        zip.putNextEntry(ZipEntry(entry.relative))
                        Files.copy(entry.absolute, zip)
                        zip.closeEntry()
                    }
                }
                transfer.status = "completed"
                transfer.percent = 100
            } catch (e: Exception) {
                transfer.status = "cancelled"
                stream.fail() // abort the connection so the recipient sees a failed download, not a truncated zip
            } finally {
                stream.end()
                manager.updateTransfer(share, transfer, force = true)
            }
        }
        return newChunkedResponse(Status.OK, "application/zip", stream).apply {
            addHeader("Content-Disposition", attachment(zipName))
            addHeader("Cache-Control", "no-store")
        }
    }

    /** Counts bytes read by NanoHTTPD into the transfer; settles it when the response closes. */
    private inner class ProgressStream(source: InputStream, private val length: Long, val share: Share, val transfer: Transfer) : FilterInputStream(source) {
        override fun read(b: ByteArray, off: Int, len: Int): Int {
            val remaining = length - transfer.bytesSent
            if (remaining <= 0) return -1
            val n = super.read(b, off, minOf(len.toLong(), remaining).toInt())
            if (n > 0) {
                transfer.bytesSent += n
                transfer.percent = minOf(100, (transfer.bytesSent * 100 / maxOf(1, length)).toInt())
                transfer.speed = transfer.bytesSent * 1000 / maxOf(1000, System.currentTimeMillis() - transfer.startedAt)
                manager.updateTransfer(share, transfer)
            }
            return n
        }

        override fun read(): Int {
            val one = ByteArray(1)
            return if (read(one, 0, 1) == 1) one[0].toInt() and 0xff else -1
        }

        override fun close() {
            super.close()
            if (transfer.status != "active") return
            transfer.status = if (transfer.bytesSent >= length) "completed" else "cancelled"
            manager.updateTransfer(share, transfer, force = true)
        }
    }
}

private const val MAX_BODY = 100_000

/** Reads the request body (Content-Length or chunked), refusing anything over [MAX_BODY]. */
private fun readBody(session: NanoHTTPD.IHTTPSession): ByteArray {
    val input = session.inputStream
    if (session.headers["transfer-encoding"]?.contains("chunked", ignoreCase = true) == true) {
        val out = java.io.ByteArrayOutputStream()
        while (true) {
            val size = readLine(input).substringBefore(';').trim().toInt(16)
            if (size == 0) { while (readLine(input).isNotEmpty()) Unit; return out.toByteArray() }
            require(out.size() + size <= MAX_BODY)
            out.write(readExactly(input, size))
            readLine(input)
        }
    }
    val length = session.headers["content-length"]?.trim()?.toLongOrNull() ?: 0
    require(length <= MAX_BODY)
    return readExactly(input, length.toInt())
}

private fun readExactly(input: InputStream, n: Int): ByteArray {
    val buf = ByteArray(n)
    var off = 0
    while (off < n) {
        val r = input.read(buf, off, n - off)
        if (r < 0) throw java.io.EOFException()
        off += r
    }
    return buf
}

private fun readLine(input: InputStream): String {
    val sb = StringBuilder()
    while (true) {
        val c = input.read()
        if (c < 0 || c == '\n'.code) return sb.toString().trimEnd('\r')
        sb.append(c.toChar())
    }
}

/** One field of an application/x-www-form-urlencoded body, decoded as UTF-8. */
private fun formField(body: ByteArray, name: String): String? = String(body, Charsets.UTF_8).split('&')
    .map { it.split('=', limit = 2) }
    .firstOrNull { java.net.URLDecoder.decode(it[0], "UTF-8") == name }
    ?.let { java.net.URLDecoder.decode(it.getOrElse(1) { "" }, "UTF-8") }

/** Parses "bytes=a-b" against [size]: (start, end, partial), or null when unsatisfiable (416). */
internal fun parseRange(header: String?, size: Long): Triple<Long, Long, Boolean>? {
    if (header == null) return Triple(0, size - 1, false)
    val m = Regex("^bytes=(\\d*)-(\\d*)$").find(header) ?: return null
    val (a, b) = m.destructured
    if (a.isEmpty() && b.isEmpty()) return null
    val start = if (a.isNotEmpty()) a.toLong() else maxOf(0, size - b.toLong())
    val end = if (b.isNotEmpty() && a.isNotEmpty()) minOf(b.toLong(), size - 1) else size - 1
    if (start > end || start >= size) return null
    return Triple(start, end, true)
}

/**
 * InputStream fed from other threads, for responses NanoHTTPD streams out
 * chunk by chunk (SSE events, a zip being built). NanoHTTPD closes it when the
 * client disconnects, which is how writers learn to stop. With [keepAlive]
 * (SSE), an idle stream gets a comment line every 15s so a dead client is noticed.
 */
private class EventStream(capacity: Int = 64, private val keepAlive: Boolean = false) : InputStream() {
    private val queue = ArrayBlockingQueue<ByteArray>(capacity)
    private var current = ByteArray(0)
    private var pos = 0
    @Volatile var closed = false
    @Volatile private var ended = false
    var onClose: () -> Unit = {}

    /** Non-blocking; drops the item if the reader is far behind (fine for full-snapshot events). */
    fun offer(s: String) { if (!closed) queue.offer(s.toByteArray()) }

    /** Blocks until there's room; false once the reader has gone. */
    fun put(b: ByteArray): Boolean {
        while (!closed) if (queue.offer(b, 1, TimeUnit.SECONDS)) return true
        return false
    }

    fun end() { ended = true }

    @Volatile private var failed = false
    fun fail() { failed = true }

    override fun read(): Int {
        val one = ByteArray(1)
        return if (read(one, 0, 1) == 1) one[0].toInt() and 0xff else -1
    }

    override fun read(b: ByteArray, off: Int, len: Int): Int {
        while (pos >= current.size) {
            if (failed) throw java.io.IOException("Stream aborted")
            if (closed || (ended && queue.isEmpty())) return -1
            val next = queue.poll(if (keepAlive) 15 else 1, TimeUnit.SECONDS)
            when {
                next != null -> { current = next; pos = 0 }
                keepAlive -> { current = ": keep-alive\n\n".toByteArray(); pos = 0 }
            }
        }
        val n = minOf(len, current.size - pos)
        System.arraycopy(current, pos, b, off, n)
        pos += n
        return n
    }

    override fun close() {
        if (closed) return
        closed = true
        onClose()
    }
}
