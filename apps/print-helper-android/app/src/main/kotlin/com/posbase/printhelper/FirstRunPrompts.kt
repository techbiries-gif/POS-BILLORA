package com.posbase.printhelper

/** Tiny key/value seam so the "ask once" rules run in plain JVM tests (SharedPreferences backs it in the app). */
interface PromptStore {
    fun getBoolean(key: String): Boolean
    fun putBoolean(key: String, value: Boolean)
}

/**
 * Decides whether the first-run explanations (notification permission, "ignore battery optimisations")
 * should be shown. Each prompt is offered at most once: it is recorded as asked the moment it is shown,
 * whatever the person answers, so a refusal is never nagged about again.
 */
class FirstRunPrompts(private val store: PromptStore) {

    fun shouldAskNotifications(sdkInt: Int, granted: Boolean): Boolean =
        sdkInt >= 33 && !granted && !store.getBoolean(KEY_NOTIFICATIONS_ASKED)

    fun markNotificationsAsked() = store.putBoolean(KEY_NOTIFICATIONS_ASKED, true)

    fun shouldAskBatteryOptimisation(alreadyIgnoring: Boolean): Boolean =
        !alreadyIgnoring && !store.getBoolean(KEY_BATTERY_ASKED)

    fun markBatteryAsked() = store.putBoolean(KEY_BATTERY_ASKED, true)

    companion object {
        const val PREFS_NAME = "first_run_prompts"
        const val KEY_NOTIFICATIONS_ASKED = "notifications_asked"
        const val KEY_BATTERY_ASKED = "battery_asked"
    }
}
