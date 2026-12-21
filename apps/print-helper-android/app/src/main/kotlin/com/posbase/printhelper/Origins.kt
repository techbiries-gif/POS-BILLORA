package com.posbase.printhelper

/**
 * Plain Kotlin port of `isHubOrigin` and `isPrivateHost` from
 * `apps/print-helper/contract/index.ts`. Both are asserted against the shared case tables in
 * `apps/print-helper/contract/cases/`. No android.* imports and no InetAddress (it may do DNS).
 */
object Origins {
    private val IPV4 = Regex("(\\d{1,3})\\.(\\d{1,3})\\.(\\d{1,3})\\.(\\d{1,3})")
    private val IPV6_CHARS = Regex("[0-9a-f:]+")
    private val DNS_LABEL = Regex("[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?")

    /** True only for `https://h-<id>.hub.<hubDomain>`: lowercase, no port, path or trailing slash. */
    fun isHubOrigin(origin: String, hubDomain: String): Boolean {
        if (hubDomain.isEmpty()) return false
        val pattern = Regex("https://h-[a-z0-9]+\\.hub\\." + Regex.escape(hubDomain))
        return pattern.matches(origin)
    }

    private fun isPrivateIPv4(host: String): Boolean? {
        val m = IPV4.matchEntire(host) ?: return null
        val parts = ArrayList<Int>(4)
        for (i in 1..4) {
            val p = m.groupValues[i]
            if (p.length > 1 && p.startsWith("0")) return false
            val n = p.toInt()
            if (n > 255) return false
            parts.add(n)
        }
        val a = parts[0]
        val b = parts[1]
        return a == 10 ||
            (a == 172 && b in 16..31) ||
            (a == 192 && b == 168) ||
            (a == 169 && b == 254)
    }

    private fun isPrivateIPv6(host: String): Boolean {
        var h = host.lowercase()
        if (h.startsWith("[") && h.endsWith("]")) h = h.substring(1, h.length - 1)
        if (!IPV6_CHARS.matches(h) || !h.contains(':')) return false
        val groups = h.split(":")
        if (groups.size > 8 || groups.any { it.length > 4 }) return false
        val first = groups[0]
        if (first.isEmpty()) return false // "::" forms (loopback, unspecified, mapped) are not private
        val v = first.toIntOrNull(16) ?: return false
        return (v in 0xfe80..0xfebf) || (v in 0xfc00..0xfdff)
    }

    /** RFC 1918, link-local, `.local` names, IPv6 link-local and ULA. Never loopback or public. */
    fun isPrivateHost(host: String): Boolean {
        if (host.isEmpty() || host.length > 253) return false
        val v4 = isPrivateIPv4(host)
        if (v4 != null) return v4
        if (host.contains(':')) return isPrivateIPv6(host)
        val lower = host.lowercase()
        if (!lower.endsWith(".local")) return false
        val labels = lower.substring(0, lower.length - ".local".length).split(".")
        return labels.all { DNS_LABEL.matches(it) }
    }
}
