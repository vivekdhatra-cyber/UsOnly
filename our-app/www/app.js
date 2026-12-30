import { initializeApp } from "./vendor.js";
import { getAuth, createUserWithEmailAndPassword, signInWithEmailAndPassword, onAuthStateChanged, signOut } from "./vendor.js";
import { getFirestore, collection, addDoc, query, where, updateDoc, runTransaction, getDoc, deleteDoc, onSnapshot, serverTimestamp, doc, setDoc } from "./vendor.js";
import { Peer } from "./vendor.js";

import { firebaseConfig, NOTIFY_SERVER_URL } from "./config.js";

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);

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
  const version = ++authVersion;
  busy(true);
  try {
    const profile = await getDoc(doc(db,"profiles",user.uid));
    if (version !== authVersion) return;
    if (!profile.data()?.username) {
      showMode("claim");
      if (!desired) return;
      await claimUsername(user.uid,desired);
    }
    if (version !== authVersion) return;
    currentUser = user;
    localStorage.setItem("usonly.registered","1");
    username.value = "";
    loginScreen.classList.add("hidden");
    chatScreen.classList.remove("hidden");
    initChat();
    initCalling();
    initPushNotifications();
  } catch (error) {
    if (version !== authVersion) return;
    showMode("claim");
    loginError.textContent = error.message === "taken" ? "That username is taken. Try another." :
      error.code === "permission-denied" ? "You’re signed in, but the server blocked profile setup. Retry after the access rules are updated." :
      "Could not sync your profile. Check your connection and retry.";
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
  if (myFcmToken && currentUser) {
    deleteDoc(doc(db,"devices",currentUser.uid)).catch(console.warn);
  }
  await signOut(auth);
};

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
    clearTimeout(expiryTimer);
    activeUpload?.abort();
    activeUpload = selection = null;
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
    closeDpViewer();
    setAvatarUI(myAvatarThumb,myAvatarFallback,"");
    setAvatarUI(profilePreviewImg,profilePreviewFallback,"");
    currentUser = null;
    partnerUid = null;
    partnerPeerId = null;
    byId("dp-viewer-img").removeAttribute("src");
    byId("call-title").textContent = "";
    setAvatarUI(callAvatarImg,callAvatarFallback,"");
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
        console.log("Notification tapped:", action);
      });
    }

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

byId("account-actions").append(byId("profile-btn"), logoutBtn);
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
  renderHeader();
  renderPeople();
  renderMessages();
}
function renderHeader() {
  const connected = !!hasChat(partnerUid);
  for (const button of [voiceCallBtn, videoCallBtn, byId("edit-nickname"), byId("attach-media")]) {
    button.classList.toggle("hidden", !connected);
  }
  partnerPeerId = connected ? people.get(partnerUid)?.peerId || null : null;
  byId("contact-name").textContent = partnerUid ? label(partnerUid) : "";
  partnerStatus.textContent = partnerUid && label(partnerUid) !== handleOf(partnerUid) ? handleOf(partnerUid) : "";
  setAvatarUI(partnerAvatarImg, partnerAvatarFallback, photo(partnerUid));
}
const mediaEndpoint = "https://us-central1-" + firebaseConfig.projectId + ".cloudfunctions.net/chatMedia";
const picker = byId("media-picker"), attachBtn = byId("attach-media");
const mediaStatus = byId("media-status");
let selection, expiryTimer, activeUpload;
const bubbles = new Map(), marking = new Set();
const expired = item => item.expiresAt && item.expiresAt.toMillis() <= Date.now();

