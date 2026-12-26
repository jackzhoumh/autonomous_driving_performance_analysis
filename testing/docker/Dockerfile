# Ubuntu 24.04 LTS, multi-platform manifest pinned for this verification host.
FROM ubuntu:24.04@sha256:541f4bc68ba6724c7bbf055e3f8e9fd1be134f690a5521a22e7904249ed82f09
ARG DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends \
      binutils ca-certificates cmake file g++ g++-mingw-w64-x86-64-posix \
      gcc git make python3 python3-venv unzip wine wine64 xauth xvfb xz-utils \
      libbz2-dev libffi-dev liblzma-dev libsqlite3-dev libssl-dev zlib1g-dev \
    && rm -rf /var/lib/apt/lists/*
