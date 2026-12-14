if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
// Camera capture is owned by receiver.js (QR mode) and optical.js (Optical mode).
// Do not add another getUserMedia listener here; tab switching stops the inactive camera.
