// Run via firebase emulators:exec --only firestore --project demo-usonly "node firestore.test.cjs"
const assert = require("node:assert/strict");
const {initializeApp,deleteApp} = require("firebase/app");
const {collection,getDocs,getFirestore,connectFirestoreEmulator,runTransaction,doc,getDoc,
  serverTimestamp,setDoc,updateDoc,onSnapshot} = require("firebase/firestore");
const host = process.env.FIRESTORE_EMULATOR_HOST || "";
assert.match(host,/^127\.0\.0\.1:\d+$/, "Local emulator required");
const apps=[];
function client(uid) {
  const app=initializeApp({projectId:"demo-usonly"},uid);
  apps.push(app);
  const db=getFirestore(app);
  connectFirestoreEmulator(db,"127.0.0.1",Number(host.split(":")[1]),{mockUserToken:{sub:uid}});
  return db;
}
async function register(db,uid) {
  const profile=doc(db,"profiles",uid),handle=doc(db,"usernames",uid);
  await runTransaction(db,async tx=>{
    assert(!(await tx.get(profile)).exists());
    assert(!(await tx.get(handle)).exists());
    tx.set(handle,{uid});
    tx.set(profile,{username:uid},{merge:true});
  });
  await setDoc(profile,{peerId:uid+"-peer"},{merge:true});
}
async function test() {
  const a=client("alice"),b=client("bob"),c=client("cara");
  await Promise.all([register(a,"alice"),register(b,"bob"),register(c,"cara")]);
  const denied = fn=>assert.rejects(fn,e=>e.code==="permission-denied");
  const invite=db=>doc(db,"callInvites","sample");
  await setDoc(invite(a),{senderId:"alice",receiverUid:"bob",video:true,
    senderPeer:"alice-peer",receiverPeer:"bob-peer",timestamp:serverTimestamp()});
  const observed=new Promise((resolve,reject)=>{
    const timeout=setTimeout(()=>reject(Error("Missing status")),8000);
    const stop=onSnapshot(invite(a),snap=>{
      if(snap.data()?.endReason==="declined"){clearTimeout(timeout);stop();resolve();}
    },reject);
  });
  await updateDoc(invite(b),{endReason:"declined",endedAt:serverTimestamp()});
  await observed;
  const msg=db=>doc(db,"directMessages","sample");
  await setDoc(msg(a),{senderId:"alice",members:["alice","bob"],text:"test",timestamp:serverTimestamp()});
  await updateDoc(msg(b),{seenAt:serverTimestamp()});
  assert.equal((await getDoc(doc(c,"usernames","bob"))).data().uid,"bob");
  assert.equal((await getDoc(doc(c,"profiles","bob"))).data().username,"bob");
  await denied(()=>getDocs(collection(c,"profiles")));
  await denied(()=>getDocs(collection(c,"usernames")));
  await denied(()=>setDoc(doc(c,"usernames","bob"),{uid:"cara"}));
  await denied(()=>getDoc(invite(c)));
  await denied(()=>updateDoc(invite(c),{endReason:"declined",endedAt:serverTimestamp()}));
  await denied(()=>updateDoc(invite(a),{endReason:"cancelled",endedAt:serverTimestamp()}));
  await denied(()=>getDoc(msg(c)));
  console.log("PASS: exact lookup, directory listing denied, three new profiles, username protection, caller observed decline, unrelated accounts denied");
}
test().catch(error=>{console.error(error);process.exitCode=1}).finally(()=>Promise.all(apps.map(deleteApp)));
