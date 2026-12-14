# Stand Brawl Multiplayer v2

This is a replacement multiplayer service for Stand Brawl's Online 1v1 mode.
It uses a clean, room-based WebSocket server and preserves the game's current
host-authoritative combat architecture: Player 1 runs the simulation; Player 2
sends controls; video is sent over WebRTC when possible, with JPEG relay as a
fallback. Both players can select any supported fighter, including Bucciarati
and Stroheim. The server stores and broadcasts the exact selected IDs; it does
not try to translate, filter, or randomly replace them.

Random is represented as an explicit choice in the room state. The server sends
`random1` / `random2` in the start packet. The host resolves the initial fighter
and keeps the Random flag enabled so the existing round-end flow rerolls on each
new round.

## Deploy

1. Put this folder in a new GitHub repository or upload it to your existing
   Node hosting service (Render works).
2. Set the service runtime to Node and the start command to `npm start`.
3. Deploy. The service serves `public/index.html` at `/` and WebSockets at `/ws`.
4. Use the deployed root URL for both players. Share the same seven-character
   room code.

The included `public/index.html` is the complete `dec13-j` game build. This
backend and page are designed to be deployed together on one origin; the page
connects to `wss://YOUR-HOST/ws` automatically when served over HTTPS.

## Health check

Open `/health` on the deployed service. It should return JSON with
`"service":"stand-brawl-multiplayer-v2"`.

## Local run

```bash
npm install
npm start
```

Then open `http://localhost:3000` in two browser windows. Use different browser
profiles or an incognito window to simulate two players.

## Notes

- Keep both players' tabs open during the match.
- The room is private by its unguessable seven-character code, not password
  protected. Do not share the code publicly.
- The host tab must stay open because it owns the live game simulation.
- The server closes the room when either player disconnects.
