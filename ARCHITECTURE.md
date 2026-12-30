# UsOnly / OnlyUs — Full Architecture & Reference Guide

This document explains **what** is used in the app, **where** it lives, and **why** each piece exists — plus the current free-tier limits and the exact plan for tomorrow's 20 MB video upgrade.

---

## 1. High-Level Overview

| Layer | Technology | Where | Why It Is Used |
| --- | --- | --- | --- |
| **Web & Android UI** | HTML, CSS, ES Modules (bundled via `esbuild`) | `our-app/www/` | Single codebase shared by desktop web preview and Android WebView |
| **Android Container** | Capacitor 9 (`com.usonly.app`) | `our-app/android/` | Wraps `www/` into a native Android APK with native plugin hooks |
| **Auth & Database** | Firebase Auth + Cloud Firestore (Spark free tier) | `us-only-khinka` | Accounts, usernames, profiles, messages, receipts, call invites |
| **Voice / Video Calling** | WebRTC via PeerJS (`peerjs@^1.5.4`) | `our-app/www/app.js` + `vendor.js` | Peer-to-peer audio/video calls & live P2P large-file fallback |
| **Push & Server Helper** | Node.js serverless function on Vercel (Hobby free tier) | `usonly-notify/api/notify.js` | Holds Firebase Admin SDK secret safely; sends FCM pushes & fallback helpers |
| **Optional Cloud Media** | Firebase Cloud Functions v2 (Blaze, **not deployed**) | `our-app/functions/index.js` | Legacy 15-min cloud media upload/cleanup; requires Blaze billing |
| **Latest Built APK** | Debug-signed Android APK (`onlyus.apk`, ~7.8 MB) | `our-app/android/app/build/outputs/apk/onlyus/onlyus.apk` | Ready-to-install test build for Android 8+ |

---

## 2. Repository Structure & File Responsibilities

```text
us only files/
├── ARCHITECTURE.md               ← This reference guide
├── README.md                     ← Quickstart & release overview
├── CHANGELOG.md                  ← Release notes history
├── .gitignore                    ← Keeps secrets, config.js, google-services.json & APKs out of git
│
├── usonly-notify/                ← Vercel Hobby serverless backend (LIVE)
│   └── api/
│       └── notify.js             ← Push notifications, delivery ack, media/profile fallbacks
│
└── our-app/                      ← Main web + Capacitor Android project
    ├── package.json              ← Scripts: `npm test`, `npm run bundle`
    ├── vendor-entry.js           ← Source entry for Firebase SDK + PeerJS bundle
    ├── firebase.json             ← Firebase config (firestore rules + functions codebase)
    ├── firestore.rules           ← Firestore security rules (must match Firebase Console!)
    ├── firestore.test.cjs        ← Emulator-only rules test
    ├── multiuser.test.cjs        ← Simulated multi-user UI & call logic tests
    ├── media.test.cjs            ← Simulated media upload & expiry tests
    ├── MULTIUSER.md              ← Multi-user rollout & testing checklist
    ├── config.example.js         ← Template for `www/config.js`
    │
    ├── functions/                ← Cloud Functions v2 (NOT deployed; requires Blaze)
    │   ├── index.js              ← `chatMedia` & `clearExpiredMedia` (15-min TTL)
    │   └── package.json
    │
    ├── www/                      ← App source copied into Android APK by `npx cap copy android`
    │   ├── index.html            ← All screens, modals (Settings, Contact Profile, In-App Camera, Media Preview)
    │   ├── style.css             ← Dark glass UI, WhatsApp call screen, responsive uncropped viewer, camera UI
    │   ├── app.js                ← Auth, chat, receipts, calling, camera, media, settings, native bridge
    │   ├── vendor.js             ← Minified bundle built from `vendor-entry.js` (gitignored)
    │   ├── config.js             ← Real Firebase web config + Vercel URL (gitignored)
    │   ├── ring.wav              ← In-app incoming ringtone audio
    │   └── logo.png / favicon.png / apple-touch-icon.png
    │
    └── android/                  ← Native Android project (Capacitor + Gradle 9)
        └── app/
            ├── build.gradle      ← App version (`1.0.3`), `firebase-messaging:25.0.1`, `exportOnlyUsApk` task
            ├── google-services.json ← Firebase Android config (gitignored, required for FCM)
            └── src/main/
                ├── AndroidManifest.xml ← Permissions, lock-screen flags, replaces Capacitor MessagingService
                ├── java/com/usonly/app/
                │   ├── MainActivity.java                   ← Registers plugin, tracks foreground, forwards intents
                │   ├── UsOnlyFirebaseMessagingService.java ← Full-screen calls, data-only messages, delivery ack
                │   ├── CallActionReceiver.java             ← Handles notification Decline button (even if killed)
                │   └── UsOnlyAudioPlugin.java              ← Speaker/earpiece, lock-screen mode, OS settings shortcuts
                └── res/
                    ├── drawable/ic_stat_usonly.xml         ← Monochrome notification small icon
                    └── values/colors.xml                   ← Accent/primary colors used by notifications & UI
```

