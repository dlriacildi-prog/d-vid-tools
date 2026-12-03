# D Vid Tools v0.2

More accurate, faster export. Still free, still no watermark, still nothing leaves your phone.

**What's new**
- Exports use the on-device Media Engine (WebCodecs) by default. On phones that support it, you get an MP4 (H.264 + AAC) whose length matches your edit, within one frame. The old 0.4 second overrun is gone on this path.
- A progress bar shows export progress.
- If this device cannot use the engine, the app automatically falls back to the v0.1 MediaRecorder path (real-time, and the file may be slightly longer than the edit).
- The engine is bundled with the app. Nothing is loaded from other websites. A large on-device fallback (ffmpeg.wasm) is stored with the app and only downloaded from this same site if a file needs it.

**Still in this version**
- Import videos or images, trim, split, reorder, delete, preview, and save — with no watermark.
- Install to your home screen; works offline after the first visit.

**Big D Guarantee:** no accounts, no cookies, no analytics, no paywall, no trial, no purchases. After the app loads, it makes no network calls. Your videos never leave your phone. One small, quiet placeholder where a banner ad will go (no ad network is connected).

**Known limits**
- Output size is still portrait 720x1280.
- The fallback path still runs in real time and may be about 0.4 s longer than the edit.
- No text, filters, audio tracks or templates in the editor UI yet (the engine can already do some of these; they are on the roadmap).
- Unusual phone formats may need a one-time same-origin download of the large fallback before they import, and only then work offline.

What app do you want done next? What app do you want free next? Tell us here and we'll build it free for everyone.