attachBtn.onclick = () => {
  if (!partnerUid || activeUpload) return;
  selection = {user:currentUser, recipient:partnerUid};
  picker.value = "";
  picker.click();
};
picker.onchange = async () => {
  const file = picker.files[0], target = selection;
  picker.value = "";
  if (!file || !target || target.user !== currentUser || target.recipient !== partnerUid) return;
  if (file.size > 20*1024*1024) return alert("Choose a photo or video up to 20 MB.");
  const {user,recipient} = target;
  if (!confirm("Send this file to " + handleOf(recipient) + "? It expires after 1 hour.")) return;
  const controller = activeUpload = new AbortController();
  mediaStatus.textContent = "Sending to " + handleOf(recipient) + "…";
  attachBtn.disabled = true;
  try {
    const token = await user.getIdToken();
    const result = await fetch(mediaEndpoint + "?to=" + encodeURIComponent(recipient), {
      method:"POST",headers:{Authorization:"Bearer "+token,"Content-Type":"application/octet-stream"},
      body:file,signal:controller.signal
    });
    if (!result.ok) throw Error(result.status === 415 ? "Choose JPEG, PNG, WebP, MP4 or WebM." : "Upload failed. Check the media service and try again.");
    const {id} = await result.json();
    if (user !== currentUser) return;
    cue(610);
    sendPushNotification({type:"message",receiverUid:recipient,eventId:id});
  } catch (error) {
    if (!controller.signal.aborted) alert(error.message);
  } finally {
    if (activeUpload === controller) {
      activeUpload = null;
      mediaStatus.textContent = "";
      attachBtn.disabled = false;
    }
  }
};

