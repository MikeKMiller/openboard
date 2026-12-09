package io.github.mikekmiller.openboard

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.viewModels
import io.github.mikekmiller.openboard.ui.App
import io.github.mikekmiller.openboard.ui.OpenBoardTheme

class MainActivity : ComponentActivity() {
    private val model: AppViewModel by viewModels()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        setContent {
            OpenBoardTheme {
                BackHandler(enabled = model.session != null && model.routes.size > 1) { model.back() }
                App(model)
            }
        }
    }
}
