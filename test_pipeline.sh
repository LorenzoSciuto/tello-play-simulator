#!/bin/bash
# Diagnostic: Test the full video pipeline WITHOUT the browser.
# Sends a testsrc H.264 stream directly to the app via the same UDP proxy path.
echo "=== TelloPlay Simulator Video Pipeline Test ==="
echo ""
echo "This script generates a test pattern H.264 stream and sends it"
echo "through the same UDP proxy path used by the simulator."
echo ""
echo "Step 1: Sending to ffplay on port 11113 AND directly to app on port 11111"
echo "Press Ctrl+C to stop."
echo ""

ffplay -hide_banner -loglevel warning \
    -fflags nobuffer -flags low_delay -framedrop \
    -i "udp://127.0.0.1:11113" &
FFPLAY_PID=$!

sleep 0.5

ffmpeg -hide_banner \
    -re \
    -f lavfi \
    -i "testsrc=size=960x720:rate=15,drawtext=text='TELLO SIM TEST PATTERN':x=(w-text_w)/2:y=40:fontsize=28:fontcolor=white:box=1:boxcolor=black@0.6" \
    -c:v libx264 \
    -pix_fmt yuv420p \
    -profile:v baseline \
    -level:v 3.1 \
    -preset ultrafast \
    -tune zerolatency \
    -g 15 \
    -x264-params "keyint=15:min-keyint=15:scenecut=0:aud=0:sps-id=1:repeat-headers=1" \
    -b:v 2M \
    -f h264 \
    "udp://127.0.0.1:11113?pkt_size=1024"

kill $FFPLAY_PID 2>/dev/null
