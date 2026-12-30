<img src="our-app/www/logo.png" width="84" alt="UsOnly">

# UsOnly

UsOnly is a one-to-one messaging and calling app for the web and Android. Find someone by @username, set a nickname only you can see, and switch between chat and voice or video calls.

## Version 1.0.3

[Download the Android APK](https://github.com/vivekdhatra-cyber/UsOnly/releases/download/v1.0.3/onlyus.apk) · [Release notes](https://github.com/vivekdhatra-cyber/UsOnly/releases/tag/v1.0.3) · [Architecture guide](ARCHITECTURE.md)

The Android download is a debug-signed test build for Android 8 or newer. Use test accounts and non-sensitive content. New accounts start with an empty chat list. Search for a full @username and send the first message to start a conversation. Firestore blocks directory listings, while signed-in users can still read individual profiles by known ID. Messages are stored in Firestore. The app does not provide end-to-end encrypted messaging.

- One check means sent. Two blue checks mean the message appeared in the recipient’s focused chat.
- Calls include mute, camera switching, a timer and sound cues.
- With the media service configured, photos and videos up to 20 MiB expire after one hour. Deletion runs separately and can be delayed. Saved copies cannot be recalled.

## Run locally

1. Install Node.js 22 or newer and run the commands below from the repository root.

   ```sh
   cd our-app
   npm ci
   npm test
   ```

2. Copy `config.example.js` to `www/config.js`. Enter your Firebase web app settings and notification endpoint. Enable email/password authentication and configure Firestore using [the setup guide](our-app/MULTIUSER.md).
3. From `our-app`, run `python -m http.server 8124 --bind 127.0.0.1 --directory www` and open http://127.0.0.1:8124. The browser needs internet access for the Firebase and PeerJS services. Run `npm run bundle` to rebuild the local SDK bundle after changing SDK versions.
4. To build Android, add your own `android/app/google-services.json` for `com.usonly.app`, run `npx cap sync android` and open `android` in Android Studio. Build the debug APK using Gradle task `:app:assembleDebug`.

## Services and testing

The notification endpoint lives in `usonly-notify/api`. Keep Firebase Admin credentials on the server. Media upload and cleanup functions live in `our-app/functions`. See [deployment and testing](our-app/MULTIUSER.md) before connecting real accounts.

The included tests simulate multiple users, receipts, attachment access and cleanup. Cloud deployment, physical-device calls and background notifications require separate verification.