---

## 3. Data Model (Cloud Firestore)

| Collection / Path | Fields | Purpose & Who Can Write |
| --- | --- | --- |
| `usernames/{handle}` | `uid` | Unique lowercase `@username` index (3–24 chars `[a-z0-9_]`). Create-only by owner. |
| `profiles/{uid}` | `username`, `name`, `photoURL`, `peerId`, `pronouns`, `bio`, `status` | Public-by-ID profile (directory `list` is **denied**!). Owner writes only. |
| `profiles/{uid}/nicknames/{contact}` | `value` | **Private** nickname visible only to `{uid}`. Owner reads/writes/deletes only. |
| `devices/{uid}` | `fcmToken` | Latest Android FCM push token for `{uid}`. Write/delete by owner; **no client reads**. |
| `directMessages/{id}` | `senderId`, `members: [sender, receiver]`, `text`, `timestamp`, `deliveredAt`, `seenAt`, optional `mediaType`, `mediaData`, `fileName`, `caption`, `expiresAt`, `pushRequested`, `deliveryAck` | One-to-one messages. Only participants can read. Only receiver (`members[1]`) can set `deliveredAt` (grey `✓✓`) and `seenAt` (blue `✓✓`). |
| `callInvites/{id}` | `senderId`, `receiverUid`, `senderPeer`, `receiverPeer`, `video`, `timestamp`, `endReason`, `endedAt`, `pushRequested`, `endPushRequested` | Authoritative call signaling & end-state (`declined`, `cancelled`, `busy`, `ended`, `timeout`, `failed`). |

> **Important:** Whenever `our-app/firestore.rules` changes, paste and **Publish** it in **Firebase Console → Firestore Database → Rules**.

---

## 4. Backend Endpoint (`usonly-notify/api/notify.js`)

Hosted live on Vercel Hobby (free tier) at **`https://usonly-notify.vercel.app/api/notify`**.

Requires Vercel env var: **`FIREBASE_SERVICE_ACCOUNT`** (never commit or share in chat).

| Request `type` | Auth Method | What It Does & Why |
| --- | --- | --- |
| `message` | Firebase ID token | Verifies message, resolves sender name / private nickname, generates a one-time random 128-bit `deliveryAck` token, sends a **high-priority data-only FCM push** to the receiver so Android always wakes `UsOnlyFirebaseMessagingService`. |
| `call` | Firebase ID token | Verifies invite, sends a **high-priority data-only FCM push** with caller info so Android wakes & displays the full-screen incoming call alert. |
| `call_end` | Firebase ID token | Cancels the ringing OS notification on the callee's device when caller cancels or times out. |
| `ack_delivered` | One-time `deliveryAck` token (timing-safe match) | Called natively by the recipient's Android device inside `UsOnlyFirebaseMessagingService.onMessageReceived()`. Marks `deliveredAt` (turns sender's `✓` into **grey `✓✓`** even when screen is off or app is closed!) and deletes `deliveryAck`. |
| `delivered` | Firebase ID token | Fallback batch delivery receipt writer if Firestore rules block direct client writes. |
| `media` | Firebase ID token | Fallback uploader for inline compressed photos & small files (`≤ 600 KB` raw / `≤ 900 KB` base64) if Firestore rules block direct client writes. |
| `profile` | Firebase ID token | Fallback saver for owner's `name`, `pronouns`, `status`, and `bio` if Firestore rules block those fields. |

---

## 5. How Each Key Feature Works

