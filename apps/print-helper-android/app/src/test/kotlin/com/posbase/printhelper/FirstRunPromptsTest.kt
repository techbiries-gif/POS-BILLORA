package com.posbase.printhelper

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

private class MemoryStore : PromptStore {
    val values = mutableMapOf<String, Boolean>()
    override fun getBoolean(key: String): Boolean = values[key] ?: false
    override fun putBoolean(key: String, value: Boolean) {
        values[key] = value
    }
}

class FirstRunPromptsTest {
    private val store = MemoryStore()
    private val prompts = FirstRunPrompts(store)

    @Test
    fun `battery prompt is offered until it has been shown once`() {
        assertTrue(prompts.shouldAskBatteryOptimisation(alreadyIgnoring = false))
        prompts.markBatteryAsked()
        assertFalse(prompts.shouldAskBatteryOptimisation(alreadyIgnoring = false))
    }

    @Test
    fun `battery prompt is skipped when the app is already exempt`() {
        assertFalse(prompts.shouldAskBatteryOptimisation(alreadyIgnoring = true))
    }

    @Test
    fun `notification prompt only on Android 13 and later, only when not granted, only once`() {
        assertFalse(prompts.shouldAskNotifications(sdkInt = 32, granted = false))
        assertFalse(prompts.shouldAskNotifications(sdkInt = 34, granted = true))
        assertTrue(prompts.shouldAskNotifications(sdkInt = 33, granted = false))
        prompts.markNotificationsAsked()
        assertFalse(prompts.shouldAskNotifications(sdkInt = 34, granted = false))
    }

    @Test
    fun `the two prompts are tracked independently`() {
        prompts.markBatteryAsked()
        assertTrue(prompts.shouldAskNotifications(sdkInt = 34, granted = false))
        prompts.markNotificationsAsked()
        assertEquals(
            setOf(FirstRunPrompts.KEY_BATTERY_ASKED, FirstRunPrompts.KEY_NOTIFICATIONS_ASKED),
            store.values.filterValues { it }.keys,
        )
    }

    @Test
    fun `asked flags survive a new FirstRunPrompts over the same store`() {
        prompts.markBatteryAsked()
        assertFalse(FirstRunPrompts(store).shouldAskBatteryOptimisation(alreadyIgnoring = false))
    }
}
