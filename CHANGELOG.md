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
