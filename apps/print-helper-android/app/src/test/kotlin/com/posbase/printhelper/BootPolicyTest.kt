package com.posbase.printhelper

import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class BootPolicyTest {
    @Test
    fun `starts after boot and after the app is updated`() {
        assertTrue(BootPolicy.shouldStart("android.intent.action.BOOT_COMPLETED"))
        assertTrue(BootPolicy.shouldStart("android.intent.action.MY_PACKAGE_REPLACED"))
    }

    @Test
    fun `ignores locked boot, missing and unrelated actions`() {
        assertFalse(BootPolicy.shouldStart("android.intent.action.LOCKED_BOOT_COMPLETED"))
        assertFalse(BootPolicy.shouldStart(null))
        assertFalse(BootPolicy.shouldStart("android.intent.action.PACKAGE_REPLACED"))
        assertFalse(BootPolicy.shouldStart("com.example.EVIL"))
    }
}
