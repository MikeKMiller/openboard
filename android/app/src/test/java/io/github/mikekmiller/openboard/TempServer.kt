package io.github.mikekmiller.openboard

import java.io.File
import java.nio.file.Files
import java.util.concurrent.CompletableFuture
import java.util.concurrent.TimeUnit

/** A real openboard-server on a free port with its own data folder, an app token "Test Phone", and an
 *  agent token. Build it first (`cd server && cargo build --release`) or set OPENBOARD_SERVER_BIN. */
class TempServer : AutoCloseable {
    private val binary = binary() ?: error("The tests need openboard-server: run cargo build --release in server/, or set OPENBOARD_SERVER_BIN.")
    val folder: File = Files.createTempDirectory("openboard-android-test").toFile()
    val appToken = admin("token", "create", "Test Phone")
    val agentToken = admin("token", "create", "Claude", "--scope", "agent")
    private val process: Process
    val url: String

    init {
        // Port 0: the system picks a free port and the server prints the one it got.
        process = ProcessBuilder(binary, "--data", folder.path, "--api", "127.0.0.1:0", "--mcp", "off", "--backups", "0", "serve")
            .redirectOutput(File(folder, "server.log")).start()
        val bound = CompletableFuture<String>()
        Thread {
            process.errorStream.bufferedReader().forEachLine { line ->
                val at = line.indexOf(MARKER)
                if (at >= 0) bound.complete(line.substring(at + MARKER.length).trim())
            }
        }.apply { isDaemon = true }.start()
        url = "http://" + bound.get(15, TimeUnit.SECONDS)
    }

    fun client(token: String = appToken) = ServerClient(url, token)

    private fun admin(vararg arguments: String): String {
        val admin = ProcessBuilder(listOf(binary, "--data", folder.path) + arguments).redirectErrorStream(true).start()
        val output = admin.inputStream.bufferedReader().readText()
        admin.waitFor()
        return output.lines().map { it.trim() }.firstOrNull { it.startsWith("obt_") }.orEmpty()
    }

    override fun close() {
        process.destroy()
        process.waitFor(5, TimeUnit.SECONDS)
        folder.deleteRecursively()
    }

    companion object {
        private const val MARKER = "app API on "

        fun binary(): String? {
            System.getenv("OPENBOARD_SERVER_BIN")?.takeIf { it.isNotEmpty() }?.let { return it.takeIf { File(it).exists() } }
            var folder: File? = File("").absoluteFile
            while (folder != null) {
                val candidate = File(folder, "server/target/release/openboard-server")
                if (candidate.exists()) return candidate.path
                folder = folder.parentFile
            }
            return null
        }
    }
}
