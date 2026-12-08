'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {WebSocketServer, WebSocket} = require('ws');
const PORT = Number(process.env.PORT || 10000);
const ROSTER = ['x','pentagon','giorno','heart','star5','kakyoin','circle','star10','mechamaru','plus','polnareff','shigechi','trish'];
const INPUT = new Set(['w','a','s','d','v','b','n','m']);
const rooms = new Map();
const server = http.createServer((req,res)=>{
 const url = new URL(req.url,'http://localhost');
 if(req.method!=='GET' && req.method!=='HEAD'){res.writeHead(405);return res.end();}
 if(url.pathname==='/health'){res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'});return res.end(JSON.stringify({ok:true,rooms:rooms.size}));}
 if(url.pathname!=='/'&&url.pathname!=='/index.html'){res.writeHead(404);return res.end('Not found');}
 res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-cache','X-Content-Type-Options':'nosniff'});
 if(req.method==='HEAD')return res.end();
 fs.createReadStream(path.join(__dirname,'public','index.html')).pipe(res);
});
const wss = new WebSocketServer({noServer:true,maxPayload:256*1024,perMessageDeflate:false});
const send=(ws,msg)=>{if(ws?.readyState===WebSocket.OPEN&&ws.bufferedAmount<512*1024)ws.send(JSON.stringify(msg));};
const err=(ws,message)=>send(ws,{type:'error',message});
function state(room){return {type:'lobby',code:room.code,players:room.players.map((p,i)=>p?{slot:i+1,shape:p.shape,ready:p.ready}:null),playing:room.playing};}
function broadcast(room,msg){for(const p of room.players)if(p)send(p.ws,msg);}
function leave(ws){
 const room=ws.room;if(!room)return;ws.room=null;
 const slot=ws.slot;room.players[slot-1]=null;
 // No migration of the host simulation; the surviving browser returns home.
 for(const p of room.players)if(p){send(p.ws,{type:'ended',message:'Your opponent left the room.'});p.ws.room=null;p.ws.slot=0;}
 rooms.delete(room.code);
}
function code(){let c;do{c=crypto.randomBytes(4).toString('hex').toUpperCase().slice(0,7);}while(rooms.has(c));return c;}
function join(ws,room,slot){ws.room=room;ws.slot=slot;room.players[slot-1]={ws,shape:'random',ready:false};send(ws,{type:'joined',slot,code:room.code});broadcast(room,state(room));}
const pickMap=previous=>{const pool=[0,1,2,3,4,5,6].filter(i=>i!==previous);return pool[crypto.randomInt(pool.length)];};
const pick=(shape,previous)=>{if(shape!=='random')return shape;const pool=ROSTER.filter(s=>s!==previous);return pool[crypto.randomInt(pool.length)];};
server.on('upgrade',(req,socket,head)=>{
 const url=new URL(req.url,'http://localhost');
 // Browser requests must originate from the same deployed site.
 const origin=req.headers.origin;
 if(url.pathname!=='/ws'||(origin&&(()=>{try{return new URL(origin).host!==req.headers.host;}catch{return true;}})())){socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');socket.destroy();return;}
 wss.handleUpgrade(req,socket,head,ws=>wss.emit('connection',ws));
});
wss.on('connection',ws=>{
 ws.alive=true;ws.room=null;ws.slot=0;ws.windowStart=Date.now();ws.messages=0;ws.frames=0;
 ws.on('pong',()=>ws.alive=true);
 ws.on('error',()=>leave(ws));
 ws.on('close',()=>leave(ws));
 ws.on('message',(raw,binary)=>{
  if(Date.now()-ws.windowStart>=1000){ws.windowStart=Date.now();ws.messages=0;ws.frames=0;}
  if(++ws.messages>140){ws.close(1008,'Rate limit');return;}
  if(binary){
   const room=ws.room;
   if(!room?.playing||ws.slot!==1||++ws.frames>30||raw.length>200*1024)return;
   const guest=room.players[1]?.ws;
   // Drop obsolete frames rather than building a latency-inducing backlog.
   if(guest?.readyState===WebSocket.OPEN&&guest.bufferedAmount<200*1024)guest.send(raw,{binary:true});
   return;
  }
  if(raw.length>16*1024)return;
  let m;try{m=JSON.parse(raw);}catch{return;}
  if(!m||typeof m.type!=='string')return;
  if(m.type==='create'){
   if(ws.room)return err(ws,'Leave the current room first.');
   if(rooms.size>=100)return err(ws,'Server is busy. Try again later.');
   const room={code:code(),players:[null,null],playing:false};rooms.set(room.code,room);join(ws,room,1);return;
  }
  if(m.type==='join'){
   if(ws.room)return err(ws,'Leave the current room first.');
   const room=rooms.get(String(m.code||'').trim().toUpperCase());
   if(!room)return err(ws,'Room not found. Check the code.');
   if(room.players[1]||room.playing)return err(ws,'Room is full.');
   join(ws,room,2);return;
  }
  const room=ws.room;if(!room)return;
  const player=room.players[ws.slot-1],other=room.players[2-ws.slot]?.ws;
  if(m.type==='leave'){leave(ws);return;}
  if(m.type==='select'&&!room.playing){
   if(m.shape!=='random'&&!ROSTER.includes(m.shape))return;
   player.shape=m.shape;player.ready=false;broadcast(room,state(room));return;
  }
  if(m.type==='ready'&&!room.playing){
   player.ready=m.ready===true;broadcast(room,state(room));
   if(room.players.every(p=>p?.ready)){
    room.playing=true;room.match={p1:pick(room.players[0].shape,room.match?.p1),p2:pick(room.players[1].shape,room.match?.p2),random1:room.players[0].shape==='random',random2:room.players[1].shape==='random',map:pickMap(room.lastMap ?? room.match?.map)};
    room.lastMap=room.match.map;broadcast(room,{type:'start',...room.match});}
   return;
  }
  if(!room.playing)return;
  if(m.type==='input'&&ws.slot===2&&INPUT.has(m.key)&&typeof m.down==='boolean'){send(other,{type:'input',key:m.key,down:m.down});return;}
  if(m.type==='release'&&ws.slot===2){send(other,{type:'release'});return;}
  if(m.type==='hud'&&ws.slot===1&&Array.isArray(m.players)&&m.players.length===2){if(Number.isInteger(m.map)&&m.map>=0&&m.map<7)room.lastMap=m.map;send(other,m);return;}
  if(m.type==='rematch-lobby'&&ws.slot===1){room.playing=false;for(const p of room.players)if(p)p.ready=false;broadcast(room,state(room));return;}
  // Optional peer-to-peer video. Server relay remains available if ICE fails.
  if(m.type==='rtc'&&['offer','answer','candidate'].includes(m.kind)&&m.payload&&typeof m.payload==='object'){send(other,m);return;}
  if(m.type==='stream-mode'&&ws.slot===2&&['relay','rtc'].includes(m.mode)){send(other,{type:'stream-mode',mode:m.mode});return;}
 });
});
const timer=setInterval(()=>{for(const ws of wss.clients){if(!ws.alive){ws.terminate();continue;}ws.alive=false;ws.ping();}},15000);timer.unref();
server.listen(PORT,'0.0.0.0',()=>console.log('Stand Brawl listening on '+PORT));
module.exports={server,wss,rooms};
