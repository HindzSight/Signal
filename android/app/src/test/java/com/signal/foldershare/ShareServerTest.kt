package com.signal.foldershare

import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import java.nio.file.Files
import java.nio.file.Path

// Mirrors test/server.test.js so the Kotlin port keeps the desktop server's behaviour.
private const val REGISTERED = "2026-12-17T12:00:00Z INF Registered tunnel connection connIndex=0"

class ShareServerTest {
    private val cleanup = mutableListOf<Path>()
    private var server: ShareServer? = null

    @After fun tearDown() {
        server?.shutdown()
        cleanup.forEach { root -> Files.walk(root).sorted(Comparator.reverseOrder()).forEach(Files::delete) }
    }

    private fun tempDir() = Files.createTempDirectory("folder-share-").also { cleanup.add(it) }

    /** Stand-in for cloudflared: prints a tunnel URL (split across two writes, as the real one can) and waits. */
    private fun fakeTunnel(output: String = "Your quick Tunnel has been created! https://verify.trycloudflare.com", probe: (String) -> Boolean = { true }) =
        ShareManager({ ProcessBuilder("sh", "-c", "printf '%s\\n' '$output' '$REGISTERED'; sleep 60").redirectErrorStream(true).start() }, { true },
            probe = probe, readyPollMs = 5)

    private class Started(val port: Int, val id: String, val cookie: String, val manager: ShareManager)

    private fun startShare(folder: Path, token: String? = null): Started {
        val manager = fakeTunnel()
        val s = ShareServer(manager, { null }, token) { null }.also { server = it }
        val port = s.begin()
        val id = manager.create(folder.toString(), 1.0).getJSONObject("share").getString("id")
        return Started(port, id, "share_$id=${manager.signedSession(id)}", manager)
    }

    private class Reply(val status: Int, val body: ByteArray, val headers: Map<String, List<String>>) {
        fun header(name: String) = headers.entries.firstOrNull { it.key.equals(name, true) }?.value?.first()
    }

    private fun get(port: Int, path: String, cookie: String? = null, method: String = "GET"): Reply {
        val c = URL("http://127.0.0.1:$port$path").openConnection() as HttpURLConnection
        c.requestMethod = method
        c.instanceFollowRedirects = false
        cookie?.let { c.setRequestProperty("Cookie", it) }
        val body = (if (c.responseCode >= 400) c.errorStream else c.inputStream)?.use { it.readBytes() } ?: ByteArray(0)
        return Reply(c.responseCode, body, c.headerFields.filterKeys { it != null })
    }

    private fun paths(vararg p: String) = URLEncoder.encode(p.joinToString(",", "[", "]") { "\"$it\"" }, "UTF-8")
    private fun ByteArray.contains(s: String) = String(this, Charsets.ISO_8859_1).contains(s)

    @Test fun `passcodes are salted and validate without storing plaintext`() {
        val stored = hashPasscode("ABCD-1234")
        assertTrue(verifyPasscode("ABCD-1234", stored))
        assertFalse(verifyPasscode("wrong", stored))
        assertFalse(stored.contains("ABCD-1234"))
        assertTrue(Regex("^[A-Za-z0-9]{4}-[A-Za-z0-9]{4}-[A-Za-z0-9]{4}$").matches(readablePasscode()))
    }

    @Test fun `containment rejects traversal paths`() {
        val root = tempDir()
        Files.createDirectory(root.resolve("nested"))
        write(root.resolve("nested/file.jpg"), "x")
        assertEquals(root.toRealPath().resolve("nested/file.jpg"), resolveShared(root, root.toRealPath(), "nested/file.jpg"))
        assertThrows { resolveShared(root, root.toRealPath(), "../secret.txt") }
        assertThrows { resolveShared(root, root.toRealPath(), "/etc/passwd") }
    }

    @Test fun `resolved files cannot escape through a symlink`() {
        val root = tempDir(); val outside = tempDir()
        write(outside.resolve("secret.txt"), "secret")
        Files.createSymbolicLink(root.resolve("link.txt"), outside.resolve("secret.txt"))
        assertThrows { resolveShared(root, root.toRealPath(), "link.txt") }
    }

    @Test fun `a stopped share is immediately unavailable and terminates its tunnel`() {
        val folder = tempDir()
        val manager = fakeTunnel()
        val created = manager.create(folder.toString(), 1.0)
        val share = created.getJSONObject("share")
        val id = share.getString("id")
        assertEquals("https://verify.trycloudflare.com/s/$id", share.getString("url"))
        assertEquals(created.getString("passcode"), manager.credentials(id)!!.getString("passcode"))
        val process = manager.get(id)!!.tunnel!!
        assertTrue(manager.stop(id))
        assertNull(manager.get(id))
        process.waitFor()
        assertFalse(process.isAlive)
    }

