// Exercise the HTTP and cleanup handlers without a cloud account or uploaded user data.
const fs = require("node:fs"), vm = require("node:vm"), assert = require("node:assert/strict");
let now=10000000, uid="alice", failed=false;
const records=new Map(), files=new Map(), id="A".repeat(20);
function ref(path) {
  return {path,id, get:async()=>({data:()=>records.get(path)}),
    create:async data=>records.set(path,data)};
}
const db={
  getAll:async()=>[{data:()=>({username:"alice"})},{data:()=>({username:"bob"})}],
  collection:name=>({
    doc:(key=id)=>ref(name+"/"+key),
    where:(_,op,cutoff)=>({limit:()=>({get:async()=>({
      docs:[...records].filter(([key,data])=>key.startsWith(name+"/")&&data.due.toMillis()<=cutoff.toMillis())
        .map(([key])=>({id,ref:ref(key)}))
    })})})
  }),
  batch:()=>({update:(r,d)=>records.set(r.path,d),create:(r,d)=>records.set(r.path,d),
    delete:r=>records.delete(r.path),commit:async()=>{}})
};
const config={iamConfiguration:{publicAccessPrevention:"enforced",uniformBucketLevelAccess:{enabled:true}}};
const storage={bucket:()=>({getMetadata:async()=>[config],file:path=>({
  save:async bytes=>files.set(path,bytes), download:async()=>[files.get(path)],
  delete:async()=>{if(failed)throw Error();files.delete(path)}
})})};
const stamp=n=>({toMillis:()=>n});
const mocks={onRequest:(_,fn)=>fn,onSchedule:(_,fn)=>fn,defineString:()=>({value:()=>"test"}),
  initializeApp(){},getAuth:()=>({verifyIdToken:async()=>({uid})}),
  getFirestore:()=>db,Timestamp:{now:()=>stamp(now),fromMillis:stamp},getStorage:()=>storage};
const handlers={};
vm.runInNewContext(fs.readFileSync("functions/index.js","utf8"),{exports:handlers,require:()=>mocks,Date:{now:()=>now}});
const request=(method,rawBody,authorized=true)=>handlers.chatMedia({
  method,query:{id,to:"bob"},get:()=>authorized?"Bearer test":"",rawBody
},{set(){},type(){return this},sendStatus:n=>n,send:b=>b,json:d=>d});
(async()=>{
  const png=Buffer.from("89504e470d0a1a0a00000000","hex");
  const mp4=Buffer.from("000000186674797069736f6d","hex");
  assert.equal(await request("GET",null,false),401);
  assert.equal(await request("POST",Buffer.alloc(12)),415);
  assert.equal(await request("POST",Buffer.alloc(20*1024*1024+1)),413);
  config.versioning={enabled:true};
  assert.equal(await request("POST",png),503);
  config.versioning.enabled=false;
  for (const data of [png,mp4]) {
    uid="alice";
    assert.equal((await request("POST",data)).id,id);
    uid="cara";
    assert.equal(await request("GET"),404);
    uid="bob";
    now+=3599999;
    await handlers.clearExpiredMedia();
    assert.equal(await request("GET"),data);
    now++;
    assert.equal(await request("GET"),410);
    failed=true;
    await assert.rejects(handlers.clearExpiredMedia());
    assert(records.has("mediaExpiry/"+id));
    failed=false;
    await handlers.clearExpiredMedia();
    assert.equal(files.size+records.size,0);
  }
  console.log("PASS: mock media uploads, participant checks, one-hour cutoff, deletion and retry");
})().catch(e=>{console.error(e);process.exitCode=1});
