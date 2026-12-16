package com.airqr.app.ui

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Color
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.provider.OpenableColumns
import android.util.Base64
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import com.google.zxing.BarcodeFormat
import com.google.zxing.EncodeHintType
import com.google.zxing.qrcode.QRCodeWriter
import com.google.zxing.qrcode.decoder.ErrorCorrectionLevel
import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.concurrent.atomic.AtomicBoolean
import java.util.zip.CRC32

private const val FLAG_FINAL = 4
private const val FLAG_MANIFEST = 8
private const val FLAG_DONE = 16
private const val MANIFEST_FILE_ID = -1 // 0xFFFFFFFF

private data class FrameSpec(
    val fileId: Int,
    val totalChunks: Int,
    val chunkIndex: Int,
    val payload: ByteArray,
    val flags: Int,
)

private fun Hex(bytes: ByteArray): String =
    bytes.joinToString("") { "%02x".format(it) }

private fun writeU16(out: ByteArrayOutputStream, value: Int) {
    out.write(value and 0xFF)
    out.write((value ushr 8) and 0xFF)
}

private fun writeU32(out: ByteArrayOutputStream, value: Int) {
    out.write(value and 0xFF)
    out.write((value ushr 8) and 0xFF)
    out.write((value ushr 16) and 0xFF)
    out.write((value ushr 24) and 0xFF)
}

private fun writeU64(out: ByteArrayOutputStream, value: Long) {
    for (i in 0 until 8) out.write(((value ushr (8 * i)) and 0xFFL).toInt())
}

private fun crc32(bytes: ByteArray): Int {
    val crc = CRC32()
    crc.update(bytes)
    return crc.value.toInt()
}

private fun encodePacket(
    transferId: ByteArray,
    fileId: Int,
    totalChunks: Int,
    chunkIndex: Int,
    payload: ByteArray,
    flags: Int,
): String {
    val buf = ByteBuffer.allocate(30 + payload.size).order(ByteOrder.LITTLE_ENDIAN)
    buf.put(0x41.toByte())
    buf.put(0x51.toByte())
    buf.put(1)
    buf.put(transferId)
    buf.putInt(fileId)
    buf.putInt(totalChunks)
    buf.putInt(chunkIndex)
    buf.putShort(payload.size.toShort())
    buf.putInt(crc32(payload))
    buf.put(flags.toByte())
    buf.put(payload)
    return Base64.encodeToString(buf.array(), Base64.NO_WRAP)
}

private fun buildManifest(
    transferId: ByteArray,
    chunkSize: Int,
    name: String,
    size: Long,
    sha256: ByteArray,
    mime: String,
    chunks: Int,
): ByteArray {
    val out = ByteArrayOutputStream()
    out.write(transferId)
    val sender = "AirQR Android".toByteArray(Charsets.UTF_8)
    writeU16(out, sender.size)
    out.write(sender)
    out.write(ByteArray(16)) // salt
    out.write(0) // parity count
    writeU32(out, chunkSize)
    writeU32(out, 1) // one file
    val nameBytes = name.toByteArray(Charsets.UTF_8)
    writeU16(out, nameBytes.size)
    out.write(nameBytes)
    writeU64(out, size)
    writeU64(out, size) // uncompressed => compressed size == size
    out.write(sha256)
    val mimeBytes = mime.toByteArray(Charsets.UTF_8)
    writeU16(out, mimeBytes.size)
    out.write(mimeBytes)
    writeU32(out, chunks)
    out.write(0) // compression
    out.write(0) // encrypted
    out.write(0) // reserved
    writeU64(out, System.currentTimeMillis() / 1000)
    writeU32(out, 0) // order
    return out.toByteArray()
}

private fun chunkList(data: ByteArray, chunkSize: Int): List<ByteArray> {
    if (data.isEmpty()) return listOf(ByteArray(0))
    val out = ArrayList<ByteArray>((data.size + chunkSize - 1) / chunkSize)
    var off = 0
    while (off < data.size) {
        val end = minOf(data.size, off + chunkSize)
        out.add(data.copyOfRange(off, end))
        off = end
    }
    return out
}

