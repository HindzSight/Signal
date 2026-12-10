package com.signal.foldershare

import android.Manifest
import android.app.Activity
import android.app.AlertDialog
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.net.ConnectivityManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.os.PowerManager
import android.os.storage.StorageManager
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
private val ANDROID_CA_DIRS = listOf("/apex/com.android.conscrypt/cacerts", "/system/etc/security/cacerts")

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
                    .apply {
                        environment()["HOME"] = app.filesDir.path
                        environment()["SIGNAL_DNS"] = dnsServers(app)
                        // cloudflared looks for trusted CAs in Linux paths Android doesn't have
                        // ("x509: certificate signed by unknown authority"); point it at
                        // Android's own store (the APEX one from Android 14, else the system one).
                        environment()["SSL_CERT_DIR"] = ANDROID_CA_DIRS.filter { File(it).isDirectory }.joinToString(":")
                    }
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
        } else if (Environment.isExternalStorageManager()) {
            askToSkipBatteryOptimisation()
        }
    }

    /**
     * Some phones (Xiaomi, Oppo, Vivo, at times Samsung) kill background apps
     * even with a foreground service running, which ends every share. Ask once
     * to be left out of battery optimisation; the user can say no.
     */
    @android.annotation.SuppressLint("BatteryLife") // a Play policy; this app is sideloaded
    private fun askToSkipBatteryOptimisation() {
        val prefs = getSharedPreferences("signal", MODE_PRIVATE)
        if (prefs.getBoolean("asked_battery", false)) return
        if (getSystemService(PowerManager::class.java).isIgnoringBatteryOptimizations(packageName)) return
        prefs.edit().putBoolean("asked_battery", true).apply()
        runCatching { startActivity(Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:$packageName"))) }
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

    /**
     * Called on a server thread; blocks until the user picks a folder or backs out.
     *
     * An in-app folder browser rather than Android's system picker: that picker
     * refuses the top of internal storage and Download ("Can't use this folder"),
     * and with All files access we can read real paths directly anyway.
     */
    fun pickFolder(): String? {
        val future = CompletableFuture<String?>()
        pendingPick = future
        runOnUiThread {
            if (!Environment.isExternalStorageManager()) {
                Toast.makeText(this, "Allow \"All files access\" for Signal first", Toast.LENGTH_LONG).show()
                startActivity(Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION, Uri.parse("package:$packageName")))
                future.complete(null)
            } else {
                showFolder(null, future)
            }
        }
        return runCatching { future.get(10, TimeUnit.MINUTES) }.getOrNull()
    }

    /** One level of the browser. `null` is the top: internal storage plus any SD cards. */
    private fun showFolder(dir: File?, result: CompletableFuture<String?>) {
        val volumes = getSystemService(StorageManager::class.java).storageVolumes.mapNotNull { v ->
            v.directory?.let { (v.getDescription(this) ?: it.name) to it }
        }
        val entries: List<Pair<String, File?>> = when {
            dir == null -> volumes.map { (name, path) -> "\uD83D\uDCBE  $name" to path }
            else -> buildList {
                // Up goes to the volume list from a volume's top, else to the parent folder.
                add("\u2191  Up" to dir.parentFile.takeIf { volumes.none { (_, v) -> v == dir } })
                dir.listFiles { f -> f.isDirectory && !f.isHidden }.orEmpty()
                    .sortedBy { it.name.lowercase() }
                    .forEach { add("\uD83D\uDCC1  ${it.name}" to it) }
            }
        }
        val title = dir?.let { d -> volumes.firstOrNull { (_, v) -> d.path.startsWith(v.path) }
            ?.let { (name, v) -> name + d.path.removePrefix(v.path) } ?: d.path } ?: "Choose a folder to share"
        val builder = AlertDialog.Builder(this, android.R.style.Theme_DeviceDefault_Dialog_Alert)
            .setTitle(title)
            .setItems(entries.map { it.first }.toTypedArray()) { _, i -> showFolder(entries[i].second, result) }
            .setNegativeButton("Cancel") { _, _ -> result.complete(null) }
            .setOnCancelListener { result.complete(null) }
        if (dir != null) builder.setPositiveButton("Share this folder") { _, _ -> result.complete(dir.path) }
        builder.show()
    }

    private inner class ClipboardBridge {
        @JavascriptInterface
        fun copy(text: String) {
            getSystemService(ClipboardManager::class.java).setPrimaryClip(ClipData.newPlainText("Signal share", text))
        }
    }

}
