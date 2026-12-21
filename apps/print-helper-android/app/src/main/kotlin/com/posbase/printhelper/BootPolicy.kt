package com.posbase.printhelper

/** Which broadcasts should (re)start the helper service. Pure, so it is unit-tested on the JVM. */
object BootPolicy {
    // Literal action strings (the values of Intent.ACTION_*) keep this class free of Android types.
    // LOCKED_BOOT_COMPLETED is deliberately absent: the service uses credential-encrypted storage
    // (filesDir/jobs.json) and is not directBootAware, so it cannot run before the first unlock.
    const val BOOT_COMPLETED = "android.intent.action.BOOT_COMPLETED"

    // Sent to the updated app itself after the APK is replaced (the old process was killed).
    const val MY_PACKAGE_REPLACED = "android.intent.action.MY_PACKAGE_REPLACED"

    private val STARTING_ACTIONS = setOf(BOOT_COMPLETED, MY_PACKAGE_REPLACED)

    fun shouldStart(action: String?): Boolean = action != null && action in STARTING_ACTIONS
}
