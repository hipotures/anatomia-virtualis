//! Publish only complete builds. Keep staging on the target filesystem.
use anyhow::{Result, ensure};
use av_core::{output, schema::AtlasManifest};
use std::{fs, path::Path};

pub fn publish<T>(dest: &Path, build: impl FnOnce(&Path) -> Result<T>) -> Result<T> {
    ensure!(
        dest.file_name().is_some(),
        "Specify a dedicated output directory"
    );
    let parent = dest
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    fs::create_dir_all(parent)?;
    let temp = tempfile::Builder::new()
        .prefix(".av-bake-")
        .tempdir_in(parent)?;
    let stage = temp.path().join("atlas");
    fs::create_dir(&stage)?;
    let result = build(&stage)?;
    let next = AtlasManifest::from_json_str(&fs::read_to_string(stage.join("manifest.json"))?)?;
    output::verify(&stage, &next, false)?;
    if dest.try_exists()? {
        ensure!(
            dest.symlink_metadata()?.is_dir(),
            "Output must be a dedicated directory"
        );
        #[cfg(target_os = "linux")]
        let _publication_lock = output::lock_directory(dest, true)?;
        let files = output::files(dest)?;
        if !files.is_empty() {
            // Previous releases could leave unlisted optional levels. Only reclaim baker-owned names.
            let old =
                AtlasManifest::from_json_str(&fs::read_to_string(dest.join("manifest.json"))?)?;
            for file in files {
                ensure!(
                    matches!(
                        file.as_str(),
                        "manifest.json"
                            | "build_report.json"
                            | "ATTRIBUTIONS.md"
                            | "macro_source.json"
                    ) || (file == "shards/surface.glb" && old.surface.is_some())
                        || old
                            .systems
                            .iter()
                            .any(|sys| ["lod0", "lod1", "ultra", "macro"]
                                .iter()
                                .any(|level| file == format!("shards/{}_{level}.glb", sys.id))),
                    "Refusing to overwrite unrelated file {file}"
                );
            }
        }
        #[cfg(target_os = "linux")]
        {
            use rustix::fs::{CWD, RenameFlags, renameat_with};
            renameat_with(CWD, &stage, CWD, dest, RenameFlags::EXCHANGE)?;
        }
        #[cfg(not(target_os = "linux"))]
        {
            let backup = temp.path().join("previous");
            fs::rename(dest, &backup)?;
            if let Err(error) = fs::rename(&stage, dest) {
                if fs::rename(&backup, dest).is_err() {
                    anyhow::bail!(
                        "Restore previous atlas from {:?} after {error}",
                        temp.keep()
                    );
                }
                return Err(error.into());
            }
        }
    } else {
        fs::rename(&stage, dest)?;
    }
    Ok(result)
}
