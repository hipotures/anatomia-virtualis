//! CLI entry point for `av-bake` (Anatomia Virtualis offline asset baker).

use anyhow::{Context, Result};
use av_bake::build_catalog;
use av_core::schema::{LicenseProfile, RawSceneMeta};
use av_core::terminology::parse_ta2_csv;
use clap::Parser;
use std::fs;
use std::path::PathBuf;
use tracing::info;

#[derive(Parser, Debug)]
#[command(
    name = "av-bake",
    about = "Offline anatomical asset baker for Anatomia Virtualis"
)]
struct Cli {
    /// Path to raw scene metadata emitted by `scripts/extract_z_anatomy.py`.
    #[arg(long)]
    raw_meta: PathBuf,

    /// Path to Z-Anatomy `TA2.csv` multilingual terminology table.
    #[arg(long)]
    ta2_csv: PathBuf,

    /// Output directory for `manifest.json`, `build_report.json`, and baked shards.
    #[arg(long)]
    out_dir: PathBuf,

    /// Exclude Non-Commercial (NC) and unlicensed third-party sub-models (default).
    #[arg(long, default_value_t = true, conflicts_with = "all")]
    publishable: bool,

    /// Include all Z-Anatomy structures (local/non-commercial inspection only).
    #[arg(long, default_value_t = false)]
    all: bool,
}

fn main() -> Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| tracing_subscriber::EnvFilter::new("info")),
        )
        .init();

    let cli = Cli::parse();
    let profile = if cli.all {
        LicenseProfile::All
    } else {
        LicenseProfile::Publishable
    };

    let raw_meta_str = fs::read_to_string(&cli.raw_meta)
        .with_context(|| format!("failed to read {}", cli.raw_meta.display()))?;
    let raw_meta: RawSceneMeta =
        serde_json::from_str(&raw_meta_str).context("failed to parse raw_scene_meta.json")?;

    let ta2_file = fs::File::open(&cli.ta2_csv)
        .with_context(|| format!("failed to open {}", cli.ta2_csv.display()))?;
    let ta2_rows = parse_ta2_csv(ta2_file)?;

    let (manifest, report) = build_catalog(&raw_meta, &ta2_rows, profile);

    fs::create_dir_all(&cli.out_dir)
        .with_context(|| format!("failed to create {}", cli.out_dir.display()))?;
    fs::write(
        cli.out_dir.join("manifest.json"),
        serde_json::to_string_pretty(&manifest)?,
    )?;
    fs::write(
        cli.out_dir.join("build_report.json"),
        serde_json::to_string_pretty(&report)?,
    )?;

    info!(
        matched = report.matched_structures,
        orphans = report.orphans.len(),
        excluded = report.excluded.len(),
        out_dir = %cli.out_dir.display(),
        "av-bake catalog metadata written"
    );
    Ok(())
}
