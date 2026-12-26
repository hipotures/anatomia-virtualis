//! Z-Anatomy object name normalization, laterality extraction, Polish/Latin/English
//! search folding, and `TA2.csv` parsing.

use crate::schema::Laterality;
use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};
use std::io::Read;

/// Parsed Z-Anatomy identifier components.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NormalizedZaName {
    /// Original untouched Blender object name.
    pub original: String,
    /// Canonical base name without Blender `.001` numeric suffix or `.l`/`.r` laterality tag.
    pub canonical_key: String,
    /// Extracted laterality.
    pub laterality: Laterality,
    /// True if the object carries Z-Anatomy's `.j` / `.g` Blender text-label convention.
    pub is_label_object: bool,
}

/// Normalize a raw Z-Anatomy Blender object name:
/// - strips Blender duplicate numeric suffixes (e.g. `.001`, `.002`)
/// - detects `.j` / `.g` label suffixes
/// - extracts `.l` / `.r` (case-insensitive) laterality suffixes
/// - produces a lowercase, whitespace-trimmed lookup key for TA2 matching.
pub fn normalize_za_name(raw: &str) -> NormalizedZaName {
    let trimmed = raw.trim();
    let without_dup = strip_blender_numeric_suffix(trimmed);

    let lower_tail = without_dup.to_ascii_lowercase();
    if lower_tail.ends_with(".j") || lower_tail.ends_with(".g") {
        let base = &without_dup[..without_dup.len() - 2];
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

    NormalizedZaName {
        original: raw.to_string(),
        canonical_key: fold_search_text(base),
        laterality,
        is_label_object: false,
    }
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

/// A parsed row from `TA2.csv` (schema verified/refined against real Z-Anatomy `TA2.csv` in M0).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Ta2Row {
    pub ta2_code: String,
    pub name_la: String,
    pub name_en: String,
    pub name_pl: String,
    pub system_id: String,
    #[serde(default)]
    pub parent_ta2_code: Option<String>,
}

/// Parse a UTF-8 `TA2.csv` reader into structured `Ta2Row` records.
pub fn parse_ta2_csv<R: Read>(reader: R) -> Result<Vec<Ta2Row>> {
    let mut csv_reader = csv::ReaderBuilder::new()
        .trim(csv::Trim::All)
        .from_reader(reader);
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_laterality_duplicates_and_labels() {
        let left = normalize_za_name("Femur.l.001");
        assert_eq!(left.canonical_key, "femur");
        assert_eq!(left.laterality, Laterality::Left);
        assert!(!left.is_label_object);

        let right = normalize_za_name("Costal_cartilage.R");
        assert_eq!(right.canonical_key, "costal cartilage");
        assert_eq!(right.laterality, Laterality::Right);
        assert!(!right.is_label_object);

        let label = normalize_za_name("Sternum.j");
        assert_eq!(label.canonical_key, "sternum");
        assert!(label.is_label_object);

        let group_label = normalize_za_name("Thorax.g.002");
        assert_eq!(group_label.canonical_key, "thorax");
        assert!(group_label.is_label_object);
    }

    #[test]
    fn folds_polish_diacritics_consistently() {
        assert_eq!(fold_search_text("Kość udowa"), "kosc udowa");
        assert_eq!(fold_search_text("  Żebro  I — Łuk  "), "zebro i — luk");
        assert_eq!(fold_search_text("Ucho wewnętrzne"), "ucho wewnetrzne");
        assert_eq!(fold_search_text("Śledziona"), "sledziona");
    }
}
