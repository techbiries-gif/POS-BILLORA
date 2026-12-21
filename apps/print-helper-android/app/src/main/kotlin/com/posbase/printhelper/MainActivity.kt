package com.posbase.printhelper

import android.Manifest
import android.app.Activity
import android.app.AlertDialog
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.content.SharedPreferences
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.provider.Settings
import android.view.Gravity
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView

/**
 * Status screen: Running/Stopped (probed over a raw socket), version, hub domain, Start button.
 * On first run it explains and asks, once each, for the notification permission and for
 * "ignore battery optimisations" so Android keeps the helper alive in the background.
 */
class MainActivity : Activity() {

    private lateinit var statusView: TextView
    private lateinit var prompts: FirstRunPrompts
    private val mainHandler = Handler(Looper.getMainLooper())

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        prompts = FirstRunPrompts(PreferencesPromptStore(getSharedPreferences(FirstRunPrompts.PREFS_NAME, MODE_PRIVATE)))

        val pad = (24 * resources.displayMetrics.density).toInt()
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_HORIZONTAL
            setPadding(pad, pad, pad, pad)
        }

        statusView = TextView(this).apply { textSize = 24f; text = "Checking..." }
        root.addView(statusView)
        root.addView(TextView(this).apply { text = "Version ${BuildConfig.HELPER_VERSION}" })
        root.addView(TextView(this).apply { text = "Hub domain ${BuildConfig.HUB_DOMAIN}" })
        root.addView(
            Button(this).apply {
                text = "Start"
                setOnClickListener { startHelper() }
            },
        )
        setContentView(root)
        // CI: `adb shell am start -n com.posbase.printhelper/.MainActivity --ez autostart true`
        // (the service itself is not exported, so `am start-foreground-service` is refused).
        if (intent?.getBooleanExtra("autostart", false) == true) startHelper()
        if (savedInstanceState == null) showNextPrompt()
    }

    override fun onResume() {
        super.onResume()
        refreshStatus()
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode == REQUEST_NOTIFICATIONS) showNextPrompt()
    }

    private fun startHelper() {
        startForegroundService(Intent(this, HelperService::class.java))
        mainHandler.postDelayed({ refreshStatus() }, 1500)
    }

    /** Shows the next unanswered first-run explanation, if any. Chained: notifications, then battery. */
    private fun showNextPrompt() {
        if (isFinishing || isDestroyed) return
        val notificationsGranted = Build.VERSION.SDK_INT < 33 ||
            checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED
        if (prompts.shouldAskNotifications(Build.VERSION.SDK_INT, notificationsGranted)) {
            prompts.markNotificationsAsked()
            AlertDialog.Builder(this)
                .setTitle(TITLE_NOTIFICATIONS)
                .setMessage(
                    "Android shows a small notice while the print helper runs. Without this permission the " +
                        "notice is hidden, and the system is more likely to stop the helper.",
                )
                .setCancelable(false)
                .setPositiveButton("Continue") { _, _ ->
                    requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), REQUEST_NOTIFICATIONS)
                }
                .setNegativeButton("Not now") { _, _ -> showNextPrompt() }
                .show()
            return
        }
        val power = getSystemService(Context.POWER_SERVICE) as PowerManager
        if (prompts.shouldAskBatteryOptimisation(power.isIgnoringBatteryOptimizations(packageName))) {
            prompts.markBatteryAsked()
            AlertDialog.Builder(this)
                .setTitle(TITLE_BATTERY)
                .setMessage(
                    "The till prints through this helper even when the screen is off or this app is closed. " +
                        "To stop Android from pausing it to save battery, allow the next screen: " +
                        "choose \"Allow\" for POS print helper.",
                )
                .setCancelable(false)
                .setPositiveButton("Continue") { _, _ -> requestIgnoreBatteryOptimisations() }
                .setNegativeButton("Not now", null)
                .show()
        }
    }

    private fun requestIgnoreBatteryOptimisations() {
        try {
            startActivity(
                Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:$packageName")),
            )
        } catch (e: ActivityNotFoundException) {
            // Some devices lack the direct dialog; the general list still lets the person exempt the app.
            try {
                startActivity(Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS))
            } catch (e2: ActivityNotFoundException) {
                // Nothing more to offer on this device.
            }
        }
    }

    private fun refreshStatus() {
        Thread {
            val running = HelloProbe.isRunning()
            runOnUiThread { statusView.text = if (running) "Running" else "Stopped" }
        }.start()
    }

    private class PreferencesPromptStore(private val prefs: SharedPreferences) : PromptStore {
        override fun getBoolean(key: String): Boolean = prefs.getBoolean(key, false)
        override fun putBoolean(key: String, value: Boolean) {
            prefs.edit().putBoolean(key, value).commit()
        }
    }

    companion object {
        const val TITLE_NOTIFICATIONS = "Allow notifications"
        const val TITLE_BATTERY = "Keep printing in the background"
        private const val REQUEST_NOTIFICATIONS = 1
    }
}
