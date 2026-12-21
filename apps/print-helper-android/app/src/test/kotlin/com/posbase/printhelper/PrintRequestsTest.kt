package com.posbase.printhelper

import org.junit.jupiter.api.Assertions.assertArrayEquals
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Test
import java.util.Base64

/** Mirrors the request-schema cases in apps/print-helper/test/contract.test.ts. */
class PrintRequestsTest {

    private fun b64(n: Int): String = Base64.getEncoder().encodeToString(ByteArray(n) { 0x41 })

    private fun body(
        jobId: String = "job-1",
        host: String = "192.168.1.50",
        port: String = "9100",
        bytes: String = "SGVsbG8=",
    ): ByteArray =
        """{"jobId":"$jobId","printer":{"host":"$host","port":$port},"bytesBase64":"$bytes"}"""
            .toByteArray()

    @Test
    fun `a valid request parses and decodes the bytes`() {
        val req = PrintRequests.parsePrint(body())
        assertNotNull(req)
        assertEquals("job-1", req!!.jobId)
        assertEquals("192.168.1.50", req.printer.host)
        assertEquals(9100, req.printer.port)
        assertArrayEquals("Hello".toByteArray(), req.bytes)
    }

    @Test
    fun `jobId rules`() {
        assertNotNull(PrintRequests.parsePrint(body(jobId = "A".repeat(64))))
        assertNull(PrintRequests.parsePrint(body(jobId = "A".repeat(65))))
        assertNull(PrintRequests.parsePrint(body(jobId = "")))
        assertNull(PrintRequests.parsePrint(body(jobId = "bad id")))
        assertNull(PrintRequests.parsePrint(body(jobId = "a_b")))
        assertNull(PrintRequests.parsePrint(body(jobId = "a/b")))
    }

    @Test
    fun `port rules`() {
        assertNotNull(PrintRequests.parsePrint(body(port = "1")))
        assertNotNull(PrintRequests.parsePrint(body(port = "65535")))
        assertNull(PrintRequests.parsePrint(body(port = "0")))
        assertNull(PrintRequests.parsePrint(body(port = "65536")))
        assertNull(PrintRequests.parsePrint(body(port = "-1")))
        assertNull(PrintRequests.parsePrint(body(port = "9100.5")))
        assertNull(PrintRequests.parsePrint(body(port = "\"9100\"")))
        assertNull(PrintRequests.parsePrint(body(port = "null")))
    }

    @Test
    fun `host rules`() {
        assertNotNull(PrintRequests.parsePrint(body(host = "h".repeat(253))))
        assertNull(PrintRequests.parsePrint(body(host = "h".repeat(254))))
        assertNull(PrintRequests.parsePrint(body(host = "")))
    }

    @Test
    fun `base64 must be strict padded and non-empty`() {
        assertNull(PrintRequests.parsePrint(body(bytes = "")))
        assertNull(PrintRequests.parsePrint(body(bytes = "SGVsbG8"))) // unpadded
        assertNull(PrintRequests.parsePrint(body(bytes = "SGVs bG8="))) // space
        assertNull(PrintRequests.parsePrint(body(bytes = "SGVs-G8="))) // url-safe alphabet
        assertNull(PrintRequests.parsePrint(body(bytes = "===="))) // no data
        assertNull(PrintRequests.parsePrint(body(bytes = "SG=sbG8="))) // padding in the middle
        assertNotNull(PrintRequests.parsePrint(body(bytes = "QQ==")))
        assertNotNull(PrintRequests.parsePrint(body(bytes = "QUI=")))
        assertNotNull(PrintRequests.parsePrint(body(bytes = "QUJD")))
    }

    @Test
    fun `decoded size is capped at 256 KiB`() {
        assertEquals(MAX_PRINT_BYTES.toLong(), PrintRequests.parsePrint(body(bytes = b64(MAX_PRINT_BYTES)))!!.bytes.size.toLong())
        assertNull(PrintRequests.parsePrint(body(bytes = b64(MAX_PRINT_BYTES + 1))))
    }

    @Test
    fun `base64DecodedSize arithmetic`() {
        assertEquals(1, PrintRequests.base64DecodedSize("QQ=="))
        assertEquals(2, PrintRequests.base64DecodedSize("QUI="))
        assertEquals(3, PrintRequests.base64DecodedSize("QUJD"))
        assertEquals(-1, PrintRequests.base64DecodedSize("QUJ"))
    }

    @Test
    fun `malformed json and wrong shapes are rejected`() {
        assertNull(PrintRequests.parsePrint("not json".toByteArray()))
        assertNull(PrintRequests.parsePrint("[]".toByteArray()))
        assertNull(PrintRequests.parsePrint("{}".toByteArray()))
        assertNull(PrintRequests.parsePrint("".toByteArray()))
        assertNull(PrintRequests.parsePrint("""{"jobId":"a","printer":"x","bytesBase64":"QQ=="}""".toByteArray()))
        assertNull(PrintRequests.parsePrint("""{"jobId":5,"printer":{"host":"h","port":1},"bytesBase64":"QQ=="}""".toByteArray()))
    }

    @Test
    fun `status request needs only a valid printer`() {
        val t = PrintRequests.parseStatus("""{"printer":{"host":"10.0.0.5","port":9100}}""".toByteArray())
        assertNotNull(t)
        assertEquals("10.0.0.5", t!!.host)
        assertEquals(9100, t.port)
        assertNull(PrintRequests.parseStatus("""{"printer":{"host":"10.0.0.5","port":0}}""".toByteArray()))
        assertNull(PrintRequests.parseStatus("{}".toByteArray()))
    }
}
