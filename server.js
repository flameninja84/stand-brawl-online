
'use strict';

// Stand Brawl Multiplayer v2
// Host-authoritative 1v1 rooms with exact character selection, server-owned
// readiness, WebRTC signalling relay, input relay, and JPEG fallback relay.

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
const BUILD_ID = 'dec13-r';

// Keep this list in sync with JOJO_ROSTER in public/index.html.
const VALID_SHAPES = new Set([
  'random','x','pentagon','giorno','heart','star5','kakyoin','circle',
  'star10','mechamaru','plus','polnareff','shigechi','stroheim','trish','bucciarati'
]);

const server = http.createServer((req, res) => {
  const pathname = new URL(req.url, `http://${req.headers.host || 'localhost'}`).pathname;
  if (pathname === '/health' || pathname === '/healthz') {
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    return res.end(JSON.stringify({
      ok: true,
      service: 'stand-brawl-multiplayer-v2',
      build: BUILD_ID,
      rooms: rooms.size,
      roster: [...VALID_SHAPES]
    }));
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

function snapshot(room) {
  return {
    type: 'lobby',
    code: room.code,
    playing: room.playing,
    players: room.players.map(p => p ? ({
      slot: p.slot,
      shape: p.shape,
      ready: p.ready
    }) : null)
  };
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

function relay(room, from, packet) {
  const to = room.players.find(p => p && p !== from);
  if (to) send(to.ws, packet);
}

function startRoom(room) {
  if (room.playing || room.players.some(p => !p || !p.ready)) return;
  const [p1, p2] = room.players;
  if (!p1 || !p2 || !VALID_SHAPES.has(p1.shape) || !VALID_SHAPES.has(p2.shape)) return;

  room.playing = true;
  const packet = {
    type: 'start',
    p1: p1.shape,
    p2: p2.shape,
    random1: p1.shape === 'random',
    random2: p2.shape === 'random',
    map: -1
  };
  for (const p of room.players) send(p.ws, packet);
}

function removePeer(ws) {
  const found = findPlayer(ws);
  if (!found) {
    peers.delete(ws);
    return;
  }
  const { room, player } = found;
  const other = room.players.find(p => p && p !== player);
  if (other) {
    send(other.ws, {
      type: 'ended',
      message: 'Your opponent disconnected. The room has closed.'
    });
  }
  rooms.delete(room.code);
  peers.delete(ws);
}

wss.on('connection', ws => {
  ws.isAlive = true;
  console.log(`[${BUILD_ID}] websocket connected`);
  send(ws, {
    type: 'server-info',
    build: BUILD_ID,
    roster: [...VALID_SHAPES]
  });

  ws.on('pong', () => {
    ws.isAlive = true;
  });

  ws.on('message', (data, isBinary) => {
    const found = findPlayer(ws);

    if (isBinary) {
      if (!found || !found.room.playing || found.player.slot !== 1 || data.length > MAX_FRAME_BYTES) return;
      const guest = found.room.players[1];
      if (guest && guest.ws.readyState === WebSocket.OPEN && guest.ws.bufferedAmount < 2_000_000) {
        guest.ws.send(data, { binary: true });
      }
      return;
    }

    let msg;
    try {
      msg = JSON.parse(data.toString());
    } catch {
      return;
    }
    if (!msg || typeof msg.type !== 'string') return;

    if (msg.type === 'create') {
      if (peers.has(ws)) {
        return send(ws, { type: 'error', message: 'This connection is already in a room.' });
      }
      if (rooms.size >= MAX_ROOMS) {
        return send(ws, { type: 'error', message: 'The room service is full. Try again later.' });
      }

      const code = roomCode();
      const room = { code, players: [null, null], playing: false, createdAt: Date.now() };
      const player = { ws, slot: 1, shape: 'random', ready: false };
      room.players[0] = player;
      rooms.set(code, room);
      peers.set(ws, { code, slot: 1 });

      send(ws, { type: 'server-info', build: BUILD_ID, roster: [...VALID_SHAPES] });
      send(ws, { type: 'joined', slot: 1, code });
      broadcastLobby(room);
      return;
    }

    if (msg.type === 'join') {
      if (peers.has(ws)) {
        return send(ws, { type: 'error', message: 'This connection is already in a room.' });
      }

      const code = String(msg.code || '').trim().toUpperCase();
      const room = rooms.get(code);
      if (!room) {
        return send(ws, { type: 'error', message: 'Room not found. Check the code and try again.' });
      }
      if (room.playing || room.players[1]) {
        return send(ws, { type: 'error', message: 'That room is full or already playing.' });
      }

      const player = { ws, slot: 2, shape: 'random', ready: false };
      room.players[1] = player;
      peers.set(ws, { code, slot: 2 });

      send(ws, { type: 'server-info', build: BUILD_ID, roster: [...VALID_SHAPES] });
      send(ws, { type: 'joined', slot: 2, code });
      broadcastLobby(room);
      return;
    }

    if (!found) {
      return send(ws, { type: 'error', message: 'Join a room before sending game data.' });
    }

    const { room, player } = found;

    if (msg.type === 'select') {
      const requestId = typeof msg.requestId === 'string' ? msg.requestId.slice(0, 80) : '';

      if (room.playing) {
        return send(ws, {
          type: 'selection-rejected',
          shape: String(msg.shape || ''),
          slot: player.slot,
          requestId,
          build: BUILD_ID,
          message: 'The match has already started. Return to the lobby before changing fighters.'
        });
      }

      const shape = String(msg.shape || '').trim().toLowerCase();
      console.log(
        `[${BUILD_ID}] selection request room=${room.code} slot=${player.slot} shape=${JSON.stringify(shape)} requestId=${JSON.stringify(requestId)}`
      );

      if (!VALID_SHAPES.has(shape)) {
        return send(ws, {
          type: 'selection-rejected',
          shape,
          slot: player.slot,
          requestId,
          build: BUILD_ID,
          message: 'That character is not in the current server roster.'
        });
      }

      player.shape = shape;
      player.ready = false;

      console.log(
        `[${BUILD_ID}] selection accepted room=${room.code} slot=${player.slot} shape=${shape}`
      );

      send(ws, {
        type: 'selection-confirmed',
        shape: player.shape,
        slot: player.slot,
        requestId,
        build: BUILD_ID
      });

      broadcastLobby(room);
      return;
    }

    if (msg.type === 'ready') {
      if (room.playing) return;
      player.ready = !!msg.ready;
      broadcastLobby(room);
      startRoom(room);
      return;
    }

    if (msg.type === 'rematch-lobby') {
      if (player.slot !== 1) return;
      room.playing = false;
      for (const p of room.players) if (p) p.ready = false;
      broadcastLobby(room);
      return;
    }

    if (msg.type === 'release') {
      if (player.slot === 2 && room.playing) relay(room, player, { type: 'release' });
      return;
    }

    if (msg.type === 'input') {
      const allowedInput = new Set(['w', 'a', 's', 'd', 'v', 'b', 'n', 'm']);
      if (player.slot === 2 && room.playing && allowedInput.has(msg.key) && typeof msg.down === 'boolean') {
        relay(room, player, { type: 'input', key: msg.key, down: msg.down });
      }
      return;
    }

    if (msg.type === 'hud') {
      if (player.slot === 1 && room.playing) relay(room, player, msg);
      return;
    }

    if (msg.type === 'stream-mode') {
      if (player.slot === 2 && room.playing && ['rtc', 'relay'].includes(msg.mode)) {
        relay(room, player, msg);
      }
      return;
    }

    if (msg.type === 'rtc') {
      if (msg.kind === 'shape-selection' && !room.playing) {
        relay(room, player, { type: 'rtc', kind: 'shape-selection', payload: msg.payload });
      } else if (room.playing && ['offer', 'answer', 'candidate'].includes(msg.kind)) {
        relay(room, player, msg);
      }
      return;
    }
  });

  ws.on('close', () => removePeer(ws));
  ws.on('error', () => removePeer(ws));
});

const heartbeat = setInterval(() => {
  for (const ws of wss.clients) {
    if (ws.isAlive === false) {
      ws.terminate();
      continue;
    }
    ws.isAlive = false;
    ws.ping();
  }
}, 25_000);

wss.on('close', () => clearInterval(heartbeat));

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Stand Brawl Multiplayer v2 listening on ${PORT}`);
});
