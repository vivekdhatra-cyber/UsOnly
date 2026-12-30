const admin = require("firebase-admin");
const crypto = require("crypto");

function initFirebase() {
  if (!admin.apps.length) {
    const raw = process.env.FIREBASE_SERVICE_ACCOUNT;
    if (!raw) {
      throw new Error("FIREBASE_SERVICE_ACCOUNT env variable is missing");
    }
    const serviceAccount = JSON.parse(raw);
    if (serviceAccount.private_key) {
      serviceAccount.private_key = serviceAccount.private_key.replace(/\\n/g, "\n");
    }
    admin.initializeApp({
      credential: admin.credential.cert(serviceAccount),
    });
  }
}

module.exports = async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");

  if (req.method === "OPTIONS") {
    return res.status(200).end();
  }

  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  try {
    initFirebase();

    const bodyData = typeof req.body === "string" ? JSON.parse(req.body) : req.body;
    const db = admin.firestore();

    // Native Android background delivery acknowledgment (authenticated by per-message random deliveryAck token).
    if (bodyData?.type === "ack_delivered") {
      const { eventId, deliveryAck } = bodyData;
      if (typeof eventId !== "string" || !/^[A-Za-z0-9]{1,40}$/.test(eventId) ||
          typeof deliveryAck !== "string" || !/^[a-f0-9]{32}$/.test(deliveryAck)) {
        return res.status(400).json({ error: "Invalid ack" });
      }
      const msgRef = db.collection("directMessages").doc(eventId);
      const snap = await msgRef.get();
      const d = snap.data();
      if (!d) return res.status(404).json({ error: "Not found" });
      if (d.deliveredAt) return res.status(200).json({ ok: true });
      const expected = typeof d.deliveryAck === "string" ? d.deliveryAck : "";
      if (expected.length !== deliveryAck.length ||
          !crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(deliveryAck))) {
        return res.status(403).json({ error: "Invalid ack token" });
      }
      await msgRef.update({
        deliveredAt: admin.firestore.FieldValue.serverTimestamp(),
        deliveryAck: admin.firestore.FieldValue.delete(),
      });
      return res.status(200).json({ ok: true });
    }

    const authHeader = req.headers.authorization || "";
    const idToken = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : null;
    if (!idToken) {
      return res.status(401).json({ error: "Missing auth token" });
    }

    const decoded = await admin.auth().verifyIdToken(idToken);
    const { receiverUid, type, eventId, messageIds, mediaType, mediaData, fileName, caption, name, pronouns, status: profileStatus, bio } = bodyData || {};

    // Free-tier delivery receipt helper: marks messages as delivered for the authenticated recipient.
    if (type === "delivered") {
      if (!Array.isArray(messageIds) || !messageIds.length || messageIds.length > 50) {
        return res.status(400).json({ error: "Invalid messageIds" });
      }
      const validIds = messageIds.filter(id => typeof id === "string" && /^[A-Za-z0-9]{1,40}$/.test(id));
      if (!validIds.length) return res.status(200).json({ ok: true, updated: 0 });
      const refs = validIds.map(id => db.collection("directMessages").doc(id));
      const snaps = await db.getAll(...refs);
      const batch = db.batch();
      let updated = 0;
      for (const snap of snaps) {
        const d = snap.data();
        if (!d || d.members?.[1] !== decoded.uid || d.deliveredAt) continue;
        batch.update(snap.ref, { deliveredAt: admin.firestore.FieldValue.serverTimestamp() });
        updated++;
      }
      if (updated) await batch.commit();
      return res.status(200).json({ ok: true, updated });
    }

    // Free-tier inline media upload helper (compressed photos & small files <= ~750 KB).
    if (type === "media") {
      if (typeof receiverUid !== "string" || !receiverUid || receiverUid.includes("/") || receiverUid === decoded.uid) {
        return res.status(400).json({ error: "Invalid recipient" });
      }
      if (typeof mediaType !== "string" || !mediaType || mediaType.length > 80 ||
          typeof mediaData !== "string" || !mediaData.startsWith("data:") || mediaData.length > 900000) {
        return res.status(413).json({ error: "File is too large for free-tier sharing. Choose a photo or file under 650 KB." });
      }
      const safeName = typeof fileName === "string" && fileName.trim()
        ? fileName.trim().slice(0, 80)
        : (mediaType.startsWith("image/") ? "Photo" : mediaType.startsWith("video/") ? "Video" : "File");
      const [senderSnap, receiverSnap] = await Promise.all([
        db.collection("profiles").doc(decoded.uid).get(),
        db.collection("profiles").doc(receiverUid).get(),
      ]);
      if (!senderSnap.data()?.username || !receiverSnap.data()?.username) {
        return res.status(403).json({ error: "Invalid accounts" });
      }
      const safeCaption = typeof caption === "string" ? caption.trim().slice(0, 500) : "";
      const docData = {
        senderId: decoded.uid,
        members: [decoded.uid, receiverUid],
        text: safeCaption || safeName,
        mediaType,
        mediaData,
        fileName: safeName,
        timestamp: admin.firestore.FieldValue.serverTimestamp(),
      };
      if (safeCaption) docData.caption = safeCaption;
      const msgRef = await db.collection("directMessages").add(docData);
      return res.status(200).json({ ok: true, id: msgRef.id });
    }

    // Free-tier profile save fallback (updates only the authenticated user's own profile fields).
    if (type === "profile") {
      const update = {};
      if (typeof name === "string") update.name = name.trim().slice(0, 32);
      if (typeof pronouns === "string") update.pronouns = pronouns.trim().slice(0, 24);
      if (typeof profileStatus === "string") update.status = profileStatus.trim().slice(0, 60);
      if (typeof bio === "string") update.bio = bio.trim().slice(0, 160);
      await db.collection("profiles").doc(decoded.uid).set(update, { merge: true });
      return res.status(200).json({ ok: true });
    }

    const isCall = type === "call";
    const isCallEnd = type === "call_end";
    if ((!isCall && !isCallEnd && type !== "message") || typeof receiverUid !== "string" ||
        !receiverUid || receiverUid.includes("/") || receiverUid === decoded.uid ||
        typeof eventId !== "string" || !/^[A-Za-z0-9]{20}$/.test(eventId)) {
      return res.status(400).json({ error: "Invalid notification" });
    }
    const ref = db.collection((isCall || isCallEnd) ? "callInvites" : "directMessages").doc(eventId);
    const event = (await ref.get()).data();
    if (!event || event.senderId !== decoded.uid ||
        ((isCall || isCallEnd) ? event.receiverUid !== receiverUid : event.members[1] !== receiverUid) ||
        Date.now() - event.timestamp.toMillis() > ((isCall || isCallEnd) ? 60000 : 120000)) {
      return res.status(403).json({error:"Invalid or expired event"});
    }
    const device = await db.collection("devices").doc(receiverUid).get();
    const fcmToken = device.data()?.fcmToken;
    if (!fcmToken) return res.status(200).json({ok:true});
    if (isCallEnd) {
      const firstEnd = await db.runTransaction(async tx => {
        if ((await tx.get(ref)).get("endPushRequested")) return false;
        tx.update(ref, { endPushRequested: true });
        return true;
      });
      if (!firstEnd) return res.status(200).json({ok:true});
      const responseId = await admin.messaging().send({
        token: fcmToken,
        data: {
          type: "call_end",
          eventId: String(eventId),
          senderUid: String(decoded.uid),
        },
        android: {
          priority: "high",
          ttl: 30 * 1000,
        },
      });
      return res.status(200).json({ ok: true, id: responseId });
    }
    const deliveryAck = isCall ? "" : crypto.randomBytes(16).toString("hex");
    const first = await db.runTransaction(async tx => {
      if ((await tx.get(ref)).get("pushRequested")) return false;
      const update = { pushRequested: true };
      if (deliveryAck) update.deliveryAck = deliveryAck;
      tx.update(ref, update);
      return true;
    });
    if (!first) return res.status(200).json({ok:true});

    const [senderSnap, nicknameSnap] = await Promise.all([
      db.collection("profiles").doc(decoded.uid).get(),
      db.collection("profiles").doc(receiverUid).collection("nicknames").doc(decoded.uid).get(),
    ]);
    const senderProfile = senderSnap.data() || {};
    const senderHandle = senderProfile.username ? "@" + senderProfile.username : "";
    const senderName = nicknameSnap.data()?.value || senderProfile.name || senderHandle || "UsOnly";
    const callType = isCall ? (event.video ? "video" : "voice") : "";
    const previewBody = event.mediaType
      ? (event.mediaType.startsWith("image/") ? "Photo" : event.mediaType.startsWith("video/") ? "Video" : (event.fileName || "File"))
      : String(event.text || "New message").slice(0, 140);

    // Messages are sent as high-priority data-only payloads so Android always wakes
    // UsOnlyFirebaseMessagingService (even when minimized/screen-off) to display the
    // notification AND send back a real delivery receipt (grey double tick).
    const message = isCall
      ? {
          token: fcmToken,
          data: {
            type: "call",
            callType: String(callType),
            senderUid: String(decoded.uid),
            senderName: String(senderName),
            senderHandle: String(senderHandle),
            eventId: String(eventId),
            senderPeer: String(event.senderPeer || ""),
          },
          android: {
            priority: "high",
            ttl: 45 * 1000,
          },
        }
      : {
          token: fcmToken,
          data: {
            type: "message",
            callType: "",
            senderUid: String(decoded.uid),
            senderName: String(senderName),
            senderHandle: String(senderHandle),
            title: String(senderName),
            body: String(previewBody),
            eventId: String(eventId),
            deliveryAck: String(deliveryAck),
          },
          android: {
            priority: "high",
            ttl: 3600 * 1000,
          },
        };

    const responseId = await admin.messaging().send(message);
    return res.status(200).json({ ok: true, id: responseId });
  } catch (err) {
    console.error("Push error:", err);
    return res.status(500).json({ ok: false, error: "Notification failed" });
  }
};
