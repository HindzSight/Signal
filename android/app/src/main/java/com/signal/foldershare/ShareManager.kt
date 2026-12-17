package com.signal.foldershare

import org.json.JSONArray
import org.json.JSONObject
import java.nio.file.Files
import java.nio.file.Path
import java.nio.file.Paths
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Base64
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArraySet
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit
import javax.crypto.Cipher
import javax.crypto.Mac
import javax.crypto.SecretKeyFactory
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.PBEKeySpec
import javax.crypto.spec.SecretKeySpec
import kotlin.concurrent.thread

// Kotlin port of ShareManager in src/server.js. Keep the two in step: same
// share lifecycle, passcode format, session tokens and JSON shapes, so the
// React dashboard and the recipient page work unchanged on both.

private const val HOUR_MS = 60 * 60 * 1000L
private val random = SecureRandom()
private val b64 = Base64.getUrlEncoder().withoutPadding()
private val unb64 = Base64.getUrlDecoder()
// api.trycloudflare.com shows up in cloudflared's own error lines; it is never a tunnel URL.
private val TUNNEL_URL = Regex("https://(?!api\\.)[a-z0-9-]+\\.trycloudflare\\.com", RegexOption.IGNORE_CASE)
private const val MAX_TRANSFERS = 50
// A new quick tunnel can take a minute or more before Cloudflare routes it
// (measured: DNS after ~60-80s, first page after ~70s). Shares stay
// "starting", with no link to copy, until the link really opens.
private const val READY_TIMEOUT_MS = 180_000L
const val READY_PATH = "/signal-ready"

/**
 * Whether the new tunnel already serves this server's pages, checked without a
 * DNS lookup of the new name: asking a resolver too early makes it remember
 * "no such name" for a minute or more, which would break the link for a
 * recipient using that resolver. Instead connect to Cloudflare's edge (where
 * api.trycloudflare.com lives) and ask for the new name over TLS.
 */
fun tunnelReachable(base: String): Boolean = runCatching {
    val host = java.net.URI(base).host
    val edge = java.net.InetAddress.getByName("api.trycloudflare.com")
    java.net.Socket().use { raw ->
        raw.connect(java.net.InetSocketAddress(edge, 443), 5_000)
        raw.soTimeout = 5_000
        // Passing the host gives TLS the right SNI; HTTPS identification checks the certificate against it.
        val tls = (javax.net.ssl.SSLSocketFactory.getDefault() as javax.net.ssl.SSLSocketFactory)
            .createSocket(raw, host, 443, true) as javax.net.ssl.SSLSocket
        tls.sslParameters = tls.sslParameters.apply { endpointIdentificationAlgorithm = "HTTPS" }
        tls.startHandshake()
        tls.outputStream.write("GET $READY_PATH HTTP/1.1\r\nHost: $host\r\nConnection: close\r\n\r\n".toByteArray())
        tls.outputStream.flush()
        tls.inputStream.bufferedReader().readLine()?.split(" ")?.getOrNull(1) == "204"
    }
}.getOrDefault(false)
private const val AUTH_ATTEMPTS = 10
private const val AUTH_WINDOW_MS = 10 * 60 * 1000L

fun randomToken(bytes: Int): String = b64.encodeToString(ByteArray(bytes).also(random::nextBytes))

// PBKDF2 instead of Node's scrypt: it ships with Android, and passcodes only
// live as long as their share.
private fun pbkdf2(passcode: String, salt: String): ByteArray =
    SecretKeyFactory.getInstance("PBKDF2WithHmacSHA256")
        .generateSecret(PBEKeySpec(passcode.toCharArray(), salt.toByteArray(), 100_000, 256)).encoded

fun hashPasscode(passcode: String, salt: String = randomToken(16)) = "$salt:${b64.encodeToString(pbkdf2(passcode, salt))}"

fun verifyPasscode(passcode: String, stored: String): Boolean {
    val (salt, hash) = stored.split(":")
    return MessageDigest.isEqual(pbkdf2(passcode, salt), unb64.decode(hash))
}

/** 12 characters as XXXX-XXXX-XXXX, like the desktop app's. */
fun readablePasscode(): String {
    val alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789"
    return (1..12).map { alphabet[random.nextInt(alphabet.length)] }.joinToString("").chunked(4).joinToString("-")
}

/** Resolves [relative] inside the share, refusing `..` escapes and symlinks that point outside. */
fun resolveShared(root: Path, rootReal: Path, relative: String): Path {
    val requested = root.resolve(relative).normalize()
    if (!requested.startsWith(root)) throw IllegalArgumentException("Outside shared folder")
    val real = requested.toRealPath()
    if (!real.startsWith(rootReal)) throw IllegalArgumentException("Symlink leaves shared folder")
    return real
}

