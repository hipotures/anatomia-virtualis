//! Z-Anatomy object name normalization, laterality extraction, Polish/Latin/English
//! search folding, and real `TA2.csv` / `translations.csv` parsing.

use crate::schema::Laterality;
use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::io::Read;
use std::sync::OnceLock;

const EMBEDDED_TA2_PL_CSV: &str = include_str!("../data/ta2_pl.csv");

struct PolishLexicon {
    by_ta2: HashMap<String, String>,
    by_en_folded: HashMap<String, String>,
}

fn polish_lexicon() -> &'static PolishLexicon {
    static LEX: OnceLock<PolishLexicon> = OnceLock::new();
    LEX.get_or_init(|| {
        let mut by_ta2 = HashMap::new();
        let mut by_en_folded = HashMap::new();
        // Project translations supplement the existing Wikidata glossary.
        for source in [EMBEDDED_TA2_PL_CSV, include_str!("../data/study_pl.csv")] {
            let mut rdr = csv::ReaderBuilder::new()
                .has_headers(true)
                .from_reader(source.as_bytes());
            for rec in rdr.records().flatten() {
                let code = rec.get(0).unwrap_or("").trim();
                let en = rec.get(1).unwrap_or("").trim();
                let pl = rec.get(2).unwrap_or("").trim();
                if pl.is_empty() {
                    continue;
                }
                if !code.is_empty() {
                    by_ta2
                        .entry(code.to_string())
                        .or_insert_with(|| pl.to_string());
                }
                if !en.is_empty() {
                    by_en_folded
                        .entry(fold_search_text(en))
                        .or_insert_with(|| pl.to_string());
                }
            }
        }
        PolishLexicon {
            by_ta2,
            by_en_folded,
        }
    })
}

/// Look up an authentic Polish anatomical name from the embedded CC0 Wikidata
/// `TA2 -> PL` lexicon (first by exact `TA2` code, then by folded English name).
pub fn lookup_embedded_polish(ta2_code: Option<&str>, name_en: &str) -> Option<&'static str> {
    let lex = polish_lexicon();
    if let Some(code) = ta2_code
        && let Some(pl) = lex.by_ta2.get(code.trim())
    {
        return Some(pl.as_str());
    }
    let key = fold_search_text(name_en);
    lex.by_en_folded.get(&key).map(String::as_str)
}

/// Parsed Z-Anatomy identifier components.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NormalizedZaName {
    /// Original untouched Blender object name.
    pub original: String,
    /// Canonical base name without Blender `.001` numeric suffix, outer parens, `*`, or `.l`/`.r`.
    pub canonical_key: String,
    /// Extracted laterality.
    pub laterality: Laterality,
    /// True if the object carries Z-Anatomy's `.j` / `.g` Blender text-label convention.
    pub is_label_object: bool,
}

/// Normalize a raw Z-Anatomy Blender object name:
/// - trims surrounding whitespace
/// - strips Blender duplicate numeric suffixes (e.g. `.001`, `.002`)
/// - detects `.j` / `.g` label suffixes
/// - extracts `.l` / `.r` (case-insensitive) laterality suffixes
/// - strips outer parentheses `(...)` and trailing `*` markers
/// - produces a lowercase, diacritic-folded lookup key for TA2 matching.
pub fn normalize_za_name(raw: &str) -> NormalizedZaName {
    let trimmed = raw.trim();
    let without_dup = strip_blender_numeric_suffix(trimmed);

    let lower_tail = without_dup.to_ascii_lowercase();
    if lower_tail.ends_with(".j") || lower_tail.ends_with(".g") {
        let base = strip_wrappers(&without_dup[..without_dup.len() - 2]);
        return NormalizedZaName {
            original: raw.to_string(),
            canonical_key: fold_search_text(base),
            laterality: Laterality::Midline,
            is_label_object: true,
        };
    }

    let (base, laterality) = if lower_tail.ends_with(".l") {
        (&without_dup[..without_dup.len() - 2], Laterality::Left)
    } else if lower_tail.ends_with(".r") {
        (&without_dup[..without_dup.len() - 2], Laterality::Right)
    } else {
        (without_dup, Laterality::Midline)
    };

    let unwrapped = strip_wrappers(base);

    NormalizedZaName {
        original: raw.to_string(),
        canonical_key: fold_search_text(unwrapped),
        laterality,
        is_label_object: false,
    }
}

fn strip_wrappers(s: &str) -> &str {
    let mut cur = s.trim();
    loop {
        let prev = cur;
        if cur.starts_with('(') && cur.ends_with(')') && cur.len() >= 2 {
            cur = cur[1..cur.len() - 1].trim();
        }
        cur = cur.trim_end_matches('*').trim();
        if cur == prev {
            break;
        }
    }
    cur
}

fn strip_blender_numeric_suffix(name: &str) -> &str {
    if let Some((head, tail)) = name.rsplit_once('.')
        && tail.len() == 3
        && tail.bytes().all(|b| b.is_ascii_digit())
    {
        return head;
    }
    name
}

