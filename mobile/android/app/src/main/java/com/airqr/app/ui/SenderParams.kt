package com.airqr.app.ui

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue

/** Live-editable sender parameters backed by Compose state. */
class SenderParams {
    var chunkSize by mutableStateOf(800)
    var frameIntervalMs by mutableStateOf(1200)
    var qrSize by mutableStateOf(280)
    var parityCount by mutableStateOf(0)

    fun chunkCount(fileSize: Long): Int =
        maxOf(1, ((fileSize + chunkSize - 1) / chunkSize).toInt())

    fun estLoopSeconds(totalFrames: Int): Int = totalFrames * frameIntervalMs / 1000
}
