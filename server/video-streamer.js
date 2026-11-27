import { spawn } from 'child_process';
import dgram from 'dgram';

// A hole-punch is considered authoritative for this long after it was last seen.
// TelloPlay re-punches every 5s, so 30s tolerates a few lost keep-alives.
const PUNCH_TTL_MS = 30000;

// Max bytes queued on FFmpeg stdin before incoming JPEG frames are dropped.
// Prevents unbounded latency/memory growth if the encoder falls behind.
const MAX_STDIN_BACKLOG = 512 * 1024;

const DEBUG_PORT = 11113; // Local copy of the stream for ffplay (see play_stream.sh)

export class VideoStreamer {
  constructor(options = {}) {
    this.videoPort = options.videoPort || 11111;
    this.ffmpegProcess = null;
    this.isActive = false;
    this.target = null; // { address, port } the H.264 stream is sent to
    this.punch = null; // { address, port, time } of the last hole-punch received on videoPort

    // Socket on the Tello video port: receives the hole-punch keep-alive from the app
    // (needed behind the Android emulator NAT) and sends the video from the same port.
    this.proxySocket = dgram.createSocket('udp4');

    this.proxySocket.on('message', (msg, rinfo) => {
      if (msg.length >= 10) return; // Only tiny keep-alive packets are hole-punches
      const changed = !this.punch || this.punch.address !== rinfo.address || this.punch.port !== rinfo.port;
      this.punch = { address: rinfo.address, port: rinfo.port, time: Date.now() };
      if (changed) {
        console.log(`[Video Streamer] Received hole-punch from ${rinfo.address}:${rinfo.port}`);
      }
      // While streaming, follow the most recent punch (e.g. NAT port changed)
      if (this.isActive && (!this.target || this.target.address === rinfo.address)) {
        this.setTarget(rinfo.address, rinfo.port);
      }
    });

    this.proxySocket.on('error', (err) => {
      console.error(`[Video Streamer] proxySocket error:`, err);
    });

    this.proxySocket.bind(this.videoPort, '0.0.0.0', () => {
      console.log(`[Video Streamer] UDP Proxy listening on port ${this.videoPort} for NAT hole-punch`);
    });

    // Create a local socket to receive FFmpeg output
    this.ffmpegPort = this.videoPort + 1; // 11112
    this.ffmpegSocket = dgram.createSocket('udp4');

    this.udpCount = 0;
    this.ffmpegSocket.on('message', (msg) => {
      if (!this.isActive || !this.target) return;
      this.udpCount++;
      if (this.udpCount === 1 || this.udpCount % 500 === 0) {
        console.log(`[Video Streamer] Forwarded ${this.udpCount} UDP packets to ${this.target.address}:${this.target.port}`);
      }
      this.proxySocket.send(msg, this.target.port, this.target.address);
      // Duplicate stream to local ffplay on port 11113 for debugging
      this.proxySocket.send(msg, DEBUG_PORT, '127.0.0.1');
    });

    this.ffmpegSocket.bind(this.ffmpegPort, '127.0.0.1', () => {
      console.log(`[Video Streamer] Internal FFmpeg receiver listening on 127.0.0.1:${this.ffmpegPort}`);
    });
  }

  setTarget(address, port) {
    if (this.target && this.target.address === address && this.target.port === port) return;
    this.target = { address, port };
    console.log(`[Video Streamer] Video target set to ${address}:${port}`);
  }

  // Pick where to send video for a streamon coming from clientIp.
  // A recent hole-punch from the same host wins: behind the emulator NAT the app's
  // video socket is only reachable through the NATed port the punch arrived from.
  // Otherwise (physical device on the LAN) send to the Tello video port on the client.
  resolveTarget(clientIp) {
    const p = this.punch;
    if (p && p.address === clientIp && Date.now() - p.time < PUNCH_TTL_MS) {
      return { address: p.address, port: p.port };
    }
    return { address: clientIp, port: this.videoPort };
  }

  start(clientIp) {
    if (this.ffmpegProcess) {
      this.stop();
    }

    const target = this.resolveTarget(clientIp);
    this.setTarget(target.address, target.port);
    this.isActive = true;
    this.udpCount = 0;

    console.log(`[Video Streamer] Starting H.264 video stream...`);

    const args = [
      '-hide_banner',
      '-loglevel', 'warning',
      '-fflags', 'nobuffer',
      '-probesize', '32',
      '-analyzeduration', '0',
      '-f', 'mjpeg',
      '-framerate', '15',
      '-i', 'pipe:0',
      '-c:v', 'libx264',
      '-pix_fmt', 'yuv420p',
      '-profile:v', 'baseline',
      '-level:v', '3.1',
      '-preset', 'ultrafast',
      '-tune', 'zerolatency',
      // zerolatency enables sliced threads (one slice per thread); a single thread gives
      // one slice per frame like a real Tello, which Android MediaCodec handles reliably.
      '-threads', '1',
      '-g', '15',
      '-x264-params', 'keyint=15:min-keyint=15:scenecut=0:aud=0:repeat-headers=1',
      '-b:v', '2M',
      '-f', 'h264',
      `udp://127.0.0.1:${this.ffmpegPort}?pkt_size=1024`
    ];

    let proc;
    try {
      proc = spawn('ffmpeg', args, { stdio: ['pipe', 'ignore', 'pipe'] });
    } catch (e) {
      console.warn(`[Video Streamer] Failed to initialize ffmpeg:`, e);
      this.isActive = false;
      return;
    }
    this.ffmpegProcess = proc;

    // Writing to a dead FFmpeg raises EPIPE on stdin; without a listener it crashes the server
    proc.stdin.on('error', (err) => {
      if (err.code !== 'EPIPE') console.warn(`[Video Streamer] FFmpeg stdin error: ${err.message}`);
    });

    proc.stderr.on('data', (data) => {
      console.log('[FFmpeg]', data.toString().trim());
    });

    // Handlers only touch shared state if this is still the current process:
    // a previous process exiting after a restart must not deactivate the new stream.
    proc.on('error', (err) => {
      console.warn(`[Video Streamer] FFmpeg spawn error: ${err.message}. Is ffmpeg installed?`);
      if (this.ffmpegProcess === proc) {
        this.isActive = false;
        this.ffmpegProcess = null;
      }
    });

    proc.on('exit', (code, signal) => {
      console.log(`[Video Streamer] Stream process exited (code: ${code}, signal: ${signal})`);
      if (this.ffmpegProcess === proc) {
        this.isActive = false;
        this.ffmpegProcess = null;
      }
    });
  }

  pushFrame(buffer) {
    const proc = this.ffmpegProcess;
    if (!this.isActive || !proc || !proc.stdin.writable) return;
    if (proc.stdin.writableLength > MAX_STDIN_BACKLOG) return; // Encoder behind: drop frame
    proc.stdin.write(buffer);
  }

  stop() {
    if (!this.isActive && !this.ffmpegProcess) return;
    console.log(`[Video Streamer] Stopping video stream.`);
    this.isActive = false;
    const proc = this.ffmpegProcess;
    this.ffmpegProcess = null;
    if (!proc) return;
    try {
      proc.stdin.end(); // EOF on stdin makes FFmpeg flush and exit
    } catch (e) {
      console.error(`[Video Streamer] Error stopping ffmpeg:`, e);
    }
    // Give it 1 second to exit gracefully, then kill if stuck
    setTimeout(() => {
      if (proc.exitCode === null && proc.signalCode === null) proc.kill('SIGKILL');
    }, 1000);
  }
}
