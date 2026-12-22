'use strict';

// Stand Brawl Multiplayer v2
// Host-authoritative rooms: 2 humans play 1v1 with no bots; a 3rd human
// joining the lobby makes it 2v2 (teams 1+3 vs 2+4) with a bot in the 4th
// slot, and a 4th human replaces that bot (including mid-match takeover). Exact character selection, server-owned readiness, WebRTC
// signalling relay, input relay, and JPEG fallback relay.

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { WebSocketServer, WebSocket } = require('ws');

const PORT = Number(process.env.PORT || 3000);
const ROOT = path.join(__dirname, 'public');
const INDEX = path.join(ROOT, 'index.html');
const MAX_ROOMS = Number(process.env.MAX_ROOMS || 5000);
const MAX_FRAME_BYTES = 1_500_000;
const BUILD_ID = 'dec22-a';
// Keep this list in sync with JOJO_ROSTER in public/index.html.
// These are selectable fighters, not just members of the random pool.
const VALID_SHAPES = new Set([
  'random','x','pentagon','giorno','heart','star5','kakyoin','circle',
  'star10','mechamaru','plus','polnareff','shigechi','stroheim','trish','bucciarati',
  'joseph','weather','jolyne','jonathan','pucci','foofighters'
]);

const server = http.createServer((req, res) => {
  const pathname = new URL(req.url, `http://${req.headers.host || 'localhost'}`).pathname;
  if (pathname === '/health' || pathname === '/healthz') {
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    return res.end(JSON.stringify({ ok: true, service: 'stand-brawl-multiplayer-v2', build: BUILD_ID, rooms: rooms.size, roster: [...VALID_SHAPES] }));
  }
  if (pathname === '/' || pathname === '/index.html') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache' });
    return fs.createReadStream(INDEX).pipe(res);
  }
  res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
  res.end('Not found');
});

const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_FRAME_BYTES });
const rooms = new Map();
const peers = new WeakMap();

server.on('upgrade', (req, socket, head) => {
  const pathname = new URL(req.url, `http://${req.headers.host || 'localhost'}`).pathname;
  if (pathname !== '/ws') { socket.destroy(); return; }
  wss.handleUpgrade(req, socket, head, ws => wss.emit('connection', ws, req));
});