private fun renderQr(text: String, size: Int): Bitmap {
    val hints = mapOf(
        EncodeHintType.CHARACTER_SET to "UTF-8",
        EncodeHintType.MARGIN to 1,
        EncodeHintType.ERROR_CORRECTION to ErrorCorrectionLevel.M,
    )
    val matrix = QRCodeWriter().encode(text, BarcodeFormat.QR_CODE, size, size, hints)
    val w = matrix.width
    val h = matrix.height
    val pixels = IntArray(w * h)
    for (y in 0 until h) {
        val row = y * w
        for (x in 0 until w) {
            pixels[row + x] = if (matrix[x, y]) Color.BLACK else Color.WHITE
        }
    }
    val bmp = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
    bmp.setPixels(pixels, 0, w, 0, 0, w, h)
    return bmp
}

private fun queryFileMeta(context: Context, uri: Uri): Pair<String, Long?> {
    var name: String? = null
    var size: Long? = null
    try {
        context.contentResolver.query(
            uri,
            arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE),
            null, null, null,
        )?.use { cursor ->
            if (cursor.moveToFirst()) {
                val nameIdx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                if (nameIdx >= 0 && !cursor.isNull(nameIdx)) name = cursor.getString(nameIdx)
                val sizeIdx = cursor.getColumnIndex(OpenableColumns.SIZE)
                if (sizeIdx >= 0 && !cursor.isNull(sizeIdx)) size = cursor.getLong(sizeIdx)
            }
        }
    } catch (_: Exception) {
    }
    val fallback = uri.lastPathSegment?.substringAfterLast('/')?.takeIf { it.isNotBlank() } ?: "file.bin"
    return (name ?: fallback) to size
}

private fun formatSize(bytes: Long): String = when {
    bytes >= 1_048_576 -> "%.2f MB".format(bytes / 1_048_576.0)
    bytes >= 1024 -> "%.1f KB".format(bytes / 1024.0)
    else -> "$bytes B"
}

