#!/usr/bin/env bash
# Fetch external Z-Anatomy source files and (optionally) standalone Blender 3.6 LTS
# into gitignored local directories so a new user can bootstrap the offline bake pipeline
# with a single command.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DATA_DIR="${AV_DATA_DIR:-${REPO_ROOT}/data/z-anatomy}"
BLENDER_ROOT="${AV_BLENDER_DIR:-${HOME}/.local/opt}"
BIN_DIR="${HOME}/.local/bin"
BLENDER_VERSION="${AV_BLENDER_VERSION:-3.6.23}"
Z_ANATOMY_REF="${AV_Z_ANATOMY_REF:-master}"

SKIP_DATASET=0
SKIP_BLENDER=0
FORCE=0

usage() {
  cat <<EOF
Usage: $(basename "$0") [OPTIONS]

Downloads external Z-Anatomy source assets (~84 MB) into a gitignored directory
and ensures standalone Blender ${BLENDER_VERSION} LTS is available for headless extraction.

Options:
  --data-dir <path>         Destination for Z-Anatomy files (default: ${DATA_DIR})
  --blender-dir <path>      Install root for standalone Blender (default: ${BLENDER_ROOT})
  --blender-version <ver>   Blender 3.6.x version (default: ${BLENDER_VERSION})
  --skip-dataset            Skip downloading Z-Anatomy.zip / TA2.csv / License.txt
  --skip-blender            Skip checking/installing standalone Blender 3.6 LTS
  --force                   Re-download and re-extract existing files
  -h, --help                Show this help message
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --data-dir)
      DATA_DIR="$2"
      shift 2
      ;;
    --blender-dir)
      BLENDER_ROOT="$2"
      shift 2
      ;;
    --blender-version)
      BLENDER_VERSION="$2"
      shift 2
      ;;
    --skip-dataset)
      SKIP_DATASET=1
      shift
      ;;
    --skip-blender)
      SKIP_BLENDER=1
      shift
      ;;
    --force)
      FORCE=1
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Error: unknown option: $1" >&2
      usage >&2
      exit 2
      ;;
  esac
done

download_file() {
  local url="$1"
  local dest="$2"
  local tmp="${dest}.part"

  if [[ -f "$dest" && "$FORCE" -eq 0 ]]; then
    echo "  [cached] $dest"
    return 0
  fi

  mkdir -p "$(dirname "$dest")"
  rm -f "$tmp"
  echo "  [fetch]  $url"
  if command -v curl >/dev/null 2>&1; then
    curl -fL --progress-bar -o "$tmp" "$url"
  elif command -v wget >/dev/null 2>&1; then
    wget -q --show-progress -O "$tmp" "$url"
  else
    echo "Error: neither curl nor wget is installed." >&2
    exit 1
  fi
  mv "$tmp" "$dest"
}

compute_sha256() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$@"
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$@"
  else
    echo "Error: neither sha256sum nor shasum is installed." >&2
    exit 1
  fi
}

unpack_zip() {
  local archive="$1"
  local dest="$2"
  rm -rf "$dest"
  mkdir -p "$dest"
  if command -v unzip >/dev/null 2>&1; then
    unzip -q "$archive" -d "$dest"
  elif command -v python3 >/dev/null 2>&1; then
    python3 -m zipfile -e "$archive" "$dest"
  else
    echo "Error: neither unzip nor python3 is installed to unpack $archive." >&2
    exit 1
  fi
}

fetch_z_anatomy() {
  local base_url="https://raw.githubusercontent.com/Z-Anatomy/Models-of-human-anatomy/${Z_ANATOMY_REF}"
  echo "==> Preparing Z-Anatomy source files in ${DATA_DIR}"
  echo "    Source license: CC BY-SA 4.0 (third-party NC/unlicensed sub-models are filtered by 'av-bake --publishable')"
  mkdir -p "$DATA_DIR"

  download_file "${base_url}/Z-Anatomy.zip" "${DATA_DIR}/Z-Anatomy.zip"
  download_file "${base_url}/TA2.csv" "${DATA_DIR}/TA2.csv"
  download_file "${base_url}/License.txt" "${DATA_DIR}/License.txt"
  download_file "${base_url}/Readme.md" "${DATA_DIR}/Readme.md"

  if [[ "$Z_ANATOMY_REF" == master ]]; then
    # Pin the reviewed content, including cached downloads, before unpacking.
    (
      cd "$DATA_DIR"
      compute_sha256 Z-Anatomy.zip TA2.csv License.txt | diff -u "$REPO_ROOT/scripts/z-anatomy.sha256" -
    ) || { echo "Z-Anatomy input changed. Review sources and update the checksum lock." >&2; exit 1; }
  fi

  local unpacked="${DATA_DIR}/unpacked"
  if [[ ! -d "$unpacked" || "$FORCE" -eq 1 ]]; then
    echo "  [unpack] ${DATA_DIR}/Z-Anatomy.zip -> ${unpacked}"
    unpack_zip "${DATA_DIR}/Z-Anatomy.zip" "$unpacked"
  else
    echo "  [cached] ${unpacked}"
  fi

  (
    cd "$DATA_DIR"
    compute_sha256 Z-Anatomy.zip TA2.csv License.txt > SHA256SUMS
  )
  echo "  [ok]     Checksums written to ${DATA_DIR}/SHA256SUMS"
}