/// Diacritic-insensitive, lowercase, single-space normalized search text supporting
/// Polish (`ą ć ę ł ń ó ś ź ż`), Latin, and common European diacritics.
pub fn fold_search_text(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut prev_space = true;

    for ch in input.chars().flat_map(char::to_lowercase) {
        let mapped = match ch {
            'ą' | 'à' | 'á' | 'â' | 'ã' | 'ä' | 'å' => 'a',
            'ć' | 'ç' | 'č' => 'c',
            'ę' | 'è' | 'é' | 'ê' | 'ë' => 'e',
            'ì' | 'í' | 'î' | 'ï' => 'i',
            'ł' => 'l',
            'ń' | 'ñ' => 'n',
            'ó' | 'ò' | 'ô' | 'õ' | 'ö' => 'o',
            'ś' | 'š' => 's',
            'ù' | 'ú' | 'û' | 'ü' => 'u',
            'ý' | 'ÿ' => 'y',
            'ź' | 'ż' | 'ž' => 'z',
            '_' | '-' => ' ',
            other => other,
        };

        if mapped.is_whitespace() {
            if !prev_space {
                out.push(' ');
                prev_space = true;
            }
        } else {
            out.push(mapped);
            prev_space = false;
        }
    }

    if out.ends_with(' ') {
        out.pop();
    }
    out
}

/// A parsed row from `TA2.csv`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Ta2Row {
    pub ta2_code: String,
    pub name_la: String,
    pub name_en: String,
    pub name_pl: String,
    #[serde(default)]
    pub system_id: String,
    #[serde(default)]
    pub parent_ta2_code: Option<String>,
}

/// Parse either:
/// 1. Real Z-Anatomy `TA2.csv` (UTF-8 BOM, optional blank leading lines, whole-line quoted
///    semicolon-delimited `"TA2ID;English;Latin;Français;..."`), or
/// 2. Standard comma-delimited synthetic fixture CSV (`ta2_code,name_la,name_en,name_pl,system_id,parent_ta2_code`).
pub fn parse_ta2_csv<R: Read>(mut reader: R) -> Result<Vec<Ta2Row>> {
    let mut raw = String::new();
    reader
        .read_to_string(&mut raw)
        .context("failed to read TA2.csv")?;

    let stripped = raw.trim_start_matches('\u{feff}');
    let first_non_empty = stripped
        .lines()
        .map(str::trim)
        .find(|line| !line.is_empty())
        .unwrap_or("");

    let unquoted_header = first_non_empty.trim_matches('"');
    if unquoted_header.starts_with("TA2ID;") || unquoted_header.contains(';') {
        return parse_z_anatomy_semicolon_ta2(stripped);
    }

    let mut csv_reader = csv::ReaderBuilder::new()
        .trim(csv::Trim::All)
        .from_reader(stripped.as_bytes());
    let mut rows = Vec::new();
    for (idx, record) in csv_reader.deserialize::<Ta2Row>().enumerate() {
        let mut row = record.with_context(|| format!("failed to parse TA2.csv row {}", idx + 1))?;
        if row
            .parent_ta2_code
            .as_deref()
            .is_some_and(|s| s.trim().is_empty())
        {
            row.parent_ta2_code = None;
        }
        rows.push(row);
    }
    Ok(rows)
}

fn parse_z_anatomy_semicolon_ta2(content: &str) -> Result<Vec<Ta2Row>> {
    let mut rows = Vec::new();
    let mut header_seen = false;
    let mut idx_id = 0usize;
    let mut idx_en = 1usize;
    let mut idx_la = 2usize;
    let mut idx_pl: Option<usize> = None;

    for raw_line in content.lines() {
        let trimmed = raw_line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let line = if trimmed.starts_with('"') && trimmed.ends_with('"') && trimmed.len() >= 2 {
            &trimmed[1..trimmed.len() - 1]
        } else {
            trimmed
        };
        let cols: Vec<&str> = line.split(';').map(str::trim).collect();
        if !header_seen {
            header_seen = true;
            for (i, h) in cols.iter().enumerate() {
                let hl = h.to_ascii_lowercase();
                if hl == "ta2id" || hl == "ta2_code" {
                    idx_id = i;
                } else if hl == "english" || hl == "en" {
                    idx_en = i;
                } else if hl == "latin" || hl == "la" {
                    idx_la = i;
                } else if hl == "polski" || hl == "polish" || hl == "pl" {
                    idx_pl = Some(i);
                }
            }
            continue;
        }
        if cols.len() <= idx_en.max(idx_la).max(idx_id) {
            continue;
        }
        let ta2_code = cols[idx_id].to_string();
        let name_en = cols[idx_en].to_string();
        let name_la = cols[idx_la].to_string();
        if ta2_code.is_empty() && name_en.is_empty() && name_la.is_empty() {
            continue;
        }
        let name_pl = idx_pl
            .and_then(|i| cols.get(i))
            .copied()
            .filter(|s| !s.is_empty())
            .map(ToOwned::to_owned)
            .unwrap_or_default();

        rows.push(Ta2Row {
            ta2_code,
            name_la,
            name_en,
            name_pl,
            system_id: String::new(),
            parent_ta2_code: None,
        });
    }
    Ok(rows)
}

