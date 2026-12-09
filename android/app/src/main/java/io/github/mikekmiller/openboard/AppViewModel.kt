package io.github.mikekmiller.openboard

import android.app.Application
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch

/** Where the app is: the screens form a stack, the way Back walks them. */
sealed interface Route {
    data object Projects : Route
    data class Board(val projectId: String) : Route
    data class Task(val taskId: String) : Route
    data object Search : Route
}

/** One connection to a server: its client and the board that follows it. */
class Session(val client: ServerClient, val board: Board)

class AppViewModel(application: Application) : AndroidViewModel(application) {
    private val credentials = Credentials(application)

    var session by mutableStateOf<Session?>(null)
        private set
    var connecting by mutableStateOf(false)
        private set
    var connectError by mutableStateOf<String?>(null)
        private set
    val savedAddress: String get() = credentials.address

    val routes = mutableStateListOf<Route>(Route.Projects)

    init {
        // With an address and token from last time, open straight away; the connection bar says if the
        // server can't be reached (Pangolin off, say), and the board loads once it can.
        if (credentials.isComplete) runCatching { ServerClient(credentials.address, credentials.token) }.onSuccess(::open)
    }

    /** Checks the address and token with the server, then keeps them and opens the board. */
    fun connect(address: String, token: String) {
        if (connecting) return
        connectError = null
        val client = try {
            ServerClient(address, token)
        } catch (error: ServerException) {
            connectError = error.message
            return
        }
        connecting = true
        viewModelScope.launch {
            try {
                client.info()
                credentials.save(address, token)
                open(client)
            } catch (error: Exception) {
                connectError = error.message ?: "Couldn't connect."
            } finally {
                connecting = false
            }
        }
    }

    internal fun open(client: ServerClient) {
        // Not viewModelScope: leaving the app clears the view model and would cancel edits still on their
        // way. The board's own scope ends by itself once stop() has let the queue drain.
        val board = Board(client, CoroutineScope(SupervisorJob() + Dispatchers.Default))
        board.start()
        session = Session(client, board)
        routes.clear()
        routes += Route.Projects
    }

    /** Closes the connection and forgets the token, back to the Connect screen. */
    fun disconnect() {
        session?.board?.stop()
        session = null
        credentials.forget()
    }

    fun go(route: Route) {
        routes += route
    }

    /** Back one screen; false when there is nothing to go back to. */
    fun back(): Boolean {
        if (routes.size <= 1) return false
        routes.removeAt(routes.lastIndex)
        return true
    }

    override fun onCleared() {
        session?.board?.stop()
    }
}
