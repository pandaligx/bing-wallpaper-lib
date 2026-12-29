#!/bin/sh
set -eu
cd ffmpeg-9.1
./configure --toolchain=msvc --arch=x86_64 --target-os=win32 \
  --disable-programs --disable-doc --disable-debug --disable-autodetect \
  --disable-network --disable-swresample --disable-avdevice --disable-avfilter \
  --disable-everything --disable-gpl --disable-nonfree --disable-version3 \
  --enable-static --disable-shared --enable-w32threads --enable-x86asm \
  --enable-avcodec --enable-avformat --enable-avutil --enable-swscale \
  --enable-decoder=h264,hevc,vp9 --enable-parser=h264,hevc,vp9 --enable-demuxer=mov \
  --enable-d3d11va --enable-hwaccel=h264_d3d11va,hevc_d3d11va,vp9_d3d11va,h264_d3d11va2,hevc_d3d11va2,vp9_d3d11va2 \
  --extra-cflags="-MT -Gy -Gw -O2" --optflags="-O2"
make -j6
