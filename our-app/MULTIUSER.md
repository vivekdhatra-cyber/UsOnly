# UsOnly multi-user rollout

This version supports one-to-one conversations. Members can find one another by exact username. The app loads only the current profile and existing chat partners until a search. Profiles expose a chosen display name, photo, account ID and call routing ID. First launch opens registration. Returning users sign in with email and password. Existing accounts choose a permanent @username once before appearing in search. Handles are lowercase, 3–24 ASCII letters, digits or underscores. In a conversation, the pencil opens a private nickname editor. Clear the field to remove a nickname. Old photos and unaddressed messages are left in their original collections.

## Before inviting users

1. Review the current Firebase project and save its existing rules. Test in a staging project first. The included firestore.rules denies access to all unspecified collections, including the legacy users and messages collections. Earlier app builds will lose access when these rules are published. Merge any unrelated project rules deliberately.
2. Enable email/password authentication and publish the reviewed rules in Firebase Console. From our-app, an authenticated Firebase CLI can also run `firebase deploy --only firestore:rules --project YOUR_PROJECT_ID` after review.
3. Deploy the updated usonly-notify project in Vercel with FIREBASE_SERVICE_ACCOUNT for the same Firebase project. Keep this secret server-side. Update NOTIFY_SERVER_URL in www/config.js if using a staging URL. Only the most recently registered Android device per account receives push notifications.
4. Run `node multiuser.test.cjs` from our-app for simulated UI checks. Sync web changes with `npx cap copy android` and rebuild Android. Upgrade all clients together.
5. Use three separate browser profiles with three test accounts. Set names using the profile icon. Send A to B and A to C messages. Verify duplicate usernames fail, and B cannot read profiles/A/nicknames/C using the actual account IDs. Check B cannot read the A/C document in the Firebase Rules Playground. Check each user can only write their own profile, no client can read devices, and forged sender IDs fail. Call A from B while A has C open. Confirm B appears on the incoming call and C stays selected after hangup. On Android verify delivery and sign-out with test devices.

The desktop preview uses real Firebase by default. Do not enter private data before checking deployed rules. This build loads the signed-in account’s message history and subscribes to individual profiles for those conversations. Unread counts rebuild from receipts. For a larger public launch add pagination, abuse controls, and retention limits for call invites.

## One-hour media and read receipts

A single check means sent and unseen. Two blue checks mean the message bubble was visible in the recipient's focused chat. This does not prove a photo was opened or a video was played. Only the recipient can add seenAt. Test denied sender writes and unrelated field edits in the Rules Playground before rollout.

The paperclip accepts JPEG, PNG, WebP, MP4 and WebM up to 20 MiB. The server checks file signatures, not codec compatibility. Text and profile pictures do not expire. There are no public download links. A message's expiry is calculated on the server after upload. The server rejects new downloads at the cutoff. The minute-based cleanup job deletes objects and message records, then removes its queue entries. Delays or failures can extend physical retention. An upload interrupted before publication has a five-minute cleanup deadline. Copies already captured by a recipient cannot be recalled.

### Deployment

1. Use a staging project with billing for Cloud Functions, Cloud Scheduler and Storage. Create a dedicated private Google Cloud Storage bucket for the staging project. Enable uniform bucket-level access and enforced public access prevention. Use no versioning, retention policy, default hold, soft delete, replication or backup. Keep other buckets unchanged. Never grant clients direct bucket access.
2. Grant the functions runtime service account bucket metadata read and object create, read and delete for that bucket, plus Firestore access. Set CHAT_MEDIA_BUCKET in functions/.env.<project-id> to the bucket name without gs://. Use an isolated bucket per environment.
3. In our-app/functions run npm install. From our-app deploy the reviewed Firestore rules and the chat-media codebase with firebase deploy --only firestore:rules,functions:chat-media --project <project-id>. Check that chatMedia is reachable for Firebase bearer authentication and clearExpiredMedia is scheduled every minute. Use the matching Firebase configuration in www/app.js. The endpoint defaults to us-central1.
4. Run node multiuser.test.cjs and node media.test.cjs from our-app. These use mocks. With staging accounts verify upload, cross-account denial, expiry and actual bucket deletion with both clients offline. Monitor failed jobs and overdue mediaExpiry records. Set budget alerts and add per-account abuse controls before broad rollout.

