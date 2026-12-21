package com.posbase.printhelper

import org.json.JSONArray
import org.json.JSONObject
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.DynamicTest
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.TestFactory

internal fun readResource(name: String): String {
    val stream = OriginsTest::class.java.getResourceAsStream("/$name")
        ?: error("missing test resource /$name (Gradle task copySharedCases)")
    return stream.use { it.readBytes().toString(Charsets.UTF_8) }
}

class OriginsTest {
    private val table = JSONObject(readResource("origins.json"))
    private val hubDomain = table.getString("hubDomain")
    private val cases = table.getJSONArray("cases")

    @Test
    fun `shared table is loaded`() {
        assertTrue(cases.length() >= 19)
    }

    @TestFactory
    fun `isHubOrigin matches the shared case table`(): List<DynamicTest> =
        (0 until cases.length()).map { i ->
            val c = cases.getJSONObject(i)
            val origin = c.getString("origin")
            val expected = c.getBoolean("expected")
            DynamicTest.dynamicTest("'$origin' -> $expected") {
                assertEquals(expected, Origins.isHubOrigin(origin, hubDomain))
            }
        }

    @Test
    fun `empty hub domain never matches`() {
        assertEquals(false, Origins.isHubOrigin("https://h-abc.hub.", ""))
    }
}

class PrivateHostsTest {
    private val cases = JSONArray(readResource("private-hosts.json"))

    @Test
    fun `shared table is loaded`() {
        assertTrue(cases.length() >= 50)
    }

    @TestFactory
    fun `isPrivateHost matches the shared case table`(): List<DynamicTest> =
        (0 until cases.length()).map { i ->
            val c = cases.getJSONObject(i)
            val host = c.getString("host")
            val expected = c.getBoolean("expected")
            DynamicTest.dynamicTest("'$host' -> $expected") {
                assertEquals(expected, Origins.isPrivateHost(host))
            }
        }
}
