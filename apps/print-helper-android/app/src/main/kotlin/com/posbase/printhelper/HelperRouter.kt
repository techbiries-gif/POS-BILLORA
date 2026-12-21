package com.posbase.printhelper

import org.json.JSONObject

const val HELPER_PORT = 9123
const val HELPER_API_VERSION = 1
const val HELPER_NAME = "pos-print-helper"

/** Largest accepted HTTP request body (same as MAX_BODY_BYTES in the TS contract). */
const val MAX_BODY_BYTES = 400 * 1024

data class HelperConfig(
    val hubDomain: String,
    val version: String,
    val platform: String = "android",
)

/**
 * One HTTP request, already read. `contentLength` is the declared Content-Length (-1 when
 * unknown); when it exceeds [MAX_BODY_BYTES] the adapter passes an empty `body` and the router
 * answers 413 without ever looking at the body.
 */
class HelperRequest(
    val method: String,
    val path: String,
    headers: Map<String, String>,
    val contentLength: Long = -1L,
    val body: ByteArray = ByteArray(0),
) {
    /** Header names lowercased. */
    val headers: Map<String, String> = headers.mapKeys { it.key.lowercase() }
}

class HelperResponse(
    val status: Int,
    val headers: Map<String, String>,
    /** JSON text; null for 204. */
    val body: String?,
)

data class JsonResult(val status: Int, val json: String)

/** Task 9 plugs the real printing in here. */
interface PrintHandler {
    fun print(body: ByteArray): JsonResult
    fun printerStatus(body: ByteArray): JsonResult
}

/**
 * Pure HTTP behaviour of the helper (see the manager's HTTP spec): origin rules, preflight,
 * routes, body limit. No android.* and no sockets, so JVM unit tests exercise it directly.
 */
class HelperRouter(
    private val config: HelperConfig,
    private val printHandler: PrintHandler? = null,
) {
    fun handle(req: HelperRequest): HelperResponse {
        val method = req.method.uppercase()
        val origin = req.headers["origin"]
        var cors: Map<String, String> = emptyMap()

        if (origin != null) {
            if (!Origins.isHubOrigin(origin, config.hubDomain)) {
                return error(403, ERR_ORIGIN, emptyMap())
            }
            cors = mapOf("Access-Control-Allow-Origin" to origin, "Vary" to "Origin")
        } else if (!(method == "GET" && req.path == "/v1/hello")) {
            return error(403, ERR_ORIGIN, emptyMap())
        }

        if (method == "OPTIONS") {
            return HelperResponse(204, cors + PREFLIGHT_HEADERS, null)
        }

        if (req.contentLength > MAX_BODY_BYTES || req.body.size > MAX_BODY_BYTES) {
            return error(413, ERR_TOO_LARGE, cors)
        }

        val handler = printHandler
        return when {
            method == "GET" && req.path == "/v1/hello" -> json(200, hello(), cors)
            method == "POST" && req.path == "/v1/print" && handler != null ->
                handler.print(req.body).let { json(it.status, it.json, cors) }
            method == "POST" && req.path == "/v1/printer-status" && handler != null ->
                handler.printerStatus(req.body).let { json(it.status, it.json, cors) }
            else -> error(404, ERR_NOT_FOUND, cors)
        }
    }

    private fun hello(): String =
        JSONObject()
            .put("name", HELPER_NAME)
            .put("version", config.version)
            .put("apiVersion", HELPER_API_VERSION)
            .put("platform", config.platform)
            .toString()

    private fun json(status: Int, body: String, cors: Map<String, String>): HelperResponse =
        HelperResponse(status, cors + ("Content-Type" to "application/json"), body)

    private fun error(status: Int, code: String, cors: Map<String, String>): HelperResponse =
        json(status, "{\"error\":\"$code\"}", cors)

    companion object {
        const val ERR_ORIGIN = "origin_not_allowed"
        const val ERR_NOT_FOUND = "not_found"
        const val ERR_TOO_LARGE = "payload_too_large"

        val PREFLIGHT_HEADERS: Map<String, String> = mapOf(
            "Access-Control-Allow-Methods" to "GET, POST",
            "Access-Control-Allow-Headers" to "content-type",
            "Access-Control-Allow-Private-Network" to "true",
            "Access-Control-Max-Age" to "600",
        )
    }
}
