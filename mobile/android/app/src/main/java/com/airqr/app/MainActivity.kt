package com.airqr.app

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import com.airqr.app.ui.*

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        setContent {
            MaterialTheme {
                var tab by remember { mutableStateOf(0) }
                Column(Modifier.safeDrawingPadding()) {
                    TabRow(selectedTabIndex = tab) {
                        Tab(selected = tab == 0, onClick = { tab = 0 }, text = { Text("Receive") })
                        Tab(selected = tab == 1, onClick = { tab = 1 }, text = { Text("Send") })
                    }
                    if (tab == 0) ReceiverScreen()
                    else SenderScreen()
                }
            }
        }
    }
}