    @Test fun `expiry outside 1 to 168 hours is rejected`() {
        assertThrows { fakeTunnel().create(tempDir().toString(), 0.5) }
        assertThrows { fakeTunnel().create(tempDir().toString(), 169.0) }
    }

    @Test fun `the zip endpoint bundles a whole folder or an explicit file selection into one download`() {
        val folder = tempDir()
        Files.createDirectory(folder.resolve("Season 1"))
        write(folder.resolve("Season 1/ep1.txt"), "episode one")
        write(folder.resolve("Season 1/ep2.txt"), "episode two")
        write(folder.resolve("readme.txt"), "top level file")
        val s = startShare(folder)

        assertEquals(401, get(s.port, "/s/${s.id}/zip").status)

        val whole = get(s.port, "/s/${s.id}/zip", s.cookie)
        assertEquals(200, whole.status)
        assertEquals("application/zip", whole.header("content-type"))
        assertTrue(whole.header("content-disposition")!!.contains("attachment"))
        assertArrayEquals("PK".toByteArray(), whole.body.copyOfRange(0, 2))
        listOf("episode one", "episode two", "top level file").forEach { assertTrue(whole.body.contains(it)) }

        val partial = get(s.port, "/s/${s.id}/zip?paths=${paths("Season 1/ep1.txt", "readme.txt")}", s.cookie)
        assertEquals(200, partial.status)
        assertTrue(partial.body.size < whole.body.size)
        assertFalse(partial.body.contains("episode two"))
    }

    @Test fun `the zip endpoint can bundle a whole subfolder passed as a single directory path`() {
        val folder = tempDir()
        Files.createDirectory(folder.resolve("Season 1"))
        write(folder.resolve("Season 1/ep1.txt"), "episode one")
        write(folder.resolve("Season 1/ep2.txt"), "episode two")
        write(folder.resolve("readme.txt"), "top level file")
        val s = startShare(folder)

        val sub = get(s.port, "/s/${s.id}/zip?paths=${paths("Season 1")}", s.cookie)
        assertEquals(200, sub.status)
        assertTrue(sub.body.contains("episode one") && sub.body.contains("episode two"))
        assertFalse(sub.body.contains("top level file"))

        // Overlapping selection (folder + one of its files) is de-duplicated, not doubled.
        val overlap = get(s.port, "/s/${s.id}/zip?paths=${paths("Season 1", "Season 1/ep1.txt")}", s.cookie)
        assertEquals(sub.body.size, overlap.body.size)
    }

    @Test fun `a path-traversal attempt on zip or file is rejected without crashing the server`() {
        val folder = tempDir()
        write(folder.resolve("safe.txt"), "safe contents")
        val s = startShare(folder)

        assertEquals(400, get(s.port, "/s/${s.id}/zip?paths=${paths("../outside.txt")}", s.cookie).status)
        assertEquals(400, get(s.port, "/s/${s.id}/file/..%2Foutside.txt", s.cookie).status)

        val alive = get(s.port, "/s/${s.id}/file/safe.txt", s.cookie)
        assertEquals(200, alive.status)
        assertEquals("safe contents", String(alive.body))
    }

    @Test fun `file downloads honour byte ranges`() {
        val folder = tempDir()
        write(folder.resolve("data.txt"), "0123456789")
        val s = startShare(folder)
        val c = URL("http://127.0.0.1:${s.port}/s/${s.id}/file/data.txt").openConnection() as HttpURLConnection
        c.setRequestProperty("Cookie", s.cookie)
        c.setRequestProperty("Range", "bytes=2-5")
        assertEquals(206, c.responseCode)
        assertEquals("bytes 2-5/10", c.getHeaderField("Content-Range"))
        assertEquals("2345", c.inputStream.use { String(it.readBytes()) })
        assertEquals(Triple(7L, 9L, true), parseRange("bytes=-3", 10))
        assertNull(parseRange("bytes=10-", 10))
    }