/** Native web-protocol sender: pick a file and loop its QR frames for any AirQR receiver. */
@Composable
fun SenderScreen() {
    val context = LocalContext.current
    val params = remember { SenderParams() }
    val handler = remember { Handler(Looper.getMainLooper()) }
    val sendingRef = remember { AtomicBoolean(false) }

    var fileUri by remember { mutableStateOf<Uri?>(null) }
    var fileName by remember { mutableStateOf<String?>(null) }
    var fileSize by remember { mutableStateOf<Long?>(null) }
    var stats by remember { mutableStateOf("Select a file to preview chunks.") }
    var status by remember { mutableStateOf("Idle") }
    var frameInfo by remember { mutableStateOf("") }
    var qrBitmap by remember { mutableStateOf<Bitmap?>(null) }
    var sending by remember { mutableStateOf(false) }

    val picker = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        if (uri != null) {
            val (name, size) = queryFileMeta(context, uri)
            fileUri = uri
            fileName = name
            fileSize = size
            qrBitmap = null
            frameInfo = ""
            status = "File selected: $name"
            val sizeText = size?.let { formatSize(it) } ?: "unknown size"
            stats = "$name ($sizeText)\nChunk size: ${params.chunkSize} B | Frame: ${params.frameIntervalMs} ms"
        }
    }

    fun stopSending() {
        sendingRef.set(false)
        status = "Stopped"
        sending = false
    }

    fun startSending() {
        val uri = fileUri
        if (uri == null) {
            status = "Pick a file first"
            return
        }
        if (sendingRef.get()) return
        sendingRef.set(true)
        sending = true
        status = "Preparing transfer..."

        val chosenName = fileName ?: "file.bin"
        val chunkSize = params.chunkSize.coerceIn(200, 2000)
        val frameMs = params.frameIntervalMs.coerceIn(500, 3000)
        val qrSize = params.qrSize.coerceIn(180, 480)

        Thread {
            try {
                val bytes = context.contentResolver.openInputStream(uri)?.use { it.readBytes() }
                    ?: throw IllegalStateException("Cannot open selected file")
                val mime = context.contentResolver.getType(uri) ?: "application/octet-stream"
                val sha = MessageDigest.getInstance("SHA-256").digest(bytes)
                val dataChunks = chunkList(bytes, chunkSize)
                val transferId = ByteArray(8).also { SecureRandom().nextBytes(it) }
                val tidHex = Hex(transferId)
                val manifestBytes = buildManifest(
                    transferId, chunkSize, chosenName, bytes.size.toLong(), sha, mime, dataChunks.size
                )
                val manifestChunks = chunkList(manifestBytes, chunkSize)

                val frames = ArrayList<FrameSpec>()
                manifestChunks.forEachIndexed { i, mc ->
                    frames.add(FrameSpec(MANIFEST_FILE_ID, manifestChunks.size, i, mc, FLAG_MANIFEST))
                }
                dataChunks.forEachIndexed { i, dc ->
                    val flags = if (i == dataChunks.size - 1) FLAG_FINAL else 0
                    frames.add(FrameSpec(0, dataChunks.size, i, dc, flags))
                }
                frames.add(FrameSpec(0, 0, 0, ByteArray(0), FLAG_DONE))

                handler.post {
                    stats = "$chosenName (${formatSize(bytes.size.toLong())})\n" +
                        "Transfer ${tidHex.take(8)}… | ${dataChunks.size} chunks | ${frames.size} frames\n" +
                        "Chunk ${chunkSize} B | Frame ${frameMs} ms | QR ${qrSize} px"
                    status = "Sending ${frames.size} frames in a loop..."
                }

                var index = 0
                while (sendingRef.get()) {
                    val p = frames[index % frames.size]
                    val b64 = encodePacket(
                        transferId, p.fileId, p.totalChunks, p.chunkIndex, p.payload, p.flags
                    )
                    val bmp = renderQr(b64, qrSize)
                    val frameNo = index % frames.size + 1
                    handler.post {
                        qrBitmap = bmp
                        frameInfo = "Frame $frameNo / ${frames.size}"
                    }
                    var slept = 0
                    while (sendingRef.get() && slept < frameMs) {
                        val step = minOf(50, frameMs - slept)
                        Thread.sleep(step.toLong())
                        slept += step
                    }
                    index++
                }
                handler.post {
                    status = "Stopped"
                    sending = false
                }
            } catch (e: Exception) {
                handler.post {
                    status = "Error: ${e.message}"
                    sending = false
                }
            } finally {
                sendingRef.set(false)
            }
        }.start()
    }

    DisposableEffect(Unit) {
        onDispose { sendingRef.set(false) }
    }

    Column(Modifier.padding(16.dp)) {
        Text("AirQR Native Sender", style = MaterialTheme.typography.titleMedium)
        Spacer(Modifier.height(6.dp))
        OutlinedTextField(
            value = params.chunkSize.toString(),
            onValueChange = { params.chunkSize = it.toIntOrNull()?.coerceIn(200, 2000) ?: 800 },
            label = { Text("Chunk size (200-2000)") },
            modifier = Modifier.fillMaxWidth(),
        )
        OutlinedTextField(
            value = params.frameIntervalMs.toString(),
            onValueChange = { params.frameIntervalMs = it.toIntOrNull()?.coerceIn(500, 3000) ?: 1200 },
            label = { Text("Frame interval (ms)") },
            modifier = Modifier.fillMaxWidth(),
        )
        OutlinedTextField(
            value = params.qrSize.toString(),
            onValueChange = { params.qrSize = it.toIntOrNull()?.coerceIn(180, 480) ?: 280 },
            label = { Text("QR size (px)") },
            modifier = Modifier.fillMaxWidth(),
        )
        Spacer(Modifier.height(8.dp))
        Row {
            Button(onClick = { picker.launch(arrayOf("*/*")) }, enabled = !sending) { Text("Pick File") }
            Spacer(Modifier.width(8.dp))
            Button(onClick = { startSending() }, enabled = !sending && fileUri != null) { Text("Send") }
            Spacer(Modifier.width(8.dp))
            Button(onClick = { stopSending() }, enabled = sending) { Text("Stop") }
        }
        Spacer(Modifier.height(8.dp))
        Text(status, style = MaterialTheme.typography.bodySmall)
        Text(stats, style = MaterialTheme.typography.bodySmall)
        if (frameInfo.isNotEmpty()) {
            Text(frameInfo, style = MaterialTheme.typography.bodySmall)
        }
        Spacer(Modifier.height(10.dp))
        qrBitmap?.let { bmp ->
            Image(
                bitmap = bmp.asImageBitmap(),
                contentDescription = "Transfer QR frame",
                modifier = Modifier.fillMaxWidth().aspectRatio(1f),
            )
        }
        Text(
            "Use this with the Web or PC receiver over uncompressed QR packets. " +
                "The PC receiver needs --web mode; transfers loop until you press Stop.",
            style = MaterialTheme.typography.bodySmall,
        )
    }
}
