import { initializeApp } from "./vendor.js";
import { getAuth, initializeAuth, indexedDBLocalPersistence, browserLocalPersistence, createUserWithEmailAndPassword, signInWithEmailAndPassword, onAuthStateChanged, signOut } from "./vendor.js";
import { getFirestore, collection, addDoc, query, where, updateDoc, runTransaction, getDoc, deleteDoc, onSnapshot, serverTimestamp, doc, setDoc } from "./vendor.js";
import { Peer } from "./vendor.js";

import { firebaseConfig, NOTIFY_SERVER_URL } from "./config.js";

const app = initializeApp(firebaseConfig);
const auth = typeof initializeAuth === "function"
  ? (() => {
      try {
        return initializeAuth(app, {
          persistence: [indexedDBLocalPersistence, browserLocalPersistence]
        });
      } catch {
        return getAuth(app);
      }
    })()
  : getAuth(app);
const db = getFirestore(app);
const nativeBridge = () => window.Capacitor?.Plugins?.UsOnlyAudio || null;
const LAST_PROFILE_KEY = "usonly.lastProfile";
function readCachedProfile() {
  try { return JSON.parse(localStorage.getItem(LAST_PROFILE_KEY) || "null"); } catch { return null; }
}
function writeCachedProfile(uid, profile) {
  try {
    localStorage.setItem(LAST_PROFILE_KEY, JSON.stringify({
      uid,
      username: profile?.username || "",
      name: profile?.name || ""
    }));
  } catch {}
}
function clearCachedProfile() {
  try { localStorage.removeItem(LAST_PROFILE_KEY); } catch {}
}
let activeUid = null, pendingCallAction = null, pendingOpenChatUid = null;

// UI Elements
const loginScreen = document.getElementById("login-screen");
const chatScreen = document.getElementById("chat-screen");
const emailInput = document.getElementById("email");
const passwordInput = document.getElementById("password");
const loginBtn = document.getElementById("login-btn");
const loginError = document.getElementById("login-error");
const logoutBtn = document.getElementById("logout-btn");
const messagesDiv = document.getElementById("messages");
const messageForm = document.getElementById("message-form");
const messageInput = document.getElementById("message-input");
const partnerStatus = document.getElementById("partner-status");

// Call Elements
const voiceCallBtn = document.getElementById("voice-call-btn");
const videoCallBtn = document.getElementById("video-call-btn");
const callOverlay = document.getElementById("call-overlay");
const callStatus = document.getElementById("call-status");
const remoteVideo = document.getElementById("remote-video");
const localVideo = document.getElementById("local-video");
const acceptCallBtn = document.getElementById("accept-call-btn");
const endCallBtn = document.getElementById("end-call-btn");

let currentUser = null;
let partnerUid = null;
let partnerPeerId = null;
let peer = null;


let pushListenersAdded = false;
let myFcmToken = null;

const byId = id => document.getElementById(id);
const username = byId("username");
const switchMode = byId("signup");
let mode, pendingName = "", authVersion = 0;
const normalize = value => value.trim().replace(/^@/, "").toLowerCase();
const validHandle = value => /^[a-z0-9_]{3,24}$/.test(value);

function showMode(next) {
  mode = next;
  const claim = mode === "claim", login = mode === "login";
  username.classList.toggle("hidden", login);
  emailInput.disabled = passwordInput.disabled = claim;
  emailInput.classList.toggle("hidden", claim);
  passwordInput.classList.toggle("hidden", claim);
  passwordInput.autocomplete = login ? "current-password" : "new-password";
  byId("auth-title").textContent = claim ? "Choose your username" : login ? "Welcome back" : "Create your account";
  byId("handle-help").classList.toggle("hidden", login);
  loginBtn.textContent = claim ? "Save username" : login ? "Sign in" : "Create account";
  switchMode.textContent = claim ? "Sign out" : login ? "Create an account" : "Already registered? Sign in";
  loginError.textContent = "";
}
function busy(value) {
  loginBtn.disabled = switchMode.disabled = value;
}
showMode(localStorage.getItem("usonly.registered") ? "login" : "register");
switchMode.onclick = () => {
  if (mode === "claim") return signOut(auth);
  showMode(mode === "login" ? "register" : "login");
};

async function claimUsername(uid, handle) {
  const profile = doc(db,"profiles",uid);
  const index = doc(db,"usernames",handle);
  await runTransaction(db, async tx => {
    const existing = await tx.get(profile);
    if (existing.data()?.username) return;
    if ((await tx.get(index)).exists()) throw new Error("taken");
    tx.set(index,{uid});
    tx.set(profile,{username:handle},{merge:true});
  });
}

async function openAccount(user, desired) {
  if (activeUid === user.uid && currentUser?.uid === user.uid && !desired) return;
  const version = ++authVersion;
  busy(true);
  const cached = readCachedProfile();
  const hasCached = cached?.uid === user.uid && !!cached.username;
  if (hasCached && !desired) {
    currentUser = user;
    activeUid = user.uid;
    people.set(user.uid, { username: cached.username, name: cached.name || "" });
    loginScreen.classList.add("hidden");
    chatScreen.classList.remove("hidden");
    initChat();
    initCalling();
    initPushNotifications();
    consumePendingNativeAction();
    busy(false);
    try {
      const profile = await getDoc(doc(db, "profiles", user.uid));
      if (version !== authVersion || currentUser?.uid !== user.uid) return;
      if (profile.data()?.username) {
        writeCachedProfile(user.uid, profile.data());
      } else {
        clearCachedProfile();
        resetAccount();
        showMode("claim");
        loginScreen.classList.remove("hidden");
        chatScreen.classList.add("hidden");
      }
    } catch {
      // Keep the user signed in with their cached profile when reconnecting offline.
      if (currentUser?.uid === user.uid) {
        byId("sync-error").textContent = "Reconnecting…";
      }
    }
    return;
  }
  try {
    const profile = await getDoc(doc(db,"profiles",user.uid));
    if (version !== authVersion) return;
    const data = profile.data();
    if (!data?.username) {
      showMode("claim");
      if (!desired) return;
      await claimUsername(user.uid,desired);
      writeCachedProfile(user.uid, { username: desired, name: "" });
    } else {
      writeCachedProfile(user.uid, data);
    }
    if (version !== authVersion) return;
    currentUser = user;
    activeUid = user.uid;
    localStorage.setItem("usonly.registered","1");
    username.value = "";
    loginScreen.classList.add("hidden");
    chatScreen.classList.remove("hidden");
    initChat();
    initCalling();
    initPushNotifications();
    consumePendingNativeAction();
  } catch (error) {
    if (version !== authVersion) return;
    if (error.message === "taken") {
      showMode("claim");
      loginError.textContent = "That username is taken. Try another.";
    } else if (error.code === "permission-denied") {
      showMode("claim");
      loginError.textContent = "You’re signed in, but the server blocked profile setup. Retry after the access rules are updated.";
    } else {
      showMode("claim");
      loginError.textContent = "Could not sync your profile. Check your connection and retry.";
    }
  } finally {
    if (version === authVersion) busy(false);
  }
}

byId("auth-form").onsubmit = async event => {
  event.preventDefault();
  if (loginBtn.disabled) return;
  const handle = normalize(username.value);
  loginError.textContent = "";
  if (mode !== "login" && !validHandle(handle)) {
    loginError.textContent = "Use 3–24 letters (a–z), numbers or underscores.";
    return;
  }
  if (mode === "claim") return openAccount(auth.currentUser,handle);
  busy(true);
  try {
    if (mode === "register") {
      pendingName = handle;
      await createUserWithEmailAndPassword(auth,emailInput.value.trim(),passwordInput.value);
    } else {
      await signInWithEmailAndPassword(auth,emailInput.value.trim(),passwordInput.value);
    }
  } catch (error) {
    pendingName = "";
    busy(false);
    const errors = {
      "auth/weak-password":"Choose a stronger password with at least six characters.",
      "auth/invalid-email":"Enter a valid email address.",
      "auth/operation-not-allowed":"Email registration is disabled on the server.",
      "auth/network-request-failed":"Check your internet connection and try again.",
      "auth/too-many-requests":"Too many attempts. Try again later.",
      "auth/email-already-in-use":"This email is registered. Sign in to finish your profile."
    };
    if (error.code === "auth/email-already-in-use") showMode("login");
    loginError.textContent = errors[error.code] || (mode === "login" ? "Check your email and password." : "Could not register. Check your email or sign in.");
  }
};

logoutBtn.onclick = async () => {
  clearCachedProfile();
  if (myFcmToken && currentUser) {
    deleteDoc(doc(db,"devices",currentUser.uid)).catch(console.warn);
  }
  await signOut(auth);
};

// Immediately reveal the chat shell for returning users to avoid flashing the login screen on restart.
if (readCachedProfile()?.username) {
  loginScreen.classList.add("hidden");
  chatScreen.classList.remove("hidden");
}

// 2. Auth State Check
onAuthStateChanged(auth, (user) => {
  if (currentUser && currentUser.uid !== user?.uid) resetAccount();
  if (user) {
    passwordInput.value = "";
    const desired = pendingName;
    pendingName = "";
    openAccount(user,desired);
  } else {
    ++authVersion;
    clearCachedProfile();
    busy(false);
    showMode(localStorage.getItem("usonly.registered") ? "login" : "register");
    loginScreen.classList.remove("hidden");
    chatScreen.classList.add("hidden");
  }
});

function resetAccount() {
    finish(session);
    clearLookup();
    for (const stop of profileWatches.values()) stop();
    profileWatches.clear();
    unsubscribeMessages?.();
    peer?.destroy();
    peer = null;
    activeUid = null;
    pendingCallAction = null;
    pendingOpenChatUid = null;
    clearTimeout(expiryTimer);
    activeUpload?.abort();
    activeUpload = selection = null;
    closeMediaPreview();
    closeInAppCamera();
    for (const items of localMediaThreads.values()) {
      for (const item of items) if (item.blobUrl) try { URL.revokeObjectURL(item.blobUrl); } catch {}
    }
    localMediaThreads.clear();
    mediaStatus.textContent = "";
    attachBtn.disabled = false;
    for (const [id,row] of bubbles) clearBubble(id,row);
    messagesDiv.replaceChildren();
    people.clear();
    threads.clear();
    unread.clear();
    search.value = messageInput.value = nameField.value = "";
    byId("people").replaceChildren();
    byId("my-handle").textContent = "";
    unsubscribeNames?.();
    nicknames.clear();
    nickname.value = "";
    editor.close();
    profileModal.classList.add("hidden");
    settingsModal?.classList.add("hidden");
    contactProfileModal?.classList.add("hidden");
    scrollBottomBtn?.classList.add("hidden");
    closeDpViewer();
    setAvatarUI(myAvatarThumb,myAvatarFallback,"");
    setAvatarUI(profilePreviewImg,profilePreviewFallback,"");
    currentUser = null;
    partnerUid = null;
    partnerPeerId = null;
    byId("dp-viewer-img").removeAttribute("src");
    byId("call-title").textContent = "";
    setCallAvatar("", "");
    renderHeader();
}

// 2.5 Push Notifications Setup (Capacitor + FCM + Vercel)
async function saveFcmToken(tokenValue) {
  if (!currentUser || !tokenValue) return;
  try {
    await setDoc(
      doc(db, "devices", currentUser.uid),
      { fcmToken: tokenValue },
      { merge: true }
    );
  } catch (err) {
    console.error("FCM token save error:", err);
  }
}

async function initPushNotifications() {
  const PushNotifications = window.Capacitor?.Plugins?.PushNotifications;
  if (!PushNotifications) {
    // Browser mein chal raha hai, Android app mein nahi
    return;
  }

  try {
    if (!pushListenersAdded) {
      pushListenersAdded = true;

      // Android Notification Channels (Messages aur Calls ke liye)
      await PushNotifications.createChannel({
        id: "usonly_messages",
        name: "Messages",
        description: "Chat message notifications",
        importance: 4,
        visibility: 1,
        sound: "default",
        vibration: true
      });

      await PushNotifications.createChannel({
        id: "usonly_calls",
        name: "Incoming Calls",
        description: "Voice and video call alerts",
        importance: 5,
        visibility: 1,
        sound: "default",
        vibration: true
      });

      PushNotifications.addListener("registration", async (token) => {
        myFcmToken = token.value;
        await saveFcmToken(token.value);
      });

      PushNotifications.addListener("registrationError", (err) => {
        console.error("Push registration error:", err);
      });

      PushNotifications.addListener("pushNotificationReceived", (notification) => {
        console.log("Foreground notification:", notification);
      });

      PushNotifications.addListener("pushNotificationActionPerformed", (action) => {
        const data = action?.notification?.data;
        if (data?.type === "message" && data.senderUid) {
          openChatByUid(data.senderUid);
        } else if (data?.type === "call") {
          handleNativeCallAction({ ...data, action: "ring", autoAccept: false });
        }
      });
    }

    bindNativeCallListener();

    if (myFcmToken) {
      await saveFcmToken(myFcmToken);
    }

    let perm = await PushNotifications.checkPermissions();
    if (perm.receive === "prompt" || perm.receive === "prompt-with-rationale") {
      perm = await PushNotifications.requestPermissions();
    }

    if (perm.receive === "granted") {
      await PushNotifications.register();
    }
  } catch (err) {
    console.error("Push setup error:", err);
  }
}

