package com.posbase.printhelper

import org.json.JSONObject
import org.json.JSONTokener
import java.util.Base64

/** Largest decoded print job (same as MAX_PRINT_BYTES in the TS contract). */
const val MAX_PRINT_BYTES = 256 * 1024

class PrinterTarget(val host: String, val port: Int)

class PrintRequest(val jobId: String, val printer: PrinterTarget, val bytes: ByteArray)

/**
 * Pure request validation mirroring the zod schemas in `apps/print-helper/contract/index.ts`
 * (`HelperPrintRequest`, `PrinterStatusRequest`). A null result means 400 `invalid_request`.
 * Unknown extra keys are ignored, as zod's default object does.
 */
object PrintRequests {
    private val JOB_ID = Regex("[A-Za-z0-9-]{1,64}")

    private fun parseObject(body: ByteArray): JSONObject? =
        try {
            JSONTokener(String(body, Charsets.UTF_8)).nextValue() as? JSONObject
        } catch (e: Exception) {
            null
        }

    private fun parsePrinter(obj: JSONObject): PrinterTarget? {
        val printer = obj.opt("printer") as? JSONObject ?: return null
        val host = printer.opt("host") as? String ?: return null
        if (host.isEmpty() || host.length > 253) return null
        val portNum = printer.opt("port") as? Number ?: return null
        val d = portNum.toDouble()
        if (d != Math.floor(d) || d < 1.0 || d > 65535.0) return null
        return PrinterTarget(host, d.toInt())
    }

    fun parsePrint(body: ByteArray): PrintRequest? {
        val obj = parseObject(body) ?: return null
        val jobId = obj.opt("jobId") as? String ?: return null
        if (!JOB_ID.matches(jobId)) return null
        val printer = parsePrinter(obj) ?: return null
        val b64 = obj.opt("bytesBase64") as? String ?: return null
        val size = base64DecodedSize(b64)
        if (size <= 0 || size > MAX_PRINT_BYTES) return null
        val bytes = try {
            Base64.getDecoder().decode(b64)
        } catch (e: IllegalArgumentException) {
            return null
        }
        return PrintRequest(jobId, printer, bytes)
    }

    fun parseStatus(body: ByteArray): PrinterTarget? {
        val obj = parseObject(body) ?: return null
        return parsePrinter(obj)
    }

    private fun isB64Char(c: Char): Boolean =
        c in 'A'..'Z' || c in 'a'..'z' || c in '0'..'9' || c == '+' || c == '/'

    /**
     * Decoded size of a strict padded base64 string, or -1 when invalid. A character loop rather
     * than a regex: a repeated-group regex can overflow the stack on a 340 KB string.
     */
    fun base64DecodedSize(s: String): Int {
        if (s.isEmpty() || s.length % 4 != 0) return -1
        val pad = if (s.endsWith("==")) 2 else if (s.endsWith("=")) 1 else 0
        for (i in 0 until s.length - pad) {
            if (!isB64Char(s[i])) return -1
        }
        return (s.length / 4) * 3 - pad
    }
}
