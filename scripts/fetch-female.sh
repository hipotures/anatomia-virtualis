#!/usr/bin/env bash
# HRA United Female v1.10 by Kristen Browne and Heidi Schlehlein (CC BY 4.0).
set -euo pipefail
cd "$(dirname "$0")/.."
dest=data/hra/3d-vh-f-united.glb
hash=95f0c3d2f918582608692ca1139e8bdb18c147a16470e9ee9af8b276bd77c422
if test -f "$dest" && printf '%s  %s\n' "$hash" "$dest" | sha256sum --check --status; then exit 0; fi
mkdir -p data/hra
tmp=$(mktemp "$dest.XXXXXX")
trap 'rm -f "$tmp"' EXIT
curl -fsSL --retry 3 'https://cdn.humanatlas.io/digital-objects/ref-organ/united-female/v1.10/assets/3d-vh-f-united.glb' -o "$tmp"
printf '%s  %s\n' "$hash" "$tmp" | sha256sum --check
mv "$tmp" "$dest"