### Persistent Login & Reconnection
- **Why users previously got logged out/flashed:** HTML started on `#login-screen`, and `openAccount()` waited for a live Firestore `getDoc()` — throwing offline users into `"claim"` (which has a **Sign out** button).
- **How it works now:**
  - `vendor-entry.js` explicitly configures `initializeAuth(app, { persistence: [indexedDBLocalPersistence, browserLocalPersistence] })`.
  - `localStorage` caches `usonly.lastProfile` so returning users open straight into `#chat-screen` with no login flash.
  - Transient offline errors stay on `#chat-screen` showing `Reconnecting…` instead of kicking the user out.
  - `openAccount()` is idempotent per `user.uid`, and PeerJS reconnects on `visibilitychange` and `online`.

### WhatsApp-Style Background Notifications & Grey Double Ticks
- Message pushes are **data-only** (`priority: "high"`), so Android invokes `UsOnlyFirebaseMessagingService.onMessageReceived()` even when minimized, locked, or closed.
- Inside `onMessageReceived()`:
  1. Ensures `usonly_messages` notification channel exists natively (high importance, sound, vibration).
  2. If `!MainActivity.isInForeground`, displays the OS notification (tap opens that sender's chat).
  3. Sends `ack_delivered` synchronously to Vercel (holds wake lock until sent) → sets `deliveredAt` → sender sees **grey `✓✓`** immediately.
- Once the recipient actually opens and views the bubble in the focused chat, `markVisible()` writes `seenAt` → **blue `✓✓`**.
- **Privacy setting:** **Settings → Chats → Send read receipts** disables writing `seenAt`.

### WhatsApp-Style Calling (Voice & Video)
- **Incoming call alert:** `UsOnlyFirebaseMessagingService` posts a `CATEGORY_CALL` notification on `usonly_calls` with insistent ringtone, vibration, `fullScreenIntent`, **Accept**, and **Decline** (skipped if `MainActivity.isInForeground` to prevent double-ringing).
- **Wake-and-retry calling:** Calling a sleeping phone sends the FCM wake push immediately, **does not abort on `peer-unavailable`**, retries every 2.2s, and watches `profiles/{contact}` so the caller immediately re-dials the callee's fresh `peerId` once their phone wakes up.
- **UI & Audio controls:**
  - Dark gradient + blurred caller photo backdrop (`#call-backdrop-img`) or monogram initial (`#call-avatar-initial`).
  - Transparent 1×1 SVG `poster` + hidden `<video>` until connected eliminates Android WebView's default giant play icon.
  - Tap PiP preview window to swap full-screen self camera ↔ remote video (auto-reverts when camera turns off).
  - Native **Speaker / Earpiece toggle** via `UsOnlyAudioPlugin.java` (Android 12+ `setCommunicationDevice` / legacy `setSpeakerphoneOn`). Voice defaults to earpiece; video defaults to loudspeaker (customizable in Settings).

### In-App Camera, Media Preview & Flexible Image Viewer
- **Camera button** in the composer opens `#inapp-camera-modal` (`getUserMedia` + `canvas` + `MediaRecorder`) with **VIDEO | PHOTO** tabs, live recording timer (`● 00:00`), camera flip, torch toggle (when supported), and gallery shortcut. Falls back to `<input capture>` if WebView denies direct camera access.
- **Media Preview & Caption Modal** (`#media-preview-modal`) shows image/video/file preview, file size, live `%` progress bar, optional caption, Cancel, and Send.
- **Uncropped viewing:** Both `#dp-viewer-img` and `.chat-media-img` use `width: auto; height: auto; object-fit: contain;` so portrait, landscape, and square images display completely uncropped on all screen sizes.
- **Download button (`⬇ Download`)** appears on every image, video, and file bubble.

### Contact Profile Page, Personal Profile & Settings
- Tapping the other user's name/status in the chat header opens `#contact-profile-modal`: avatar (tap to zoom), name/nickname, `@username` + Copy, pronouns badge, status pill, bio card, Voice/Video call shortcuts, and **Set / Edit private nickname** (moved off the chat header bar).
- **My Profile** (`#profile-modal`) edits display name, photo, **pronouns** (≤24), **status** (≤60), and **bio** (≤160).
- **Settings** (`#settings-modal`, persisted in `localStorage` under `usonly.settings`): message sounds, call cues, OS notification settings shortcut, Android 14+ full-screen call permission shortcut, refresh push registration, read receipts toggle, keep keyboard open toggle, default voice/video speaker toggles, mirror front camera toggle, Edit Profile, Copy `@username`, and **Sign out** (removed from main top bar).

---

## 6. Current Free-Tier Media Limits (Zero Extra Setup)

| Media Type | Works Offline / 5G? | Max Size Today | Storage Used |
| --- | --- | --- | --- |
| **Photos** | Yes | Any size (auto-compressed to ~150–400 KB) | Firestore (`directMessages.mediaData`) |
| **PDFs / Docs / Files** | Yes | **600 KB** raw (~800 KB base64) | Firestore (`directMessages.mediaData`) |
| **Videos (offline / 5G)** | Yes | **600 KB** raw (~2–3s normal 720p video) | Firestore (`directMessages.mediaData`) |
| **Videos (live P2P)** | Only if both apps open & NAT allows | **20 MB** | None (WebRTC DataChannel, 15-min in-app expiry) |

**Why not Vercel or Firebase Cloud Functions for 20 MB videos?**
- Firestore document hard cap = **1 MiB**.
- Vercel Hobby request body limit = **4.5 MB** and no persistent disk storage.
- Firebase Cloud Functions v2 + Cloud Storage (`our-app/functions/index.js`) requires **Blaze billing**.

---

## 7. Tomorrow's Plan: 20 MB Videos With 15-Min Auto-Delete ($0 Free Tier)

Use **Supabase Storage Free Tier** (1 GB storage free, 50 MB max file size, **no credit card required**):

1. Create a free project at https://supabase.com/ → **Storage → New bucket** → name it **`onlyus-media`** (keep **Public bucket OFF**).
2. Add two env vars to **Vercel (`usonly-notify` → Settings → Environment Variables)**:
   - `SUPABASE_URL`
   - `SUPABASE_SERVICE_ROLE_KEY` *(never commit or paste in chat)*
3. Add two handlers to `usonly-notify/api/notify.js`:
   - `media_upload_url`: verifies Firebase ID token, checks size ≤ 20 MiB, cleans up expired objects (`expiresAt <= now`), returns a one-time **Supabase signed upload URL** (`PUT` directly from phone → Supabase, bypassing Vercel's 4.5 MB limit!).
   - `media_complete`: generates a **15-minute signed download URL** (`expiresIn: 900`), writes the `directMessages` doc with `mediaUrl`, `storagePath`, `expiresAt: now + 15 min`, and triggers the push notification.
4. Update `our-app/www/app.js` to upload large videos/files via XHR `PUT` to that signed URL with the live `%` progress bar (works offline & on 5G/4G!).
5. Optional: add a free scheduled ping (e.g., GitHub Actions cron every 15 min) hitting a cleanup endpoint so expired bucket objects are physically deleted even during quiet periods.

---

## 8. Common Commands

### Run Automated Tests (Web/Logic)
```powershell
cd our-app
npm test
```

### Rebuild `vendor.js` (only when changing Firebase / PeerJS imports)
```powershell
cd our-app
npm run bundle
```

### Local Web Preview
```powershell
python -m http.server 8124 --bind 127.0.0.1 --directory our-app/www
# Open http://127.0.0.1:8124 (press Ctrl+Shift+R to hard refresh)
```

### Copy Web Changes & Build `onlyus.apk`
```powershell
cd our-app
npx cap copy android
$env:JAVA_HOME="C:\Program Files\Android\Android Studio\jbr"
cd android
.\gradlew.bat :app:packageDebug :app:exportOnlyUsApk --offline
# Output: our-app\android\app\build\outputs\apk\onlyus\onlyus.apk
```
*(Always verify the APK is ~7.8 MB and never mutate `packageDebug`'s output file in place — `exportOnlyUsApk` safely copies it into its own `apk/onlyus/` folder.)*

### Deploy `usonly-notify` to Vercel (Free Tier)
```powershell
cd usonly-notify
npx --yes vercel --prod --yes
# Live URL: https://usonly-notify.vercel.app/api/notify
```

---

## 9. Important Reminders / Gotchas
- **Android 14+ full-screen calls:** Enable **Full-screen notifications** for UsOnly in phone settings if a locked incoming call appears only as a heads-up alert (shortcut available in **Settings → Full-screen call permission**).
- **Keep `firestore.rules` in sync:** After publishing updates, clients write `deliveredAt`, `mediaData`, `caption`, `pronouns`, `bio`, and `status` directly without needing the Vercel fallback.
- **Secrets stay out of git:** `our-app/www/config.js`, `our-app/android/app/google-services.json`, service accounts, and `.apk` files are all gitignored.
- **Vercel 2FA:** Recommended at https://vercel.com/account/settings/authentication?setup=authenticator.