resolve_blender_bin() {
  local pinned="${BLENDER_ROOT}/blender-${BLENDER_VERSION}-linux-x64/blender"
  if [[ -x "$pinned" ]]; then
    echo "$pinned"
    return 0
  fi
  if command -v blender >/dev/null 2>&1; then
    command -v blender
    return 0
  fi
  return 1
}

fetch_blender() {
  echo "==> Checking headless Blender (${BLENDER_VERSION} LTS recommended for Z-Anatomy 3.x .blend)"
  local existing=""
  if [[ "$FORCE" -eq 0 ]] && existing="$(resolve_blender_bin)"; then
    local ver
    ver="$("$existing" --version | head -n 1)"
    echo "  [found]  ${existing} (${ver})"
    return 0
  fi

  local os arch
  os="$(uname -s)"
  arch="$(uname -m)"
  if [[ "$os" != "Linux" || "$arch" != "x86_64" ]]; then
    echo "Automatic Blender download currently supports Linux x86_64 only (detected: ${os} ${arch})." >&2
    echo "Please install Blender 3.6 LTS manually and re-run with --skip-blender." >&2
    exit 1
  fi

  local tarball="blender-${BLENDER_VERSION}-linux-x64.tar.xz"
  local url="https://download.blender.org/release/Blender3.6/${tarball}"
  local cache_archive="${BLENDER_ROOT}/${tarball}"
  local target_dir="${BLENDER_ROOT}/blender-${BLENDER_VERSION}-linux-x64"

  mkdir -p "$BLENDER_ROOT" "$BIN_DIR"
  download_file "$url" "$cache_archive"

  if [[ ! -x "${target_dir}/blender" || "$FORCE" -eq 1 ]]; then
    echo "  [unpack] ${cache_archive} -> ${BLENDER_ROOT}"
    rm -rf "$target_dir"
    tar -xf "$cache_archive" -C "$BLENDER_ROOT"
  fi
  rm -f "$cache_archive"

  ln -sf "${target_dir}/blender" "${BIN_DIR}/blender"
  echo "  [link]   ${BIN_DIR}/blender -> ${target_dir}/blender"

  local ver=""
  if ver="$("${target_dir}/blender" --version 2>/dev/null | head -n 1)" && [[ -n "$ver" ]]; then
    echo "  [ok]     Installed ${ver}"
  else
    echo "  [warn]   Blender binary was extracted, but shared runtime libraries are missing:" >&2
    if command -v ldd >/dev/null 2>&1; then
      ldd "${target_dir}/blender" | grep "not found" >&2 || true
    fi
    echo "           On Debian/Ubuntu headless servers, install:" >&2
    echo "             sudo apt-get update && sudo apt-get install -y libxxf86vm1 libsm6 libice6 libgl1" >&2
  fi
}

if [[ "$SKIP_DATASET" -eq 0 ]]; then
  fetch_z_anatomy
fi

if [[ "$SKIP_BLENDER" -eq 0 ]]; then
  fetch_blender
fi

STARTUP_BLEND="$(find "${DATA_DIR}/unpacked" -maxdepth 4 -iname 'startup.blend' 2>/dev/null | head -n 1 || true)"
BLENDER_BIN="$(resolve_blender_bin || echo "${BIN_DIR}/blender")"

echo ""
echo "Setup complete."
if [[ -n "$STARTUP_BLEND" ]]; then
  echo "  Startup.blend: ${STARTUP_BLEND}"
fi
echo "  TA2.csv:       ${DATA_DIR}/TA2.csv"
echo "  Blender:       ${BLENDER_BIN}"
echo ""
echo "Next steps (M0 extraction & bake):"
echo "  ${BLENDER_BIN} --background --factory-startup --threads 1 --python scripts/extract_z_anatomy.py -- \\"
echo "    --blend \"${STARTUP_BLEND:-${DATA_DIR}/unpacked/Z-Anatomy/Startup.blend}\" --out-dir ./assets/raw"
echo "  cargo run --release -p av-bake -- \\"
echo "    --raw-glb ./assets/raw/raw_geometry.glb \\"
echo "    --raw-meta ./assets/raw/raw_scene_meta.json \\"
echo "    --ta2-csv \"${DATA_DIR}/TA2.csv\" \\"
echo "    --translations-csv ./assets/raw/translations.csv \\"
echo "    --out-dir ./assets/baked --publishable"
