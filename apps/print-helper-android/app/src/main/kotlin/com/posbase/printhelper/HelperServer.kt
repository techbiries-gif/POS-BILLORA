package com.posbase.printhelper

import fi.iki.elonen.NanoHTTPD
import fi.iki.elonen.NanoHTTPD.IHTTPSession
import fi.iki.elonen.NanoHTTPD.Response

/**
 * Thin NanoHTTPD adapter around [HelperRouter]. Binds 127.0.0.1 explicitly (never 0.0.0.0).
 * All behaviour lives in the router.
 */
class HelperServer(
    port: Int,
    private val router: HelperRouter,
) : NanoHTTPD("127.0.0.1", port) {

    override fun serve(session: IHTTPSession): Response {
        val method = session.method.name
        val headers = session.headers // NanoHTTPD lowercases header names
        val declared = headers["content-length"]?.trim()?.toLongOrNull() ?: -1L

        var body = ByteArray(0)
        // Refuse oversize bodies up front: parseBody would buffer the whole thing first.
        if ((method == "POST" || method == "PUT") && declared <= MAX_BODY_BYTES) {
            try {
                val files = HashMap<String, String>()
                session.parseBody(files)
                // For a non-form body NanoHTTPD 2.3.1 stores the raw text under "postData".
                body = files["postData"]?.toByteArray(Charsets.UTF_8) ?: ByteArray(0)
            } catch (e: Exception) {
                return toResponse(
                    HelperResponse(400, mapOf("Content-Type" to "application/json"), "{\"error\":\"invalid_request\"}"),
                )
            }
        }

        val result = router.handle(HelperRequest(method, session.uri, headers, declared, body))
        return toResponse(result)
    }

    private fun toResponse(r: HelperResponse): Response {
        val mime = if (r.body == null) "text/plain" else "application/json"
        val response = newFixedLengthResponse(CodeStatus(r.status), mime, r.body ?: "")
        for ((k, v) in r.headers) {
            if (k.equals("Content-Type", ignoreCase = true)) continue
            response.addHeader(k, v)
        }
        return response
    }

    private class CodeStatus(private val code: Int) : Response.IStatus {
        override fun getRequestStatus(): Int = code

        override fun getDescription(): String =
            "$code " + when (code) {
                200 -> "OK"
                204 -> "No Content"
                400 -> "Bad Request"
                403 -> "Forbidden"
                404 -> "Not Found"
                413 -> "Payload Too Large"
                500 -> "Internal Server Error"
                else -> "Status"
            }
    }
}
