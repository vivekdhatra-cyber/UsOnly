const {onRequest} = require("firebase-functions/v2/https");
const {onSchedule} = require("firebase-functions/v2/scheduler");
const {defineString} = require("firebase-functions/params");
const {initializeApp} = require("firebase-admin/app");
const {getAuth} = require("firebase-admin/auth");
const {getFirestore,Timestamp} = require("firebase-admin/firestore");
const {getStorage} = require("firebase-admin/storage");
initializeApp();
const bucketName = defineString("CHAT_MEDIA_BUCKET");
const db = getFirestore();
const VIDEO_TTL = 15 * 60 * 1000; // 15 minutes server retention for uploaded videos/media
const messages = db.collection("directMessages");
const jobs = db.collection("mediaExpiry");
const bucket = () => getStorage().bucket(bucketName.value());
const object = id => bucket().file("temporary-chat/" + id);

function mediaType(b) {
  if (b.length < 12) return null;
  if (b[0] === 255 && b[1] === 216 && b[2] === 255) return "image/jpeg";
  if (b.readUInt32BE(0) === 0x89504e47 && b.readUInt32BE(4) === 0x0d0a1a0a) return "image/png";
  if (b.toString("ascii",0,4) === "RIFF" && b.toString("ascii",8,12) === "WEBP") return "image/webp";
  if (b.readUInt32BE(0) === 0x1a45dfa3 && b.subarray(0,128).includes("webm")) return "video/webm";
  if (b.toString("ascii",4,8) === "ftyp" && /^(isom|iso[2-9]|mp4[12]|avc1|M4V |MSNV|dash)/.test(b.toString("ascii",8,12))) return "video/mp4";
  return null;
}

exports.chatMedia = onRequest({cors:true, memory:"512MiB", concurrency:3, maxInstances:5, timeoutSeconds:120}, async (req,res) => {
  res.set("Cache-Control","private, no-store");
  res.set("X-Content-Type-Options","nosniff");
  let uid;
  try {
    const match = /^Bearer (.+)$/.exec(req.get("authorization") || "");
    if (!match) return res.sendStatus(401);
    uid = (await getAuth().verifyIdToken(match[1])).uid;
  } catch { return res.sendStatus(401); }
  if (req.method === "GET") {
    const id = req.query.id;
    if (typeof id !== "string" || !/^[a-zA-Z0-9]{20}$/.test(id)) return res.sendStatus(400);
    const item = (await messages.doc(id).get()).data();
    if (!item?.mediaType || !item.members.includes(uid)) return res.sendStatus(404);
    const deadline = item.expiresAt.toMillis();
    if (Date.now() >= deadline) return res.sendStatus(410);
    const [bytes] = await object(id).download();
    if (Date.now() >= deadline) return res.sendStatus(410);
    return res.type(item.mediaType).send(bytes);
  }
  if (req.method !== "POST") return res.sendStatus(405);
  const recipient = req.query.to;
  if (typeof recipient !== "string" || !recipient || recipient.includes("/") || recipient === uid) return res.sendStatus(400);
  const bytes = req.rawBody;
  if (!bytes?.length || bytes.length > 20*1024*1024) return res.sendStatus(413);
  const type = mediaType(bytes);
  if (!type) return res.sendStatus(415);
  const profiles = await db.getAll(...[uid,recipient].map(id=>db.collection("profiles").doc(id)));
  if (!profiles.every(p=>p.data()?.username)) return res.sendStatus(403);
  // Refuse buckets that retain deleted versions or allow public access.
  const [config] = await bucket().getMetadata();
  if (Number(config.softDeletePolicy?.retentionDurationSeconds || 0) ||
      config.versioning?.enabled || config.retentionPolicy || config.defaultEventBasedHold ||
      config.iamConfiguration?.publicAccessPrevention !== "enforced" ||
      !config.iamConfiguration?.uniformBucketLevelAccess?.enabled) return res.sendStatus(503);
  const ref = messages.doc(), job = jobs.doc(ref.id);
  // Queue orphan cleanup before writing any bytes, including interrupted uploads.
  await job.create({due:Timestamp.fromMillis(Date.now()+300000)});
  await object(ref.id).save(bytes,{resumable:false,metadata:{contentType:type,cacheControl:"private, no-store"}});
  const now = Date.now(), expiresAt = Timestamp.fromMillis(now+VIDEO_TTL);
  const batch = db.batch();
  batch.update(job,{due:expiresAt});
  batch.create(ref,{senderId:uid,members:[uid,recipient],mediaType:type,expiresAt,
    timestamp:Timestamp.fromMillis(now),text:type.startsWith("video/")?"Video":"Photo"});
  await batch.commit();
  return res.json({id:ref.id});
});

exports.clearExpiredMedia = onSchedule({schedule:"every 1 minutes",timeoutSeconds:240}, async () => {
  const due = await jobs.where("due","<=",Timestamp.now()).limit(500).get();
  const pending = [...due.docs];
  let failures = 0;
  await Promise.all(Array.from({length:10},async () => {
    while (pending.length) {
      const job = pending.pop();
      try {
        await object(job.id).delete({ignoreNotFound:true});
        const batch = db.batch();
        batch.delete(messages.doc(job.id));
        batch.delete(job.ref);
        await batch.commit();
      } catch { failures++; } // Keep the job for the next run.
    }
  }));
  if (failures) throw Error("Media deletion failures: " + failures);
});
