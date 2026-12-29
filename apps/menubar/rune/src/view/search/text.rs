//! How words are matched, for the search box and every menu that filters as you type.
use std::ops::Range;
use unicode_normalization::{UnicodeNormalization, char::is_combining_mark};

/// Lower case and without accents.
pub fn fold(t: &str) -> String {
    t.nfd()
        .filter(|c| !is_combining_mark(*c))
        .flat_map(char::to_lowercase)
        .collect()
}
/// How well a folded `word` fits a folded `text`: 4 starts it, 3 starts a word in it, 2 is inside, 1 is
/// some letters of one word in order ("bldr" for builder), 0 is not there.
pub fn rank(text: &str, word: &str) -> usize {
    if text.starts_with(word) {
        return 4;
    }
    let mut words = text.split(|c: char| !c.is_alphanumeric());
    if words.clone().any(|w| w.starts_with(word)) {
        return 3;
    }
    if text.contains(word) {
        return 2;
    }
    usize::from(words.any(|w| {
        let mut chars = w.chars();
        let mut query = word.chars();
        chars.next() == query.next() && query.all(|c| chars.any(|v| v == c))
    }))
}
/// Where each folded word is in a text as it is written, at the start of a word if it can be.
pub fn spots(text: &str, words: &[&str]) -> Vec<Range<usize>> {
    let mut letters: Vec<(char, Range<usize>)> = vec![];
    for (i, c) in text.char_indices() {
        let range = i..i + c.len_utf8();
        letters.extend(
            fold(c.encode_utf8(&mut [0; 4]))
                .chars()
                .map(|f| (f, range.clone())),
        )
    }
    let mut out: Vec<Range<usize>> = vec![];
    for word in words {
        let word: Vec<char> = word.chars().collect();
        if word.is_empty() || word.len() > letters.len() {
            continue;
        }
        let at = (0..=letters.len() - word.len())
            .filter(|i| letters[*i..].iter().zip(&word).all(|(l, w)| l.0 == *w))
            .min_by_key(|i| *i > 0 && letters[*i - 1].0.is_alphanumeric());
        if let Some(i) = at {
            out.push(letters[i].1.start..letters[i + word.len() - 1].1.end)
        }
    }
    out.sort_by_key(|r| r.start);
    let mut merged: Vec<Range<usize>> = vec![];
    for r in out {
        match merged.last_mut() {
            Some(last) if r.start <= last.end => last.end = last.end.max(r.end),
            _ => merged.push(r),
        }
    }
    merged
}
/// A long text from a little before the first match, so the match is in what fits on a row.
pub fn from_match<'a>(text: &'a str, words: &[&str]) -> std::borrow::Cow<'a, str> {
    let Some(at) = spots(text, words).first().map(|r| r.start) else {
        return text.into();
    };
    if text[..at].chars().count() < 45 {
        return text.into();
    }
    let near = text[..at].char_indices().rev().nth(20).map_or(0, |c| c.0);
    let from = text[near..at].find(' ').map_or(at, |i| near + i + 1);
    format!("…{}", &text[from..]).into()
}

#[test]
fn a_match_deep_in_a_long_text_is_brought_into_view() {
    let long = "Create branded architecture, sequences, ER and data model diagrams";
    assert_eq!(from_match(long, &["model"]), "…ER and data model diagrams");
    assert_eq!(from_match("A data model", &["model"]), "A data model");
}
#[test]
fn search_folds_accents_and_ranks_word_starts() {
    assert_eq!(fold("RÉSUMÉ"), "resume");
    assert!(rank("agent builder", "bui") > rank("agent rebuild", "bui"));
    assert_eq!(rank("agent builder", "bldr"), 1);
    assert_eq!(rank("agent builder", "az"), 0);
}
#[test]
#[allow(clippy::single_range_in_vec_init)]
fn spots_are_in_the_text_as_written() {
    assert_eq!(spots("Mi café nuevo", &["cafe"]), [3..8]);
    // The start of a word before the middle of an earlier one.
    assert_eq!(spots("cannot note", &["no"]), [7..9]);
    assert_eq!(spots("release-notes", &["not", "note"]), [8..12]);
    assert!(spots("a", &["", "ab"]).is_empty());
}