/// Parse Z-Anatomy's embedded `translations.csv` (`English;Latin;...`) into
/// `folded_en -> (Latin, Option<Polish>)` fallback lookup.
pub fn parse_translations_csv<R: Read>(mut reader: R) -> Result<HashMap<String, (String, String)>> {
    let mut raw = String::new();
    reader
        .read_to_string(&mut raw)
        .context("failed to read translations.csv")?;

    let mut out = HashMap::new();
    let mut lines = raw
        .trim_start_matches('\u{feff}')
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty());

    let Some(header_line) = lines.next() else {
        return Ok(out);
    };
    let headers: Vec<String> = header_line
        .split(';')
        .map(|s| s.trim().to_ascii_lowercase())
        .collect();
    let idx_en = headers.iter().position(|h| h == "english").unwrap_or(0);
    let idx_la = headers.iter().position(|h| h == "latin").unwrap_or(1);
    let idx_pl = headers
        .iter()
        .position(|h| h == "polski" || h == "polish" || h == "pl");

    for line in lines {
        let cols: Vec<&str> = line.split(';').map(str::trim).collect();
        let Some(&en) = cols.get(idx_en) else {
            continue;
        };
        if en.is_empty() {
            continue;
        }
        let la = cols.get(idx_la).copied().unwrap_or("").to_string();
        let pl = idx_pl
            .and_then(|i| cols.get(i))
            .copied()
            .unwrap_or("")
            .to_string();
        out.insert(fold_search_text(strip_wrappers(en)), (la, pl));
    }
    Ok(out)
}

/// Map Z-Anatomy root collection name (`"1: Skeletal system"`, etc.) to stable system slug.
pub fn system_slug_from_root_collection(root_col: &str) -> Option<&'static str> {
    let folded = fold_search_text(root_col);
    if folded.contains("skeletal") {
        Some("skeletal")
    } else if folded.contains("joint") || folded.contains("arthrology") {
        Some("connective")
    } else if folded.contains("muscular system") {
        Some("muscular")
    } else if folded.contains("cardiovascular") || folded.contains("vascular") {
        Some("vascular")
    } else if folded.contains("lymphoid") || folded.contains("lymph") {
        Some("lymphatic")
    } else if folded.contains("nervous") || folded.contains("sense") {
        Some("nervous")
    } else if folded.contains("visceral") {
        Some("visceral")
    } else {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_laterality_duplicates_wrappers_and_labels() {
        let left = normalize_za_name("Femur.l.001");
        assert_eq!(left.canonical_key, "femur");
        assert_eq!(left.laterality, Laterality::Left);
        assert!(!left.is_label_object);

        let wrapped = normalize_za_name("  (Abdominal part of pectoralis major muscle).r");
        assert_eq!(
            wrapped.canonical_key,
            "abdominal part of pectoralis major muscle"
        );
        assert_eq!(wrapped.laterality, Laterality::Right);

        let starred = normalize_za_name("Anterior occipital sulcus*.l");
        assert_eq!(starred.canonical_key, "anterior occipital sulcus");
        assert_eq!(starred.laterality, Laterality::Left);

        let label = normalize_za_name("Sternum.j");
        assert_eq!(label.canonical_key, "sternum");
        assert!(label.is_label_object);

        let group_label = normalize_za_name("Thorax.g.002");
        assert_eq!(group_label.canonical_key, "thorax");
        assert!(group_label.is_label_object);
    }

    #[test]
    fn parses_real_z_anatomy_semicolon_ta2_format() {
        let sample = "\u{feff}\n\"TA2ID;English;Latin;Français\"\n\"1129;Sternum;Sternum;Sternum\"\n\"1360;Femur;Os femoris;Fémur\"\n";
        let rows = parse_ta2_csv(sample.as_bytes()).expect("parse real TA2 format");
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].ta2_code, "1129");
        assert_eq!(rows[1].name_la, "Os femoris");
        assert_eq!(rows[1].name_en, "Femur");
    }

    #[test]
    fn folds_polish_diacritics_consistently() {
        assert_eq!(fold_search_text("Kość udowa"), "kosc udowa");
        assert_eq!(fold_search_text("  Żebro  I — Łuk  "), "zebro i — luk");
        assert_eq!(fold_search_text("Ucho wewnętrzne"), "ucho wewnetrzne");
        assert_eq!(fold_search_text("Śledziona"), "sledziona");
    }

    #[test]
    fn resolves_embedded_cc0_polish_ta2_names() {
        assert_eq!(
            lookup_embedded_polish(Some("1360"), "Femur"),
            Some("Kość udowa")
        );
        assert_eq!(
            lookup_embedded_polish(Some("2056"), "Frontalis muscle"),
            Some("Brzusiec czołowy mięśnia potyliczno-czołowego")
        );
        assert_eq!(
            lookup_embedded_polish(Some("2357"), "Rectus abdominis muscle"),
            Some("Mięsień prosty brzucha")
        );
        assert_eq!(
            lookup_embedded_polish(Some("2689"), "Fascia lata"),
            Some("Powięź szeroka")
        );
    }
}
