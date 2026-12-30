const fs = require("node:fs");
const vm = require("node:vm");
const assert = require("node:assert/strict");
const html = fs.readFileSync("www/index.html","utf8");
function element(){
  return {children:[],value:"",classList:{add(){},remove(){},toggle(){}},
    close(){},showModal(){},focus(){},removeAttribute(){},setAttribute(){},addEventListener(){},append(...nodes){this.children.push(...nodes)},
    replaceChildren(){this.children=[]}};
}
const nodes = Object.fromEntries([...html.matchAll(/ id="([^"]+)"/g)].map(m=>[m[1],element()]));
let authChanged, write, push, confirm;
const listeners = {};
const env = {
  firebaseConfig:{projectId:"test"},NOTIFY_SERVER_URL:"https://example.invalid",localStorage:{getItem(){},setItem(){}},getDoc:async()=>({data:()=>({username:"alice"})}),console,window:{},document:{getElementById:id=>{assert(nodes[id],id);return nodes[id]},
  addEventListener(){}, createElement:element}, Audio:class{pause(){} play(){return Promise.resolve()}},
  initializeApp(){},getAuth(){},getFirestore(){},onAuthStateChanged(_,fn){authChanged=fn},
  onSnapshot(ref,fn){listeners[ref]=fn;return ()=>delete listeners[ref]},
  collection:(_,...parts)=>parts.join("/"),doc:(_,...parts)=>parts.join("/"),where:(...args)=>args,
  query:(name,filter)=>{assert.deepEqual(filter,["members","array-contains","alice"]);return name},
  setDoc:async(ref,data)=>{env.saved={ref,data}},deleteDoc:async ref=>{env.deleted=ref},serverTimestamp:()=>1,addDoc:(_,data)=>{write=data;return new Promise(resolve=>confirm=resolve)},
  fetch:async(_,options)=>{push=JSON.parse(options.body);return {ok:true}},setTimeout,clearTimeout,setInterval,clearInterval
};
vm.runInNewContext(fs.readFileSync("www/app.js","utf8").replace(/^import .*$/gm,""),env);
const snap = data=>Object.entries(data).map(([id,value])=>({id,data:()=>value}));
(async()=>{
  assert.equal(nodes["login-btn"].textContent,"Create account");
  nodes.signup.onclick();
  assert.equal(nodes["login-btn"].textContent,"Sign in");
  assert(!nodes.identity);
  authChanged(null);
  authChanged({uid:"alice",getIdToken:async()=>"test"});
  await new Promise(setImmediate);
  const profiles={alice:{username:"alice"},bob:{username:"bob122",name:"Bob",peerId:"b"},cara:{username:"cara",name:"Cara",peerId:"c"}};
  listeners["profiles/alice"]({data:()=>profiles.alice});
  assert(!listeners.profiles);
  assert.equal(nodes.people.children.length,0);
  const calls=[];
  env.getDoc=async ref=>{
    calls.push(ref);
    return {data:()=>ref==="usernames/bob122"?{uid:"bob"}:profiles[ref.split("/")[1]]};
  };
  nodes.search.value="bob";
  nodes.search.oninput();
  assert.equal(calls.length,0);
  await nodes["find-user"].onsubmit({preventDefault(){}});
  assert.equal(nodes.people.children.length,0);
  nodes.search.value="@BOB122";
  await nodes["find-user"].onsubmit({preventDefault(){}});
  assert.deepEqual(calls,["usernames/bob","usernames/bob122","profiles/bob"]);
  assert.equal(nodes.people.children.length,1);
  nodes.people.children[0].onclick();
  assert.equal(nodes.people.children.length,0);
  assert.equal(vm.runInNewContext("partnerPeerId",env),null);
  nodes.back.onclick();
  assert.equal(nodes.people.children.length,0);
  console.log("PASS: empty inbox, exact search, no connection on lookup, calls locked before first message");
  const history=snap({a:{members:["bob","alice"],senderId:"bob",text:"from Bob"},
    b:{members:["alice","cara"],senderId:"alice",text:"for Cara"}});
  listeners.directMessages(history);
  for (const id of ["bob","cara"]) listeners["profiles/"+id]({data:()=>profiles[id]});
  assert.equal(nodes.people.children.length,2);
  const run = code=>vm.runInNewContext(code,env);
  run('selectContact("bob")');
  assert.deepEqual(nodes.messages.children.map(d=>d.textContent),["from Bob"]);
  assert.equal(run("normalize(' @AbC122 ')"),"abc122");
  assert(!run("validHandle('hi/there')"));
  nodes["edit-nickname"].onclick();
  nodes.nickname.value="Study Buddy";
  await nodes["nickname-form"].onsubmit({preventDefault(){}});
  assert.equal(env.saved.ref,"profiles/alice/nicknames/bob");
  listeners["profiles/alice/nicknames"](snap({bob:env.saved.data}));
  assert.equal(nodes["contact-name"].textContent,"Study Buddy");
  assert.equal(nodes["partner-status"].textContent,"@bob122");
  for(const term of ["study","@BOB122"]){
    nodes.search.value=term; nodes.search.oninput();
    assert.equal(nodes.people.children.length,1);
  }
  nodes.nickname.value="";
  await nodes["nickname-form"].onsubmit({preventDefault(){}});
  assert.equal(env.deleted,"profiles/alice/nicknames/bob");
  listeners["profiles/alice/nicknames"]([]);
  assert.equal(nodes["contact-name"].textContent,"Bob");
  const writes=[];
  env.runTransaction=(_,fn)=>fn({get:async ref=>({data:()=>undefined,exists:()=>ref==="usernames/taken"}),set:(ref,data)=>writes.push([ref,data])});
  await assert.rejects(run("claimUsername('alice','taken')"),/taken/);
  assert.equal(writes.length,0);
  await run("claimUsername('alice','abc122')");
  assert.deepEqual(writes.map(pair=>pair[0]),["usernames/abc122","profiles/alice"]);
  nodes["message-input"].value="hello";
  const pending=nodes["message-form"].onsubmit({preventDefault(){}});
  run('selectContact("cara")');
  assert.deepEqual(nodes.messages.children.map(d=>d.textContent),["for Cara"]);
  assert.equal(run("partnerPeerId"),"c");
  assert.equal(nodes.messages.children[0].receipt.textContent,"✓");
  history[1].data().seenAt=1;
  history.docChanges=()=>[];
  listeners.directMessages(history);
  assert.equal(nodes.messages.children[0].receipt.textContent,"✓✓");
  confirm({id:"event"});
  await pending;
  await new Promise(setImmediate);
  assert.deepEqual([...write.members],["alice","bob"]);
  assert.equal(push.receiverUid,"bob");
  nodes.search.value="bob";
  nodes.search.oninput();
  assert.equal(nodes.people.children.length,1);
  history.docChanges=()=>[{type:"added",doc:history[0]}];
  listeners.directMessages(history);
  assert.equal(run('unread.get("bob")'),1);
  run('selectContact("bob")');
  assert.equal(run("unread.size"),0);
  const row=nodes.messages.children[0];
  row.contains=el=>el===row;
  row.getBoundingClientRect=nodes.messages.getBoundingClientRect=()=>({left:0,top:10,bottom:90,width:100});
  env.document.elementFromPoint=()=>row;
  env.document.hasFocus=()=>true;
  env.window.innerHeight=600;
  env.updateDoc=async ref=>{env.marked=ref};
  env.document.hidden=true;
  run("markVisible()");
  assert(!env.marked);
  env.document.hidden=false;
  run("markVisible()");
  assert.equal(env.marked,"directMessages/a");
  let deadline=Date.now()+3600000;
  history.push(...snap({file:{members:["bob","alice"],senderId:"bob",text:"Video",mediaType:"video/mp4",expiresAt:{toMillis:()=>deadline}}}));
  listeners.directMessages(history);
  assert(run('bubbles.has("file")'));
  env.URL={revokeObjectURL:url=>env.revoked=url};
  run('Object.assign(bubbles.get("file"),{url:"blob:test",player:{removeAttribute(){},pause(){},load(){}}})');
  deadline=Date.now()-1;
  run("expireMedia()");
  assert.equal(env.revoked,"blob:test");
  assert(!run('bubbles.has("file")'));
  assert.equal(run('threads.get("bob").length'),1);
  const { EventEmitter } = require("node:events");
  env.updateDoc=async(ref,data)=>{env.signal={ref,data}};
  const sessionFor = (incoming,video,ref) => {
    const s=run("begin("+video+","+incoming+",'bob')");
    env.active=s;
    s.call=new EventEmitter();
    s.call.close=()=>{s.closed=true};
    run("watchInvite(active,{id:'"+ref+"'})");
    return s;
  };
  env.onSnapshot=(ref,fn)=>{listeners[ref.id]=fn;return ()=>delete listeners[ref.id]};
  for (const video of [false,true]) {
    const receiver=sessionFor(true,video,"one");
    run("ring(active)");
    nodes["end-call-btn"].onclick();
    assert.equal(env.signal.data.endReason,"declined");
    assert(receiver.closed && !listeners.one);
    const caller=sessionFor(false,video,"two");
    let stopped=false;
    caller.stream={getTracks:()=>[{stop(){stopped=true}}]};
    run("ring(active)");
    const late=listeners.two;
    late({data:()=>env.signal.data});
    assert(stopped && caller.closed && !run("session"));
    assert.equal(nodes["call-notice"].textContent,"Call declined");
    const next=sessionFor(false,video,"three");
    late({data:()=>({endReason:"declined"})});
    assert.equal(run("session"),next);
    const link=env.link=new EventEmitter();
    Object.assign(link,{peer:"b",metadata:{endFor:"three"},close:()=>link.emit("close")});
    run("receiveEnd(link)");
    link.emit("data","busy");
    assert(!run("session"));
    sessionFor(false,video,"four");
    nodes["end-call-btn"].onclick();
    assert.equal(env.signal.data.endReason,"cancelled");
    sessionFor(true,video,"five");
    listeners.five({data:()=>env.signal.data});
    assert(!run("session"));
  }
  run("clearTimeout(noticeTimer)");
  console.log("PASS: voice and video decline, cancellation, busy, stream cleanup and stale events");
  authChanged(null);
  assert.equal(run("threads.size + people.size"),0);
  assert.deepEqual(Object.keys(listeners),[]);
  console.log("PASS: signup, username conflict, nickname privacy paths, directory, search, separate threads, call target, pending push, read receipts, media expiry and logout");
})().catch(error=>{ console.error(error); process.exitCode=1 });

