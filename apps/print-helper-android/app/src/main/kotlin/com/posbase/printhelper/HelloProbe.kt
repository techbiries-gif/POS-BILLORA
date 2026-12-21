package com.posbase.printhelper

import java.net.InetSocketAddress
import java.net.Socket

/** Asks the local helper `GET /v1/hello` over a plain socket (no Origin header, so it is allowed). Blocking: not for the main thread. */
object HelloProbe {
    fun isRunning(): Boolean =
        try {
            Socket().use { socket ->
                socket.connect(InetSocketAddress("127.0.0.1", HELPER_PORT), 1000)
                socket.soTimeout = 1000
                val request = "GET /v1/hello HTTP/1.1\r\nHost: 127.0.0.1:$HELPER_PORT\r\nConnection: close\r\n\r\n"
                socket.getOutputStream().apply {
                    write(request.toByteArray(Charsets.US_ASCII))
                    flush()
                }
                val text = socket.getInputStream().readBytes().toString(Charsets.UTF_8)
                text.startsWith("HTTP/1.1 200") && text.contains(HELPER_NAME)
            }
        } catch (e: Exception) {
            false
        }
}
