package com.signal.foldershare

import android.Manifest
import android.app.Activity
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.net.ConnectivityManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.provider.DocumentsContract
import android.provider.Settings
import android.webkit.CookieManager
import android.webkit.JavascriptInterface
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Toast
import java.io.File
import java.net.Inet6Address
import java.util.concurrent.CompletableFuture
import java.util.concurrent.TimeUnit

/**
 * Process-wide share server. It outlives the Activity: while any share is
 * active, [SignalService] keeps the process in the foreground so Android
 * doesn't kill the tunnel when the screen turns off.
 */
object Signal {
    val localToken = randomToken(24)
    @Volatile var activity: MainActivity? = null
    private var server: ShareServer? = null
    var port = 0
        private set

    @Synchronized
    fun start(context: Context): Int {
        if (server != null) return port
        val app = context.applicationContext
        val cloudflared = File(app.applicationInfo.nativeLibraryDir, "libcloudflared.so")
        val manager = ShareManager(
            startTunnel = { target ->
                ProcessBuilder(cloudflared.path, "tunnel", "--no-autoupdate", "--metrics", "127.0.0.1:0", "--url", target)
                    .redirectErrorStream(true)
                    .apply { environment()["HOME"] = app.filesDir.path; environment()["SIGNAL_DNS"] = dnsServers(app) }
                    .start()
            },
            cloudflaredAvailable = { cloudflared.canExecute() },
        )
        // Run the foreground service exactly while something is being shared.
        // Only act on changes: listeners fire on every progress update (from
        // several threads), and starting a foreground service from the
        // background is not allowed. Stopping it before it has called
        // startForeground() crashes the app, so until then it's left to stop
        // itself (it re-checks the share count right after going foreground).
        var serviceRunning = false
        val lock = Any()
        manager.listeners += { _ ->
            synchronized(lock) {
                val sharing = manager.size > 0
                if (sharing != serviceRunning) {
                    serviceRunning = sharing
                    val intent = Intent(app, SignalService::class.java)
                    // Starting is allowed: the user has just created a share in the app.
                    if (sharing) runCatching { app.startForegroundService(intent) }
                    else if (SignalService.isForeground) app.stopService(intent)
                }
            }
        }
        server = ShareServer(manager, { path -> runCatching { app.assets.open("web/$path") }.getOrNull() }, localToken) {
            activity?.pickFolder()
        }.also { port = it.begin() }
        return port
    }

    @Synchronized
    fun shutdown() {
        server?.shutdown()
        server = null
    }

    val activeShares get() = server?.manager?.size ?: 0

    fun stopAllShares() = server?.manager?.stopAll()

    /** The current network's DNS servers as host:port, for cloudflared (see android/cloudflared/android_dns.go). */
    private fun dnsServers(context: Context): String {
        val cm = context.getSystemService(ConnectivityManager::class.java)
        return cm.getLinkProperties(cm.activeNetwork)?.dnsServers.orEmpty()
            .joinToString(",") { if (it is Inet6Address) "[${it.hostAddress}]:53" else "${it.hostAddress}:53" }
    }
}

class MainActivity : Activity() {
    private lateinit var web: WebView
    private var pendingPick: CompletableFuture<String?>? = null
    private var askedForStorage = false

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        Signal.activity = this
        if (Build.VERSION.SDK_INT >= 33) requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), 0)

        val port = Signal.start(this)
        val origin = "http://127.0.0.1:$port"
        CookieManager.getInstance().setCookie(origin, "signal_local=${Signal.localToken}; Path=/")

        web = WebView(this).apply {
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            addJavascriptInterface(ClipboardBridge(), "SignalAndroid")
            webViewClient = object : WebViewClient() {
                // External links (e.g. the cloudflared help link) open in the browser.
                override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                    if (request.url.toString().startsWith(origin)) return false
                    startActivity(Intent(Intent.ACTION_VIEW, request.url))
                    return true
                }

                // WebView's async clipboard API is unreliable; route copies through Android's.
                override fun onPageFinished(view: WebView, url: String?) {
                    view.evaluateJavascript(
                        "Object.defineProperty(navigator,'clipboard',{value:{writeText:t=>Promise.resolve(SignalAndroid.copy(String(t)))}})", null)
                }
            }
            loadUrl("$origin/")
        }
        setContentView(web)
    }

    override fun onResume() {
        super.onResume()
        if (!Environment.isExternalStorageManager() && !askedForStorage) {
            askedForStorage = true
            Toast.makeText(this, "Allow \"All files access\" so Signal can share your folders", Toast.LENGTH_LONG).show()
            startActivity(Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION, Uri.parse("package:$packageName")))
        }
    }

    @Deprecated("Activity result API needs AndroidX; this app has no dependencies on it")
    override fun onBackPressed() {
        if (web.canGoBack()) web.goBack() else super.onBackPressed()
    }

    override fun onDestroy() {
        if (Signal.activity === this) Signal.activity = null
        pendingPick?.complete(null)
        // Nothing being shared: let the process go. Otherwise SignalService keeps it alive.
        if (!isChangingConfigurations && Signal.activeShares == 0) Signal.shutdown()
        web.destroy()
        super.onDestroy()
    }

    /** Called on a server thread; blocks until the user picks a folder or backs out. */
    fun pickFolder(): String? {
        val future = CompletableFuture<String?>()
        pendingPick = future
        runOnUiThread { startActivityForResult(Intent(Intent.ACTION_OPEN_DOCUMENT_TREE), PICK_FOLDER) }
        return runCatching { future.get(10, TimeUnit.MINUTES) }.getOrNull()
    }

    @Deprecated("Activity result API needs AndroidX; this app has no dependencies on it")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode != PICK_FOLDER) return
        val path = data?.data?.takeIf { resultCode == RESULT_OK }?.let(::treeUriToPath)
        if (data?.data != null && path == null) Toast.makeText(this, "Pick a folder on this phone's storage or SD card", Toast.LENGTH_LONG).show()
        pendingPick?.complete(path)
        pendingPick = null
    }

    /**
     * The picker returns a content:// tree URI. With "All files access" the
     * server reads the real directory, so map external-storage URIs
     * ("primary:DCIM/Camera", "1A2B-3C4D:Movies") back to their paths. Other
     * providers (Drive, Downloads shortcut) have no path and are rejected.
     */
    private fun treeUriToPath(uri: Uri): String? {
        if (uri.authority != "com.android.externalstorage.documents") return null
        val (volume, relative) = DocumentsContract.getTreeDocumentId(uri).split(":", limit = 2).let { it[0] to it.getOrElse(1) { "" } }
        val base = if (volume == "primary") Environment.getExternalStorageDirectory().path else "/storage/$volume"
        return File(base, relative).path
    }

    private inner class ClipboardBridge {
        @JavascriptInterface
        fun copy(text: String) {
            getSystemService(ClipboardManager::class.java).setPrimaryClip(ClipData.newPlainText("Signal share", text))
        }
    }

    private companion object {
        const val PICK_FOLDER = 1
    }
}
