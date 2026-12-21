package com.posbase.printhelper

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertThrows
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.io.TempDir
import java.io.File
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

class JobStoreTest {

    @TempDir
    lateinit var dir: File

    private fun file() = File(dir, "jobs.json")

    @Test
    fun `runs the work once and a second call is a duplicate`() {
        val store = JobStore(file())
        val calls = AtomicInteger(0)
        val first = store.execute("j1") { calls.incrementAndGet(); JobOutcome(JobStatus.PRINTED) }
        val second = store.execute("j1") { calls.incrementAndGet(); JobOutcome(JobStatus.PRINTED) }
        assertFalse(first.duplicate)
        assertTrue(second.duplicate)
        assertEquals("printed", second.record.status)
        assertEquals(1, calls.get())
    }

    @Test
    fun `a stored result survives a restart`() {
        JobStore(file()).execute("j1") { JobOutcome(JobStatus.UNCERTAIN, Fault.OFFLINE) }
        val reopened = JobStore(file())
        val calls = AtomicInteger(0)
        val again = reopened.execute("j1") { calls.incrementAndGet(); JobOutcome(JobStatus.PRINTED) }
        assertTrue(again.duplicate)
        assertEquals("uncertain", again.record.status)
        assertEquals("offline", again.record.fault)
        assertEquals(0, calls.get())
    }

    @Test
    fun `a provisional uncertain record is persisted before the work runs`() {
        val store = JobStore(file())
        var seenDuringWork: JobRecord? = null
        store.execute("j1") {
            seenDuringWork = JobStore(file()).get("j1") // what a restart mid-send would see
            JobOutcome(JobStatus.PRINTED)
        }
        assertEquals("uncertain", seenDuringWork?.status)
        assertEquals("unknown", seenDuringWork?.fault)
        assertEquals("printed", store.get("j1")?.status)
    }

    @Test
    fun `work that throws leaves the provisional record so it is never re-sent`() {
        val store = JobStore(file())
        assertThrows(IllegalStateException::class.java) {
            store.execute("j1") { throw IllegalStateException("boom") }
        }
        val again = store.execute("j1") { JobOutcome(JobStatus.PRINTED) }
        assertTrue(again.duplicate)
        assertEquals("uncertain", again.record.status)
    }

    @Test
    fun `a corrupt file starts empty`() {
        file().writeText("{ not json")
        val store = JobStore(file())
        assertEquals(0, store.size())
        assertNull(store.get("j1"))
        assertFalse(store.execute("j1") { JobOutcome(JobStatus.PRINTED) }.duplicate)
    }

    @Test
    fun `only the newest capacity results are kept`() {
        val store = JobStore(file(), capacity = 3)
        for (i in 1..5) store.execute("j$i") { JobOutcome(JobStatus.PRINTED) }
        assertEquals(3, store.size())
        assertNull(store.get("j1"))
        assertNull(store.get("j2"))
        assertNotNull(store.get("j3"))
        assertNotNull(store.get("j5"))
        assertEquals(3, JobStore(file(), capacity = 3).size())
    }

    @Test
    fun `no temp file is left behind and the file holds no bytes`() {
        val store = JobStore(file())
        store.execute("j1") { JobOutcome(JobStatus.FAILED, Fault.PAPER_OUT) }
        assertTrue(file().exists())
        assertFalse(File(dir, "jobs.json.tmp").exists())
        val text = file().readText()
        assertTrue(text.contains("\"jobId\":\"j1\""))
        assertFalse(text.contains("bytes"))
    }

    @Test
    fun `concurrent requests for one jobId run the work once and the second joins`() {
        val store = JobStore(file())
        val calls = AtomicInteger(0)
        val entered = CountDownLatch(1)
        val gate = CountDownLatch(1)
        val pool = Executors.newFixedThreadPool(2)
        try {
            val a = pool.submit<JobExecution> {
                store.execute("j1") {
                    calls.incrementAndGet()
                    entered.countDown()
                    gate.await(5, TimeUnit.SECONDS)
                    JobOutcome(JobStatus.PRINTED)
                }
            }
            assertTrue(entered.await(5, TimeUnit.SECONDS))
            val b = pool.submit<JobExecution> {
                store.execute("j1") { calls.incrementAndGet(); JobOutcome(JobStatus.PRINTED) }
            }
            Thread.sleep(100) // let b reach the join
            gate.countDown()
            val ra = a.get(5, TimeUnit.SECONDS)
            val rb = b.get(5, TimeUnit.SECONDS)
            assertEquals(1, calls.get())
            assertFalse(ra.duplicate)
            assertTrue(rb.duplicate)
            assertEquals("printed", rb.record.status)
        } finally {
            gate.countDown()
            pool.shutdownNow()
        }
    }
}