function mountMedia(row,item) {
  const button = document.createElement("button");
  button.className = "open-media";
  button.textContent = "Open " + item.text.toLowerCase();
  const note = document.createElement("small");
  note.textContent = "Expires at " + new Date(item.expiresAt.toMillis()).toLocaleTimeString([], {hour:"2-digit",minute:"2-digit"});
  row.append(button,note);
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
  if (!currentUser || !partnerUid || session || document.hidden || !document.hasFocus?.()) return;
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
function checkVisible() { window.requestAnimationFrame?.(markVisible); }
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
      row.className = "msg " + (mine ? "me" : "partner");
      if (item.mediaType) mountMedia(row,item);
      else row.textContent = item.text;
      if (mine) {
        row.receipt = document.createElement("small");
        row.append(row.receipt);
      }
      bubbles.set(item.id,row);
      messagesDiv.append(row);
      scroll ||= atBottom || mine;
    }
    row.needsSeen = !mine && !item.seenAt;
    if (mine) {
      const check = row.receipt;
      check.className = item.seenAt ? "ticks seen" : "ticks";
      check.textContent = item.seenAt ? "✓✓" : item.pending ? "…" : "✓";
      check.title = item.seenAt ? "Seen" : item.pending ? "Sending" : "Sent · unseen";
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
        byId("my-handle").textContent = handleOf(me);
        if (document.activeElement !== nameField) nameField.value = profile.name || "";
        setAvatarUI(myAvatarThumb,myAvatarFallback,photo(me));
        setAvatarUI(profilePreviewImg,profilePreviewFallback,photo(me));
        removeDpBtn.classList.toggle("hidden", !photo(me));
      }
      renderHeader();
      renderPeople();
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
byId("save-name").onclick = async () => {
  const name = nameField.value.trim();
  if (!name || !currentUser) return;
  try {
    await setDoc(doc(db, "profiles", currentUser.uid), { name }, {merge:true});
    dpStatus.textContent = "Name saved";
  } catch { dpStatus.textContent = "Could not save name"; }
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
    snap.forEach(item => {
      const data = item.data();
      const other = data.members.find(id => id !== me);
      if (other !== partnerUid && data.senderId === other && !data.seenAt && !expired(data)) {
        unread.set(other,(unread.get(other)||0)+1);
      }
      if (!threads.has(other)) threads.set(other,[]);
      threads.get(other).push({...data, id:item.id, pending:!!item.metadata?.hasPendingWrites, time:data.timestamp?.toMillis() ?? Date.now()});
    });
    for (const history of threads.values()) history.sort((a,b) => a.time - b.time);
    if (loaded) {
      let sound = false;
      for (const change of snap.docChanges()) {
        const sender = change.doc.data().senderId;
        if (change.type !== "added" || sender === me) continue;
        sound = true;

      }
      if (sound && !document.hidden) cue(740,990);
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
  try {
    const sent = await addDoc(collection(db,"directMessages"), {
      text, senderId:me, members:[me,recipient], timestamp:serverTimestamp()
    });
    if (currentUser?.uid !== me) return;
    cue(610);
    sendPushNotification({type:"message", receiverUid:recipient, eventId:sent.id});
  } catch {
    if (currentUser?.uid !== me) return;
    if (partnerUid === recipient && !messageInput.value) messageInput.value = text;
    alert("Message could not be sent.");
  }
};

// 4. Voice & Video Calling (PeerJS)

const mute = byId("mute-btn"), camera = byId("camera-btn"), flip = byId("switch-cam-btn");
const timer = byId("call-timer"), info = byId("call-avatar-wrap");
const ringtone = new Audio("ring.wav");
ringtone.volume = 0.55;
let audioContext, session, unsubscribeMessages;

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
    if (peer === client && session && !session.connected &&
        (error.type !== "peer-unavailable" || error.message?.includes(session.target))) {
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
          data.senderPeer !== call.peer || data.receiverPeer !== client.id ||
          Math.abs(Date.now()-data.timestamp.toMillis()) > 45000) return call.close();
      if (!hasChat(data.senderId)) {
        signalEnd(ref,call.peer,"declined");
        return call.close();
      }
      if (session) {
        if (session.invite?.id !== id) signalEnd(ref,call.peer,"busy");
        return call.close();
      }
      const sender = people.get(data.senderId) || (await getDoc(doc(db,"profiles",data.senderId))).data();
      if (session || peer !== client || sender?.peerId !== call.peer) {
        signalEnd(ref,call.peer,session ? "busy" : "failed");
        return call.close();
      }
      people.set(data.senderId,sender);
      const s = begin(data.video,true,data.senderId);
      watchInvite(s,ref);
      attach(s,call);
      ring(s);
    } catch (error) { console.warn(error); call.close(); }
  });
}
function begin(video, incoming, contact = partnerUid) {
  byId("call-title").textContent = [...new Set([label(contact),handleOf(contact)])].join(" · ");
  setAvatarUI(callAvatarImg,callAvatarFallback,photo(contact));
  const s = session = { video, incoming, contact, target:people.get(contact)?.peerId, facing: "user" };
  callOverlay.classList.remove("hidden");
  callStatus.textContent = incoming ? (video ? "Incoming video call" : "Incoming voice call") : "Starting call…";
  s.timeout = setTimeout(() => finish(s, "No answer", false, "timeout"), 45000);
  renderControls(s);
  return s;
}
function ring(s) {
  function play() {
    if (s.incoming) ringtone.play().catch(() => cue(740, 880));
    else cue(425, 425, 425, 425);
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
  acceptCallBtn.classList.toggle("hidden", !s.incoming || !!s.answering);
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
  localVideo.classList.toggle("hidden", !track?.enabled);
  localVideo.classList.toggle("mirrored", s.facing === "user");
  info.classList.toggle("compact", !!s.connected && s.video);
  timer.classList.toggle("hidden", !s.connected);
}

function attach(s, call) {
  s.call = call;
  call.on("close", () => finish(s, null, true));
  call.on("error", () => finish(s, "Call interrupted"));
  call.on("stream", stream => {
    if (session !== s) return;
    remoteVideo.srcObject = stream;
    remoteVideo.play().catch(() => {
      if (session === s) byId("resume-audio").classList.remove("hidden");
    });
    if (s.connected) return;
    s.connected = true;
    clearTimeout(s.timeout);
    silence(s);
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
      attach(s, peer.call(s.target, stream, { metadata:{ eventId:invite.id } }));
      ring(s);
      sendPushNotification({type:"call", receiverUid:s.contact, eventId:invite.id});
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
  connect(session);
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
  if (!remote && s.invite) signalEnd(s.invite,s.target,reason);
  byId("resume-audio").classList.add("hidden");
  silence(s);
  clearTimeout(s.timeout);
  clearInterval(s.clock);
  s.stream?.getTracks().forEach(t => t.stop());
  s.call?.close();
  remoteVideo.srcObject = localVideo.srcObject = null;
  callOverlay.classList.add("hidden");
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
    nameField.value = people.get(currentUser.uid)?.name || "";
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