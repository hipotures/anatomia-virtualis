#!/usr/bin/env bash
# Reference pelvis and the CC BY 4.0 Denver muscle adaptation, kept outside Git.
set -euo pipefail
cd "$(dirname "$0")/.."
dest=data/female-fit
mkdir -p "$dest"
temp=$(mktemp -d "$dest/.fetch-XXXXXXXX")
trap 'rm -rf "$temp"' EXIT
fetch_pinned_model() {
    local file="$1" digest="$2" url="$3"
    if test -f "$dest/$file" && printf '%s  %s\n' "$digest" "$dest/$file" | sha256sum -c --status; then return; fi
    curl -fsSL --retry 3 "$url" -o "$temp/$file"
    printf '%s  %s\n' "$digest" "$temp/$file" | sha256sum -c
    mv "$temp/$file" "$dest/$file"
}
base=https://raw.githubusercontent.com/slorksmo/Human-Atlas/831234cef6e6e75977f3cc9dc810ecd370e6a5c9/public/models
fetch_pinned_model hra-1.5.glb 472567a56896b9b7890508da6501fbf858e56aaa30745365f7a71ade782b529c https://cdn.humanatlas.io/digital-objects/ref-organ/united-female/v1.5/assets/3d-vh-f-united.glb
fetch_pinned_model du.json 2ef9de67f0a0776a54225546c7f6accd0aec9902a6e402a270e76eafb92e867b "$base/atlas-female.json"
fetch_pinned_model female-13.bin 668fefeb88b46dc6b652fc176968a165af6c2458af8465ed4e9e3e41c35ff508 "$base/female-13.bin"
fetch_pinned_model female-14.bin 857f6e3844fb515c9328be5bba10b437167269b174fc8abc7e8b467e3bcc8b8d "$base/female-14.bin"
