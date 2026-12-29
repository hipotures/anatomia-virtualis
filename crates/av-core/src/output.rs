//! Check a complete bake before installing it or packaging it for distribution.
use crate::schema::{AtlasManifest, LicenseProfile, LodLevel, sha256_hex};
use anyhow::{Context, Result, ensure};
use std::{collections::BTreeSet, fs, path::Path};

/// Cooperating Linux processes lock the directory inode, including on read-only
/// image layers. Refuse a raced exchange before reading the catalog by path.
#[cfg(target_os = "linux")]
pub fn lock_directory(dir: &Path, exclusive: bool) -> Result<fs::File> {
    use std::os::unix::fs::MetadataExt;

    let handle = fs::File::open(dir)?;
    if exclusive {
        handle.try_lock().context(
            "Cannot replace an active atlas. Stop av-server or choose another output directory",
        )?;
    } else {
        handle
            .try_lock_shared()
            .context("Atlas publication in progress. Retry server startup")?;
    }
    let before = handle.metadata()?;
    let after = fs::metadata(dir)?;
    ensure!(
        before.ino() == after.ino() && before.dev() == after.dev(),
        "Atlas changed during lock acquisition. Retry with the current directory"
    );
    Ok(handle)
}

pub fn files(dir: &Path) -> Result<BTreeSet<String>> {
    let mut files = BTreeSet::new();
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        let name = entry
            .file_name()
            .into_string()
            .map_err(|_| anyhow::anyhow!("Invalid output name"))?;
        if name == "shards" && entry.file_type()?.is_dir() {
            for shard in fs::read_dir(entry.path())? {
                let shard = shard?;
                ensure!(
                    shard.file_type()?.is_file(),
                    "Unexpected shard entry {:?}",
                    shard.path()
                );
                let name = shard
                    .file_name()
                    .into_string()
                    .map_err(|_| anyhow::anyhow!("Invalid shard name"))?;
                files.insert(format!("shards/{name}"));
            }
        } else {
            ensure!(
                entry.file_type()?.is_file(),
                "Unexpected entry {:?}",
                entry.path()
            );
            files.insert(name);
        }
    }
    Ok(files)
}

pub fn verify(dir: &Path, manifest: &AtlasManifest, release: bool) -> Result<()> {
    if release {
        ensure!(
            manifest.provenance.license_profile == LicenseProfile::Publishable,
            "Image requires a publishable bake"
        );
        ensure!(!manifest.structures.is_empty(), "Empty atlas");
    }
    let mut actual = files(dir)?;
    for name in ["manifest.json", "build_report.json"] {
        ensure!(actual.remove(name), "Missing {name}");
    }
    let geometry = manifest.systems.iter().any(|sys| !sys.shards.is_empty());
    if geometry || release {
        ensure!(
            geometry && actual.remove("ATTRIBUTIONS.md"),
            "Missing geometry or attribution"
        );
        if manifest
            .systems
            .iter()
            .any(|sys| sys.shards.contains_key(&LodLevel::Macro))
        {
            ensure!(
                actual.remove("macro_source.json"),
                "Missing macro provenance"
            );
        }
        for sys in &manifest.systems {
            if manifest.structures.iter().any(|s| s.system_id == sys.id) {
                for level in [LodLevel::Lod0, LodLevel::Lod1] {
                    ensure!(
                        sys.shards.contains_key(&level),
                        "Missing {level:?} for {}",
                        sys.id
                    );
                }
            }
            for shard in sys.shards.values() {
                let name = &shard.file;
                ensure!(
                    name.starts_with("shards/") && actual.remove(name),
                    "Missing or duplicate shard {name}"
                );
                let bytes = fs::read(dir.join(name)).with_context(|| name.clone())?;
                ensure!(
                    bytes.len() as u64 == shard.byte_size && sha256_hex(&bytes) == shard.sha256,
                    "Size or digest mismatch for {name}"
                );
            }
        }
    }
    ensure!(actual.is_empty(), "Unexpected atlas files {actual:?}");
    Ok(())
}