function send(ws, packet) {
  if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(packet));
}
function roomCode() {
  let code;
  do { code = crypto.randomBytes(4).toString('hex').slice(0, 7).toUpperCase(); }
  while (rooms.has(code));
  return code;
}
function roomMode(room) {
  return room.players.filter(Boolean).length >= 3 ? '2v2' : '1v1';
}
function snapshot(room) {
  return {
    type: 'lobby', code: room.code, playing: room.playing, mode: roomMode(room),
    humans: room.players.filter(Boolean).length,
    players: room.players.map(p => p ? ({ slot:p.slot, shape:p.shape, ready:p.ready }) : null)
  };
}
// Lobby slots stay compact (1..n, host always slot 1) so dropping back to
// 2 humans is a clean 1v1 and teams never end up lopsided after a leave.
function compactLobby(room) {
  const humans = room.players.filter(Boolean);
  room.players = [null,null,null,null];
  humans.forEach((p, i) => {
    if (p.slot !== i + 1) {
      p.slot = i + 1;
      peers.set(p.ws, { code: room.code, slot: p.slot });
      send(p.ws, { type:'joined', slot:p.slot, code:room.code });
    }
    room.players[i] = p;
  });
}
function broadcastLobby(room) {
  const packet = snapshot(room);
  for (const p of room.players) if (p) send(p.ws, packet);
}
function findPlayer(ws) {
  const meta = peers.get(ws);
  if (!meta) return null;
  const room = rooms.get(meta.code);
  if (!room) return null;
  const player = room.players[meta.slot - 1];
  return player && player.ws === ws ? { room, player, meta } : null;
}
function sendToGuests(room, packet) {
  for (const p of room.players) if (p && p.slot !== 1) send(p.ws, packet);
}
// rtc / stream-mode relay: guest <-> host only, never guest <-> guest. The
// packet is tagged with the sender's slot so the host can tell which guest
// peer it belongs to. A host packet may name its target guest in `slot`
// (or `to`/`targetSlot`); it is then delivered to that guest only, keeping
// `slot` as the target. Without a target, a host packet goes to all guests
// tagged slot 1. `fromSlot` always carries the sender's slot.
function relayGuestHost(room, from, msg) {
  if (from.slot !== 1) {
    const host = room.players[0];
    if (host) send(host.ws, { ...msg, slot: from.slot, fromSlot: from.slot });
    return;
  }
  const target = [msg.slot, msg.to, msg.targetSlot]
    .find(v => Number.isInteger(v) && v >= 2 && v <= 4);
  if (target) {
    const guest = room.players[target - 1];
    if (guest) send(guest.ws, { ...msg, slot: target, fromSlot: 1 });
  } else {
    sendToGuests(room, { ...msg, slot: 1, fromSlot: 1 });
  }
}
function buildStartPacket(players, extra) {
  const packet = { type: 'start', map: -1, mode: players.length > 2 ? '2v2' : '1v1', players };
  players.forEach((p, i) => {
    packet[`p${i + 1}`] = p.shape;
    packet[`random${i + 1}`] = p.random;
  });
  return Object.assign(packet, extra || {});
}
function startRoom(room) {
  if (room.playing) return;
  const humans = room.players.filter(Boolean);
  if (humans.length < 2 || humans.some(p => !p.ready || !VALID_SHAPES.has(p.shape))) return;
  // 2 humans = 1v1, no bots. 3+ humans = 2v2, empty 4th slot is a bot;
  // the host resolves bot characters and reports them via match-shapes.
  const mode = roomMode(room);
  const active = mode === '2v2' ? room.players : room.players.slice(0, 2);
  const players = active.map((p, i) => p
    ? { slot: i + 1, shape: p.shape, bot: false, random: p.shape === 'random' }
    : { slot: i + 1, shape: 'random', bot: true, random: true });
  room.mode = mode;
  room.playing = true;
  room.matchShapes = players.map(p => p.shape);
  console.log(`[${BUILD_ID}] match starting room=${room.code} mode=${mode} humans=${humans.length} shapes=${room.matchShapes.join(',')}`);
  const packet = buildStartPacket(players);
  for (const p of humans) send(p.ws, packet);
}
function removePeer(ws) {
  const found = findPlayer(ws);
  if (!found) { peers.delete(ws); return; }
  const { room, player } = found;
  peers.delete(ws);
  if (player.slot === 1) {
    // Host leaving closes the room, in the lobby or mid-match.
    for (const p of room.players) {
      if (p && p !== player) {
        send(p.ws, { type:'ended', message:'The host disconnected. The room has closed.' });
        peers.delete(p.ws);
      }
    }
    rooms.delete(room.code);
    console.log(`[${BUILD_ID}] host left, room closed room=${room.code}`);
    return;
  }
  room.players[player.slot - 1] = null;
  if (room.playing) {
    // The host converts the abandoned fighter to a bot; the slot stays open
    // for a mid-match takeover join.
    const packet = { type:'player-left', slot: player.slot };
    for (const p of room.players) if (p) send(p.ws, packet);
    console.log(`[${BUILD_ID}] guest left mid-match room=${room.code} slot=${player.slot}`);
  } else {
    compactLobby(room);
    broadcastLobby(room);
    // The remaining humans may now all be ready (possibly back to 1v1).
    startRoom(room);
  }
}

