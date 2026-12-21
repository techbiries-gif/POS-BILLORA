package com.posbase.printhelper

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.util.Log

/**
 * Starts the foreground service after the device boots and after this app is updated, so the till
 * never has to open the app (Review Focus 4).
 *
 * Android 14 / 15 notes: starting a foreground service from a BOOT_COMPLETED receiver is allowed.
 * The types Android 15 forbids from boot (dataSync, camera, mediaPlayback, phoneCall, mediaProjection,
 * microphone) do not include `specialUse`, which is the type HelperService declares. The app must
 * have been opened once since install (a never-started app is in the "stopped" state and gets no
 * broadcasts); the install and update flow in the README covers that.
 */
class BootReceiver : BroadcastReceiver() {

    override fun onReceive(context: Context, intent: Intent?) {
        if (!BootPolicy.shouldStart(intent?.action)) return
        try {
            context.startForegroundService(Intent(context, HelperService::class.java))
        } catch (e: IllegalStateException) {
            // ForegroundServiceStartNotAllowedException (API 31+) extends IllegalStateException.
            Log.e(TAG, "Cannot start the helper service after ${intent?.action}: ${e.message}")
        } catch (e: SecurityException) {
            Log.e(TAG, "Not permitted to start the helper service after ${intent?.action}: ${e.message}")
        }
    }

    private companion object {
        const val TAG = "PosPrintHelper"
    }
}
