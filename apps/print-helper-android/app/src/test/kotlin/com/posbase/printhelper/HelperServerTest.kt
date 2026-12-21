package com.posbase.printhelper

import org.json.JSONObject
import org.junit.jupiter.api.AfterAll
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.BeforeAll
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.TestInstance
import java.net.HttpURLConnection
import java.net.URL

private const val HUB = "https://h-abc123.hub.example.ph"

private fun router(handler: PrintHandler? = null) =
    HelperRouter(HelperConfig(hubDomain = "example.ph", version = "0.1.0"), handler)

private fun req(
    method: String,
    path: String,
    origin: String? = null,
    contentLength: Long = -1L,
    body: ByteArray = ByteArray(0),
): HelperRequest {
    val headers = HashMap<String, String>()
    if (origin != null) headers["Origin"] = origin
    return HelperRequest(method, path, headers, contentLength, body)
}

class HelperRouterTest {

    @Test
    fun `hello has the contract shape`() {
        val res = router().handle(req("GET", "/v1/hello"))
        assertEquals(200, res.status)
        assertEquals("application/json", res.headers["Content-Type"])
        val json = JSONObject(res.body!!)
        assertEquals("pos-print-helper", json.getString("name"))
        assertEquals("0.1.0", json.getString("version"))
        assertEquals(1, json.getInt("apiVersion"))
        assertEquals("android", json.getString("platform"))
        assertEquals(4, json.length())
    }

    @Test
    fun `hello from a hub origin carries CORS headers`() {
        val res = router().handle(req("GET", "/v1/hello", origin = HUB))
        assertEquals(200, res.status)
        assertEquals(HUB, res.headers["Access-Control-Allow-Origin"])
        assertEquals("Origin", res.headers["Vary"])
    }

    @Test
    fun `hub preflight returns 204 with all five headers`() {
        val res = router().handle(req("OPTIONS", "/v1/print", origin = HUB))
        assertEquals(204, res.status)
        assertNull(res.body)
        assertEquals(HUB, res.headers["Access-Control-Allow-Origin"])
        assertEquals("Origin", res.headers["Vary"])
        assertEquals("GET, POST", res.headers["Access-Control-Allow-Methods"])
        assertEquals("content-type", res.headers["Access-Control-Allow-Headers"])
        assertEquals("true", res.headers["Access-Control-Allow-Private-Network"])
        assertEquals("600", res.headers["Access-Control-Max-Age"])
    }

    @Test
    fun `evil preflight is 403 with no CORS headers`() {
        val res = router().handle(req("OPTIONS", "/v1/print", origin = "https://evil.com"))
        assertEquals(403, res.status)
        assertEquals("{\"error\":\"origin_not_allowed\"}", res.body)
        assertEquals(setOf("Content-Type"), res.headers.keys)
    }

    @Test
    fun `evil origin GET hello is 403 with no CORS headers`() {
        val res = router().handle(req("GET", "/v1/hello", origin = "https://h-abc.hub.example.ph.evil.com"))
        assertEquals(403, res.status)
        assertNull(res.headers["Access-Control-Allow-Origin"])
    }

    @Test
    fun `preflight without Origin is 403`() {
        assertEquals(403, router().handle(req("OPTIONS", "/v1/print")).status)
    }

    @Test
    fun `POST print without Origin is 403`() {
        val res = router().handle(req("POST", "/v1/print"))
        assertEquals(403, res.status)
        assertEquals("{\"error\":\"origin_not_allowed\"}", res.body)
    }

    @Test
    fun `GET hello without Origin is 200`() {
        assertEquals(200, router().handle(req("GET", "/v1/hello")).status)
    }

    @Test
    fun `oversize body by Content-Length is 413 with CORS`() {
        val res = router().handle(req("POST", "/v1/print", origin = HUB, contentLength = 500L * 1024))
        assertEquals(413, res.status)
        assertEquals("{\"error\":\"payload_too_large\"}", res.body)
        assertEquals(HUB, res.headers["Access-Control-Allow-Origin"])
    }

