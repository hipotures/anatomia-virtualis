//! CLI entry point for `av-bake` (Anatomia Virtualis offline asset baker).

use anyhow::{Context, Result};
use av_bake::{BakeOptions, bake_atlas_with_geometry, build_catalog};
use av_core::schema::{LicenseProfile, RawSceneMeta};
use av_core::terminology::{parse_ta2_csv, parse_translations_csv};
use clap::Parser;
use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use std::time::Instant;
use tracing::info;

#[derive(Parser, Debug)]
#[command(
    name = "av-bake",
    about = "Offline anatomical asset baker for Anatomia Virtualis"
)]
struct Cli {
    /// Path to raw scene metadata emitted by `scripts/extract_z_anatomy.py`.
    #[arg(long, required_unless_present = "hra_female")]
    raw_meta: Option<PathBuf>,

    /// Bake a separate, checksum-pinned HRA United Female v1.10 GLB.
    #[arg(long, conflicts_with_all = ["raw_meta","raw_glb","translations_csv","all","source_sha256","dataset_revision"])]
    hra_female: Option<PathBuf>,

    /// Add registered female reference layers from scripts/fetch-female-fit.sh.
    #[arg(long, requires = "hra_female")]
    fit_sources: Option<PathBuf>,

    /// Also fit missing structures from an extracted Z-Anatomy v4 directory.
    #[arg(long, requires = "fit_sources")]
    fit_z: Option<PathBuf>,

    /// Path to raw geometry `.glb` emitted by `scripts/extract_z_anatomy.py`.
    /// If omitted, only catalog metadata (`manifest.json` + `build_report.json`) is generated.
    #[arg(long)]
    raw_glb: Option<PathBuf>,
    /// Emit optional full-resolution system shards for local inspection.
    #[arg(long, requires = "raw_glb")]
    emit_ultra: bool,
    /// Separate raw export of the same source with selective SUBSURF evaluation.
    #[arg(long, requires = "raw_glb")]
    macro_glb: Option<PathBuf>,

    /// Path to Z-Anatomy `TA2.csv` multilingual terminology table.
    #[arg(long)]
    ta2_csv: PathBuf,

    /// Optional path to `translations.csv` dumped from `Startup.blend`.
    #[arg(long)]
    translations_csv: Option<PathBuf>,

    /// Output directory for `manifest.json`, `build_report.json`, `ATTRIBUTIONS.md`, and `shards/*.glb`.
    #[arg(long)]
    out_dir: PathBuf,

    /// Exclude Non-Commercial (NC) and unlicensed third-party sub-models (default).
    #[arg(long, default_value_t = true, conflicts_with = "all")]
    publishable: bool,

    /// Include all Z-Anatomy structures (local/non-commercial inspection only).
    #[arg(long, default_value_t = false)]
    all: bool,

    /// Retain valid non-NC anatomical meshes that lack a TA2.csv match (still logged in orphans).
    #[arg(long, default_value_t = true)]
    retain_unmatched: bool,

    /// Optional upstream dataset revision identifier recorded in provenance.
    #[arg(long, default_value = "z-anatomy-master")]
    dataset_revision: String,

    /// Optional upstream archive SHA-256 recorded in provenance.
    #[arg(long, default_value = "")]
    source_sha256: String,
}

fn main() -> Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| tracing_subscriber::EnvFilter::new("info")),
        )
        .init();

    let started = Instant::now();
    let cli = Cli::parse();
    let profile = if cli.all {
        LicenseProfile::All
    } else {
        LicenseProfile::Publishable
    };

    let ta2_file = fs::read(&cli.ta2_csv)
        .with_context(|| format!("failed to open {}", cli.ta2_csv.display()))?;
    let ta2_rows = parse_ta2_csv(ta2_file.as_slice())?;
    if let Some(path) = cli.hra_female {
        let (manifest, report) = av_bake::bake_female(
            &fs::read(path)?,
            &ta2_rows,
            av_core::schema::sha256_hex(&ta2_file),
            &cli.out_dir,
            cli.fit_sources.as_deref(),
            cli.fit_z.as_deref(),
        )?;
        info!(
            structures = manifest.structures.len(),
            lod1_tris = report.total_lod1_triangles,
            omitted = report.omitted.len(),
            dataset = %manifest.provenance.dataset_name, "female geometry baked"
        );
        return Ok(());
    }
    let path = cli.raw_meta.context("Missing --raw-meta")?;
    let raw_meta_str =
        fs::read_to_string(&path).with_context(|| format!("failed to read {}", path.display()))?;
    let raw_meta: RawSceneMeta =
        serde_json::from_str(&raw_meta_str).context("failed to parse raw_scene_meta.json")?;

    anyhow::ensure!(
        (1..=av_core::schema::RAW_SCHEMA_VERSION).contains(&raw_meta.schema_version),
        "Unsupported raw schema {}",
        raw_meta.schema_version
    );

    let translations = if let Some(tr_path) = &cli.translations_csv {
        let f = fs::File::open(tr_path)
            .with_context(|| format!("failed to open {}", tr_path.display()))?;
        parse_translations_csv(f)?
    } else {
        HashMap::new()
    };

    let opts = BakeOptions {
        ta2_sha256: av_core::schema::sha256_hex(&ta2_file),
        emit_ultra: cli.emit_ultra,
        macro_glb: cli.macro_glb,
        dataset_revision: cli.dataset_revision,
        source_sha256: cli.source_sha256,
        retain_unmatched_geometry: cli.retain_unmatched,
    };

    if let Some(glb_path) = &cli.raw_glb {
        let glb_bytes =
            fs::read(glb_path).with_context(|| format!("failed to read {}", glb_path.display()))?;
        let (manifest, report) = bake_atlas_with_geometry(
            &glb_bytes,
            &raw_meta,
            &ta2_rows,
            &translations,
            profile,
            &opts,
            &cli.out_dir,
        )?;
        info!(
            elapsed_s = format!("{:.2}", started.elapsed().as_secs_f64()),
            structures = manifest.structures.len(),
            matched = report.matched_structures,
            unmatched_retained = report.unmatched_retained,
            orphans = report.orphans.len(),
            excluded = report.excluded.len(),
            raw_tris = report.total_raw_triangles,
            lod0_tris = report.total_lod0_triangles,
            lod1_tris = report.total_lod1_triangles,
            lod0_mb = format!("{:.2}", report.total_lod0_bytes as f64 / 1_048_576.0),
            lod1_mb = format!("{:.2}", report.total_lod1_bytes as f64 / 1_048_576.0),
            out_dir = %cli.out_dir.display(),
            "av-bake completed full geometry bake"
        );
    } else {
        let (manifest, report) = build_catalog(&raw_meta, &ta2_rows, &translations, profile, &opts);
        av_bake::output::publish(&cli.out_dir, |stage| {
            fs::write(stage.join("manifest.json"), manifest.to_json_pretty()?)?;
            fs::write(
                stage.join("build_report.json"),
                serde_json::to_string_pretty(&report)?,
            )?;
            Ok(())
        })?;
        info!(
            matched = report.matched_structures,
            orphans = report.orphans.len(),
            excluded = report.excluded.len(),
            out_dir = %cli.out_dir.display(),
            "av-bake catalog metadata written (no --raw-glb provided)"
        );
    }

    Ok(())
}
