# Ubuntu 24.04 LTS, multi-platform manifest pinned for this verification host.
FROM ubuntu:24.04@sha256:562111b88caa79c71391c0c4d3c2114a7d5c35915c20561fd893cb1e07929e6b
ARG DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends \
      binutils ca-certificates cmake file g++ g++-mingw-w64-x86-64-posix \
      gcc git make python3 python3-venv unzip wine wine64 xauth xvfb xz-utils \
    && rm -rf /var/lib/apt/lists/*
