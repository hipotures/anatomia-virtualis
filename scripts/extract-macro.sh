#!/usr/bin/env bash
# Evaluate one source subdivision level only on selected close-up structures.
set -euo pipefail
cd "$(dirname "$0")/.."
names=(Liver Stomach 'Ascending colon' 'Transverse colon' 'Descending colon'
  'Urinary bladder' 'Thyroid gland' Diaphragm
  'Superior lobe of left lung' 'Inferior lobe of left lung'
  'Superior lobe of right lung' 'Middle lobe of right lung' 'Inferior lobe of right lung')
for side in l r; do
  for part in Cornea 'Common flexor tendon sheath' 'Synovial sheaths of digits of hand' \
    'Tendon sheath of extensor carpi ulnaris' 'Tendon sheath of extensor digiti minimi manus' \
    'Tendon sheath of extensor hallucis longus' 'Tendon sheath of extensor pollicis longus' \
    'Tendon sheath of flexor carpi radialis' 'Tendon sheath of flexor pollicis longus' \
    'Intertubercular tendon sheath'; do
    names+=("$part.$side")
  done
done
args=()
for name in "${names[@]}"; do args+=(--subsurf-object "$name"); done
exec "${BLENDER:-$HOME/.local/bin/blender}" --background --factory-startup --threads 1 \
  --disable-autoexec --python-exit-code 1 --python scripts/extract_z_anatomy.py -- \
  --blend "${AV_BLEND:-data/z-anatomy/unpacked/Z-Anatomy/Startup.blend}" \
  --out-dir "${1:-assets/raw/macro}" "${args[@]}"
