package com.posbase.printhelper

import org.json.JSONObject

/**
 * `POST /v1/print` and `POST /v1/printer-status`, plugged into [HelperRouter] through
 * [PrintHandler]. Same semantics as the PC helper: validate, refuse non-private hosts, answer a
 * known jobId from the store (`duplicate: true`), query printer status before sending, then send.
 * Logs carry jobId, host:port, status, fault and byte count; never the bytes.
 */
class PrintApi(
    private val printer: RawPrinter,
    private val jobs: JobStore,
    private val log: (String) -> Unit = {},
    private val isPrivate: (String) -> Boolean = Origins::isPrivateHost,
) : PrintHandler {

    override fun print(body: ByteArray): JsonResult {
        val req = PrintRequests.parsePrint(body) ?: return error(400, "invalid_request")
        if (!isPrivate(req.printer.host)) return error(400, "printer_not_private")
        val exec = try {
            jobs.execute(req.jobId) { runJob(req) }
        } catch (e: Exception) {
            log("job ${req.jobId} internal error: ${e.javaClass.simpleName}")
            return error(500, "internal_error")
        }
        val rec = exec.record
        val json = JSONObject()
            .put("jobId", rec.jobId)
            .put("status", rec.status)
            .put("duplicate", exec.duplicate)
        if (rec.fault != null) json.put("fault", rec.fault)
        return JsonResult(200, json.toString())
    }

    override fun printerStatus(body: ByteArray): JsonResult {
        val target = PrintRequests.parseStatus(body) ?: return error(400, "invalid_request")
        if (!isPrivate(target.host)) return error(400, "printer_not_private")
        val status = printer.queryStatus(target.host, target.port)
        val json = JSONObject().put("ok", status.ok)
        if (!status.ok) json.put("fault", status.fault ?: Fault.UNKNOWN)
        return JsonResult(200, json.toString())
    }

    private fun runJob(req: PrintRequest): JobOutcome {
        val host = req.printer.host
        val port = req.printer.port
        val status = printer.queryStatus(host, port)
        if (!status.ok) {
            val fault = status.fault ?: Fault.UNKNOWN
            log("job ${req.jobId} $host:$port failed fault=$fault bytes=0 (status query)")
            return JobOutcome(JobStatus.FAILED, fault)
        }
        val sent = printer.send(host, port, req.bytes)
        val outcome = when {
            sent.ok -> JobOutcome(JobStatus.PRINTED)
            sent.bytesWritten > 0 -> JobOutcome(JobStatus.UNCERTAIN, sent.fault ?: Fault.UNKNOWN)
            else -> JobOutcome(JobStatus.FAILED, sent.fault ?: Fault.UNKNOWN)
        }
        log(
            "job ${req.jobId} $host:$port ${outcome.status} fault=${outcome.fault ?: "-"} " +
                "bytes=${sent.bytesWritten}/${req.bytes.size}",
        )
        return outcome
    }

    private fun error(status: Int, code: String): JsonResult =
        JsonResult(status, "{\"error\":\"$code\"}")
}
