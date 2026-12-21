package com.posbase.printhelper

import java.io.ByteArrayOutputStream
import java.io.IOException
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicInteger

enum class FakeMode {
    /** Answers status queries, reads a job to EOF, then closes cleanly. */
    OK,

    /** As OK, but resets the connection (RST) after reading 64 bytes of a job. */
    DROP_AFTER_64,

    /** Accepts connections and never reads or answers. */
    NEVER_READ,
}

enum class FakeStatus(val reply: ByteArray) {
    OK(byteArrayOf(0x12, 0x12, 0x12)),
    COVER_OPEN(byteArrayOf(0x12, 0x16, 0x12)),
    PAPER_OUT(byteArrayOf(0x12, 0x12, 0x72)),
}

/** A tiny TCP "printer" on 127.0.0.1 for JVM tests. */
class FakePrinter(
    private val mode: FakeMode,
    private val status: FakeStatus = FakeStatus.OK,
    private val jobDelayMs: Long = 0,
) : AutoCloseable {
    private val server = ServerSocket(0, 50, InetAddress.getByName("127.0.0.1"))
    val port: Int = server.localPort

    val statusConnections = AtomicInteger(0)
    val jobConnections = AtomicInteger(0)
    val jobs = CopyOnWriteArrayList<ByteArray>()
    private val held = CopyOnWriteArrayList<Socket>()

    init {
        Thread({ acceptLoop() }, "fake-printer-accept").apply { isDaemon = true }.start()
    }

    private fun acceptLoop() {
        while (!server.isClosed) {
            val s = try {
                server.accept()
            } catch (e: IOException) {
                return
            }
            held.add(s)
            Thread({ handle(s) }, "fake-printer-conn").apply { isDaemon = true }.start()
        }
    }

    private fun handle(s: Socket) {
        try {
            if (mode == FakeMode.NEVER_READ) {
                // Hold the connection open and say nothing until close().
                Thread.sleep(60_000)
                return
            }
            val input = s.getInputStream()
            val received = ByteArrayOutputStream()
            val buf = ByteArray(4096)
            val first = input.read(buf)
            if (first < 0) return
            received.write(buf, 0, first)
            val isStatus = first >= 2 && buf[0] == 0x10.toByte() && buf[1] == 0x04.toByte()
            if (isStatus) {
                statusConnections.incrementAndGet()
                while (received.size() < 9) {
                    val n = input.read(buf)
                    if (n < 0) return
                    received.write(buf, 0, n)
                }
                s.getOutputStream().write(status.reply)
                s.getOutputStream().flush()
                while (input.read(buf) >= 0) {
                    // wait for the client to close
                }
                return
            }
            jobConnections.incrementAndGet()
            if (mode == FakeMode.DROP_AFTER_64) {
                while (received.size() < 64) {
                    val n = input.read(buf)
                    if (n < 0) break
                    received.write(buf, 0, n)
                }
                s.setSoLinger(true, 0) // close sends RST
                s.close()
                return
            }
            while (true) {
                val n = input.read(buf)
                if (n < 0) break
                received.write(buf, 0, n)
            }
            if (jobDelayMs > 0) Thread.sleep(jobDelayMs)
            jobs.add(received.toByteArray())
            s.close() // clean FIN
        } catch (e: Exception) {
            // connection torn down by the test or the client
        }
    }

    override fun close() {
        try {
            server.close()
        } catch (e: IOException) {
            // ignore
        }
        for (s in held) {
            try {
                s.close()
            } catch (e: IOException) {
                // ignore
            }
        }
    }

    companion object {
        /** A port nothing listens on: connecting is refused. */
        fun closedPort(): Int {
            val s = ServerSocket(0, 1, InetAddress.getByName("127.0.0.1"))
            val p = s.localPort
            s.close()
            return p
        }
    }
}
