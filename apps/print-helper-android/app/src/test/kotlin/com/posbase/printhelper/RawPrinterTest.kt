package com.posbase.printhelper

import org.junit.jupiter.api.Assertions.assertArrayEquals
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

private const val LOCAL = "127.0.0.1"

private fun payload(n: Int): ByteArray = ByteArray(n) { ('A'.code + it % 26).toByte() }

class RawPrinterTest {
    private val printer = RawPrinter(connectTimeoutMs = 500, writeTimeoutMs = 600, statusTimeoutMs = 600)

    @Test
    fun `status ok when all three replies are clean`() {
        FakePrinter(FakeMode.OK).use { fake ->
            val r = printer.queryStatus(LOCAL, fake.port)
            assertTrue(r.ok)
            assertNull(r.fault)
        }
    }

    @Test
    fun `status reports cover_open from bit 0x04 of the second byte`() {
        FakePrinter(FakeMode.OK, FakeStatus.COVER_OPEN).use { fake ->
            val r = printer.queryStatus(LOCAL, fake.port)
            assertFalse(r.ok)
            assertEquals("cover_open", r.fault)
        }
    }

    @Test
    fun `status reports paper_out from bits 0x60 of the third byte`() {
        FakePrinter(FakeMode.OK, FakeStatus.PAPER_OUT).use { fake ->
            val r = printer.queryStatus(LOCAL, fake.port)
            assertFalse(r.ok)
            assertEquals("paper_out", r.fault)
        }
    }

    @Test
    fun `status is offline when the connection is refused`() {
        val r = printer.queryStatus(LOCAL, FakePrinter.closedPort())
        assertFalse(r.ok)
        assertEquals("offline", r.fault)
    }

    @Test
    fun `status times out when the printer never answers`() {
        FakePrinter(FakeMode.NEVER_READ).use { fake ->
            val r = printer.queryStatus(LOCAL, fake.port)
            assertFalse(r.ok)
            assertEquals("timeout", r.fault)
        }
    }

    @Test
    fun `send ok delivers every byte and succeeds after the peer closes`() {
        FakePrinter(FakeMode.OK).use { fake ->
            val bytes = payload(5000)
            val r = printer.send(LOCAL, fake.port, bytes)
            assertTrue(r.ok)
            assertEquals(1, fake.jobs.size)
            assertArrayEquals(bytes, fake.jobs[0])
        }
    }

    @Test
    fun `send to a refusing port is offline with nothing written`() {
        val r = printer.send(LOCAL, FakePrinter.closedPort(), payload(100))
        assertFalse(r.ok)
        assertEquals("offline", r.fault)
        assertEquals(0L, r.bytesWritten)
    }

    @Test
    fun `send is offline with bytes written when the printer resets after 64 bytes`() {
        FakePrinter(FakeMode.DROP_AFTER_64).use { fake ->
            val r = printer.send(LOCAL, fake.port, payload(5000))
            assertFalse(r.ok)
            assertEquals("offline", r.fault)
            assertTrue(r.bytesWritten > 0, "bytesWritten was ${r.bytesWritten}")
        }
    }

    @Test
    fun `send times out when the printer never closes`() {
        FakePrinter(FakeMode.NEVER_READ).use { fake ->
            val bytes = payload(100)
            val r = printer.send(LOCAL, fake.port, bytes)
            assertFalse(r.ok)
            assertEquals("timeout", r.fault)
            assertEquals(bytes.size.toLong(), r.bytesWritten)
        }
    }

    @Test
    fun `send of a large job to a printer that never reads times out with bytes counted`() {
        FakePrinter(FakeMode.NEVER_READ).use { fake ->
            val r = printer.send(LOCAL, fake.port, payload(MAX_PRINT_BYTES))
            assertFalse(r.ok)
            assertEquals("timeout", r.fault)
            assertTrue(r.bytesWritten > 0)
        }
    }
}
