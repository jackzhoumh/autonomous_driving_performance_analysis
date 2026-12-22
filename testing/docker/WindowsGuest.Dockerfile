FROM ubuntu:24.04@sha256:562111b88caa79c71391c0c4d3c2114a7d5c35915c20561fd893cb1e07929e6b
ARG DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends \
      dosfstools mtools ovmf python3 qemu-system-x86 qemu-utils seabios \
      wimtools xorriso && rm -rf /var/lib/apt/lists/*
