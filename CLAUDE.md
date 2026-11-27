# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

A DJI Tello drone simulator: a Node.js backend speaks the real Tello SDK over UDP (so real apps / `djitellopy` / emulators can connect to the host IP), while a Three.js browser page runs the actual flight physics and renders the drone. Plain JavaScript ES modules (`"type": "module"`), no TypeScript, no linter, no unit-test framework.

## Commands

```bash
npm install
npm run dev          # backend (node server/index.js, :3001) + Vite dev server (:3000) via concurrently
./dev.sh             # same as npm run dev, plus prints LAN IP / ports and opens browser
npm run build        # vite build -> dist/
npm start            # node server/index.js only; serves dist/ on :3001
./start.sh           # builds dist/ only if missing, then npm start (delete dist/ to force rebuild)
npm run test:udp     # scripts/test-tello-udp.js: protocol smoke test against a running server on 127.0.0.1
```

There is no single-test runner; `test:udp` is the only automated check and requires the server to be running. Video debugging helpers (need `ffmpeg`/`ffplay` on PATH): `play_stream.sh` plays the simulator's debug copy of the stream on UDP 11113; `test_pipeline.sh` sends a synthetic H.264 test pattern to 11113 without the browser.

## Architecture

The browser is the source of truth for drone state; the server is a protocol bridge. Neither half is fully functional alone (the server has a headless fallback, see below).

**Ports:** HTTP/WS 3001 (`PORT` env overrides), Vite 3000, UDP 8889 command, 8890 state, 11111 video. `src/network/ws-client.js` connects directly to `:3001/ws` when the page is served from port 3000 (the Vite `/ws` proxy in `vite.config.js` is not what's actually used).

**Command flow** (`server/udp-bridge.js` → `server/index.js` → browser):
1. `UdpBridge` receives a text command on 8889, records the sender in `clients`, and calls `onCommand`.
2. `server/index.js` broadcasts it to all browsers as a `UDP_COMMAND` WS message. Commands in `MOVEMENT_COMMANDS` get an `id` and a Promise stored in `pendingCommands`.
3. The browser (`src/main.js`) calls `DronePhysics.executeCommand()`, which returns a Promise that resolves when the maneuver finishes; the browser then sends `COMMAND_RESULT {id}`, resolving the server Promise.
4. `UdpBridge.handleIncomingCommand` sends the UDP reply: query commands (`battery?`, `height?`, …) and `command`/`streamon`/`emergency` are answered immediately from `droneState`; `rc` gets no reply (per spec); everything else awaits the Promise.
   - Safety nets: 12s timeout per pending command; all pending resolve when the last browser disconnects; with no browser connected, `getEstimatedDurationMs` fakes the execution time.

**Telemetry flow:** the browser sends `TELEMETRY_UPDATE` (from `DronePhysics.getTelemetryState()`) at 10Hz over WS → `UdpBridge.updateDroneState` → `broadcastState` sends the Tello state string to port 8890 of every client seen in the last 30s (or 127.0.0.1 if none).

**Video flow** (`server/video-streamer.js`, actively being worked on):
- Browser: a Worker timer (`SimulatorApp.startBackgroundTicker`, ~15fps, not throttled in background tabs unlike main-thread timers and `requestAnimationFrame`) calls `sendVideoFrame`, which renders the scene from a separate 960×720 FPV camera into an offscreen `WebGLRenderer`, encodes JPEG via `toBlob`, and sends it as a **binary** WS frame, only while the server reports the stream on (`STREAM_STATE`). Binary vs JSON is distinguished by the `isBinary` flag in `ws.on('message')`; binary frames <100 bytes are dropped; only one browser tab is accepted as video source.
- Server: JPEGs are piped to an `ffmpeg` child process (`-f mjpeg` stdin → libx264 baseline, repeated SPS/PPS, raw `-f h264`) that outputs UDP to `127.0.0.1:11112`. A socket there forwards each packet from the proxy socket bound on 11111 to `target`, and also copies it to `127.0.0.1:11113` for local `ffplay` debugging.
- Target selection: defaults to the command client's IP on port 11111; a small (<10 byte) packet arriving on 11111 overrides it (NAT hole-punch from an Android emulator, where the command client appears as 127.0.0.1).
- `streamon`/`streamoff` arrive via UDP or from the browser's on-screen button (`SIMULATOR_COMMAND` WS message).

**Frontend modules** (`src/`): `main.js` (`SimulatorApp`: scene, cameras chase/fpv/orbit, render loop, WS wiring); `physics/drone-physics.js` (state machine with discrete "active tasks" for takeoff/land/move/rotate/flip plus continuous `rc` stick physics); `scene/` (procedural drone model and arena); `ui/` (HUD/log and joystick/keyboard controls, which send `SIMULATOR_COMMAND`).

**Notes:**
- The web UI is on :3000 in dev mode and :3001 in production (`npm start`).
- Untrusted input: UDP text reaches the HUD (escape it, see `esc` in `src/ui/hud.js`); the WS server rejects cross-host `Origin`; `UdpBridge.updateDroneState` type-checks browser telemetry.
- `dist/` is gitignored but served by the backend in production, so a stale `dist/` will not reflect `src/` changes until you rebuild.
