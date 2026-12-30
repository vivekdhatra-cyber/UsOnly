# UsOnly v1.0.3

- **WhatsApp-style background notifications & true grey double ticks:** Messages now send as high-priority data-only FCM pushes with per-message delivery acks (`ack_delivered`), so notifications appear with sender name (respecting private nicknames), preview, sound, and vibration, and the sender sees grey `✓✓` even when the recipient's screen is off or app is closed. Blue `✓✓` appears when opened in chat.
- **WhatsApp-style incoming voice & video calls:** Full-screen lock-screen call alerts with ringtone, vibration, caller info, Accept/Decline actions, `call_end` cancellation, and foreground double-ring protection.
- **Wake-and-retry calling:** Outgoing calls no longer fail immediately with "Call unavailable" when the other phone is sleeping; they wake via FCM, retry, and immediately re-dial the callee's fresh PeerJS ID.
- **Upgraded active call screen:** Dark gradient + blurred caller avatar backdrop (or monogram initial), transparent video poster to remove WebView's default play icon, tappable PiP to swap self-camera and remote feed full-screen, and native Android Speaker / Earpiece toggle.
- **Persistent login & reconnection:** Explicit `indexedDBLocalPersistence` + `browserLocalPersistence`, cached profile startup with no login flash, offline reconnect resilience, idempotent auth handling, and PeerJS auto-reconnect.
- **In-app WhatsApp-style camera & media preview:** Full-screen camera with `PHOTO | VIDEO` tabs, live recording timer, flip camera, flash toggle, gallery shortcut, caption preview modal, live `%` progress bar, and Download button on every image, video, and file.
- **Free-tier media sharing & uncropped viewer:** Photos auto-compress and files/videos up to 600 KB send directly via Firestore (with Vercel fallback); large videos up to 20 MB fall back to live P2P (with 15-min TTL ready in `functions/index.js`). Fullscreen and in-chat images now render uncropped (`object-fit: contain`) for all aspect ratios.
- **Contact profile page, bio/pronouns/status & Settings:** Tap a contact's name in the chat header to open their profile page (nickname moved inside). Added personal pronouns, status, and bio with live Save Profile (including Vercel fallback). Added full Settings modal (sounds, read receipts, keep keyboard open, default speaker routes, mirror camera, Android notification/full-screen shortcuts, copy `@username`, and Sign out moved off the main top bar).
- **Chat UX polish:** Keyboard stays open when tapping Send, inline bottom-right timestamps + ticks, scroll-to-bottom button, `onlyus.apk` export task, and full `ARCHITECTURE.md` documentation.

Note: Publish the latest `our-app/firestore.rules` in Firebase Console for direct client writes of `deliveredAt`, media messages, captions, pronouns, bio, and status. Full 20 MB offline cloud videos require external object storage (Supabase plan documented in `ARCHITECTURE.md`).

# UsOnly v1.0.2

- New users start with an empty chat list. Enter a full @username and press Find, then send the first message to connect.
- The app subscribes only to individual chat profiles. Firestore rules deny bulk directory queries.
- Callers receive decline, cancellation and busy signals. Calling and attachments become available after the first message.
- Bundled Firebase and PeerJS clients reduce reliance on third-party scripts at startup. Registration errors now explain how to retry.

Install this Android test build over the previous version on both devices. Older clients depend on directory reads and need updating. Cloud media, push delivery and physical device calls still need end-to-end verification.

# UsOnly v1.0.0

First public test build for Android 8.0 and newer.

- Register a username, search for contacts and assign private nicknames.
- Chat one-to-one with unread counts and read receipts.
- Make voice and video calls with mute, camera switching and sound cues.
- Share photos and videos with one-hour expiry when the media service is available.

The APK is debug-signed. Cloud features, including scheduled deletion and push notifications, have not been verified end to end. Use test data only.
