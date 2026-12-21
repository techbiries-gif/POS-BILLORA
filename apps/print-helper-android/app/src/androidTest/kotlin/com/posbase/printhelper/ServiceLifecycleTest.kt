package com.posbase.printhelper

import android.Manifest
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.PowerManager
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.By
import androidx.test.uiautomator.UiDevice
import androidx.test.uiautomator.Until
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeFalse
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith

/**
 * Runs on an emulator (CI: `./gradlew connectedDebugAndroidTest`). The reboot case cannot live here
 * (the process dies with the device); see ci/reboot-check.sh.
 *
 * The instrumentation shares the app's process, so if the service were killed the whole run would
 * crash: surviving to the last assertion is itself part of the proof.
 */
@RunWith(AndroidJUnit4::class)
class ServiceLifecycleTest {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val context: Context = instrumentation.targetContext
    private val device: UiDevice = UiDevice.getInstance(instrumentation)

    @Before
    fun resetPrompts() {
        context.getSharedPreferences(FirstRunPrompts.PREFS_NAME, Context.MODE_PRIVATE).edit().clear().commit()
        if (Build.VERSION.SDK_INT >= 33) {
            instrumentation.uiAutomation.grantRuntimePermission(
                context.packageName,
                Manifest.permission.POST_NOTIFICATIONS,
            )
        }
    }

    private fun autostartIntent() =
        Intent(context, MainActivity::class.java).putExtra("autostart", true)

    private fun waitForHello(timeoutMs: Long): Boolean {
        val deadline = System.currentTimeMillis() + timeoutMs
        while (System.currentTimeMillis() < deadline) {
            if (HelloProbe.isRunning()) return true
            Thread.sleep(250)
        }
        return false
    }

    private fun assertHelloKeepsAnswering(forMs: Long) {
        val deadline = System.currentTimeMillis() + forMs
        while (System.currentTimeMillis() < deadline) {
            assertTrue("hello stopped answering", HelloProbe.isRunning())
            Thread.sleep(500)
        }
    }

    @Test
    fun serviceAnswersHelloAfterStart() {
        ActivityScenario.launch<MainActivity>(autostartIntent()).use {
            assertTrue("hello did not answer within 15 s", waitForHello(15_000))
        }
    }

    @Test
    fun serviceKeepsAnsweringAfterTheTaskIsRemoved() {
        val scenario = ActivityScenario.launch<MainActivity>(autostartIntent())
        assertTrue(waitForHello(15_000))

        // Same effect as swiping the app out of Recents: the task is removed.
        scenario.onActivity { it.finishAndRemoveTask() }
        device.waitForIdle()

        assertHelloKeepsAnswering(forMs = 10_000)
    }

    /** Best effort on the real Recents UI; the layout differs between system images, so a missed swipe still passes. */
    @Test
    fun serviceKeepsAnsweringAfterSwipingAwayInRecents() {
        ActivityScenario.launch<MainActivity>(autostartIntent())
        assertTrue(waitForHello(15_000))

        device.pressHome()
        device.pressRecentApps()
        device.waitForIdle()
        val x = device.displayWidth / 2
        device.swipe(x, device.displayHeight / 2, x, 0, 20)
        device.waitForIdle()
        device.pressHome()

        assertHelloKeepsAnswering(forMs = 10_000)
    }

    @Test
    fun batteryPromptIsShownOnlyOnce() {
        val power = context.getSystemService(Context.POWER_SERVICE) as PowerManager
        assumeFalse("already exempt from battery optimisation", power.isIgnoringBatteryOptimizations(context.packageName))
        val prefs = context.getSharedPreferences(FirstRunPrompts.PREFS_NAME, Context.MODE_PRIVATE)
        assertFalse(prefs.getBoolean(FirstRunPrompts.KEY_BATTERY_ASKED, false))

        // First launch records the prompt as asked the moment it is shown.
        ActivityScenario.launch<MainActivity>(Intent(context, MainActivity::class.java)).close()
        assertTrue(prefs.getBoolean(FirstRunPrompts.KEY_BATTERY_ASKED, false))

        val second = ActivityScenario.launch<MainActivity>(Intent(context, MainActivity::class.java))
        val shownAgain = device.wait(Until.hasObject(By.text(MainActivity.TITLE_BATTERY)), 3_000)
        assertFalse("battery explanation shown a second time", shownAgain == true)
        second.close()
    }

    @Test
    fun batteryExplanationAppearsOnFirstLaunch() {
        val power = context.getSystemService(Context.POWER_SERVICE) as PowerManager
        assumeFalse("already exempt from battery optimisation", power.isIgnoringBatteryOptimizations(context.packageName))

        val scenario = ActivityScenario.launch<MainActivity>(Intent(context, MainActivity::class.java))
        val shown = device.wait(Until.hasObject(By.text(MainActivity.TITLE_BATTERY)), 5_000)
        assertEquals("battery explanation not shown on first launch", true, shown)
        assertNotNull(device.findObject(By.text("Not now")))
        device.findObject(By.text("Not now")).click()
        scenario.close()
    }
}
