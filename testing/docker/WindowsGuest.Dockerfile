FROM ubuntu:24.04@sha256:541f4bc68ba6724c7bbf055e3f8e9fd1be134f690a5521a22e7904249ed82f09
ARG DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends \
      dosfstools mtools ovmf python3 qemu-system-x86 qemu-utils seabios \
      wimtools xorriso && rm -rf /var/lib/apt/lists/*
