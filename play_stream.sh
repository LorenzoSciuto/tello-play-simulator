#!/usr/bin/env bash
# Plays the simulator's debug copy of the H.264 stream (UDP 11113) with ffplay.
# The simulator must be running and a client must have sent "streamon".
echo "Starting ffplay on the simulator debug stream (udp://127.0.0.1:11113)..."

ffplay -hide_banner -loglevel error \
    -fflags nobuffer -flags low_delay -framedrop \
    -i "udp://127.0.0.1:11113"
