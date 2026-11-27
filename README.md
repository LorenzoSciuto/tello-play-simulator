# 🛸 Tello Play Simulator

**Crash a virtual Tello, not a real one.**

![JavaScript](https://img.shields.io/badge/JavaScript-ES_modules-F7DF1E?logo=javascript&logoColor=black)
![Node.js](https://img.shields.io/badge/Node.js-20.19+-5FA04E?logo=nodedotjs&logoColor=white)
![Three.js](https://img.shields.io/badge/Three.js-WebGL-000000?logo=threedotjs&logoColor=white)
![Vite](https://img.shields.io/badge/Vite-build-646CFF?logo=vite&logoColor=white)
![Express](https://img.shields.io/badge/Express-5-000000?logo=express&logoColor=white)
![WebSocket](https://img.shields.io/badge/WebSocket-ws-010101?logo=socketdotio&logoColor=white)
![FFmpeg](https://img.shields.io/badge/FFmpeg-H.264-007808?logo=ffmpeg&logoColor=white)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

A 3D drone simulator that speaks the real Tello SDK 2.0 over UDP. Point your app, your `djitellopy` script or your Scratch project at your computer's IP instead of the drone's, and it flies: same commands, same replies, same telemetry, same H.264 video stream. No code changes, no props to replace.

![The simulator flying through the hoop arena, with the HUD and the live UDP command log](docs/screenshot.png)

## Why

- **Develop without the drone.** No battery swaps, no 13-minute flight limit, no indoor crashes.
- **Test the real network path.** Your client talks actual UDP to ports `8889` / `8890` / `11111`, exactly as it would to the aircraft.
- **See what your code does.** Every command and reply is logged live next to a 3D view of the flight.

## Quick start

Requirements: Node.js 20.19+ (or 22.12+), and `ffmpeg` on your `PATH` if you want the video stream.

```bash
git clone https://github.com/LorenzoSciuto/tello-play-simulator.git
cd tello-play-simulator
./start.sh
```

`start.sh` installs dependencies, builds the frontend, prints your LAN IP and opens **http://localhost:3001**. Keep that browser tab open: the page runs the flight physics, the server is the UDP bridge.

Then fly it from anything that speaks Tello:

```python
from djitellopy import Tello

tello = Tello(host="127.0.0.1")  # or your computer's LAN IP from another device
tello.connect()
tello.takeoff()
tello.move_up(50)
tello.rotate_clockwise(90)
tello.flip_forward()
tello.land()
```

Or by hand:

```bash
echo -n "command" | nc -u -w1 127.0.0.1 8889   # -> ok
echo -n "takeoff" | nc -u -w1 127.0.0.1 8889   # -> ok, once the drone is hovering
```

### Connecting a phone app

1. Put the phone and the computer on the same Wi-Fi network.
2. Read the **DRONE IP** shown in the simulator's top bar (click it for details).
3. Set that IP as the drone address in your app. The ports are the standard Tello ones.

The Android emulator works too: the video stream follows the NAT hole-punch packet the app sends to port `11111`.

## Features

- **Real protocol, three ports.** Commands and replies on `8889`, the state string at 10 Hz on `8890`, H.264 baseline video on `11111` after `streamon`.
- **Blocking commands behave like the drone.** `takeoff`, `forward 100`, `cw 90` and friends reply `ok` only when the maneuver has actually finished in the simulation.
- **Flight physics.** Banking, inertia, altitude hold, floor collision, flips, battery drain, and continuous `rc` stick control.
- **FPV video from the drone's nose camera**, 960×720, encoded like the real thing so Android `MediaCodec` and `ffplay` decode it.
- **Cockpit HUD.** Artificial horizon, heading, altitude, speed, battery, flight time, and a live UDP command log.
- **Three cameras.** Chase, FPV and free orbit.
- **Fly it yourself.** On-screen joysticks and keyboard, handy for checking how your app reacts to telemetry.

## Supported SDK commands

| Command | What it does | Reply |
|---|---|---|
| `command` | Enter SDK mode | `ok` |
| `takeoff` / `land` | Auto takeoff to 1 m / auto land | `ok` when done |
| `emergency` | Cut the motors | `ok` |
| `stop` | Hover in place | `ok` |
| `up` / `down` / `left` / `right` / `forward` / `back` `x` | Move `x` cm (20–500) | `ok` when done |
| `cw` / `ccw` `x` | Rotate `x` degrees (1–3600) | `ok` when done |
| `flip l` / `r` / `f` / `b` | Flip | `ok` when done |
| `speed x` | Set speed (10–100 cm/s) | `ok` |
| `rc a b c d` | Stick input, -100 to 100 (roll, pitch, throttle, yaw) | none, per spec |
| `streamon` / `streamoff` | Start / stop video on `11111` | `ok` |
| `battery?` `speed?` `time?` `height?` `temp?` `attitude?` `baro?` `acceleration?` `tof?` `wifi?` `sdk?` `sn?` | Read queries | the value |

Not simulated yet: `go`, `curve` and mission pad commands are acknowledged with `ok` but do not move the drone.

## Keyboard controls

| Key | Action |
|---|---|
| `T` / `L` | Takeoff / land |
| `Space` | Takeoff or land, whichever applies |
| `W` `A` `S` `D` | Pitch and roll |
| `↑` `↓` | Throttle |
| `←` `→` | Yaw |
| `F` | Flip forward |
| `Esc` | Emergency stop |

## How it works

```
 Tello client                Node.js bridge                  Browser (Three.js)
 app / script                server/                         src/

   commands  ── UDP 8889 ──▶  UdpBridge  ── WebSocket ──▶  DronePhysics + 3D scene
   replies   ◀─ UDP 8889 ──      │       ◀─ result ─────    (source of truth)
   state     ◀─ UDP 8890 ──      │       ◀─ telemetry 10 Hz
   video     ◀─ UDP 11111 ─  VideoStreamer ◀─ JPEG frames ─  FPV camera
                             (ffmpeg → H.264)
```

The browser is the source of truth for the drone; the server only translates between UDP and WebSocket. With no browser connected the server still answers every command, faking a plausible execution time, so protocol tests can run headless.

## Development

```bash
npm install
npm run dev        # backend on :3001 + Vite dev server with hot reload on :3000
npm run build      # production build into dist/
npm start          # serve dist/ and the UDP bridge on :3001 (PORT overrides)
npm run test:udp   # protocol smoke test against a running server
```

`./dev.sh` wraps `npm run dev` and prints the LAN addresses. In dev mode open **http://localhost:3000**; in production it is **:3001**. `start.sh` builds only when `dist/` is missing, so delete `dist/` after changing `src/`.

Video debugging (needs `ffplay`): `./play_stream.sh` plays the debug copy of the stream the server mirrors to UDP `11113`; `./test_pipeline.sh` sends a synthetic test pattern to the same port to check your player without the simulator.

## Security

Like the drone it imitates, the simulator has **no authentication**. It listens on all interfaces so that phones on your network can reach it, which means anyone on that network can fly it and request the video stream. Run it on a network you trust and never expose its ports to the internet.

## Disclaimer

This is an independent open-source project. It is not affiliated with, endorsed by or sponsored by DJI or Ryze Tech, and it contains no code, firmware or assets from either company: it only implements the publicly documented Tello SDK text protocol so that compatible clients can be tested without the aircraft. "DJI", "Tello" and "Ryze" are trademarks of their respective owners, used here only to describe compatibility.

The software is provided as is, for development and education. Behavior that works in the simulator is not guaranteed to be safe on a real drone: test carefully and follow your local regulations when you fly for real.

## License

[MIT](LICENSE)
