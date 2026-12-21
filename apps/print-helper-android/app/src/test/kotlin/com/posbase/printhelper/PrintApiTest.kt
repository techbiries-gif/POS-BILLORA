package com.posbase.printhelper

import org.json.JSONObject
import org.junit.jupiter.api.Assertions.assertArrayEquals
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir
import java.io.File
import java.util.Base64
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

class PrintApiTest {

    @TempDir
    lateinit var dir: File

    private val raw = "RECEIPT-BYTES".toByteArray()

    private fun api(): PrintApi =
        PrintApi(
            RawPrinter(connectTimeoutMs = 500, writeTimeoutMs = 600, statusTimeoutMs = 600),
            JobStore(File(dir, "jobs.json")),
            isPrivate = { true }, // the fakes listen on 127.0.0.1
        )

    private fun printBody(jobId: String, port: Int, host: String = "127.0.0.1"): ByteArray =
        """{"jobId":"$jobId","printer":{"host":"$host","port":$port},"bytesBase64":"${Base64.getEncoder().encodeToString(raw)}"}"""
            .toByteArray()

    @Test
    fun `ok printer prints once and reports printed`() {
        FakePrinter(FakeMode.OK).use { fake ->
            val res = api().print(printBody("j1", fake.port))
            assertEquals(200, res.status)
            val json = JSONObject(res.json)
            assertEquals("printed", json.getString("status"))
            assertFalse(json.getBoolean("duplicate"))
            assertFalse(json.has("fault"))
            assertEquals(1, fake.jobs.size)
            assertArrayEquals(raw, fake.jobs[0])
        }
    }

    @Test
    fun `a repeated jobId is answered from the store and sends nothing`() {
        FakePrinter(FakeMode.OK).use { fake ->
            val a = api()
            a.print(printBody("j1", fake.port))
            val again = JSONObject(a.print(printBody("j1", fake.port)).json)
            assertEquals("printed", again.getString("status"))
            assertTrue(again.getBoolean("duplicate"))
            assertEquals(1, fake.jobConnections.get())
        }
    }

    @Test
    fun `concurrent requests for the same jobId open one job connection`() {
        FakePrinter(FakeMode.OK, jobDelayMs = 300).use { fake ->
            val a = api()
            val pool = Executors.newFixedThreadPool(2)
            try {
                val start = CountDownLatch(1)
                val tasks = (1..2).map {
                    pool.submit<JsonResult> {
                        start.await()
                        a.print(printBody("j1", fake.port))
                    }
                }
                start.countDown()
                val results = tasks.map { JSONObject(it.get(10, TimeUnit.SECONDS).json) }
                assertEquals(1, fake.jobConnections.get())
                assertEquals(1, results.count { !it.getBoolean("duplicate") })
                assertTrue(results.all { it.getString("status") == "printed" })
            } finally {
                pool.shutdownNow()
            }
        }
    }

    @Test
    fun `a status fault before sending is failed and nothing is sent`() {
        FakePrinter(FakeMode.OK, FakeStatus.PAPER_OUT).use { fake ->
            val json = JSONObject(api().print(printBody("j1", fake.port)).json)
            assertEquals("failed", json.getString("status"))
            assertEquals("paper_out", json.getString("fault"))
            assertEquals(0, fake.jobConnections.get())
        }
    }

    @Test
    fun `a refusing printer is failed offline`() {
        val json = JSONObject(api().print(printBody("j1", FakePrinter.closedPort())).json)
        assertEquals("failed", json.getString("status"))
        assertEquals("offline", json.getString("fault"))
    }

    @Test
    fun `a printer that drops mid job is uncertain`() {
        FakePrinter(FakeMode.DROP_AFTER_64).use { fake ->
            val big = ByteArray(5000) { 0x41 }
            val body = """{"jobId":"j1","printer":{"host":"127.0.0.1","port":${fake.port}},"bytesBase64":"${Base64.getEncoder().encodeToString(big)}"}"""
            val json = JSONObject(api().print(body.toByteArray()).json)
            assertEquals("uncertain", json.getString("status"))
            assertEquals("offline", json.getString("fault"))
        }
    }

    @Test
    fun `invalid body is 400 invalid_request`() {
        val res = api().print("{}".toByteArray())
        assertEquals(400, res.status)
        assertEquals("invalid_request", JSONObject(res.json).getString("error"))
    }

    @Test
    fun `a non private host is refused with the real rule`() {
        val strict = PrintApi(RawPrinter(), JobStore(File(dir, "strict.json")))
        val res = strict.print(printBody("j1", 9100, host = "127.0.0.1"))
        assertEquals(400, res.status)
        assertEquals("printer_not_private", JSONObject(res.json).getString("error"))
        val st = strict.printerStatus("""{"printer":{"host":"8.8.8.8","port":9100}}""".toByteArray())
        assertEquals(400, st.status)
        assertEquals("printer_not_private", JSONObject(st.json).getString("error"))
    }

    @Test
    fun `printer-status reports ok and faults`() {
        FakePrinter(FakeMode.OK).use { fake ->
            val res = api().printerStatus("""{"printer":{"host":"127.0.0.1","port":${fake.port}}}""".toByteArray())
            assertEquals(200, res.status)
            assertEquals("""{"ok":true}""", JSONObject(res.json).toString())
        }
        FakePrinter(FakeMode.OK, FakeStatus.COVER_OPEN).use { fake ->
            val json = JSONObject(api().printerStatus("""{"printer":{"host":"127.0.0.1","port":${fake.port}}}""".toByteArray()).json)
            assertFalse(json.getBoolean("ok"))
            assertEquals("cover_open", json.getString("fault"))
        }
        val offline = JSONObject(api().printerStatus("""{"printer":{"host":"127.0.0.1","port":${FakePrinter.closedPort()}}}""".toByteArray()).json)
        assertEquals("offline", offline.getString("fault"))
    }

    @Test
    fun `printer-status with a bad body is 400`() {
        assertEquals(400, api().printerStatus("nope".toByteArray()).status)
    }

    @Test
    fun `the router plugs the handler in for both routes`() {
        val router = HelperRouter(HelperConfig("example.ph", "0.1.0"), api())
        val origin = "https://h-abc123.hub.example.ph"
        val res = router.handle(
            HelperRequest("POST", "/v1/print", mapOf("Origin" to origin), -1L, "{}".toByteArray()),
        )
        assertEquals(400, res.status)
        assertEquals(origin, res.headers["Access-Control-Allow-Origin"])
        val res2 = router.handle(
            HelperRequest("POST", "/v1/printer-status", mapOf("Origin" to origin), -1L, "{}".toByteArray()),
        )
        assertEquals(400, res2.status)
    }
}
