package com.posbase.printhelper

import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.time.Instant
import java.util.concurrent.CompletableFuture
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ExecutionException

object JobStatus {
    const val PRINTED = "printed"
    const val FAILED = "failed"
    const val UNCERTAIN = "uncertain"
}

/** What the stored record keeps: never the bytes. */
class JobRecord(val jobId: String, val status: String, val fault: String?, val at: String)

/** The outcome of one job's work, before it gets an id and a time. */
class JobOutcome(val status: String, val fault: String? = null)

/** [record] is the answer; [duplicate] is true when it came from the store or another in-flight request. */
class JobExecution(val record: JobRecord, val duplicate: Boolean)

/**
 * Last [capacity] job results, kept in a JSON file (temp file + atomic move) so a restart still
 * answers `duplicate: true`. Concurrent requests for one jobId share a single run of the work.
 * A provisional `uncertain`/`unknown` record is written before the work starts, so a crash
 * mid-send never causes a second print after restart. Plain Java: no android.* imports.
 */
class JobStore(
    private val file: File,
    private val capacity: Int = 1000,
    private val clock: () -> Long = { System.currentTimeMillis() },
    private val onPersistError: (Throwable) -> Unit = {},
) {
    private val lock = Any()
    private val records = LinkedHashMap<String, JobRecord>() // oldest first; guarded by lock
    private val inflight = ConcurrentHashMap<String, CompletableFuture<JobRecord>>()

    init {
        load()
    }

    fun get(jobId: String): JobRecord? = synchronized(lock) { records[jobId] }

    fun size(): Int = synchronized(lock) { records.size }

    /**
     * Runs [work] at most once per jobId across requests and restarts. A call for a jobId that has a
     * stored result, or is currently running, returns that result with `duplicate = true`.
     * If [work] throws, the provisional record stays and the exception is rethrown.
     */
    fun execute(jobId: String, work: () -> JobOutcome): JobExecution {
        inflight[jobId]?.let { return join(it) }
        get(jobId)?.let { return JobExecution(it, true) }

        val mine = CompletableFuture<JobRecord>()
        val existing = inflight.putIfAbsent(jobId, mine)
        if (existing != null) return join(existing)
        try {
            // A run that finished between the checks above stored its record before leaving `inflight`.
            get(jobId)?.let {
                mine.complete(it)
                return JobExecution(it, true)
            }
            put(JobRecord(jobId, JobStatus.UNCERTAIN, Fault.UNKNOWN, now()))
            val outcome = work()
            val record = JobRecord(jobId, outcome.status, outcome.fault, now())
            put(record)
            mine.complete(record)
            return JobExecution(record, false)
        } catch (t: Throwable) {
            mine.completeExceptionally(t)
            throw t
        } finally {
            inflight.remove(jobId, mine)
        }
    }

    private fun join(f: CompletableFuture<JobRecord>): JobExecution {
        try {
            return JobExecution(f.get(), true)
        } catch (e: ExecutionException) {
            throw (e.cause ?: e)
        }
    }

    private fun now(): String = Instant.ofEpochMilli(clock()).toString()

    private fun put(record: JobRecord) {
        synchronized(lock) {
            records.remove(record.jobId)
            records[record.jobId] = record
            while (records.size > capacity) {
                val eldest = records.keys.iterator().next()
                records.remove(eldest)
            }
            try {
                persistLocked()
            } catch (e: IOException) {
                onPersistError(e)
            }
        }
    }

    private fun persistLocked() {
        val arr = JSONArray()
        for (r in records.values) {
            val o = JSONObject().put("jobId", r.jobId).put("status", r.status).put("at", r.at)
            if (r.fault != null) o.put("fault", r.fault)
            arr.put(o)
        }
        val json = JSONObject().put("jobs", arr).toString()
        val dir = file.absoluteFile.parentFile
        if (dir != null && !dir.exists()) dir.mkdirs()
        val tmp = File(dir, file.name + ".tmp")
        FileOutputStream(tmp).use { out ->
            out.write(json.toByteArray(Charsets.UTF_8))
            out.fd.sync()
        }
        Files.move(
            tmp.toPath(),
            file.toPath(),
            StandardCopyOption.ATOMIC_MOVE,
            StandardCopyOption.REPLACE_EXISTING,
        )
    }

    private fun load() {
        if (!file.exists()) return
        try {
            val text = String(Files.readAllBytes(file.toPath()), Charsets.UTF_8)
            val arr = JSONObject(text).getJSONArray("jobs")
            val loaded = ArrayList<JobRecord>()
            for (i in 0 until arr.length()) {
                val o = arr.getJSONObject(i)
                val fault = if (o.has("fault") && !o.isNull("fault")) o.getString("fault") else null
                loaded.add(JobRecord(o.getString("jobId"), o.getString("status"), fault, o.getString("at")))
            }
            for (r in loaded) records[r.jobId] = r
            while (records.size > capacity) {
                records.remove(records.keys.iterator().next())
            }
        } catch (e: Exception) {
            records.clear() // corrupt file: start empty
        }
    }
}
