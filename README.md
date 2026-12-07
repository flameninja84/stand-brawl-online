# Stand Brawl — online multiplayer

This project is ready to upload as one GitHub repository and deploy as a Render **Web Service**. The same URL hosts both the game and the room server. No separate website, database, API key, or manual WebSocket URL is needed.

## 1. Upload to GitHub

1. Create a free account at https://github.com/.
2. Extract the ZIP. Open the extracted **stand-brawl-online** folder.
3. In GitHub, create a repository named `stand-brawl-online` (public or private).
4. Use **Add file → Upload files**. Upload the contents of the extracted folder, preserving the `public` folder. Do not upload the ZIP itself. The repository root should contain `server.js`, `package.json`, `package-lock.json`, `render.yaml`, `test.js`, and `public/index.html`.
5. Commit the files.

## 2. Deploy on Render

1. Create a free account at https://render.com/ and connect your GitHub account.
2. In the Render dashboard, choose **New → Web Service**.
3. Select the `stand-brawl-online` repository.
4. Configure the service:

| Setting | Value |
|---|---|
| Name | stand-brawl-online |
| Runtime | Node |
| Branch | main |
| Root Directory | Leave blank (if files are at repository root) |
| Build Command | `npm ci` |
| Start Command | `npm start` |
| Instance Type | Free (for initial testing) |
| Health Check Path | `/health` |

5. Click **Deploy Web Service**. Once the deployment succeeds, open the onrender.com URL Render assigns. You can check `/health` on that URL to verify the server is running.
6. Send your friend the same website URL. No GitHub Pages configuration is required.

Official instructions: https://render.com/docs/web-services and https://render.com/docs/free.

## 3. Fight online

1. Open the deployed website and click **Online 1v1**.
2. One player clicks **Create private room** and shares the seven-character code.
3. The other player clicks **Join room** with that code.
4. Each chooses a fighter, then clicks **Ready**.
5. Both use **WASD** to move; **V** main attack, **B** ability 1, **N** ability 2, **M** super. Click the arena if your keyboard is not responding.
6. Facing the opponent is automatic as in the local game. Rounds restart after the victory banner. The host can click **Return to lobby** to choose new fighters with the same opponent.
7. Keep the creator's game tab open and in the foreground. Leaving the room or closing the connection ends the session.

## Optional local testing

Install Node.js 22 or newer, then from this folder:
```sh
npm ci
npm test
npm start
```
Open http://localhost:10000 in two separate browser windows. To test against someone on another computer, deploy the server rather than sending them your local URL.

## Implementation and limitations

- The room creator's browser runs the full normal combat engine (not the older partially implemented online combat logic). The guest sends their keyboard inputs over the room WebSocket. This preserves local mechanics, including abilities that were previously labeled local-only.
- A WebRTC canvas video stream is attempted automatically using public STUN. If peer-to-peer connectivity is blocked, the server forwards JPEG arena frames at up to about 15 FPS instead. No TURN account is required for the fallback.
- Side HUD numbers and win scores are forwarded separately from the video. The host and guest share the same authoritative match, so there is no second independent combat simulation to diverge.
- This is a **casual, private-room prototype**, not a dedicated authoritative competitive server. The host has a latency advantage and could modify their browser; streaming quality and response time depend on both connections. Relay mode uses bandwidth, so monitor Render usage. Free Render services have limitations and can spin down. Use desktop keyboards for the first release.
- Local Play and Tournament modes remain available. Testing mode is disabled during online battles.
- The server persists active rooms in memory; on a deploy, restart or disconnect, create a new room. No accounts, permanent rankings, or matchmaking are collected.
- The included automated tests exercise the HTTP route, room creation/join, full-room rejection, fighter selection, ready synchronization, input and frame relay, HUD, signaling, rematch lobby and disconnect cleanup. Public internet connectivity and latency still need testing after deployment.

## Project files

- `public/index.html`: Complete Stand Brawl game and online lobby/client.
- `server.js`: HTTP website host, private-room management, WebSocket relay.
- `package.json`, `package-lock.json`: Node dependencies and scripts.
- `render.yaml`: Optional Render Blueprint configuration.
- `test.js`: Automated server integration test.
