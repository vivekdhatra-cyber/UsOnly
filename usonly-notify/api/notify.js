const admin = require("firebase-admin");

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

    const authHeader = req.headers.authorization || "";
    const idToken = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : null;
    if (!idToken) {
      return res.status(401).json({ error: "Missing auth token" });
    }

    const decoded = await admin.auth().verifyIdToken(idToken);
    const bodyData = typeof req.body === "string" ? JSON.parse(req.body) : req.body;
    const { receiverUid, type, eventId } = bodyData || {};
    const isCall = type === "call";
    if ((!isCall && type !== "message") || typeof receiverUid !== "string" ||
        !receiverUid || receiverUid.includes("/") || receiverUid === decoded.uid ||
        typeof eventId !== "string" || !/^[A-Za-z0-9]{20}$/.test(eventId)) {
      return res.status(400).json({ error: "Invalid notification" });
    }
    const db = admin.firestore();
    const ref = db.collection(isCall ? "callInvites" : "directMessages").doc(eventId);
    const event = (await ref.get()).data();
    if (!event || event.senderId !== decoded.uid ||
        (isCall ? event.receiverUid !== receiverUid : event.members[1] !== receiverUid) ||
        Date.now() - event.timestamp.toMillis() > (isCall ? 45000 : 120000)) {
      return res.status(403).json({error:"Invalid or expired event"});
    }
    const device = await db.collection("devices").doc(receiverUid).get();
    const fcmToken = device.data()?.fcmToken;
    if (!fcmToken) return res.status(200).json({ok:true});
    const first = await db.runTransaction(async tx => {
      if ((await tx.get(ref)).get("pushRequested")) return false;
      tx.update(ref, { pushRequested:true });
      return true;
    });
    if (!first) return res.status(200).json({ok:true});
    const callType = isCall ? (event.video ? "video" : "voice") : "";
    const title = isCall ? "Incoming " + callType + " call" : "New message";
    const body = "Open UsOnly";
    const message = {
      token: fcmToken,
      notification: {
        title: title || (isCall ? "Incoming Call" : "New Message"),
        body: body || (isCall ? "Tap to answer" : "You received a new message"),
      },
      data: {
        type: String(type || "message"),
        callType: String(callType || ""),
        senderUid: String(decoded.uid),
      },
      android: {
        priority: "high",
        ttl: isCall ? 30 * 1000 : 3600 * 1000,
        notification: {
          channelId: isCall ? "usonly_calls" : "usonly_messages",
          sound: "default",
          priority: isCall ? "max" : "high",
        },
      },
    };

    const responseId = await admin.messaging().send(message);
    return res.status(200).json({ ok: true, id: responseId });
  } catch (err) {
    console.error("Push error:", err);
    return res.status(500).json({ ok: false, error: "Notification failed" });
  }
};