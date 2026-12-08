'use strict';
const assert=require('node:assert/strict');
const {once}=require('node:events');
const {test}=require('node:test');
process.env.PORT='0';
const {server,wss,rooms}=require('./server');
const WebSocket=require('ws');
function peer(url){
 const ws=new WebSocket(url),inbox=[],waiters=[];
 ws.on('message',(raw,binary)=>{const m=binary?raw:JSON.parse(raw);const i=waiters.findIndex(w=>w.pred(m));if(i>=0){const w=waiters.splice(i,1)[0];clearTimeout(w.timer);w.resolve(m);}else inbox.push(m);});
 const wait=pred=>new Promise((resolve,reject)=>{const i=inbox.findIndex(pred);if(i>=0)return resolve(inbox.splice(i,1)[0]);const w={pred,resolve,timer:setTimeout(()=>{const i=waiters.indexOf(w);if(i>=0)waiters.splice(i,1);reject(Error('Message timeout'));},3000)};waiters.push(w);});
 return {ws,wait,send:m=>ws.send(JSON.stringify(m))};
}
test('HTTP and two-player online session',async()=>{
 if(!server.listening)await once(server,'listening');
 const port=server.address().port;
 const response=await fetch('http://127.0.0.1:'+port+'/');assert.equal(response.status,200);assert.match(await response.text(),/Create private room/);
 const url='ws://127.0.0.1:'+port+'/ws';
 const host=peer(url),guest=peer(url),extra=peer(url);
 try{
 await Promise.all([once(host.ws,'open'),once(guest.ws,'open'),once(extra.ws,'open')]);
 host.send({type:'create'});const created=await host.wait(m=>m.type==='joined');assert.equal(created.slot,1);
 guest.send({type:'join',code:created.code});assert.equal((await guest.wait(m=>m.type==='joined')).slot,2);
 extra.send({type:'join',code:created.code});assert.match((await extra.wait(m=>m.type==='error')).message,/full/);
 host.send({type:'select',shape:'shigechi'});guest.send({type:'select',shape:'giorno'});
 host.send({type:'ready',ready:true});guest.send({type:'ready',ready:true});
 const [a,b]=await Promise.all([host.wait(m=>m.type==='start'),guest.wait(m=>m.type==='start')]);assert.deepEqual(a,b);assert.equal(a.p1,'shigechi');assert.equal(a.p2,'giorno');assert(a.map>=0&&a.map<7);
 guest.send({type:'input',key:'a',down:true});assert.deepEqual(await host.wait(m=>m.type==='input'),{type:'input',key:'a',down:true});
 guest.send({type:'input',key:'a',down:false});assert.equal((await host.wait(m=>m.type==='input')).down,false);
 guest.send({type:'release'});assert.equal((await host.wait(m=>m.type==='release')).type,'release');
 host.ws.send(Buffer.from([1,2,3]),{binary:true});assert.deepEqual(await guest.wait(Buffer.isBuffer),Buffer.from([1,2,3]));
 host.send({type:'hud',players:[{score:1},{score:0}]});assert.equal((await guest.wait(m=>m.type==='hud')).players[0].score,1);
 host.send({type:'rtc',kind:'offer',payload:{type:'offer',sdp:'test'}});assert.equal((await guest.wait(m=>m.type==='rtc')).kind,'offer');
 guest.send({type:'stream-mode',mode:'rtc'});assert.equal((await host.wait(m=>m.type==='stream-mode')).mode,'rtc');
 host.send({type:'rematch-lobby'});await guest.wait(m=>m.type==='lobby'&&!m.playing&&m.players.every(p=>p&&!p.ready));
 host.send({type:'select',shape:'random'});guest.send({type:'select',shape:'random'});
 await host.wait(m=>m.type==='lobby'&&m.players.every(p=>p?.shape==='random')&&!m.playing);
 let previous=a;
 for(let i=0;i<12;i++){
  host.send({type:'ready',ready:true});guest.send({type:'ready',ready:true});
  const [h,g]=await Promise.all([host.wait(m=>m.type==='start'),guest.wait(m=>m.type==='start')]);
  assert.deepEqual(h,g);assert(h.random1&&h.random2);assert.notEqual(h.map,previous.map);assert.notEqual(h.p1,previous.p1);assert.notEqual(h.p2,previous.p2);previous=h;
  host.send({type:'rematch-lobby'});await guest.wait(m=>m.type==='lobby'&&!m.playing&&m.players.every(p=>p?.shape==='random'&&!p.ready));
 }
 guest.send({type:'leave'});assert.equal((await host.wait(m=>m.type==='ended')).type,'ended');assert.equal(rooms.size,0);
 }finally{for(const p of [host,guest,extra])p.ws.terminate();wss.close();await new Promise(r=>server.close(r));}
});