    @Test fun `the passcode form sets a session cookie that unlocks the tree`() {
        val folder = tempDir()
        write(folder.resolve("a.txt"), "a")
        val manager = fakeTunnel()
        val port = ShareServer(manager, { null }, null) { null }.also { server = it }.begin()
        val created = manager.create(folder.toString(), 1.0)
        val id = created.getJSONObject("share").getString("id")

        fun post(passcode: String): HttpURLConnection = (URL("http://127.0.0.1:$port/s/$id/auth").openConnection() as HttpURLConnection).apply {
            requestMethod = "POST"; doOutput = true; instanceFollowRedirects = false
            setRequestProperty("Content-Type", "application/x-www-form-urlencoded")
            outputStream.use { it.write("passcode=${URLEncoder.encode(passcode, "UTF-8")}".toByteArray()) }
        }
        assertEquals(401, post("nope").responseCode)
        val ok = post(created.getString("passcode"))
        assertEquals(303, ok.responseCode)
        val cookie = ok.getHeaderField("Set-Cookie").substringBefore(";")
        val tree = get(port, "/s/$id/tree", cookie)
        assertEquals(200, tree.status)
        assertTrue(String(tree.body).contains("\"a.txt\""))
    }

    @Test fun `the local api needs the app's token cookie`() {
        val s = startShare(tempDir(), token = "secret-token")
        assertEquals(404, get(s.port, "/api/shares").status)
        assertEquals(404, get(s.port, "/api/shares/${s.id}/credentials", "signal_local=wrong").status)
        val ok = get(s.port, "/api/shares/${s.id}/credentials", "signal_local=secret-token")
        assertEquals(200, ok.status)
        assertTrue(String(ok.body).contains("passcode"))
    }

    @Test fun `error lines naming api trycloudflare com are not taken as the tunnel url`() {
        val manager = ShareManager({
            ProcessBuilder("sh", "-c", "echo 'failed: Post \"https://api.trycloudflare.com/tunnel\"'; echo 'https://real-one.trycloudflare.com'; echo '$REGISTERED'; sleep 60")
                .redirectErrorStream(true).start()
        }, { true }, probe = { true })
        val share = manager.create(tempDir().toString(), 1.0).getJSONObject("share")
        assertEquals("https://real-one.trycloudflare.com/s/${share.getString("id")}", share.getString("url"))
        manager.stopAll()
    }

    @Test fun `a folder path with non-ascii characters survives the json request`() {
        val folder = Files.createDirectory(tempDir().resolve("Фото été"))
        val manager = fakeTunnel()
        val port = ShareServer(manager, { null }, "t") { null }.also { server = it }.begin()
        val c = (URL("http://127.0.0.1:$port/api/shares").openConnection() as HttpURLConnection).apply {
            requestMethod = "POST"; doOutput = true
            setRequestProperty("Cookie", "signal_local=t")
            setRequestProperty("Content-Type", "application/json") // no charset, as the dashboard sends it
            outputStream.use { it.write("{\"folderPath\":\"$folder\",\"expiresInHours\":1}".toByteArray(Charsets.UTF_8)) }
        }
        assertEquals(201, c.responseCode)
        assertTrue(c.inputStream.use { String(it.readBytes(), Charsets.UTF_8) }.contains("Фото été"))
    }

    @Test fun `the local api refuses a foreign origin and oversized bodies`() {
        val s = startShare(tempDir(), token = "t")
        // Raw socket: HttpURLConnection silently drops an Origin header.
        fun status(origin: String) = java.net.Socket("127.0.0.1", s.port).use { sock ->
            sock.getOutputStream().write("GET /api/shares HTTP/1.1\r\nHost: 127.0.0.1:${s.port}\r\nCookie: signal_local=t\r\nOrigin: $origin\r\nConnection: close\r\n\r\n".toByteArray())
            sock.getInputStream().bufferedReader().readLine()
        }
        assertTrue(status("https://evil.example").contains(" 404 "))
        assertTrue(status("http://127.0.0.1:${s.port}").contains(" 200 "))
        val big = (URL("http://127.0.0.1:${s.port}/s/${s.id}/auth").openConnection() as HttpURLConnection).apply {
            requestMethod = "POST"; doOutput = true
            outputStream.use { it.write(ByteArray(200_000)) }
        }
        assertEquals(413, big.responseCode)
    }

    @Test fun `repeated wrong passcodes are rate limited per visitor`() {
        val s = startShare(tempDir())
        fun attempt(ip: String) = (URL("http://127.0.0.1:${s.port}/s/${s.id}/auth").openConnection() as HttpURLConnection).apply {
            requestMethod = "POST"; doOutput = true; instanceFollowRedirects = false
            setRequestProperty("cf-connecting-ip", ip)
            outputStream.use { it.write("passcode=nope".toByteArray()) }
        }.responseCode
        repeat(10) { assertEquals(401, attempt("1.1.1.1")) }
        assertEquals(429, attempt("1.1.1.1"))
        assertEquals(401, attempt("2.2.2.2"))
    }