class Transfer(val id: String, val file: String, var size: Long, val startedAt: Long = System.currentTimeMillis()) {
    @Volatile var bytesSent = 0L
    @Volatile var percent = 0
    @Volatile var speed = 0L
    @Volatile var status = "active"
    @Volatile var lastEmit = 0L

    fun json() = JSONObject().put("id", id).put("file", file).put("size", size).put("bytesSent", bytesSent)
        .put("percent", percent).put("speed", speed).put("status", status).put("startedAt", startedAt)
}

class Share(val id: String, val root: Path, val expiresAt: Long, val passcodeHash: String, val passcodeCipher: String) {
    val rootReal: Path = root.toRealPath()
    val name: String = root.fileName?.toString() ?: root.toString()
    @Volatile var status = "starting"
    @Volatile var url: String? = null
    @Volatile var tunnel: Process? = null
    @Volatile var stopping = false
    var expiry: ScheduledFuture<*>? = null
    val transfers = ConcurrentHashMap<String, Transfer>()
    private val authFailures = ConcurrentHashMap<String, Pair<Int, Long>>() // visitor -> (count, window end)

    fun allowAuthAttempt(visitor: String): Boolean {
        val (count, resetAt) = authFailures[visitor] ?: return true
        return resetAt <= System.currentTimeMillis() || count < AUTH_ATTEMPTS
    }

    fun recordAuthFailure(visitor: String) {
        val now = System.currentTimeMillis()
        authFailures.compute(visitor) { _, old -> if (old == null || old.second <= now) 1 to now + AUTH_WINDOW_MS else old.first + 1 to old.second }
    }

    fun clearAuthFailures(visitor: String) { authFailures.remove(visitor) }

    fun json() = JSONObject().put("id", id).put("name", name).put("url", url ?: JSONObject.NULL)
        .put("expiresAt", expiresAt).put("status", status)
        .put("transfers", JSONArray(transfers.values.sortedBy { it.startedAt }.map { it.json() }))
}

/**
 * @param startTunnel launches cloudflared pointed at the given origin URL and
 *   returns the process; its merged stdout/stderr is scanned for the tunnel URL.
 */
