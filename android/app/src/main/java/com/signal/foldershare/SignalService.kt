package com.signal.foldershare

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.wifi.WifiManager
import android.os.Build
import android.os.PowerManager

/**
 * Foreground service that runs while at least one share is active (started and
 * stopped by [Signal]). It keeps the process alive, the CPU awake and Wi-Fi at
 * full power, so recipients can keep downloading with the screen off.
 */
class SignalService : Service() {
    private var wakeLock: PowerManager.WakeLock? = null
    private var wifiLock: WifiManager.WifiLock? = null

    override fun onBind(intent: Intent?) = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        // Always go foreground first: every startForegroundService() call must be
        // answered with startForeground(), even if the shares are already gone.
        val notification = buildNotification()
        if (Build.VERSION.SDK_INT >= 34) startForeground(1, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
        else startForeground(1, notification)
        isForeground = true
        if (intent?.action == ACTION_STOP) {
            Signal.stopAllShares()
            if (Signal.activity == null) Signal.shutdown()
        }
        if (Signal.activeShares == 0) {
            stopForeground(STOP_FOREGROUND_REMOVE)
            stopSelf()
            return START_NOT_STICKY
        }
        if (wakeLock == null) {
            wakeLock = getSystemService(PowerManager::class.java).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "Signal:share").apply { acquire() }
            @Suppress("DEPRECATION") // WIFI_MODE_FULL_LOW_LATENCY needs the screen on; this works with it off.
            wifiLock = getSystemService(WifiManager::class.java).createWifiLock(WifiManager.WIFI_MODE_FULL_HIGH_PERF, "Signal:share").apply { acquire() }
        }
        // If Android kills the process the shares are gone anyway; don't restart empty.
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        isForeground = false
        wakeLock?.release()
        wifiLock?.release()
        super.onDestroy()
    }

    private fun buildNotification(): Notification {
        val manager = getSystemService(NotificationManager::class.java)
        manager.createNotificationChannel(NotificationChannel(CHANNEL, "Active shares", NotificationManager.IMPORTANCE_LOW))
        val open = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE)
        val stop = PendingIntent.getService(this, 1, Intent(this, SignalService::class.java).setAction(ACTION_STOP), PendingIntent.FLAG_IMMUTABLE)
        return Notification.Builder(this, CHANNEL)
            .setSmallIcon(android.R.drawable.stat_sys_upload)
            .setContentTitle("Signal is sharing")
            .setContentText("Recipients can download while this is on.")
            .setContentIntent(open)
            .setOngoing(true)
            .addAction(Notification.Action.Builder(null, "Stop all shares", stop).build())
            .build()
    }

    companion object {
        @Volatile var isForeground = false
            private set
        private const val CHANNEL = "shares"
        private const val ACTION_STOP = "com.signal.foldershare.STOP"
    }
}