    @Test fun `an unreadable subfolder is left out of the listing instead of failing it`() {
        val folder = tempDir()
        write(folder.resolve("ok.txt"), "ok")
        val locked = Files.createDirectory(folder.resolve("locked"))
        locked.toFile().setReadable(false)
        try {
            val s = startShare(folder)
            val tree = get(s.port, "/s/${s.id}/tree", s.cookie)
            assertEquals(200, tree.status)
            assertTrue(String(tree.body).contains("ok.txt"))
            assertEquals(200, get(s.port, "/s/${s.id}/zip", s.cookie).status)
        } finally {
            locked.toFile().setReadable(true)
        }
    }

    @Test fun `zip entries are named by their real place in the share`() {
        val folder = tempDir()
        Files.createDirectory(folder.resolve("x"))
        write(folder.resolve("data.txt"), "payload")
        val s = startShare(folder)
        val zip = get(s.port, "/s/${s.id}/zip?paths=${paths("x/../data.txt")}", s.cookie)
        assertEquals(200, zip.status)
        assertTrue(zip.body.contains("data.txt"))
        assertFalse(zip.body.contains(".."))
    }

    @Test fun `the recipient page carries the share state with the name escaped, and its assets are public`() {
        val folder = Files.createDirectory(tempDir().resolve("<script>x"))
        val manager = fakeTunnel()
        val pages = mapOf("recipient.html" to "<head><!--signal:share--></head>", "assets/app.js" to "console.log(1)")
        val port = ShareServer(manager, { p -> pages[p]?.byteInputStream() }, "t") { null }.also { server = it }.begin()
        val id = manager.create(folder.toString(), 1.0).getJSONObject("share").getString("id")
        val page = String(get(port, "/s/$id").body)
        assertTrue(page.contains("\"name\":\"\\u003cscript>x\""))
        assertTrue(page.contains("\"authenticated\":false"))
        assertFalse(page.contains("<script>x"))
        // No local token cookie: the recipient's browser must still get the page's scripts.
        assertEquals(200, get(port, "/assets/app.js").status)
    }

    @Test fun `a failed tunnel reports cloudflared's failing line, not its whole banner`() {
        val manager = ShareManager({
            ProcessBuilder("sh", "-c", "echo '2026-12-10T14:14:49Z INF Thank you for trying Cloudflare Tunnel.'; " +
                "echo '2026-12-10T14:14:49Z INF Requesting new quick Tunnel on trycloudflare.com...'; " +
                "echo 'failed to request quick Tunnel: x509: certificate signed by unknown authority'").redirectErrorStream(true).start()
        }, { true }, probe = { true })
        try { manager.create(tempDir().toString(), 1.0); fail("expected an exception") }
        catch (e: IllegalStateException) { assertEquals("failed to request quick Tunnel: x509: certificate signed by unknown authority", e.message) }
    }

    @Test fun `a share shows no link until the tunnel is registered and actually reachable`() {
        var probes = 0
        val manager = fakeTunnel(probe = { base -> assertEquals("https://verify.trycloudflare.com", base); ++probes >= 3 })
        val snapshots = mutableListOf<String>()
        manager.listeners += { snapshots += it }
        val share = manager.create(tempDir().toString(), 1.0).getJSONObject("share")
        assertEquals(3, probes)
        assertEquals("https://verify.trycloudflare.com/s/${share.getString("id")}", share.getString("url"))
        // While it was being checked, the dashboard saw a starting share with no link.
        assertTrue(snapshots.any { it.contains("\"status\":\"starting\"") && it.contains("\"url\":null") })
        manager.stopAll()
    }

    @Test fun `the readiness path answers 204 through any host`() {
        val s = startShare(tempDir(), token = "t")
        val c = URL("http://127.0.0.1:${s.port}/signal-ready").openConnection() as HttpURLConnection
        assertEquals(204, c.responseCode)
    }

    // Files.writeString isn't in android.jar, which these tests compile against.
    private fun write(path: Path, text: String) { Files.write(path, text.toByteArray()) }

    private fun assertThrows(block: () -> Unit) {
        try { block(); fail("expected an exception") } catch (e: AssertionError) { throw e } catch (e: Exception) { }
    }

}