class ShareManager(
    private val startTunnel: (target: String) -> Process,
    val cloudflaredAvailable: () -> Boolean,
    private val tunnelTimeoutMs: Long = 30_000,
    /** Whether the tunnel at this base URL already serves our pages; see [tunnelReachable]. */
    private val probe: (base: String) -> Boolean = ::tunnelReachable,
    private val readyTimeoutMs: Long = READY_TIMEOUT_MS,
    private val readyPollMs: Long = 2_000,
) {
    private val shares = ConcurrentHashMap<String, Share>()
    private val secret = ByteArray(32).also(random::nextBytes)
    private val timers = Executors.newSingleThreadScheduledExecutor { Thread(it, "share-expiry").apply { isDaemon = true } }
    val listeners = CopyOnWriteArraySet<(String) -> Unit>()
    @Volatile var tunnelTarget = "http://127.0.0.1:8787"

    val size get() = shares.size

    fun list(): String = JSONArray(shares.values.map { it.json() }).toString()

    fun emit() {
        val snapshot = list()
        listeners.forEach { it(snapshot) }
    }

    fun get(id: String): Share? {
        val share = shares[id] ?: return null
        if (share.expiresAt <= System.currentTimeMillis() || share.status != "active") {
            stop(id)
            return null
        }
        return share
    }

    fun create(folderPath: String, expiresInHours: Double): JSONObject {
        require(expiresInHours in 1.0..168.0) { "Expiry must be between 1 and 168 hours" }
        val root = Paths.get(folderPath).toAbsolutePath().normalize()
        require(Files.isDirectory(root)) { "Select a folder" }
        val passcode = readablePasscode()
        val share = Share(randomToken(18), root, System.currentTimeMillis() + (expiresInHours * HOUR_MS).toLong(),
            hashPasscode(passcode), encryptPasscode(passcode))
        shares[share.id] = share
        emit()
        try {
            val base = awaitTunnel(share)
            waitUntilReachable(share, base)
            share.url = "$base/s/${share.id}"
        } catch (e: Exception) {
            share.stopping = true
            share.tunnel?.destroy()
            shares.remove(share.id)
            emit()
            throw e
        }
        share.status = "active"
        share.expiry = timers.schedule({ stop(share.id) }, share.expiresAt - System.currentTimeMillis(), TimeUnit.MILLISECONDS)
        emit()
        return JSONObject().put("share", share.json()).put("passcode", passcode)
    }

    /**
     * Polls until the link opens, or gives up after [readyTimeoutMs] and shows
     * it anyway (it usually starts working soon after). Throws if the share
     * was stopped or cloudflared exited meanwhile.
     */
    private fun waitUntilReachable(share: Share, base: String) {
        val deadline = System.currentTimeMillis() + readyTimeoutMs
        while (System.currentTimeMillis() < deadline) {
            check(!share.stopping) { "cloudflared exited before the link was ready" }
            if (probe(base)) return
            Thread.sleep(readyPollMs)
        }
        check(!share.stopping) { "cloudflared exited before the link was ready" }
    }

    /** Returns the tunnel's base URL once cloudflared has printed it and registered a connection to Cloudflare's edge. */
    private fun awaitTunnel(share: Share): String {
        val process = startTunnel(tunnelTarget)
        share.tunnel = process
        val found = CountDownLatch(1)
        val logs = ArrayDeque<String>()
        var base: String? = null
        var registered = false
        thread(name = "cloudflared-${share.id}", isDaemon = true) {
            process.inputStream.bufferedReader().forEachLine { line ->
                synchronized(logs) { logs.addLast(line); if (logs.size > 12) logs.removeFirst() }
                if (base == null) base = TUNNEL_URL.find(line)?.value
                if (line.contains("Registered tunnel connection")) registered = true
                if (base != null && registered) found.countDown()
            }
            // Output ends when cloudflared exits; a share whose tunnel died is useless.
            found.countDown()
            if (!share.stopping) stop(share.id)
        }
        if (!found.await(tunnelTimeoutMs, TimeUnit.MILLISECONDS))
            throw IllegalStateException("Timed out waiting for Cloudflare Quick Tunnel. Check your internet connection.")
        val ready = base?.takeIf { registered }
        if (ready == null) {
            // The failing line, not cloudflared's whole banner.
            val detail = synchronized(logs) { logs.lastOrNull { it.contains("failed", true) || it.contains(" ERR ") } ?: logs.lastOrNull() }
                ?.replace(Regex("^\\S+ (INF|ERR|WRN) "), "")
                ?: "cloudflared exited before creating a tunnel"
            throw IllegalStateException(detail)
        }
        return ready
    }

    fun credentials(id: String): JSONObject? {
        val share = get(id) ?: return null
        return JSONObject().put("url", share.url).put("passcode", decryptPasscode(share.passcodeCipher))
    }

    fun stop(id: String): Boolean {
        val share = shares.remove(id) ?: return false
        share.stopping = true
        share.expiry?.cancel(false)
        share.tunnel?.destroy()
        emit()
        return true
    }

    fun stopAll() = shares.keys.toList().forEach(::stop)

    fun signedSession(id: String): String {
        val payload = "$id.${System.currentTimeMillis() + 12 * HOUR_MS}.${randomToken(12)}"
        return "$payload.${hmac(payload)}"
    }

    fun validSession(token: String?, id: String): Boolean {
        val parts = token?.split(".") ?: return false
        if (parts.size != 4 || parts[0] != id || (parts[1].toLongOrNull() ?: 0) < System.currentTimeMillis()) return false
        return MessageDigest.isEqual(parts[3].toByteArray(), hmac(parts.take(3).joinToString(".")).toByteArray())
    }

    /** Records progress, emitting at most ~4 times a second per transfer (plus always on finish). */
    fun updateTransfer(share: Share, transfer: Transfer, force: Boolean = false) {
        if (share.transfers.put(transfer.id, transfer) == null && share.transfers.size > MAX_TRANSFERS) {
            // Drop the oldest finished ones, so a recipient looping range requests can't grow the list forever.
            share.transfers.values.filter { it.status != "active" }.sortedBy { it.startedAt }
                .take(share.transfers.size - MAX_TRANSFERS).forEach { share.transfers.remove(it.id) }
        }
        val now = System.currentTimeMillis()
        if (force || now - transfer.lastEmit >= 250) {
            transfer.lastEmit = now
            emit()
        }
    }

    private fun hmac(payload: String): String =
        b64.encodeToString(Mac.getInstance("HmacSHA256").apply { init(SecretKeySpec(secret, "HmacSHA256")) }.doFinal(payload.toByteArray()))

    // The plaintext passcode is kept only encrypted, so "copy again" works
    // without it sitting in memory as-is (same as the desktop server).
    private fun encryptPasscode(passcode: String): String {
        val iv = ByteArray(12).also(random::nextBytes)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.ENCRYPT_MODE, SecretKeySpec(secret, "AES"), GCMParameterSpec(128, iv)) }
        return "${b64.encodeToString(iv)}.${b64.encodeToString(cipher.doFinal(passcode.toByteArray()))}"
    }

    private fun decryptPasscode(stored: String): String {
        val (iv, data) = stored.split(".").map(unb64::decode)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.DECRYPT_MODE, SecretKeySpec(secret, "AES"), GCMParameterSpec(128, iv)) }
        return String(cipher.doFinal(data))
    }
}