async function sendPushNotification({ type, receiverUid, eventId }) {
  if (!currentUser || !receiverUid) return;
  try {
    const idToken = await currentUser.getIdToken();
    const response = await fetch(NOTIFY_SERVER_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${idToken}`
      },
      body: JSON.stringify({
        receiverUid, type, eventId
      })
    });
    if (!response.ok) console.warn("Notification service returned", response.status);
  } catch (err) {
    console.error("Notification send error:", err);
  }
}

// 3. Real-Time Chat
const people = new Map(), threads = new Map(), unread = new Map();

byId("account-actions").append(byId("settings-btn"), byId("profile-btn"));
const SETTINGS_KEY = "usonly.settings";
const defaultSettings = {
  soundEnabled: true,
  callCuesEnabled: true,
  sendReadReceipts: true,
  keepKeyboardOpen: true,
  voiceSpeakerDefault: false,
  videoSpeakerDefault: true,
  mirrorSelfCam: true
};
function loadSettings() {
  try { return { ...defaultSettings, ...JSON.parse(localStorage.getItem(SETTINGS_KEY) || "{}") }; }
  catch { return { ...defaultSettings }; }
}
const settings = loadSettings();
function saveSettings() {
  try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); } catch {}
}
const settingsModal = byId("settings-modal");
const settingsStatus = byId("settings-status");
const scrollBottomBtn = byId("scroll-bottom-btn");
const sendBtn = byId("send-btn");
const formatTime = ms => {
  try { return new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }); }
  catch { return ""; }
};
async function copyMyHandle(statusEl) {
  const handle = currentUser ? handleOf(currentUser.uid) : "";
  if (!handle || handle === "@") return;
  try {
    if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(handle);
    else {
      const tmp = document.createElement("input");
      tmp.value = handle;
      document.body.append(tmp);
      tmp.select();
      document.execCommand?.("copy");
      tmp.remove();
    }
    if (statusEl) statusEl.textContent = "Copied " + handle;
  } catch {
    if (statusEl) statusEl.textContent = handle;
  }
}
function syncSettingsUI() {
  const map = {
    "set-sound": "soundEnabled",
    "set-call-cues": "callCuesEnabled",
    "set-read-receipts": "sendReadReceipts",
    "set-keep-keyboard": "keepKeyboardOpen",
    "set-voice-speaker": "voiceSpeakerDefault",
    "set-video-speaker": "videoSpeakerDefault",
    "set-mirror-cam": "mirrorSelfCam"
  };
  for (const [id, key] of Object.entries(map)) {
    const el = byId(id);
    if (el) el.checked = !!settings[key];
  }
  const handleEl = byId("settings-handle");
  if (handleEl && currentUser) handleEl.textContent = handleOf(currentUser.uid);
}
for (const [id, key] of [
  ["set-sound", "soundEnabled"],
  ["set-call-cues", "callCuesEnabled"],
  ["set-read-receipts", "sendReadReceipts"],
  ["set-keep-keyboard", "keepKeyboardOpen"],
  ["set-voice-speaker", "voiceSpeakerDefault"],
  ["set-video-speaker", "videoSpeakerDefault"],
  ["set-mirror-cam", "mirrorSelfCam"]
]) {
  const el = byId(id);
  if (el) el.onchange = () => {
    settings[key] = !!el.checked;
    saveSettings();
    if (key === "mirrorSelfCam" && session) renderControls(session);
  };
}
if (byId("settings-btn") && settingsModal) {
  byId("settings-btn").onclick = () => {
    syncSettingsUI();
    if (settingsStatus) settingsStatus.textContent = "";
    settingsModal.classList.remove("hidden");
  };
  byId("close-settings-btn").onclick = () => settingsModal.classList.add("hidden");
  settingsModal.addEventListener("click", e => { if (e.target === settingsModal) settingsModal.classList.add("hidden"); });
  byId("open-notif-settings").onclick = () => {
    const bridge = nativeBridge();
    if (bridge?.openNotificationSettings) bridge.openNotificationSettings().catch(() => {});
    else if (settingsStatus) settingsStatus.textContent = "Available in the Android app.";
  };
  byId("open-fullscreen-settings").onclick = () => {
    const bridge = nativeBridge();
    if (bridge?.openFullScreenSettings) bridge.openFullScreenSettings().catch(() => {});
    else if (settingsStatus) settingsStatus.textContent = "Available in the Android app.";
  };
  byId("refresh-push-btn").onclick = async () => {
    if (settingsStatus) settingsStatus.textContent = "Refreshing push registration…";
    await initPushNotifications();
    if (settingsStatus) settingsStatus.textContent = myFcmToken ? "Push notifications active." : "Allow notification permission on your phone.";
  };
  byId("settings-edit-profile").onclick = () => {
    settingsModal.classList.add("hidden");
    profileBtn.click();
  };
  byId("settings-copy-handle").onclick = () => copyMyHandle(settingsStatus);
  byId("settings-logout-btn").onclick = () => {
    settingsModal.classList.add("hidden");
    logoutBtn.onclick();
  };
}
if (byId("copy-handle-btn")) {
  byId("copy-handle-btn").onclick = () => copyMyHandle(dpStatus);
}
if (scrollBottomBtn) {
  scrollBottomBtn.onclick = () => {
    messagesDiv.scrollTop = messagesDiv.scrollHeight;
    scrollBottomBtn.classList.add("hidden");
  };
}
// Keep Android soft keyboard open when tapping the Send button
if (sendBtn) {
  const keepFocus = e => { if (settings.keepKeyboardOpen) e.preventDefault(); };
  sendBtn.addEventListener("pointerdown", keepFocus);
  sendBtn.addEventListener("mousedown", keepFocus);
}
const search = byId("search");
const nameField = byId("display-name");
const status = byId("directory-status");
const nicknames = new Map();
let unsubscribeNames;
const handleOf = uid => "@" + (people.get(uid)?.username || "");
const label = uid => nicknames.get(uid) || people.get(uid)?.name || handleOf(uid);
const editor = byId("nickname-dialog"), nickname = byId("nickname");
byId("edit-nickname").onclick = () => {
  if (!partnerUid) return;
  byId("nickname-for").textContent = handleOf(partnerUid);
  nickname.value = nicknames.get(partnerUid) || "";
  byId("nickname-error").textContent = "";
  editor.showModal();
  nickname.focus();
};
byId("cancel-nickname").onclick = () => editor.close();
byId("nickname-form").onsubmit = async event => {
  event.preventDefault();
  const owner = currentUser.uid, target = partnerUid;
  const ref = doc(db,"profiles",owner,"nicknames",target);
  const value = nickname.value.trim();
  const button = byId("save-nickname");
  button.disabled = true;
  try {
    if (value) await setDoc(ref,{value});
    else await deleteDoc(ref);
    if (currentUser?.uid === owner && partnerUid === target) editor.close();
  } catch {
    byId("nickname-error").textContent = "Could not save nickname. Please try again.";
  } finally { button.disabled = false; }
};

const photo = uid => {
  const url = people.get(uid)?.photoURL;
  return typeof url === "string" && url.startsWith("data:image/jpeg;base64,") ? url : "";
};

function renderPeople() {
  const list = byId("people");
  list.replaceChildren();
  const term = search.value.trim().toLowerCase();
  const ids = resultId ? [resultId] : [...threads.keys()].filter(id => hasChat(id) && id !== currentUser.uid && people.get(id)?.username &&
    (label(id) + " " + handleOf(id) + " " + (people.get(id)?.name || "")).toLowerCase().includes(term));
  ids.sort((a,b) => (threads.get(b)?.at(-1)?.time || 0) - (threads.get(a)?.at(-1)?.time || 0)
    || label(a).localeCompare(label(b)));
  status.textContent = lookupStatus || (term ? "Press Find to look up a full @username." : ids.length ? "Chats · " + ids.length : "No chats yet. Find someone by their full @username to start.");
  for (const id of ids) {
    const row = document.createElement("button");
    row.className = "person";
    row.setAttribute("aria-current", String(id === partnerUid));
    const icon = document.createElement("span");
    icon.className = "initial";
    if (photo(id)) {
      const img = document.createElement("img");
      img.src = photo(id);
      img.alt = "";
      icon.append(img);
    } else icon.textContent = label(id).replace(/^@/,"").charAt(0).toUpperCase();
    const details = document.createElement("span");
    details.textContent = label(id);
    const preview = document.createElement("small");
    preview.textContent = label(id) !== handleOf(id) ? handleOf(id) : threads.get(id)?.at(-1)?.text || "Start a chat";
    details.append(preview);
    row.append(icon, details);
    if (unread.has(id)) {
      const badge = document.createElement("b");
      badge.textContent = unread.get(id);
      row.append(badge);
    }
    row.onclick = () => { selectContact(id); search.value = ""; clearLookup(); renderPeople(); };
    list.append(row);
  }
}

function selectContact(id) {
  if (session || (id && (!people.has(id) || id === currentUser.uid))) return;
  if (partnerUid !== id) messageInput.value = "";
  if (partnerUid && partnerUid !== id && !profileWatches.has(partnerUid) && partnerUid !== resultId) people.delete(partnerUid);
  partnerUid = id;
  unread.delete(id);
  chatScreen.classList.toggle("in-thread", !!id);
  byId("welcome").classList.toggle("hidden", !!id);
  byId("thread-header").classList.toggle("hidden", !id);
  messageForm.classList.toggle("hidden", !id);
  if (!id) scrollBottomBtn?.classList.add("hidden");
  renderHeader();
  renderPeople();
  renderMessages();
}
function renderHeader() {
  const connected = !!hasChat(partnerUid);
  for (const button of [voiceCallBtn, videoCallBtn, byId("attach-media")]) {
    button.classList.toggle("hidden", !connected);
  }
  byId("edit-nickname")?.classList.add("hidden");
  partnerPeerId = connected ? people.get(partnerUid)?.peerId || null : null;
  byId("contact-name").textContent = partnerUid ? label(partnerUid) : "";
  const p = partnerUid ? people.get(partnerUid) : null;
  const subParts = [];
  if (partnerUid && label(partnerUid) !== handleOf(partnerUid)) subParts.push(handleOf(partnerUid));
  if (p?.status) subParts.push(p.status);
  partnerStatus.textContent = subParts.join(" · ");
  setAvatarUI(partnerAvatarImg, partnerAvatarFallback, photo(partnerUid));
  if (contactProfileModal && !contactProfileModal.classList.contains("hidden")) {
    renderContactProfile();
  }
}
const mediaEndpoint = "https://us-central1-" + firebaseConfig.projectId + ".cloudfunctions.net/chatMedia";
const picker = byId("media-picker"), cameraPicker = byId("camera-picker");
const attachBtn = byId("attach-media"), cameraShareBtn = byId("camera-share-btn");
const mediaStatus = byId("media-status");
const mediaPreviewModal = byId("media-preview-modal");
const mediaPreviewImg = byId("media-preview-img");
const mediaPreviewVideo = byId("media-preview-video");
const mediaPreviewFile = byId("media-preview-file");
const mediaPreviewNote = byId("media-preview-note");
const mediaCaptionInput = byId("media-caption-input");
const mediaSendConfirmBtn = byId("media-send-confirm-btn");
const mediaProgressWrap = byId("media-upload-progress-wrap");
const mediaProgressBar = byId("media-upload-progress-bar");
let selection, expiryTimer, activeUpload, pendingPreview = null;
const VIDEO_MAX_BYTES = 20 * 1024 * 1024;
const P2P_VIDEO_TTL = 15 * 60 * 1000;
const bubbles = new Map(), marking = new Set(), markingDelivered = new Set();
const localMediaThreads = new Map();
const expired = item => item.expiresAt && item.expiresAt.toMillis() <= Date.now();

const formatBytes = bytes => {
  if (!bytes || bytes < 1024) return (bytes || 0) + " B";
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + " KB";
  return (bytes / (1024 * 1024)).toFixed(1) + " MB";
};

function triggerDownload(url, filename) {
  const a = document.createElement("a");
  a.href = url;
  a.download = filename || "usonly-media";
  document.body.append(a);
  a.click();
  a.remove();
}

function setPreviewProgress(pct, labelText) {
  if (mediaProgressWrap) mediaProgressWrap.classList.toggle("hidden", pct === null);
  if (mediaProgressBar && pct !== null) mediaProgressBar.style.width = Math.max(0, Math.min(100, pct)) + "%";
  if (labelText !== undefined && mediaPreviewNote) mediaPreviewNote.textContent = labelText;
}

function closeMediaPreview() {
  if (pendingPreview?.previewUrl) {
    try { URL.revokeObjectURL(pendingPreview.previewUrl); } catch {}
  }
  if (mediaPreviewVideo) {
    mediaPreviewVideo.pause?.();
    mediaPreviewVideo.removeAttribute("src");
    mediaPreviewVideo.load?.();
  }
  if (mediaPreviewImg) mediaPreviewImg.removeAttribute("src");
  pendingPreview = null;
  if (mediaCaptionInput) mediaCaptionInput.value = "";
  setPreviewProgress(null, "");
  mediaPreviewModal?.classList.add("hidden");
  if (mediaSendConfirmBtn) mediaSendConfirmBtn.disabled = false;
  if (attachBtn) attachBtn.disabled = false;
  if (cameraShareBtn) cameraShareBtn.disabled = false;
}

function openMediaPreview(file, target) {
  if (!file || !target) return;
  if (file.size > VIDEO_MAX_BYTES) {
    return alert("Maximum supported file/video size is 20 MB.");
  }
  closeMediaPreview();
  const isImage = file.type.startsWith("image/");
  const isVideo = file.type.startsWith("video/");
  const previewUrl = (isImage || isVideo) ? URL.createObjectURL(file) : null;
  pendingPreview = { file, user: target.user, recipient: target.recipient, isImage, isVideo, previewUrl };
  if (byId("media-preview-recipient")) byId("media-preview-recipient").textContent = "Send to " + handleOf(target.recipient);
  mediaPreviewImg?.classList.toggle("hidden", !isImage);
  mediaPreviewVideo?.classList.toggle("hidden", !isVideo);
  mediaPreviewFile?.classList.toggle("hidden", isImage || isVideo);
  if (isImage && mediaPreviewImg) mediaPreviewImg.src = previewUrl;
  else if (isVideo && mediaPreviewVideo) mediaPreviewVideo.src = previewUrl;
  else {
    if (byId("media-preview-filename")) byId("media-preview-filename").textContent = file.name || "File";
    if (byId("media-preview-filesize")) byId("media-preview-filesize").textContent = formatBytes(file.size);
  }
  const note = isImage
    ? formatBytes(file.size) + " · Photo compressed for instant delivery"
    : file.size > 600 * 1024
      ? formatBytes(file.size) + " · Auto-deletes after 15 min (direct P2P fallback when both online)"
      : formatBytes(file.size) + " · Ready to send";
  setPreviewProgress(null, note);
  mediaPreviewModal?.classList.remove("hidden");
}

function addLocalMediaMessage(otherUid, item) {
  if (!localMediaThreads.has(otherUid)) localMediaThreads.set(otherUid, []);
  localMediaThreads.get(otherUid).push(item);
  if (!threads.has(otherUid)) threads.set(otherUid, []);
  threads.get(otherUid).push(item);
  threads.get(otherUid).sort((a, b) => a.time - b.time);
  expireMedia();
  renderPeople();
  renderMessages();
}

function sendViaCloudXhr(url, token, file, onProgress) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", url, true);
    xhr.setRequestHeader("Authorization", "Bearer " + token);
    xhr.setRequestHeader("Content-Type", "application/octet-stream");
    xhr.upload.onprogress = e => {
      if (e.lengthComputable && onProgress) onProgress(Math.round((e.loaded / e.total) * 100));
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        try { resolve(JSON.parse(xhr.responseText)); }
        catch { reject(Error("Invalid server response.")); }
      } else {
        const err = Error(xhr.status === 415 ? "Unsupported format." : "Cloud upload unavailable.");
        err.status = xhr.status;
        reject(err);
      }
    };
    xhr.onerror = () => {
      const err = Error("Cloud upload unavailable.");
      err.status = 0;
      reject(err);
    };
    xhr.send(file);
  });
}

async function sendLargeFileP2P(file, recipient, caption, onProgress) {
  const targetPeerId = people.get(recipient)?.peerId;
  if (!peer?.open || !targetPeerId) {
    throw Error("20 MB cloud video storage isn't enabled on this Firebase Spark (free) project yet. Keep both phones open in chat to send up to 20 MB directly via P2P, or enable Firebase Blaze / Supabase Storage for offline 15-min video uploads.");
  }
  const transferId = "p2p_" + Date.now() + "_" + Math.random().toString(36).slice(2, 8);
  const fileName = (file.name || (file.type.startsWith("video/") ? "video.mp4" : "file")).slice(0, 80);
  const mime = file.type || "application/octet-stream";
  const buffer = await file.arrayBuffer();
  const chunkSize = 64 * 1024;
  const totalChunks = Math.ceil(buffer.byteLength / chunkSize);

  await new Promise((resolve, reject) => {
    const conn = peer.connect(targetPeerId, {
      reliable: true,
      metadata: {
        mediaTransfer: true,
        transferId,
        senderUid: currentUser.uid,
        fileName,
        mediaType: mime,
        size: buffer.byteLength,
        totalChunks,
        caption: caption || ""
      }
    });
    const timeout = setTimeout(() => { try { conn.close(); } catch {} reject(Error("Direct transfer timed out (" + formatBytes(file.size) + "). On mobile networks/offline phones, configure free cloud storage (Supabase) for up to 20 MB videos.")); }, 15000);
    conn.on("error", err => { clearTimeout(timeout); reject(err || Error("P2P transfer failed.")); });
    conn.on("open", async () => {
      clearTimeout(timeout);
      try {
        for (let i = 0; i < totalChunks; i++) {
          const slice = buffer.slice(i * chunkSize, Math.min(buffer.byteLength, (i + 1) * chunkSize));
          conn.send({ idx: i, data: slice });
          onProgress?.(Math.round(((i + 1) / totalChunks) * 100));
          if (i % 8 === 0) await new Promise(r => setTimeout(r, 8));
        }
        conn.send({ done: true });
        setTimeout(() => { try { conn.close(); } catch {} }, 1500);
        resolve();
      } catch (e) { reject(e); }
    });
  });

  const blob = new Blob([buffer], { type: mime });
  const blobUrl = URL.createObjectURL(blob);
  const expiresAt = { toMillis: () => Date.now() + P2P_VIDEO_TTL };
  addLocalMediaMessage(recipient, {
    id: transferId,
    senderId: currentUser.uid,
    members: [currentUser.uid, recipient],
    text: fileName,
    fileName,
    mediaType: mime,
    blobUrl,
    caption: caption || "",
    expiresAt,
    time: Date.now(),
    p2p: true
  });
}

function receiveP2pMedia(link) {
  const meta = link.metadata || {};
  if (!meta.senderUid || !meta.totalChunks || !hasChat(meta.senderUid)) {
    link.close();
    return;
  }
  const chunks = new Array(meta.totalChunks);
  let received = 0;
  const senderUid = meta.senderUid;
  mediaStatus.textContent = "Receiving " + (meta.fileName || "file") + "…";
  link.on("data", msg => {
    if (msg?.done) {
      mediaStatus.textContent = "";
      try {
        const blob = new Blob(chunks.filter(Boolean), { type: meta.mediaType || "application/octet-stream" });
        const blobUrl = URL.createObjectURL(blob);
        const expiresAt = { toMillis: () => Date.now() + P2P_VIDEO_TTL };
        addLocalMediaMessage(senderUid, {
          id: meta.transferId || ("p2p_in_" + Date.now()),
          senderId: senderUid,
          members: [senderUid, currentUser.uid],
          text: meta.fileName || "Media",
          fileName: meta.fileName || "Media",
          mediaType: meta.mediaType || "application/octet-stream",
          blobUrl,
          caption: meta.caption || "",
          expiresAt,
          time: Date.now(),
          p2p: true
        });
        if (settings.soundEnabled && !document.hidden) cue(740, 990);
      } catch {}
      try { link.close(); } catch {}
      return;
    }
    if (typeof msg?.idx === "number" && msg.data) {
      chunks[msg.idx] = msg.data;
      received++;
      const pct = Math.round((received / meta.totalChunks) * 100);
      mediaStatus.textContent = "Receiving " + (meta.fileName || "file") + "… " + pct + "%";
    }
  });
  link.on("close", () => { mediaStatus.textContent = ""; });
  link.on("error", () => { mediaStatus.textContent = ""; });
}

function compressChatImage(file, maxSide = 1080, quality = 0.78) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = e => {
      const img = new Image();
      img.onload = () => {
        const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(img.width * scale));
        canvas.height = Math.max(1, Math.round(img.height * scale));
        canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
        let url = canvas.toDataURL("image/jpeg", quality);
        if (url.length > 820000) url = canvas.toDataURL("image/jpeg", 0.6);
        if (url.length > 820000) {
          const smaller = document.createElement("canvas");
          smaller.width = Math.max(1, Math.round(canvas.width * 0.68));
          smaller.height = Math.max(1, Math.round(canvas.height * 0.68));
          smaller.getContext("2d").drawImage(canvas, 0, 0, smaller.width, smaller.height);
          url = smaller.toDataURL("image/jpeg", 0.62);
        }
        resolve(url);
      };
      img.onerror = () => reject(Error("Could not read this image."));
      img.src = e.target.result;
    };
    reader.onerror = () => reject(Error("Could not read this file."));
    reader.readAsDataURL(file);
  });
}

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = e => resolve(e.target.result);
    reader.onerror = () => reject(Error("Could not read this file."));
    reader.readAsDataURL(file);
  });
}

async function markDelivered(ids) {
  const fresh = ids.filter(id => id && !markingDelivered.has(id));
  if (!fresh.length || !currentUser) return;
  for (const id of fresh) markingDelivered.add(id);
  const fallbackIds = [];
  await Promise.all(fresh.map(id =>
    updateDoc(doc(db, "directMessages", id), { deliveredAt: serverTimestamp() })
      .catch(err => {
        if (err?.code === "permission-denied") fallbackIds.push(id);
        else markingDelivered.delete(id);
      })
  ));
  if (fallbackIds.length && currentUser) {
    try {
      const token = await currentUser.getIdToken();
      await fetch(NOTIFY_SERVER_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Authorization": "Bearer " + token },
        body: JSON.stringify({ type: "delivered", messageIds: fallbackIds.slice(0, 50) })
      });
    } catch {
      for (const id of fallbackIds) markingDelivered.delete(id);
    }
  }
}

attachBtn.onclick = () => {
  if (!partnerUid || activeUpload) return;
  selection = {user:currentUser, recipient:partnerUid};
  picker.value = "";
  picker.click();
};
const inAppCamModal = byId("inapp-camera-modal");
const camViewfinder = byId("cam-viewfinder");
const camCloseBtn = byId("cam-close-btn");
const camShutterBtn = byId("cam-shutter-btn");
const camFlipBtn = byId("cam-flip-btn");
const camGalleryBtn = byId("cam-gallery-btn");
const camTorchBtn = byId("cam-torch-btn");
const camRecTimer = byId("cam-rec-timer");
const camError = byId("cam-error");
const camModePhoto = byId("cam-mode-photo");
const camModeVideo = byId("cam-mode-video");
let camStream = null, camFacing = "environment", camMode = "photo", camTorch = false;
let camRecorder = null, camChunks = [], camRecBytes = 0, camTimerId = null, camTarget = null;

function setCamMode(next) {
  if (camRecorder && camRecorder.state === "recording") return;
  camMode = next;
  camModePhoto?.classList.toggle("active", next === "photo");
  camModeVideo?.classList.toggle("active", next === "video");
  camModePhoto?.setAttribute("aria-selected", String(next === "photo"));
  camModeVideo?.setAttribute("aria-selected", String(next === "video"));
  camShutterBtn?.classList.toggle("video-mode", next === "video");
  camShutterBtn?.setAttribute("aria-label", next === "video" ? "Record video" : "Take photo");
}

function stopCamStream() {
  clearInterval(camTimerId);
  camTimerId = null;
  if (camRecorder && camRecorder.state === "recording") {
    try { camRecorder.stop(); } catch {}
  }
  camRecorder = null;
  camRecTimer?.classList.add("hidden");
  camShutterBtn?.classList.remove("recording");
  if (camStream) {
    camStream.getTracks().forEach(t => t.stop());
    camStream = null;
  }
  if (camViewfinder) camViewfinder.srcObject = null;
  camTorch = false;
  camTorchBtn?.classList.remove("torch-on");
  camTorchBtn?.classList.add("hidden");
}

function closeInAppCamera() {
  stopCamStream();
  inAppCamModal?.classList.add("hidden");
  if (camError) camError.textContent = "";
  camTarget = null;
}

async function startInAppCameraStream() {
  stopCamStream();
  if (camError) camError.textContent = "";
  if (!navigator.mediaDevices?.getUserMedia) {
    throw Error("Camera unavailable in this browser.");
  }
  const constraints = {
    audio: camMode === "video",
    video: { facingMode: { ideal: camFacing }, width: { ideal: 1280 }, height: { ideal: 720 } }
  };
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia(constraints);
  } catch {
    stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: camFacing } } });
  }
  if (inAppCamModal?.classList.contains("hidden")) {
    stream.getTracks().forEach(t => t.stop());
    return;
  }
  camStream = stream;
  if (camViewfinder) {
    camViewfinder.srcObject = stream;
    camViewfinder.classList.toggle("mirrored", camFacing === "user");
    camViewfinder.play?.().catch(() => {});
  }
  const videoTrack = stream.getVideoTracks()[0];
  const caps = videoTrack?.getCapabilities?.();
  if (caps?.torch && camTorchBtn) camTorchBtn.classList.remove("hidden");
}

async function openInAppCamera(target) {
  if (!inAppCamModal) {
    cameraPicker?.click();
    return;
  }
  camTarget = target;
  setCamMode("photo");
  inAppCamModal.classList.remove("hidden");
  try {
    await startInAppCameraStream();
  } catch {
    closeInAppCamera();
    // Graceful fallback to native camera intent if WebView denies direct getUserMedia
    if (cameraPicker) {
      selection = target;
      cameraPicker.value = "";
      cameraPicker.click();
    }
  }
}

function captureCamPhoto() {
  if (!camStream || !camViewfinder || !camTarget) return;
  const w = camViewfinder.videoWidth || 1280;
  const h = camViewfinder.videoHeight || 720;
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (camFacing === "user") {
    ctx.translate(w, 0);
    ctx.scale(-1, 1);
  }
  ctx.drawImage(camViewfinder, 0, 0, w, h);
  const target = camTarget;
  canvas.toBlob(blob => {
    if (!blob) return;
    const file = new File([blob], "photo_" + Date.now() + ".jpg", { type: "image/jpeg" });
    closeInAppCamera();
    openMediaPreview(file, target);
  }, "image/jpeg", 0.9);
}

function toggleCamVideoRecording() {
  if (camRecorder && camRecorder.state === "recording") {
    camRecorder.stop();
    return;
  }
  if (!camStream || !camTarget) return;
  if (typeof MediaRecorder === "undefined") {
    closeInAppCamera();
    if (cameraPicker) { selection = camTarget; cameraPicker.value = ""; cameraPicker.click(); }
    return;
  }
  const mime = ["video/mp4", "video/webm;codecs=vp8,opus", "video/webm"].find(m => MediaRecorder.isTypeSupported?.(m)) || "";
  camChunks = [];
  camRecBytes = 0;
  const target = camTarget;
  try {
    // Keep camera video bitrate compact so short clips send reliably offline on free tier
    const recOpts = {
      videoBitsPerSecond: 420000,
      audioBitsPerSecond: 48000
    };
    if (mime) recOpts.mimeType = mime;
    const rec = camRecorder = new MediaRecorder(camStream, recOpts);
    rec.ondataavailable = e => {
      if (e.data && e.data.size > 0) {
        camChunks.push(e.data);
        camRecBytes += e.data.size;
        // Stop automatically right before the 20 MB cap.
        if (camRecBytes >= 19 * 1024 * 1024 && rec.state === "recording") rec.stop();
      }
    };
    rec.onstop = () => {
      clearInterval(camTimerId);
      camTimerId = null;
      camRecTimer?.classList.add("hidden");
      camShutterBtn?.classList.remove("recording");
      const outType = rec.mimeType || mime || "video/webm";
      const ext = outType.includes("mp4") ? "mp4" : "webm";
      const blob = new Blob(camChunks, { type: outType.split(";")[0] });
      camChunks = [];
      camRecorder = null;
      if (blob.size > 0) {
        const file = new File([blob], "video_" + Date.now() + "." + ext, { type: blob.type });
        closeInAppCamera();
        openMediaPreview(file, target);
      }
    };
    rec.start(500);
    camShutterBtn?.classList.add("recording");
    if (camRecTimer) {
      camRecTimer.textContent = "● 00:00";
      camRecTimer.classList.remove("hidden");
    }
    const startedAt = Date.now();
    camTimerId = setInterval(() => {
      const s = Math.floor((Date.now() - startedAt) / 1000);
      if (camRecTimer) {
        camRecTimer.textContent = "● " + [Math.floor(s / 60), s % 60].map(n => String(n).padStart(2, "0")).join(":");
      }
    }, 500);
  } catch {
    if (camError) camError.textContent = "Video recording unavailable on this device.";
  }
}

if (camCloseBtn) camCloseBtn.onclick = closeInAppCamera;
if (camModePhoto) camModePhoto.onclick = async () => {
  if (camMode === "photo" || camRecorder?.state === "recording") return;
  setCamMode("photo");
  try { await startInAppCameraStream(); } catch {}
};
if (camModeVideo) camModeVideo.onclick = async () => {
  if (camMode === "video" || camRecorder?.state === "recording") return;
  setCamMode("video");
  try { await startInAppCameraStream(); } catch {
    if (camError) camError.textContent = "Check microphone permission for video.";
  }
};
if (camFlipBtn) camFlipBtn.onclick = async () => {
  if (camRecorder?.state === "recording") return;
  camFacing = camFacing === "environment" ? "user" : "environment";
  try { await startInAppCameraStream(); } catch {}
};
if (camTorchBtn) camTorchBtn.onclick = async () => {
  const track = camStream?.getVideoTracks?.()[0];
  if (!track) return;
  camTorch = !camTorch;
  try {
    await track.applyConstraints({ advanced: [{ torch: camTorch }] });
    camTorchBtn.classList.toggle("torch-on", camTorch);
  } catch {
    camTorch = !camTorch;
  }
};
if (camGalleryBtn) camGalleryBtn.onclick = () => {
  const target = camTarget;
  closeInAppCamera();
  if (target) {
    selection = target;
    picker.value = "";
    picker.click();
  }
};
if (camShutterBtn) camShutterBtn.onclick = () => {
  if (camMode === "photo") captureCamPhoto();
  else toggleCamVideoRecording();
};

if (cameraShareBtn && cameraPicker) {
  cameraShareBtn.onclick = () => {
    if (!partnerUid || activeUpload) return;
    openInAppCamera({ user: currentUser, recipient: partnerUid });
  };
  cameraPicker.onchange = () => {
    const file = cameraPicker.files[0], target = selection;
    cameraPicker.value = "";
    if (!file || !target || target.user !== currentUser || target.recipient !== partnerUid) return;
    openMediaPreview(file, target);
  };
}
picker.onchange = () => {
  const file = picker.files[0], target = selection;
  picker.value = "";
  if (!file || !target || target.user !== currentUser || target.recipient !== partnerUid) return;
  openMediaPreview(file, target);
};
if (byId("close-media-preview-btn")) {
  byId("close-media-preview-btn").onclick = () => {
    activeUpload?.abort?.();
    activeUpload = null;
    closeMediaPreview();
    closeInAppCamera();
  };
}
if (mediaSendConfirmBtn) {
  mediaSendConfirmBtn.onclick = async () => {
    if (!pendingPreview || activeUpload) return;
    const { file, user, recipient, isImage } = pendingPreview;
    const caption = (mediaCaptionInput?.value || "").trim().slice(0, 500);
    const controller = activeUpload = new AbortController();
    mediaSendConfirmBtn.disabled = true;
    attachBtn.disabled = true;
    if (cameraShareBtn) cameraShareBtn.disabled = true;
    try {
      const fileName = isImage ? "Photo.jpg" : (file.name || "File").slice(0, 80);
      const isSmall = isImage || file.size <= 600 * 1024;
      if (isSmall) {
        setPreviewProgress(20, "Preparing " + (isImage ? "photo" : "file") + "…");
        const mediaType = isImage ? "image/jpeg" : (file.type || "application/octet-stream");
        const mediaData = isImage ? await compressChatImage(file) : await readFileAsDataUrl(file);
        if (mediaData.length > 900000) throw Error("File is too large for inline delivery.");
        setPreviewProgress(60, "Sending to " + handleOf(recipient) + "…");
        const payload = {
          senderId: user.uid,
          members: [user.uid, recipient],
          text: caption || fileName,
          mediaType,
          mediaData,
          fileName,
          timestamp: serverTimestamp()
        };
        if (caption) payload.caption = caption;
        let sentId = null;
        try {
          const sent = await addDoc(collection(db, "directMessages"), payload);
          sentId = sent.id;
        } catch (err) {
          if (err?.code !== "permission-denied") throw err;
          const token = await user.getIdToken();
          const res = await fetch(NOTIFY_SERVER_URL, {
            method: "POST",
            headers: { "Content-Type": "application/json", "Authorization": "Bearer " + token },
            body: JSON.stringify({ type: "media", receiverUid: recipient, mediaType, fileName, mediaData, caption }),
            signal: controller.signal
          });
          const json = await res.json().catch(() => ({}));
          if (!res.ok || !json.id) throw Error(json.error || "Upload failed.");
          sentId = json.id;
        }
        setPreviewProgress(100, "Sent!");
        if (user === currentUser) {
          if (settings.soundEnabled) cue(610);
          sendPushNotification({ type: "message", receiverUid: recipient, eventId: sentId });
        }
        closeMediaPreview();
    closeInAppCamera();
        return;
      }

      // Large video/file (> 600 KB, up to 20 MB): try 15-min cloud server first, then free P2P transfer.
      setPreviewProgress(10, "Uploading " + formatBytes(file.size) + "…");
      try {
        const token = await user.getIdToken();
        const result = await sendViaCloudXhr(
          mediaEndpoint + "?to=" + encodeURIComponent(recipient),
          token,
          file,
          pct => setPreviewProgress(pct, "Uploading… " + pct + "%")
        );
        if (user === currentUser) {
          if (settings.soundEnabled) cue(610);
          sendPushNotification({ type: "message", receiverUid: recipient, eventId: result.id });
        }
        closeMediaPreview();
    closeInAppCamera();
        return;
      } catch (cloudErr) {
        if (cloudErr?.status === 415) throw cloudErr;
      }

      setPreviewProgress(5, "Sending directly via P2P…");
      await sendLargeFileP2P(file, recipient, caption, pct => setPreviewProgress(pct, "Sending directly… " + pct + "%"));
      if (settings.soundEnabled) cue(610);
      closeMediaPreview();
    closeInAppCamera();
    } catch (error) {
      if (!controller.signal.aborted) {
        setPreviewProgress(null, error.message || "Could not send media.");
        mediaSendConfirmBtn.disabled = false;
      }
    } finally {
      if (activeUpload === controller) {
        activeUpload = null;
        attachBtn.disabled = false;
        if (cameraShareBtn) cameraShareBtn.disabled = false;
      }
    }
  };
}

function appendMediaActions(wrap, url, fileName, expiresAt, caption) {
  if (caption) {
    const cap = document.createElement("div");
    cap.className = "media-caption";
    cap.textContent = caption;
    wrap.append(cap);
  }
  const row = document.createElement("div");
  row.className = "media-actions-row";
  const note = document.createElement("span");
  note.className = "media-meta-note";
  note.textContent = expiresAt
    ? "Deletes " + new Date(expiresAt.toMillis()).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
    : "";
  row.append(note);
  if (url) {
    const dl = document.createElement("button");
    dl.type = "button";
    dl.className = "media-download-btn";
    dl.textContent = "⬇ Download";
    dl.onclick = e => {
      e.stopPropagation();
      triggerDownload(url, fileName || "usonly-media");
    };
    row.append(dl);
  }
  wrap.append(row);
}

function mountMedia(row,item) {
  const wrap = document.createElement("div");
  wrap.className = "media-bubble-wrap";
  const src = item.blobUrl || (typeof item.mediaData === "string" && item.mediaData.startsWith("data:") ? item.mediaData : "");
  const name = item.fileName || item.text || "media";
  if (src) {
    if (item.mediaType?.startsWith("image/")) {
      const img = document.createElement("img");
      img.className = "chat-media-img";
      img.src = src;
      img.alt = name;
      img.onclick = () => openDpViewer(img, item.caption || name);
      wrap.append(img);
    } else if (item.mediaType?.startsWith("video/")) {
      const player = row.player = document.createElement("video");
      player.className = "chat-media";
      player.controls = player.playsInline = true;
      player.src = src;
      wrap.append(player);
    } else {
      const link = document.createElement("a");
      link.className = "chat-file-link";
      link.href = src;
      link.download = name;
      link.textContent = "📄 " + name;
      wrap.append(link);
    }
    appendMediaActions(wrap, src, name, item.expiresAt, item.caption);
    row.append(wrap);
    return;
  }
  const button = document.createElement("button");
  button.className = "open-media";
  button.textContent = "Open " + (item.text || "media").toLowerCase();
  const note = document.createElement("small");
  note.textContent = item.expiresAt
    ? "Deletes at " + new Date(item.expiresAt.toMillis()).toLocaleTimeString([], {hour:"2-digit",minute:"2-digit"})
    : "Tap to load";
  wrap.append(button, note);
  row.append(wrap);
  button.onclick = async () => {
    if (expired(item)) return expireMedia();
    const controller = row.controller = new AbortController();
    button.disabled = true;
    button.textContent = "Loading…";
    try {
      const token = await currentUser.getIdToken();
      const res = await fetch(mediaEndpoint+"?id="+encodeURIComponent(item.id),{
        headers:{Authorization:"Bearer "+token},signal:controller.signal,cache:"no-store"
      });
      if (!res.ok) throw Error("Unavailable");
      const blob = await res.blob();
      if (controller.signal.aborted || expired(item)) return expireMedia();
      const video = item.mediaType.startsWith("video/");
      const player = row.player = document.createElement(video ? "video" : "img");
      player.className = "chat-media";
      if (video) {
        player.controls = player.playsInline = true;
        player.disablePictureInPicture = true;
      } else player.alt = "Shared photo";
      player.src = row.url = URL.createObjectURL(blob);
      button.replaceWith(player);
      note.remove();
      appendMediaActions(wrap, row.url, name, item.expiresAt, item.caption);
    } catch {
      button.textContent = "Unavailable · Retry";
      button.disabled = false;
    }
  };
}

function clearBubble(id,row) {
  row.controller?.abort();
  if (row.player) {
    row.player.pause?.();
    row.player.removeAttribute("src");
    row.player.load?.();
    URL.revokeObjectURL(row.url);
  }
  row.remove?.();
  bubbles.delete(id);
}
function expireMedia() {
  clearTimeout(expiryTimer);
  let next = Infinity, changed = false;
  for (const [id,items] of threads) {
    const live = items.filter(item => !expired(item));
    if (live.length !== items.length) {
      if (unread.has(id)) {
        const remaining = live.filter(item => item.senderId === id && !item.seenAt).length;
        if (!remaining) unread.delete(id);
        else unread.set(id, Math.min(remaining,unread.get(id)));
      }
      threads.set(id,live);
      changed = true;
    }
    for (const item of live) if (item.expiresAt) next = Math.min(next,item.expiresAt.toMillis());
  }
  if (next !== Infinity) expiryTimer = setTimeout(expireMedia,Math.max(1,next-Date.now()));
  if (changed && currentUser) { syncProfiles(); renderHeader(); renderMessages(); renderPeople(); }
}

function markVisible() {
  if (!settings.sendReadReceipts || !currentUser || !partnerUid || session || document.hidden || !document.hasFocus?.()) return;
  const viewport = messagesDiv.getBoundingClientRect();
  for (const [id,row] of bubbles) {
    if (!row.needsSeen || marking.has(id)) continue;
    const rect = row.getBoundingClientRect();
    const top = Math.max(rect.top,viewport.top,0);
    const bottom = Math.min(rect.bottom,viewport.bottom,window.innerHeight);
    if (bottom <= top || !row.contains(document.elementFromPoint(rect.left+rect.width/2,(top+bottom)/2))) continue;
    marking.add(id);
    updateDoc(doc(db,"directMessages",id),{seenAt:serverTimestamp()})
      .catch(() => { byId("sync-error").textContent = "Could not sync read receipts."; })
      .finally(() => marking.delete(id));
  }
}
function updateScrollButton() {
  if (!scrollBottomBtn || !partnerUid) return;
  const dist = messagesDiv.scrollHeight - messagesDiv.scrollTop - messagesDiv.clientHeight;
  scrollBottomBtn.classList.toggle("hidden", dist < 140);
}
function checkVisible() {
  updateScrollButton();
  window.requestAnimationFrame?.(markVisible);
}
messagesDiv.addEventListener("scroll",checkVisible);
document.addEventListener("visibilitychange",()=>{expireMedia();checkVisible()});
window.addEventListener?.("focus",checkVisible);
window.addEventListener?.("resize",checkVisible);
document.addEventListener("click",checkVisible);

function renderMessages() {
  const history = threads.get(partnerUid) || [];
  const ids = new Set(history.map(item=>item.id));
  const atBottom = messagesDiv.scrollHeight - messagesDiv.scrollTop - messagesDiv.clientHeight < 64;
  for (const [id,row] of bubbles) if (!ids.has(id)) clearBubble(id,row);
  if (!bubbles.size) messagesDiv.replaceChildren();
  if (!partnerUid) return;
  if (!history.length) messagesDiv.textContent = "Send a message to " + handleOf(partnerUid) + " to start a chat. Only then will you appear in each other’s chats.";
  let scroll = !bubbles.size;
  for (const item of history) {
    const mine = item.senderId === currentUser.uid;
    let row = bubbles.get(item.id);
    if (!row) {
      row = document.createElement("div");
      row.className = "msg " + (mine ? "me" : "partner") + (item.mediaType ? " has-media" : "");
      if (item.mediaType) mountMedia(row,item);
      else {
        const textSpan = document.createElement("span");
        textSpan.className = "msg-text";
        textSpan.textContent = item.text;
        row.append(textSpan);
      }
      const footer = document.createElement("span");
      footer.className = "msg-footer";
      row.timeEl = document.createElement("small");
      row.timeEl.className = "msg-time";
      row.timeEl.textContent = formatTime(item.time);
      footer.append(row.timeEl);
      if (mine) {
        row.receipt = document.createElement("small");
        footer.append(row.receipt);
      }
      row.append(footer);
      bubbles.set(item.id,row);
      messagesDiv.append(row);
      scroll ||= atBottom || mine;
    }
    if (row.timeEl) row.timeEl.textContent = formatTime(item.time);
    row.needsSeen = !mine && !item.seenAt;
    if (mine) {
      const check = row.receipt;
      if (item.seenAt) {
        check.className = "ticks seen";
        check.textContent = "✓✓";
        check.title = "Seen";
      } else if (item.deliveredAt) {
        check.className = "ticks delivered";
        check.textContent = "✓✓";
        check.title = "Delivered · unseen";
      } else if (item.pending) {
        check.className = "ticks";
        check.textContent = "…";
        check.title = "Sending";
      } else {
        check.className = "ticks";
        check.textContent = "✓";
        check.title = "Sent";
      }
      check.setAttribute("aria-label",check.title);
    }
  }
  if (scroll) messagesDiv.scrollTop = messagesDiv.scrollHeight;
  checkVisible();
}
const profileWatches = new Map();
let lookupVersion = 0, resultId = null, lookupStatus = "";
const hasChat = id => threads.get(id)?.some(item => !item.pending && !expired(item));

function clearLookup() {
  ++lookupVersion;
  if (resultId && resultId !== partnerUid && !profileWatches.has(resultId)) people.delete(resultId);
  resultId = null;
  lookupStatus = "";
}
function syncProfiles() {
  const me = currentUser?.uid;
  if (!me) return;
  const wanted = new Set([me,...threads.keys()]);
  for (const [id,stop] of profileWatches) {
    if (wanted.has(id)) continue;
    stop();
    profileWatches.delete(id);
    if (id !== partnerUid && id !== resultId) people.delete(id);
  }
  for (const id of wanted) {
    if (profileWatches.has(id)) continue;
    const stop = onSnapshot(doc(db,"profiles",id), snapshot => {
      if (currentUser?.uid !== me || !profileWatches.has(id)) return;
      const profile = snapshot.data();
      if (!profile?.username) { people.delete(id); renderPeople(); return; }
      people.set(id,profile);
      if (id === me) {
        writeCachedProfile(me, profile);
        byId("sync-error").textContent = "";
        byId("my-handle").textContent = handleOf(me);
        if (document.activeElement !== nameField) nameField.value = profile.name || "";
        setAvatarUI(myAvatarThumb,myAvatarFallback,photo(me));
        setAvatarUI(profilePreviewImg,profilePreviewFallback,photo(me));
        removeDpBtn.classList.toggle("hidden", !photo(me));
      }
      renderHeader();
      renderPeople();
      if (pendingOpenChatUid === id && hasChat(id)) {
        pendingOpenChatUid = null;
        selectContact(id);
      }
    }, () => {
      if (currentUser?.uid === me) byId("sync-error").textContent = "Could not load a chat profile.";
    });
    profileWatches.set(id,stop);
  }
}

search.oninput = () => { clearLookup(); renderPeople(); };
byId("find-user").onsubmit = async event => {
  event.preventDefault();
  clearLookup();
  const handle = normalize(search.value), version = lookupVersion, me = currentUser?.uid;
  if (!me) return;
  if (!validHandle(handle)) {
    lookupStatus = "Enter the full username, for example @abc122.";
    return renderPeople();
  }
  lookupStatus = "Searching…";
  renderPeople();
  try {
    const id = (await getDoc(doc(db,"usernames",handle))).data()?.uid;
    if (version !== lookupVersion) return;
    if (!id) lookupStatus = "No account found for @" + handle;
    else if (id === me) lookupStatus = "That’s your username.";
    else {
      const profile = (await getDoc(doc(db,"profiles",id))).data();
      if (version !== lookupVersion) return;
      if (profile?.username !== handle) lookupStatus = "Account unavailable.";
      else {
        people.set(id,profile);
        resultId = id;
        lookupStatus = hasChat(id) ? "Open conversation" : "Start a conversation";
      }
    }
  } catch {
    if (version !== lookupVersion) return;
    lookupStatus = "Search unavailable. Try again.";
  }
  renderPeople();
};

byId("back").onclick = () => selectContact(null);
const pronounsField = byId("profile-pronouns");
const bioField = byId("profile-bio");
const personalStatusField = byId("profile-status");
const contactProfileModal = byId("contact-profile-modal");

function renderContactProfile() {
  if (!contactProfileModal || !partnerUid) return;
  const p = people.get(partnerUid) || {};
  const display = label(partnerUid);
  const url = photo(partnerUid);
  const imgEl = byId("contact-profile-img");
  const initEl = byId("contact-profile-initial");
  if (url) {
    imgEl.src = url;
    imgEl.classList.remove("hidden");
    initEl.classList.add("hidden");
  } else {
    imgEl.src = "";
    imgEl.classList.add("hidden");
    initEl.textContent = display.replace(/^@/, "").charAt(0).toUpperCase() || "?";
    initEl.classList.remove("hidden");
  }
  byId("contact-profile-name").textContent = display;
  byId("contact-profile-handle").textContent = handleOf(partnerUid);
  const pronEl = byId("contact-profile-pronouns");
  pronEl.textContent = p.pronouns || "";
  pronEl.classList.toggle("hidden", !p.pronouns);
  const statEl = byId("contact-profile-status");
  statEl.textContent = p.status || "";
  statEl.classList.toggle("hidden", !p.status);
  const bioWrap = byId("contact-profile-bio-wrap");
  byId("contact-profile-bio").textContent = p.bio || "";
  bioWrap.classList.toggle("hidden", !p.bio);
  const connected = !!hasChat(partnerUid);
  byId("contact-voice-btn").classList.toggle("hidden", !connected);
  byId("contact-video-btn").classList.toggle("hidden", !connected);
  byId("contact-nickname-btn").classList.toggle("hidden", !connected);
  byId("contact-nickname-btn").textContent = nicknames.has(partnerUid)
    ? "Edit private nickname"
    : "Set private nickname";
}

function openContactProfile() {
  if (!partnerUid || !contactProfileModal) return;
  byId("contact-profile-notice").textContent = "";
  renderContactProfile();
  contactProfileModal.classList.remove("hidden");
}

if (byId("header-info-btn")) {
  byId("header-info-btn").onclick = openContactProfile;
}
if (contactProfileModal) {
  byId("close-contact-profile-btn").onclick = () => contactProfileModal.classList.add("hidden");
  contactProfileModal.addEventListener("click", e => {
    if (e.target === contactProfileModal) contactProfileModal.classList.add("hidden");
  });
  byId("contact-profile-avatar").onclick = () => {
    const imgEl = byId("contact-profile-img");
    if (!imgEl.classList.contains("hidden") && imgEl.src) openDpViewer(imgEl, label(partnerUid));
  };
  byId("contact-copy-handle-btn").onclick = async () => {
    const handle = partnerUid ? handleOf(partnerUid) : "";
    if (!handle || handle === "@") return;
    try {
      if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(handle);
      byId("contact-profile-notice").textContent = "Copied " + handle;
    } catch {
      byId("contact-profile-notice").textContent = handle;
    }
  };
  byId("contact-nickname-btn").onclick = () => {
    contactProfileModal.classList.add("hidden");
    byId("edit-nickname")?.onclick();
  };
  byId("contact-voice-btn").onclick = () => {
    contactProfileModal.classList.add("hidden");
    startCall(false);
  };
  byId("contact-video-btn").onclick = () => {
    contactProfileModal.classList.add("hidden");
    startCall(true);
  };
}

byId("save-name").onclick = async () => {
  const name = nameField.value.trim();
  const pronouns = pronounsField ? pronounsField.value.trim() : "";
  const statusText = personalStatusField ? personalStatusField.value.trim() : "";
  const bio = bioField ? bioField.value.trim() : "";
  if (!currentUser) return;
  const saveBtn = byId("save-name");
  const uid = currentUser.uid;
  const payload = { name, pronouns, status: statusText, bio };
  saveBtn.disabled = true;
  dpStatus.textContent = "Saving…";
  dpStatus.classList.remove("error-text");
  try {
    try {
      await setDoc(doc(db, "profiles", uid), payload, { merge: true });
    } catch (err) {
      if (err?.code !== "permission-denied") throw err;
      const token = await currentUser.getIdToken();
      const res = await fetch(NOTIFY_SERVER_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Authorization": "Bearer " + token },
        body: JSON.stringify({ type: "profile", ...payload })
      });
      if (!res.ok) throw Error("Could not save profile");
    }
    const merged = { ...(people.get(uid) || {}), ...payload };
    people.set(uid, merged);
    writeCachedProfile(uid, merged);
    renderHeader();
    renderPeople();
    dpStatus.textContent = "Profile saved!";
    dpStatus.classList.remove("error-text");
  } catch (err) {
    dpStatus.textContent = "Could not save profile";
    dpStatus.classList.add("error-text");
  } finally {
    saveBtn.disabled = false;
  }
};

function initChat() {
  const me = currentUser.uid;
  selectContact(null);
  status.textContent = "Loading chats…";
  byId("sync-error").textContent = "";
  unsubscribeNames = onSnapshot(collection(db,"profiles",me,"nicknames"), snap => {
    if (currentUser?.uid !== me) return;
    nicknames.clear();
    snap.forEach(item => nicknames.set(item.id,item.data().value));
    renderHeader();
    renderPeople();
    if (partnerUid && !threads.has(partnerUid)) renderMessages();
  }, () => byId("sync-error").textContent = "Could not load private nicknames.");
  syncProfiles();
  let loaded = false;
  const q = query(collection(db,"directMessages"), where("members","array-contains",me));
  unsubscribeMessages = onSnapshot(q, snap => {
    if (currentUser?.uid !== me) return;
    threads.clear();
    unread.clear();
    const newlyDelivered = [];
    snap.forEach(item => {
      const data = item.data();
      const other = data.members.find(id => id !== me);
      if (data.senderId === other && !data.deliveredAt && !expired(data)) {
        newlyDelivered.push(item.id);
      }
      if (other !== partnerUid && data.senderId === other && !data.seenAt && !expired(data)) {
        unread.set(other,(unread.get(other)||0)+1);
      }
      if (!threads.has(other)) threads.set(other,[]);
      threads.get(other).push({...data, id:item.id, pending:!!item.metadata?.hasPendingWrites, time:data.timestamp?.toMillis() ?? Date.now()});
    });
    for (const [id, items] of localMediaThreads) {
      const live = items.filter(x => !expired(x));
      if (!live.length) { localMediaThreads.delete(id); continue; }
      localMediaThreads.set(id, live);
      if (!threads.has(id)) threads.set(id, []);
      threads.get(id).push(...live);
    }
    if (newlyDelivered.length) markDelivered(newlyDelivered);
    for (const history of threads.values()) history.sort((a,b) => a.time - b.time);
    if (loaded) {
      let sound = false;
      for (const change of snap.docChanges()) {
        const sender = change.doc.data().senderId;
        if (change.type !== "added" || sender === me) continue;
        sound = true;

      }
      if (sound && !document.hidden && settings.soundEnabled) cue(740,990);
    }
    loaded = true;
    expireMedia();
    syncProfiles();
    renderHeader();
    renderPeople();
    renderMessages();
  }, () => byId("sync-error").textContent = "Cannot load messages. Check Firestore rules.");
}
messageForm.onsubmit = async event => {
  event.preventDefault();
  const text = messageInput.value.trim(), recipient = partnerUid, me = currentUser?.uid;
  if (!text || !me || !recipient) return;
  messageInput.value = "";
  if (settings.keepKeyboardOpen) {
    messageInput.focus?.({ preventScroll: true });
  }
  try {
    const sent = await addDoc(collection(db,"directMessages"), {
      text, senderId:me, members:[me,recipient], timestamp:serverTimestamp()
    });
    if (currentUser?.uid !== me) return;
    if (settings.soundEnabled) cue(610);
    sendPushNotification({type:"message", receiverUid:recipient, eventId:sent.id});
  } catch {
    if (currentUser?.uid !== me) return;
    if (partnerUid === recipient && !messageInput.value) messageInput.value = text;
    alert("Message could not be sent.");
  }
};

// 4. Voice & Video Calling (PeerJS)

const mute = byId("mute-btn"), camera = byId("camera-btn"), flip = byId("switch-cam-btn"), speaker = byId("speaker-btn");
const timer = byId("call-timer"), info = byId("call-avatar-wrap");
const callBackdropImg = byId("call-backdrop-img");
const callAvatarInitial = byId("call-avatar-initial");
const ringtone = new Audio("ring.wav");
ringtone.volume = 0.55;
let audioContext, session, unsubscribeMessages;

function setCallAvatar(url, nameText) {
  const cleanInitial = (nameText || "").replace(/^@/, "").trim().charAt(0).toUpperCase();
  if (url) {
    callAvatarImg.src = url;
    callAvatarImg.classList.remove("hidden");
    callAvatarInitial?.classList.add("hidden");
    callAvatarFallback.classList.add("hidden");
    if (callBackdropImg) {
      callBackdropImg.src = url;
      callBackdropImg.classList.remove("hidden");
    }
  } else {
    callAvatarImg.src = "";
    callAvatarImg.classList.add("hidden");
    if (callBackdropImg) {
      callBackdropImg.src = "";
      callBackdropImg.classList.add("hidden");
    }
    if (cleanInitial && callAvatarInitial) {
      callAvatarInitial.textContent = cleanInitial;
      callAvatarInitial.classList.remove("hidden");
      callAvatarFallback.classList.add("hidden");
    } else {
      callAvatarInitial?.classList.add("hidden");
      callAvatarFallback.classList.remove("hidden");
    }
  }
}

async function applyAudioRoute(enabled) {
  const bridge = nativeBridge();
  if (bridge?.setSpeakerphoneOn) {
    try { await bridge.setSpeakerphoneOn({ enabled }); } catch {}
  }
}

async function openChatByUid(uid) {
  if (!uid || !currentUser || uid === currentUser.uid) return;
  if (people.has(uid)) {
    selectContact(uid);
    return;
  }
  pendingOpenChatUid = uid;
  try {
    const profile = (await getDoc(doc(db, "profiles", uid))).data();
    if (profile?.username && currentUser) {
      people.set(uid, profile);
      pendingOpenChatUid = null;
      selectContact(uid);
    }
  } catch {}
}

function bindNativeCallListener() {
  const bridge = nativeBridge();
  if (bridge?.addListener && !bridge._listenerBound) {
    bridge._listenerBound = true;
    bridge.addListener("callAction", payload => {
      if (payload?.type === "message" && payload.senderUid) {
        openChatByUid(payload.senderUid);
      } else if (payload?.type === "call") {
        handleNativeCallAction(payload);
      }
    });
  }
}

async function consumePendingNativeAction() {
  bindNativeCallListener();
  const bridge = nativeBridge();
  if (!bridge?.getPendingAction) return;
  try {
    const res = await bridge.getPendingAction();
    const action = res?.action;
    if (!action) return;
    if (action.type === "message" && action.senderUid) {
      openChatByUid(action.senderUid);
    } else if (action.type === "call") {
      handleNativeCallAction(action);
    }
  } catch {}
}

async function handleNativeCallAction(payload) {
  if (!payload) return;
  const eventId = payload.eventId;
  const bridge = nativeBridge();
  if (payload.action === "decline") {
    bridge?.cancelCallNotification?.().catch(() => {});
    if (session?.invite?.id === eventId) {
      finish(session, null, false, "declined");
    } else if (eventId && currentUser) {
      updateDoc(doc(db, "callInvites", eventId), { endReason: "declined", endedAt: serverTimestamp() }).catch(() => {});
    }
    return;
  }
  if (payload.action === "call_end") {
    bridge?.cancelCallNotification?.().catch(() => {});
    if (session?.invite?.id === eventId) {
      remoteEnd(session, "cancelled");
    }
    return;
  }
  if (payload.action === "accept" || payload.action === "ring") {
    pendingCallAction = payload;
    bridge?.setLockScreenMode?.({ enabled: true, dismissKeyguard: payload.action === "accept" }).catch(() => {});
    if (payload.action === "accept") {
      bridge?.cancelCallNotification?.().catch(() => {});
      if (session?.incoming && session.invite?.id === eventId && !session.answering) {
        pendingCallAction = null;
        acceptCallBtn.onclick();
        return;
      }
    }
    if (!session && payload.senderUid && currentUser) {
      const display = payload.senderName || payload.senderHandle || "Incoming call";
      if (!people.has(payload.senderUid)) {
        people.set(payload.senderUid, {
          username: (payload.senderHandle || "").replace(/^@/, ""),
          name: display,
          peerId: payload.senderPeer || ""
        });
      }
      if (eventId && !/^[A-Za-z0-9]{20}$/.test(eventId)) return;
      if (eventId) {
        try {
          const ref = doc(db, "callInvites", eventId);
          const data = (await getDoc(ref)).data();
          if (!data || data.endReason || data.receiverUid !== currentUser.uid) {
            pendingCallAction = null;
            bridge?.cancelCallNotification?.().catch(() => {});
            bridge?.setLockScreenMode?.({ enabled: false }).catch(() => {});
            return;
          }
          if (!session) {
            const s = begin(!!data.video, true, payload.senderUid);
            s.awaitingCall = true;
            s.target = data.senderPeer || s.target;
            watchInvite(s, ref);
            if (payload.action === "accept") {
              s.answering = true;
              callStatus.textContent = "Connecting…";
              clearTimeout(s.timeout);
              s.timeout = setTimeout(() => {
                if (session === s && !s.call) finish(s, "Call could not connect", false, "failed");
              }, 12000);
            }
            renderControls(s);
          }
        } catch {}
      }
    }
  }
}

document.addEventListener("visibilitychange", () => {
  if (!document.hidden && currentUser && (!peer || (peer.disconnected && !peer.destroyed))) {
    if (peer?.disconnected && !peer.destroyed) {
      try { peer.reconnect(); } catch {}
    } else {
      initCalling();
    }
  }
});
window.addEventListener?.("online", () => {
  if (!currentUser) return;
  if (peer?.disconnected && !peer.destroyed) {
    try { peer.reconnect(); } catch {}
  } else if (!peer || peer.destroyed) {
    initCalling();
  }
});

function unlockAudio() {
  if (!window.AudioContext) return;
  audioContext ??= new AudioContext();
  if (audioContext.state === "suspended") audioContext.resume().catch(() => {});
}
document.addEventListener("pointerdown", unlockAudio);
document.addEventListener("keydown", unlockAudio);

// Short, quiet interface tones with a soft attack and decay.
function cue(...notes) {
  const ctx = audioContext;
  if (!ctx || ctx.state !== "running") return;
  notes.forEach((hz, i) => {
    const t = ctx.currentTime + i * 0.105;
    const osc = ctx.createOscillator(), gain = ctx.createGain();
    osc.frequency.value = hz;
    gain.gain.setValueAtTime(0, t);
    gain.gain.linearRampToValueAtTime(0.07, t + .012);
    gain.gain.exponentialRampToValueAtTime(.0001, t + .21);
    osc.connect(gain).connect(ctx.destination);
    osc.start(t);
    osc.stop(t + .22);
  });
}

// PeerJS may never send a close event for an unanswered media offer.
// The invitation is authoritative. A short data connection also reports
// hangups to an online peer if the Firestore write is delayed or rejected.
const terminalReasons = ["declined","cancelled","busy","ended","timeout","failed"];
function remoteEnd(s, reason) {
  if (session !== s || !terminalReasons.includes(reason)) return;
  const text = {declined:"Call declined",busy:"Already in a call",cancelled:"Call cancelled",
    timeout:"Call timed out",failed:"Call could not connect",ended:"Call ended"};
  finish(s, null, true);
  callNotice(text[reason]);
}

let noticeTimer;
function callNotice(text) {
  const notice = byId("call-notice");
  clearTimeout(noticeTimer);
  notice.textContent = text;
  noticeTimer = setTimeout(() => { notice.textContent = ""; }, 3500);
}

function watchInvite(s, ref) {
  s.invite = ref;
  s.unwatch = onSnapshot(ref, snapshot => {
    if (session !== s) return;
    const data = snapshot.data();
    if (data?.endReason) remoteEnd(s,data.endReason);
    else if (!data && !snapshot.metadata?.fromCache) remoteEnd(s,"ended");
  }, error => console.warn("Call status unavailable",error.code));
}

function signalEnd(ref,target,reason) {
  updateDoc(ref,{endReason:reason,endedAt:serverTimestamp()})
    .catch(error => console.warn("Call status write failed",error.code));
  if (!peer?.open || !target) return;
  try {
    const link = peer.connect(target,{reliable:true,metadata:{endFor:ref.id}});
    const timer = setTimeout(() => link.close(),8000);
    link.on("open", () => link.send(reason));
    link.on("close", () => clearTimeout(timer));
    link.on("error", () => clearTimeout(timer));
  } catch (error) { console.warn("Call status link failed",error); }
}

function receiveEnd(link) {
  if (link.metadata?.mediaTransfer) {
    receiveP2pMedia(link);
    return;
  }
  const s = session;
  if (!s?.invite || s.target !== link.peer || link.metadata?.endFor !== s.invite.id) {
    link.close();
    return;
  }
  const timer = setTimeout(() => link.close(),8000);
  link.on("close", () => clearTimeout(timer));
  link.on("data", reason => {
    link.close();
    remoteEnd(s,reason);
  });
}

function scheduleRedial(s, immediate = false) {
  if (!s || session !== s || s.incoming || s.connected || !s.invite || !s.stream || !peer?.open) return;
  clearTimeout(s.retryTimer);
  const delay = immediate ? 150 : 2200;
  s.retryTimer = setTimeout(() => {
    if (session !== s || s.incoming || s.connected || !s.invite || !s.stream || !peer?.open || !s.target) return;
    if (s.call) {
      const prev = s.call;
      s.call = null;
      try { prev.removeAllListeners?.(); prev.close?.(); } catch {}
    }
    try {
      const next = peer.call(s.target, s.stream, { metadata: { eventId: s.invite.id } });
      if (next) attach(s, next);
    } catch (error) {
      console.warn("Redial failed", error);
    }
  }, delay);
}

function initCalling() {
  const uid = currentUser.uid;
  if (typeof Peer === "undefined") return;
  const client = peer = new Peer();
  let retry;
  function reconnect() {
    if (peer !== client || client.destroyed || !client.disconnected) return;
    try { client.reconnect(); } catch (error) { console.warn(error); }
  }
  client.on("disconnected", () => {
    clearTimeout(retry);
    retry = setTimeout(reconnect,2000);
  });
  client.on("open", id => {
    if (peer !== client) return;
    client.published = setDoc(doc(db,"profiles",uid), {peerId:id}, {merge:true})
      .then(() => true, error => { console.warn(error); return false; });
  });
  client.on("error", error => {
    console.warn(error);
    if (peer !== client || !session || session.connected) return;
    if (error.type === "peer-unavailable" && !session.incoming && session.invite) {
      if (error.message?.includes(session.target)) {
        callStatus.textContent = "Ringing…";
        scheduleRedial(session);
      }
      return;
    }
    if (error.type !== "peer-unavailable" || error.message?.includes(session.target)) {
      finish(session, "Call unavailable");
    }
  });
  client.on("connection", receiveEnd);
  client.on("call", async call => {
    try {
      const id = call.metadata?.eventId;
      if (!/^[A-Za-z0-9]{20}$/.test(id)) return call.close();
      const ref = doc(db,"callInvites",id);
      const data = (await getDoc(ref)).data();
      if (!data || data.endReason || peer !== client || data.receiverUid !== uid ||
          data.senderPeer !== call.peer ||
          Math.abs(Date.now()-data.timestamp.toMillis()) > 45000) return call.close();
      if (!hasChat(data.senderId)) {
        signalEnd(ref,call.peer,"declined");
        return call.close();
      }
      if (session && !(session.awaitingCall && session.invite?.id === id)) {
        if (session.invite?.id !== id) signalEnd(ref,call.peer,"busy");
        return call.close();
      }
      const sender = people.get(data.senderId) || (await getDoc(doc(db,"profiles",data.senderId))).data();
      if ((session && !(session.awaitingCall && session.invite?.id === id)) || peer !== client || sender?.peerId !== call.peer) {
        signalEnd(ref,call.peer,session ? "busy" : "failed");
        return call.close();
      }
      people.set(data.senderId,sender);
      const existing = session?.awaitingCall && session.invite?.id === id ? session : null;
      const s = existing || begin(data.video,true,data.senderId);
      if (existing) {
        existing.awaitingCall = false;
        existing.target = call.peer;
        clearTimeout(existing.timeout);
        existing.timeout = setTimeout(() => finish(existing, "No answer", false, "timeout"), 45000);
      } else {
        watchInvite(s,ref);
      }
      attach(s,call);
      const autoAccept = (pendingCallAction?.eventId === id && pendingCallAction?.action === "accept") || !!existing?.answering;
      if (pendingCallAction?.eventId === id) pendingCallAction = null;
      if (autoAccept) {
        nativeBridge()?.cancelCallNotification?.().catch(() => {});
        s.answering = true;
        callStatus.textContent = "Connecting…";
        renderControls(s);
        connect(s);
      } else if (!existing) {
        ring(s);
      }
    } catch (error) { console.warn(error); call.close(); }
  });
}
function begin(video, incoming, contact = partnerUid) {
  const displayName = label(contact);
  byId("call-title").textContent = displayName || handleOf(contact);
  setCallAvatar(photo(contact), displayName || handleOf(contact));
  const s = session = {
    video,
    incoming,
    contact,
    target: people.get(contact)?.peerId,
    facing: "user",
    speakerOn: video ? !!settings.videoSpeakerDefault : !!settings.voiceSpeakerDefault,
    swapped: false
  };
  callOverlay.classList.remove("hidden");
  callOverlay.classList.toggle("video-call", !!video);
  callOverlay.classList.toggle("voice-call", !video);
  callOverlay.classList.remove("connected");
  callStatus.textContent = incoming ? (video ? "Incoming video call" : "Incoming voice call") : (video ? "Video calling…" : "Voice calling…");
  s.timeout = setTimeout(() => finish(s, "No answer", false, "timeout"), 45000);
  renderControls(s);
  return s;
}
function ring(s) {
  function play() {
    if (s.incoming) ringtone.play().catch(() => { if (settings.callCuesEnabled) cue(740, 880); });
    else if (settings.callCuesEnabled) cue(425, 425, 425, 425);
  }
  play();
  s.ring = setInterval(play, 3000);
}
function silence(s) {
  clearInterval(s.ring);
  ringtone.pause();
  ringtone.currentTime = 0;
}

function renderControls(s) {
  const track = s.stream?.getVideoTracks()[0];
  const mic = s.stream?.getAudioTracks()[0];
  const showSelf = !!track?.enabled;
  if (!showSelf && s.swapped) s.swapped = false;
  const videoMode = !!s.video;
  callOverlay.classList.toggle("video-call", videoMode);
  callOverlay.classList.toggle("voice-call", !videoMode);
  callOverlay.classList.toggle("connected", !!s.connected);
  acceptCallBtn.classList.toggle("hidden", !s.incoming || !!s.answering);
  if (speaker) {
    speaker.classList.toggle("hidden", false);
    speaker.classList.toggle("active-route", !!s.speakerOn);
    speaker.querySelector?.(".icon-speaker")?.classList.toggle("hidden", !s.speakerOn);
    speaker.querySelector?.(".icon-earpiece")?.classList.toggle("hidden", !!s.speakerOn);
    speaker.title = s.speakerOn ? "Switch to earpiece" : "Switch to speaker";
    speaker.setAttribute("aria-label", speaker.title);
  }
  for (const [button, media, on, off] of [
    [mute, mic, "Mute", "Unmute"], [camera, track, "Camera off", "Camera on"]
  ]) {
    button.classList.toggle("hidden", !media);
    if (!media) continue;
    button.classList.toggle("toggled-off", !media.enabled);
    button.querySelector(".icon-on").classList.toggle("hidden", !media.enabled);
    button.querySelector(".icon-off").classList.toggle("hidden", media.enabled);
    button.title = media.enabled ? on : off;
    button.setAttribute("aria-label", button.title);
  }
  camera.disabled = !!s.flipping;
  flip.classList.toggle("hidden", !track);
  flip.disabled = !track?.enabled || !!s.flipping || !s.connected;
  localVideo.classList.toggle("hidden", !showSelf);
  localVideo.classList.toggle("mirrored", s.facing === "user" && !!settings.mirrorSelfCam);
  const canSwap = videoMode && !!s.connected && showSelf;
  const swapped = canSwap && !!s.swapped;
  remoteVideo.classList.toggle("feed-main", !swapped);
  remoteVideo.classList.toggle("feed-pip", swapped);
  localVideo.classList.toggle("feed-main", swapped);
  localVideo.classList.toggle("feed-pip", !swapped);
  localVideo.setAttribute("role", canSwap && !swapped ? "button" : "presentation");
  remoteVideo.setAttribute("role", canSwap && swapped ? "button" : "presentation");
  localVideo.setAttribute("aria-label", canSwap && !swapped ? "Tap to show self camera full screen" : "Self camera");
  remoteVideo.setAttribute("aria-label", canSwap && swapped ? "Tap to show remote video full screen" : "Remote video");
  info.classList.toggle("compact", !!s.connected && videoMode);
  timer.classList.toggle("hidden", !s.connected);
}

function swapVideoFeeds() {
  const s = session;
  if (!s || !s.video || !s.connected) return;
  if (!s.stream?.getVideoTracks()[0]?.enabled) return;
  s.swapped = !s.swapped;
  renderControls(s);
}
localVideo.addEventListener("click", () => {
  if (session && !session.swapped) swapVideoFeeds();
});
remoteVideo.addEventListener("click", () => {
  if (session && session.swapped) swapVideoFeeds();
});
if (speaker) {
  speaker.onclick = () => {
    const s = session;
    if (!s) return;
    s.speakerOn = !s.speakerOn;
    applyAudioRoute(s.speakerOn);
    renderControls(s);
    cue(s.speakerOn ? 640 : 480);
  };
}

function attach(s, call) {
  s.call = call;
  call.on("close", () => {
    if (s.call !== call) return;
    if (!s.incoming && !s.connected && s.invite) {
      scheduleRedial(s);
      return;
    }
    finish(s, null, true);
  });
  call.on("error", () => {
    if (s.call !== call) return;
    if (!s.incoming && !s.connected && s.invite) {
      scheduleRedial(s);
      return;
    }
    finish(s, "Call interrupted");
  });
  call.on("stream", stream => {
    if (session !== s || s.call !== call) return;
    remoteVideo.srcObject = stream;
    remoteVideo.play().catch(() => {
      if (session === s) byId("resume-audio").classList.remove("hidden");
    });
    if (s.connected) return;
    s.connected = true;
    clearTimeout(s.timeout);
    clearTimeout(s.retryTimer);
    s.unwatchPeer?.();
    s.unwatchPeer = null;
    silence(s);
    applyAudioRoute(s.speakerOn);
    nativeBridge()?.cancelCallNotification?.().catch(() => {});
    cue(520, 780);
    callStatus.textContent = s.video ? "Video call" : "Voice call";
    const start = Date.now();
    function tick() {
      const seconds = Math.floor((Date.now() - start) / 1000);
      timer.textContent = [Math.floor(seconds / 60), seconds % 60].map(n => String(n).padStart(2, "0")).join(":");
    }
    tick();
    s.clock = setInterval(tick, 1000);
    renderControls(s);
  });
}

async function connect(s) {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: true, video: s.video ? { facingMode: { ideal: "user" } } : false
    });
    if (session !== s) return stream.getTracks().forEach(t => t.stop());
    s.stream = stream;
    s.facing = stream.getVideoTracks()[0]?.getSettings().facingMode || "user";
    if (s.video) localVideo.srcObject = stream;
    renderControls(s);
    if (s.incoming) {
      s.call.answer(stream);
    } else {
      callStatus.textContent = s.video ? "Video calling…" : "Voice calling…";
      const client = peer;
      if (!await client.published) return finish(s,"Could not register this device for calls.");
      if (session !== s) return;
      const invite = await addDoc(collection(db,"callInvites"), {
        senderId:currentUser.uid, receiverUid:s.contact, senderPeer:peer.id,
        receiverPeer:s.target, video:s.video, timestamp:serverTimestamp()
      });
      if (session !== s) return signalEnd(invite,s.target,"cancelled");
      watchInvite(s,invite);
      // Wake the recipient immediately via FCM before/while attempting PeerJS connection.
      sendPushNotification({type:"call", receiverUid:s.contact, eventId:invite.id});
      // If the recipient wakes up with a fresh PeerJS ID, immediately re-dial it.
      s.unwatchPeer = onSnapshot(doc(db, "profiles", s.contact), snapshot => {
        if (session !== s || s.connected || s.incoming) return;
        const nextPeer = snapshot.data()?.peerId;
        if (nextPeer && nextPeer !== s.target) {
          s.target = nextPeer;
          scheduleRedial(s, true);
        }
      }, () => {});
      attach(s, peer.call(s.target, stream, { metadata:{ eventId:invite.id } }));
      ring(s);
    }
  } catch (error) {
    console.warn(error);
    finish(s, s.stream ? "Unable to connect" : s.video ? "Check microphone and camera access" : "Check microphone access");
  }
}
function startCall(video) {
  if (session) return;
  if (peer?.disconnected && !peer.destroyed) {
    try { peer.reconnect(); } catch {}
    return callNotice("Reconnecting. Try again in a moment.");
  }
  if (!peer?.open || !partnerPeerId || !partnerUid) return callNotice("Both users need an active connection for calls.");
  connect(begin(video, false));
}
voiceCallBtn.onclick = () => startCall(false);
videoCallBtn.onclick = () => startCall(true);
acceptCallBtn.onclick = () => {
  if (!session?.incoming || session.answering) return;
  session.answering = true;
  silence(session);
  callStatus.textContent = "Connecting…";
  renderControls(session);
  if (session.call) {
    connect(session);
  } else {
    clearTimeout(session.timeout);
    const pendingSession = session;
    pendingSession.timeout = setTimeout(() => {
      if (session === pendingSession && !pendingSession.call) finish(pendingSession, "Call could not connect", false, "failed");
    }, 12000);
  }
};
byId("resume-audio").onclick = async () => {
  try {
    await remoteVideo.play();
    byId("resume-audio").classList.add("hidden");
  } catch { callStatus.textContent = "Tap to retry audio"; }
};
endCallBtn.onclick = () => {
  const s = session;
  if (s) finish(s,null,false,s.connected ? "ended" : s.incoming ? "declined" : "cancelled");
};

function finish(s, message, remote = false, reason = message ? 'failed' : 'ended') {
  if (!s || session !== s) return;
  session = null;
  s.unwatch?.();
  s.unwatchPeer?.();
  clearTimeout(s.retryTimer);
  if (!remote && s.invite) signalEnd(s.invite,s.target,reason);
  if (s.invite && !remote && (reason === "cancelled" || reason === "timeout")) {
    sendPushNotification({ type: "call_end", receiverUid: s.contact, eventId: s.invite.id });
  }
  nativeBridge()?.cancelCallNotification?.().catch(() => {});
  nativeBridge()?.resetAudio?.().catch(() => {});
  nativeBridge()?.setLockScreenMode?.({ enabled: false }).catch(() => {});
  byId("resume-audio").classList.add("hidden");
  silence(s);
  clearTimeout(s.timeout);
  clearInterval(s.clock);
  s.stream?.getTracks().forEach(t => t.stop());
  const activeCall = s.call;
  s.call = null;
  try { activeCall?.removeAllListeners?.(); activeCall?.close?.(); } catch {}
  remoteVideo.srcObject = localVideo.srcObject = null;
  remoteVideo.classList.add("feed-main");
  remoteVideo.classList.remove("feed-pip");
  localVideo.classList.add("feed-pip");
  localVideo.classList.remove("feed-main");
  callOverlay.classList.add("hidden");
  callOverlay.classList.remove("connected");
  checkVisible();
  cue(540, 340);
  if (message) callNotice(message);
}

function toggleTrack(track) {
  if (!track) return;
  track.enabled = !track.enabled;
  renderControls(session);
  if (track.enabled) cue(460, 680);
  else cue(680, 460);
}
mute.onclick = () => toggleTrack(session?.stream?.getAudioTracks()[0]);
camera.onclick = () => toggleTrack(session?.stream?.getVideoTracks()[0]);

flip.onclick = async () => {
  const s = session;
  const old = s?.stream?.getVideoTracks()[0];
  if (!old?.enabled || !s.connected || s.flipping) return;
  const sender = s.call.peerConnection.getSenders().find(item => item.track === old);
  if (!sender) return alert("Camera unavailable");
  s.flipping = true;
  renderControls(s);
  const next = s.facing === "user" ? "environment" : "user";
  let replacement;
  try {
    // Some phones allow only one open camera. Reopen the original on failure.
    old.stop();
    for (const facing of [next, s.facing]) {
      try {
        const media = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { exact: facing } }, audio: false });
        replacement = media.getVideoTracks()[0];
        if (session !== s) return;
        await sender.replaceTrack(replacement);
        if (session !== s) return;
        s.stream.removeTrack(old);
        s.stream.addTrack(replacement);
        replacement = null;
        s.facing = facing;
        localVideo.srcObject = s.stream;
        if (facing === next) cue(820);
        else alert("Couldn’t switch cameras. Original camera restored.");
        return;
      } catch (error) {
        replacement?.stop();
        if (session !== s) return;
        console.warn(error);
      }
    }
    s.stream.removeTrack(old);
    alert("Camera unavailable. Audio is still connected.");
  } finally {
    replacement?.stop();
    s.flipping = false;
    if (session === s) renderControls(s);
  }
};

// 5. Profile Picture (DP) Upload & Live Sync
const profileBtn = document.getElementById("profile-btn");
const profileModal = document.getElementById("profile-modal");
const closeProfileBtn = document.getElementById("close-profile-btn");
const chooseDpBtn = document.getElementById("choose-dp-btn");
const removeDpBtn = document.getElementById("remove-dp-btn");
const dpFileInput = document.getElementById("dp-file-input");
const dpStatus = document.getElementById("dp-status");

const myAvatarThumb = document.getElementById("my-avatar-thumb");
const myAvatarFallback = document.getElementById("my-avatar-fallback");
const profilePreviewImg = document.getElementById("profile-preview-img");
const profilePreviewFallback = document.getElementById("profile-preview-fallback");
const partnerAvatarImg = document.getElementById("partner-avatar-img");
const partnerAvatarFallback = document.getElementById("partner-avatar-fallback");
const callAvatarImg = document.getElementById("call-avatar-img");
const callAvatarFallback = document.getElementById("call-avatar-fallback");



function setAvatarUI(imgEl, fallbackEl, url) {
  if (!imgEl || !fallbackEl) return;
  if (url) {
    imgEl.src = url;
    imgEl.classList.remove("hidden");
    fallbackEl.classList.add("hidden");
  } else {
    imgEl.src = "";
    imgEl.classList.add("hidden");
    fallbackEl.classList.remove("hidden");
  }
}

function compressImageToDataUrl(file, size = 480, quality = 0.78) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (e) => {
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement("canvas");
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext("2d");

        // Center-crop into a square so image never stretches
        const minSide = Math.min(img.width, img.height);
        const sx = (img.width - minSide) / 2;
        const sy = (img.height - minSide) / 2;

        ctx.drawImage(img, sx, sy, minSide, minSide, 0, 0, size, size);
        resolve(canvas.toDataURL("image/jpeg", quality));
      };
      img.onerror = reject;
      img.src = e.target.result;
    };
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

if (profileBtn && profileModal) {
  profileBtn.addEventListener("click", () => {
    const meProfile = people.get(currentUser.uid) || {};
    nameField.value = meProfile.name || "";
    if (pronounsField) pronounsField.value = meProfile.pronouns || "";
    if (personalStatusField) personalStatusField.value = meProfile.status || "";
    if (bioField) bioField.value = meProfile.bio || "";
    dpStatus.textContent = "";
    dpStatus.classList.remove("error-text");
    profileModal.classList.remove("hidden");
  });

  closeProfileBtn.addEventListener("click", () => {
    profileModal.classList.add("hidden");
  });

  profileModal.addEventListener("click", (e) => {
    if (e.target === profileModal) profileModal.classList.add("hidden");
  });

  chooseDpBtn.addEventListener("click", () => dpFileInput.click());

  dpFileInput.addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    dpFileInput.value = "";
    if (!file || !currentUser) return;

    dpStatus.textContent = "Uploading...";
    dpStatus.classList.remove("error-text");

    try {
      const compressedUrl = await compressImageToDataUrl(file);
      await setDoc(
        doc(db, "profiles", currentUser.uid),
        { photoURL: compressedUrl },
        { merge: true }
      );
      dpStatus.textContent = "Profile photo updated!";
    } catch (err) {
      console.error("DP upload error:", err);
      dpStatus.textContent = "Could not save photo: " + (err.code || "try again");
      dpStatus.classList.add("error-text");
    }
  });

  removeDpBtn.addEventListener("click", async () => {
    if (!currentUser) return;
    dpStatus.textContent = "Removing...";
    dpStatus.classList.remove("error-text");
    try {
      await setDoc(
        doc(db, "profiles", currentUser.uid),
        { photoURL: "" },
        { merge: true }
      );
      dpStatus.textContent = "Photo removed";
    } catch (err) {
      dpStatus.textContent = "Could not remove photo";
      dpStatus.classList.add("error-text");
    }
  });
}

// 5. Profile Picture (DP) Upload & Live Sync till here


// 6. Fullscreen DP Viewer on Tap
const partnerAvatarBox = document.getElementById("partner-avatar");
const dpViewerModal = document.getElementById("dp-viewer-modal");
const dpViewerImg = document.getElementById("dp-viewer-img");
const dpViewerCaption = document.getElementById("dp-viewer-caption");
const closeDpViewerBtn = document.getElementById("close-dp-viewer-btn");

function openDpViewer(imgEl, label) {
  if (!imgEl || imgEl.classList.contains("hidden") || !imgEl.src) return;
  dpViewerImg.src = imgEl.src;
  dpViewerCaption.textContent = label;
  dpViewerModal.classList.remove("hidden");
}

function closeDpViewer() {
  dpViewerModal.classList.add("hidden");
}

if (partnerAvatarBox && dpViewerModal) {
  partnerAvatarBox.addEventListener("click", () => {
    openDpViewer(partnerAvatarImg, label(partnerUid));
  });

  if (profilePreviewImg) {
    profilePreviewImg.addEventListener("click", () => {
      openDpViewer(profilePreviewImg, "Your Photo");
    });
  }

  closeDpViewerBtn.addEventListener("click", closeDpViewer);

  dpViewerModal.addEventListener("click", (e) => {
    if (e.target === dpViewerModal) closeDpViewer();
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeDpViewer();
  });
}