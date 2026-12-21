package com.posbase.printhelper

import android.app.Notification
import android.app.NotificationChannel
import android.app.AlarmManager
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.os.SystemClock
import android.util.Log
import fi.iki.elonen.NanoHTTPD
import java.io.File
import java.io.IOException

/** Foreground service that hosts the loopback HTTP server. */
class HelperService : Service() {

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        createChannel()
        val notification = buildNotification()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
        } else {
            startForeground(NOTIFICATION_ID, notification)
        }
        startServerOnce(filesDir)
        return START_STICKY
    }

    /**
     * Swiping the app out of Recents must not stop printing (Review Focus 4). A running foreground
     * service normally survives this and START_STICKY covers a kill; as a belt-and-braces fallback an
     * inexact alarm a couple of seconds from now starts the service again. Inexact `set` on purpose:
     * `setExactAndAllowWhileIdle` needs SCHEDULE_EXACT_ALARM on API 31+. If the alarm fires while the
     * service is still running, onStartCommand just re-runs (startServerOnce is idempotent).
     */
    override fun onTaskRemoved(rootIntent: Intent?) {
        try {
            val restart = PendingIntent.getForegroundService(
                this,
                RESTART_REQUEST_CODE,
                Intent(this, HelperService::class.java),
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
            val alarms = getSystemService(Context.ALARM_SERVICE) as AlarmManager
            alarms.set(AlarmManager.ELAPSED_REALTIME, SystemClock.elapsedRealtime() + RESTART_DELAY_MS, restart)
        } catch (e: RuntimeException) {
            Log.w(TAG, "Cannot schedule a restart after task removal: ${e.message}")
        }
        super.onTaskRemoved(rootIntent)
    }

    override fun onDestroy() {
        stopServer()
        super.onDestroy()
    }

    private fun createChannel() {
        val manager = getSystemService(NotificationManager::class.java)
        val channel = NotificationChannel(CHANNEL_ID, "Print helper", NotificationManager.IMPORTANCE_LOW)
        manager.createNotificationChannel(channel)
    }

    private fun buildNotification(): Notification =
        Notification.Builder(this, CHANNEL_ID)
            .setContentTitle("POS print helper is running")
            .setSmallIcon(android.R.drawable.ic_menu_info_details)
            .setOngoing(true)
            .build()

    companion object {
        private const val TAG = "PosPrintHelper"
        private const val CHANNEL_ID = "print-helper"
        private const val NOTIFICATION_ID = 9123
        private const val RESTART_REQUEST_CODE = 1
        private const val RESTART_DELAY_MS = 2_000L

        private val lock = Any()
        private var server: HelperServer? = null

        fun startServerOnce(filesDir: File) {
            synchronized(lock) {
                if (server != null) return
                val jobs = JobStore(
                    File(filesDir, "jobs.json"),
                    onPersistError = { Log.w(TAG, "Cannot persist jobs.json: ${it.message}") },
                )
                val api = PrintApi(RawPrinter(), jobs, log = { Log.i(TAG, it) })
                val router = HelperRouter(
                    HelperConfig(BuildConfig.HUB_DOMAIN, BuildConfig.HELPER_VERSION),
                    api,
                )
                val s = HelperServer(HELPER_PORT, router)
                try {
                    s.start(NanoHTTPD.SOCKET_READ_TIMEOUT, false)
                    server = s
                } catch (e: IOException) {
                    Log.e(TAG, "Cannot listen on 127.0.0.1:$HELPER_PORT: ${e.message}")
                }
            }
        }

        fun stopServer() {
            synchronized(lock) {
                server?.stop()
                server = null
            }
        }
    }
}