    @Test
    fun `oversize body actually received is 413`() {
        val body = ByteArray(MAX_BODY_BYTES + 1)
        val res = router().handle(req("POST", "/v1/print", origin = HUB, body = body))
        assertEquals(413, res.status)
    }

    @Test
    fun `body of exactly the limit is accepted by the size check`() {
        val body = ByteArray(MAX_BODY_BYTES)
        // No print handler yet, so it falls through to 404 (not 413).
        assertEquals(404, router().handle(req("POST", "/v1/print", origin = HUB, body = body)).status)
    }

    @Test
    fun `unknown path and wrong method are 404`() {
        assertEquals(404, router().handle(req("GET", "/nope", origin = HUB)).status)
        assertEquals(404, router().handle(req("POST", "/v1/hello", origin = HUB)).status)
        val res = router().handle(req("GET", "/v1/print", origin = HUB))
        assertEquals(404, res.status)
        assertEquals("{\"error\":\"not_found\"}", res.body)
    }

    @Test
    fun `print and printer-status are 404 until a handler is plugged in`() {
        assertEquals(404, router().handle(req("POST", "/v1/print", origin = HUB)).status)
        assertEquals(404, router().handle(req("POST", "/v1/printer-status", origin = HUB)).status)
    }

    @Test
    fun `a print handler receives the body and its result gets CORS headers`() {
        val handler = object : PrintHandler {
            override fun print(body: ByteArray) = JsonResult(200, "{\"got\":${body.size}}")
            override fun printerStatus(body: ByteArray) = JsonResult(200, "{\"ok\":true}")
        }
        val r = router(handler)
        val res = r.handle(req("POST", "/v1/print", origin = HUB, body = ByteArray(7)))
        assertEquals(200, res.status)
        assertEquals("{\"got\":7}", res.body)
        assertEquals(HUB, res.headers["Access-Control-Allow-Origin"])
        assertEquals("{\"ok\":true}", r.handle(req("POST", "/v1/printer-status", origin = HUB)).body)
        // Still refused without an Origin header.
        assertEquals(403, r.handle(req("POST", "/v1/print")).status)
    }

    @Test
    fun `header names are case insensitive`() {
        val res = router().handle(HelperRequest("OPTIONS", "/v1/print", mapOf("ORIGIN" to HUB)))
        assertEquals(204, res.status)
    }
}

/** A real NanoHTTPD on an ephemeral port, to prove the adapter works over a socket. */
@TestInstance(TestInstance.Lifecycle.PER_CLASS)
class HelperServerWireTest {
    private lateinit var server: HelperServer

    @BeforeAll
    fun start() {
        server = HelperServer(0, router())
        server.start(5000, true)
    }

    @AfterAll
    fun stop() {
        server.stop()
    }

    private fun open(method: String, path: String): HttpURLConnection {
        val url = URL("http://127.0.0.1:${server.listeningPort}$path")
        val conn = url.openConnection() as HttpURLConnection
        conn.requestMethod = method
        conn.connectTimeout = 3000
        conn.readTimeout = 3000
        return conn
    }

    @Test
    fun `hello over the wire`() {
        val conn = open("GET", "/v1/hello")
        assertEquals(200, conn.responseCode)
        assertEquals("application/json", conn.contentType)
        val json = JSONObject(conn.inputStream.readBytes().toString(Charsets.UTF_8))
        assertEquals("android", json.getString("platform"))
        assertNotNull(json.optString("version", null))
    }

    @Test
    fun `POST print without Origin is 403 over the wire`() {
        val conn = open("POST", "/v1/print")
        conn.doOutput = true
        conn.setRequestProperty("Content-Type", "application/json")
        conn.outputStream.use { it.write("{}".toByteArray()) }
        assertEquals(403, conn.responseCode)
        assertEquals("{\"error\":\"origin_not_allowed\"}", conn.errorStream.readBytes().toString(Charsets.UTF_8))
    }

    @Test
    fun `unknown path without Origin is 403 not 404`() {
        assertEquals(403, open("GET", "/nope").responseCode)
    }
}