wss.on('connection', ws => {
  ws.isAlive = true;
  console.log(`[${BUILD_ID}] websocket connected`);
  send(ws, { type:'server-info', build:BUILD_ID, roster:[...VALID_SHAPES] });
  ws.on('pong', () => { ws.isAlive = true; });
  ws.on('message', (data, isBinary) => {
    const found = findPlayer(ws);
    if (isBinary) {
      if (!found || !found.room.playing || found.player.slot !== 1 || data.length > MAX_FRAME_BYTES) return;
      for (const guest of found.room.players) {
        if (guest && guest.slot !== 1 && guest.ws.readyState === WebSocket.OPEN && guest.ws.bufferedAmount < 2_000_000) {
          guest.ws.send(data, { binary:true });
        }
      }
      return;
    }
    let msg;
    try { msg = JSON.parse(data.toString()); } catch { return; }
    if (!msg || typeof msg.type !== 'string') return;

    if (msg.type === 'create') {
      if (peers.has(ws)) return send(ws, {type:'error',message:'This connection is already in a room.'});
      if (rooms.size >= MAX_ROOMS) return send(ws, {type:'error',message:'The room service is full. Try again later.'});
      const code = roomCode();
      const room = { code, players:[null,null,null,null], playing:false, mode:null, matchShapes:null, createdAt:Date.now() };
      const player = { ws, slot:1, shape:'random', ready:false };
      room.players[0] = player; rooms.set(code, room); peers.set(ws,{code,slot:1});
      send(ws,{type:'server-info',build:BUILD_ID,roster:[...VALID_SHAPES]});
      send(ws,{type:'joined',slot:1,code}); broadcastLobby(room); return;
    }
    if (msg.type === 'join') {
      if (peers.has(ws)) return send(ws,{type:'error',message:'This connection is already in a room.'});
      const code = String(msg.code || '').trim().toUpperCase();
      const room = rooms.get(code);
      if (!room) return send(ws,{type:'error',message:'Room not found. Check the code and try again.'});
      const emptyIndex = room.players.findIndex(p => !p);
      if (emptyIndex === -1) return send(ws,{type:'error',message:'That room is full.'});
      const slot = emptyIndex + 1;
      send(ws,{type:'server-info',build:BUILD_ID,roster:[...VALID_SHAPES]});
      if (room.playing && room.mode !== '2v2') {
        return send(ws,{type:'error',message:'That 1v1 match has already started. Wait for the players to return to the lobby, then joining makes it 2v2.'});
      }
      if (room.playing) {
        // Mid-match join (2v2): take over the bot in the first empty slot. The
        // fighter keeps the character the host resolved for that slot.
        const shapes = Array.isArray(room.matchShapes) ? room.matchShapes : [];
        const player = { ws, slot, shape: shapes[emptyIndex] || 'random', ready:true };
        room.players[emptyIndex] = player; peers.set(ws,{code,slot});
        send(ws,{type:'joined',slot,code,takeover:true});
        const players = room.players.map((p, i) => {
          const shape = shapes[i] || 'random';
          return { slot: i + 1, shape, bot: !p, random: shape === 'random' };
        });
        send(ws, buildStartPacket(players, { takeover:true }));
        for (const p of room.players) {
          if (p && p !== player) send(p.ws, { type:'takeover', slot });
        }
        console.log(`[${BUILD_ID}] takeover join room=${room.code} slot=${slot} shape=${player.shape}`);
        return;
      }
      const player = {ws,slot,shape:'random',ready:false};
      room.players[emptyIndex] = player; peers.set(ws,{code,slot});
      send(ws,{type:'joined',slot,code}); broadcastLobby(room); return;
    }

    if (!found) return send(ws,{type:'error',message:'Join a room before sending game data.'});
    const {room,player} = found;

    if (msg.type === 'select') {
      const requestId = typeof msg.requestId === 'string' ? msg.requestId.slice(0, 80) : '';
      if (room.playing) {
        return send(ws,{type:'selection-rejected',shape:String(msg.shape || ''),slot:player.slot,requestId,build:BUILD_ID,message:'The match has already started. Return to the lobby before changing fighters.'});
      }
      const shape = String(msg.shape || '').trim().toLowerCase();
      console.log(`[${BUILD_ID}] selection request room=${room.code} slot=${player.slot} shape=${JSON.stringify(shape)} requestId=${JSON.stringify(requestId)}`);
      if (!VALID_SHAPES.has(shape)) {
        return send(ws,{type:'selection-rejected',shape,slot:player.slot,requestId,build:BUILD_ID,message:'That character is not in the current server roster.'});
      }
      player.shape = shape; player.ready = false;
      console.log(`[${BUILD_ID}] selection accepted room=${room.code} slot=${player.slot} shape=${shape}`);
      // Acknowledge the exact request, then publish the authoritative
      // choices for every player. requestId is always defined above.
      send(ws,{type:'selection-confirmed',shape:player.shape,slot:player.slot,requestId,build:BUILD_ID});
      broadcastLobby(room); return;
    }
    if (msg.type === 'ready') {
      if (room.playing) return;
      player.ready = !!msg.ready;
      broadcastLobby(room);
      startRoom(room);
      return;
    }
    if (msg.type === 'match-shapes') {
      // Host reports the resolved character for every slot (bot slots and
      // random picks), so a takeover joiner gets the right fighter.
      if (player.slot !== 1 || !room.playing || !Array.isArray(msg.shapes) || msg.shapes.length !== (room.mode === '2v2' ? 4 : 2)) return;
      const shapes = msg.shapes.map(s => String(s || '').trim().toLowerCase());
      if (shapes.some(s => !VALID_SHAPES.has(s))) return;
      room.matchShapes = shapes;
      console.log(`[${BUILD_ID}] match shapes room=${room.code} shapes=${shapes.join(',')}`);
      return;
    }
    if (msg.type === 'rematch-lobby') {
      if (player.slot !== 1) return;
      room.playing = false;
      room.mode = null;
      room.matchShapes = null;
      for (const p of room.players) if (p) p.ready = false;
      broadcastLobby(room); return;
    }
    if (msg.type === 'release') {
      if (player.slot !== 1 && room.playing) {
        const host = room.players[0];
        if (host) send(host.ws, {type:'release',slot:player.slot});
      }
      return;
    }
    if (msg.type === 'input') {
      const allowedInput = new Set(['w','a','s','d','v','b','n','m']);
      if (player.slot !== 1 && room.playing && allowedInput.has(msg.key) && typeof msg.down === 'boolean') {
        const host = room.players[0];
        if (host) send(host.ws, {type:'input',slot:player.slot,key:msg.key,down:msg.down});
      }
      return;
    }
    if (msg.type === 'hud') {
      if (player.slot === 1 && room.playing) sendToGuests(room, msg);
      return;
    }
    if (msg.type === 'stream-mode') {
      if (room.playing && ['rtc','relay'].includes(msg.mode)) relayGuestHost(room, player, msg);
      return;
    }
    if (msg.type === 'rtc') {
      if (msg.kind === 'shape-selection' && !room.playing) {
        relayGuestHost(room, player, {type:'rtc',kind:'shape-selection',payload:msg.payload});
      } else if (room.playing && ['offer','answer','candidate'].includes(msg.kind)) {
        relayGuestHost(room, player, msg);
      }
      return;
    }
  });
  ws.on('close', () => removePeer(ws));
  ws.on('error', () => removePeer(ws));
});

const heartbeat = setInterval(() => {
  for (const ws of wss.clients) {
    if (ws.isAlive === false) { ws.terminate(); continue; }
    ws.isAlive = false; ws.ping();
  }
}, 25_000);
wss.on('close', () => clearInterval(heartbeat));
server.listen(PORT, '0.0.0.0', () => {
  console.log(`Stand Brawl Multiplayer v2 listening on ${PORT}`);
});
