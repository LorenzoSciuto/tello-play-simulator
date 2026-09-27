import { spawn } from 'child_process';
import dgram from 'dgram';

export class VideoStreamer {
  constructor(options = {}) {
    this.videoPort = options.videoPort || 11111;
    this.ffmpegProcess = null;
    this.isActive = false;
    this.target = null; // { address, port }
    
    // Create a UDP socket to receive the hole-punch from the emulator and send packets back
    this.proxySocket = dgram.createSocket('udp4');
    
    this.proxySocket.on('message', (msg, rinfo) => {
      // Receive hole punch from emulator
      if (!this.target || this.target.address !== rinfo.address || this.target.port !== rinfo.port) {
        // We only care about hole-punch packets (length 1 byte) or just update target
        if (msg.length < 10) {
          console.log(`[Video Streamer] Received NAT hole-punch from emulator at ${rinfo.address}:${rinfo.port}`);
          this.target = { address: rinfo.address, port: rinfo.port };
        }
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
    
    let udpCount = 0;
    this.ffmpegSocket.on('message', (msg, rinfo) => {
      // Forward FFmpeg packet to the emulator's NAT hole
      if (this.isActive && this.target) {
        udpCount++;
        if (udpCount === 1 || udpCount % 100 === 0) {
          console.log(`[Video Streamer] Forwarded ${udpCount} UDP packets to ${this.target.address}:${this.target.port}`);
        }
        this.proxySocket.send(msg, this.target.port, this.target.address);
        // Duplicate stream to local ffplay on port 11113 for debugging
        this.proxySocket.send(msg, 11113, '127.0.0.1');
      }
    });
    
    this.ffmpegSocket.bind(this.ffmpegPort, '127.0.0.1', () => {
      console.log(`[Video Streamer] Internal FFmpeg receiver listening on 127.0.0.1:${this.ffmpegPort}`);
    });
  }

  start(clientIp) {
    if (this.isActive) {
      this.stop();
    }

    this.isActive = true;
    
    // In emulator NAT, clientIp is often 127.0.0.1 (host loopback from QEMU)
    // We rely on the hole-punch to set the real target port, but for physical devices
    // on the same network, clientIp is correct and we shouldn't wait for a hole-punch.
    if (!this.target || this.target.address === '127.0.0.1') {
      this.target = { address: clientIp, port: this.videoPort };
      console.log(`[Video Streamer] Target initialized to command client: ${clientIp}:${this.videoPort}`);
    }

    console.log(`[Video Streamer] Starting H.264 video stream...`);

    try {
      const args = [
        '-re',
        '-f', 'mjpeg',
        '-framerate', '15',
        '-i', 'pipe:0',
        '-c:v', 'libx264',
        '-pix_fmt', 'yuv420p',
        '-profile:v', 'baseline',
        '-preset', 'ultrafast',
        '-tune', 'zerolatency',
        '-g', '15',
        '-x264-params', 'aud=0:sps-id=1:repeat-headers=1:no-sei=1',
        '-b:v', '2M',
        '-f', 'h264',
        `udp://127.0.0.1:${this.ffmpegPort}?pkt_size=1024`
      ];

      this.ffmpegProcess = spawn('ffmpeg', args, { stdio: ['pipe', 'ignore', 'pipe'] });

      let loggedStarted = false;
      this.ffmpegProcess.stderr.on('data', (data) => {
        const str = data.toString();
        // UNCOMMENT THIS to debug ffmpeg issues:
        console.log('[FFmpeg]', str.trim());
        
        if (!loggedStarted && str.includes('Output #0')) {
          loggedStarted = true;
          console.log(`[Video Streamer] FFmpeg active. Proxying to emulator NAT hole if known.`);
        }
      });

      this.ffmpegProcess.on('error', (err) => {
        console.warn(`[Video Streamer] FFmpeg spawn error: ${err.message}.`);
        this.isActive = false;
      });

      this.ffmpegProcess.on('exit', (code, signal) => {
        console.log(`[Video Streamer] Stream process exited (code: ${code}, signal: ${signal})`);
        this.isActive = false;
        this.ffmpegProcess = null;
      });
    } catch (e) {
      console.warn(`[Video Streamer] Failed to initialize ffmpeg:`, e);
      this.isActive = false;
    }
  }

  pushFrame(buffer) {
    if (this.isActive && this.ffmpegProcess && this.ffmpegProcess.stdin && !this.ffmpegProcess.stdin.destroyed) {
      // Write the JPEG binary buffer directly to FFmpeg's stdin
      this.ffmpegProcess.stdin.write(buffer);
    }
  }

  stop() {
    if (!this.isActive && !this.ffmpegProcess) return;
    console.log(`[Video Streamer] Stopping video stream.`);
    this.isActive = false;
    if (this.ffmpegProcess) {
      try {
        if (this.ffmpegProcess.stdin) {
          this.ffmpegProcess.stdin.end(); // Closing stdin tells image2pipe to stop
        }
        // Give it 1 second to exit gracefully, then kill if stuck
        const proc = this.ffmpegProcess;
        setTimeout(() => {
          if (!proc.killed) proc.kill('SIGKILL');
        }, 1000);
      } catch (e) {
        console.error(`[Video Streamer] Error stopping ffmpeg:`, e);
      }
      this.ffmpegProcess = null;
    }
  }
}
