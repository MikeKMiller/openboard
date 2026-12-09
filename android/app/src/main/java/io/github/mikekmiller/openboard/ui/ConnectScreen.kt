package io.github.mikekmiller.openboard.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.foundation.text.input.rememberTextFieldState
import androidx.compose.material3.OutlinedSecureTextField
import androidx.compose.ui.unit.dp
import io.github.mikekmiller.openboard.AppViewModel

/** The first screen: the server's address inside Pangolin and a token made on it for this phone. */
@Composable
fun ConnectScreen(model: AppViewModel) {
    var address by rememberSaveable { mutableStateOf(model.savedAddress) }
    val token = rememberTextFieldState()
    Scaffold { padding ->
        Column(
            Modifier.fillMaxSize().padding(padding).imePadding().verticalScroll(rememberScrollState()).padding(24.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            Text("Connect to OpenBoard", style = MaterialTheme.typography.headlineMedium)
            Text(
                "OpenBoard keeps your projects on your OpenBoard server. Connect Pangolin, then enter the server's address and a token made for this phone.",
                style = MaterialTheme.typography.bodyMedium,
            )
            OutlinedTextField(
                value = address, onValueChange = { address = it },
                label = { Text("Server address") }, placeholder = { Text("http://openboard.internal:8410") },
                singleLine = true, modifier = Modifier.fillMaxWidth().testTag("address"),
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri, imeAction = ImeAction.Next),
            )
            OutlinedSecureTextField(
                state = token, label = { Text("Token") },
                modifier = Modifier.fillMaxWidth().testTag("token"),
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Go),
                onKeyboardAction = { model.connect(address, token.text.toString()) },
            )
            Text(
                "Make a token on the server (Unraid: the container's Console): openboard-server token create \"Phone\"",
                style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            model.connectError?.let { Text(it, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodyMedium) }
            Button(onClick = { model.connect(address, token.text.toString()) }, enabled = !model.connecting, modifier = Modifier.fillMaxWidth()) {
                if (model.connecting) CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp) else Text("Connect")
            }
        }
    }
}
