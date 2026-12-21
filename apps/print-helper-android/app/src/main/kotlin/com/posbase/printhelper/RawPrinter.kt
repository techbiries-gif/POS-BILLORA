package com.posbase.printhelper

import java.io.IOException
import java.net.InetSocketAddress
import java.net.Socket
import java.net.SocketTimeoutException
import java.util.concurrent.ScheduledThreadPoolExecutor
import java.util.concurrent.ThreadFactory
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

/** Same strings as `PrinterFault` in escpos-transport. */
object Fault {
    const val OFFLINE = "offline"
    const val PAPER_OUT = "paper_out"
    const val COVER_OPEN = "cover_open"
    const val TIMEOUT = "timeout"
    const val UNKNOWN = "unknown"
}

class StatusResult(val ok: Boolean, val fault: String? = null)

/** `bytesWritten == 0` means nothing was handed to the kernel, so the job is safe to retry. */
class SendResult(val ok: Boolean, val fault: String? = null, val bytesWritten: Long = 0L)

/**
 * Raw ESC/POS over TCP, mirroring `packages/escpos-transport` (`sendRaw`, `queryStatus`).
 * Plain Java sockets, no android.* imports. Timeouts are injectable for tests.
 */
class RawPrinter(
    private val connectTimeoutMs: Int = 3000,
    private val writeTimeoutMs: Long = 10000,
    private val statusTimeoutMs: Long = 2000,
    private val chunkSize: Int = 1024,
) {
    // Java sockets have no write timeout: a watchdog closes the socket when it fires.
    private val watchdogs: ScheduledThreadPoolExecutor =
        ScheduledThreadPoolExecutor(
            1,
            ThreadFactory { r -> Thread(r, "printer-watchdog").apply { isDaemon = true } },
        ).apply { removeOnCancelPolicy = true }

    /** DLE EOT 1, 2, 4. Cover = bit 0x04 of the second reply byte, paper end = bits 0x60 of the third. */
    fun queryStatus(host: String, port: Int): StatusResult {
        val socket = Socket()
        val deadline = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(statusTimeoutMs)
        try {
            try {
                socket.connect(InetSocketAddress(host, port), statusTimeoutMs.toInt().coerceAtLeast(1))
            } catch (e: IOException) {
                return StatusResult(false, Fault.OFFLINE)
            }
            socket.tcpNoDelay = true
            val out = socket.getOutputStream()
            out.write(STATUS_QUERIES)
            out.flush()
            val input = socket.getInputStream()
            val got = ByteArray(3)
            var n = 0
            val buf = ByteArray(16)
            while (n < 3) {
                val remainingMs = TimeUnit.NANOSECONDS.toMillis(deadline - System.nanoTime())
                if (remainingMs <= 0) return StatusResult(false, Fault.TIMEOUT)
                socket.soTimeout = remainingMs.toInt().coerceAtLeast(1)
                val r = input.read(buf)
                if (r < 0) return StatusResult(false, Fault.TIMEOUT) // closed before answering
                var i = 0
                while (i < r && n < 3) {
                    got[n] = buf[i]
                    n++
                    i++
                }
            }
            val cover = (got[1].toInt() and 0x04) != 0
            val paper = (got[2].toInt() and 0x60) != 0
            return when {
                cover -> StatusResult(false, Fault.COVER_OPEN)
                paper -> StatusResult(false, Fault.PAPER_OUT)
                else -> StatusResult(true)
            }
        } catch (e: SocketTimeoutException) {
            return StatusResult(false, Fault.TIMEOUT)
        } catch (e: IOException) {
            return StatusResult(false, Fault.UNKNOWN)
        } finally {
            closeQuietly(socket)
        }
    }

    /**
     * Writes [bytes] in chunks, half-closes, then reads until the peer closes. Success only after
     * the peer closed cleanly after our FIN. A chunk whose write was cut off (watchdog or error)
     * counts as written, because part of it may have reached the printer; so a failure mid-write is
     * "uncertain", never a safe retry.
     */
    fun send(host: String, port: Int, bytes: ByteArray): SendResult {
        val socket = Socket()
        try {
            socket.connect(InetSocketAddress(host, port), connectTimeoutMs)
        } catch (e: IOException) {
            closeQuietly(socket)
            return SendResult(false, Fault.OFFLINE, 0L)
        }
        val timedOut = AtomicBoolean(false)
        var written = 0L
        var inFlight = 0
        val watchdog = watchdogs.schedule(
            Runnable {
                timedOut.set(true)
                closeQuietly(socket)
            },
            writeTimeoutMs,
            TimeUnit.MILLISECONDS,
        )
        try {
            socket.tcpNoDelay = true
            val out = socket.getOutputStream()
            var off = 0
            while (off < bytes.size) {
                val n = minOf(chunkSize, bytes.size - off)
                inFlight = n
                out.write(bytes, off, n)
                written += n
                inFlight = 0
                off += n
            }
            out.flush()
            socket.shutdownOutput()
            val input = socket.getInputStream()
            val buf = ByteArray(256)
            while (input.read(buf) >= 0) {
                // discard anything the printer sends; wait for it to close
            }
            if (timedOut.get()) return SendResult(false, Fault.TIMEOUT, written)
            return SendResult(true)
        } catch (e: IOException) {
            val total = written + inFlight
            if (timedOut.get()) return SendResult(false, Fault.TIMEOUT, total)
            val msg = (e.message ?: "").lowercase()
            val reset = msg.contains("reset") || msg.contains("broken pipe")
            return SendResult(false, if (reset) Fault.OFFLINE else Fault.UNKNOWN, total)
        } finally {
            watchdog.cancel(false)
            closeQuietly(socket)
        }
    }

    private fun closeQuietly(s: Socket) {
        try {
            s.close()
        } catch (e: IOException) {
            // ignore
        }
    }

    companion object {
        private val STATUS_QUERIES =
            byteArrayOf(0x10, 0x04, 0x01, 0x10, 0x04, 0x02, 0x10, 0x04, 0x04)
    }
}
