use std::ops::Range;
use std::time::Duration;

use similar::{Algorithm, ChangeTag, DiffTag, InlineChangeOptions, TextDiff};

#[cfg_attr(feature = "napi", napi_derive::napi(object))]
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffEmphasis {
    pub start: u32,
    pub end: u32,
}

#[cfg_attr(feature = "napi", napi_derive::napi(object))]
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffRow {
    pub kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub old_line: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub new_line: Option<u32>,
    pub text: String,
    pub side_start: u32,
    pub emphasis: Vec<DiffEmphasis>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub count: Option<u32>,
}

fn line_ranges<'a>(lines: impl Iterator<Item = &'a str>) -> Vec<Range<usize>> {
    let mut offset = 0;
    lines
        .map(|line| {
            let start = offset;
            offset += line.len();
            let text = line.strip_suffix('\n').unwrap_or(line);
            let text = text.strip_suffix('\r').unwrap_or(text);
            start..start + text.len()
        })
        .collect()
}

fn gap_row(count: u32) -> DiffRow {
    DiffRow {
        kind: "gap".into(),
        old_line: None,
        new_line: None,
        text: String::new(),
        side_start: 0,
        emphasis: Vec::new(),
        count: Some(count),
    }
}

#[cfg_attr(feature = "napi", napi_derive::napi)]
pub fn diff(old_source: String, new_source: String, context_lines: Option<u32>) -> Vec<DiffRow> {
    let context = context_lines.unwrap_or(3) as usize;
    let text_diff = TextDiff::configure()
    /*
      todo: we need to see which algorithm we like the best (configurable ideally) 
      and if there are perf issues we should probably be able to make it just work
     */
        .algorithm(Algorithm::Myers)
        .timeout(Duration::from_millis(500))
        .diff_lines(old_source.as_str(), new_source.as_str());
    let old_lines = line_ranges((0..text_diff.old_len()).filter_map(|at| text_diff.old_slice(at)));
    let new_lines = line_ranges((0..text_diff.new_len()).filter_map(|at| text_diff.new_slice(at)));
    let mut inline_options = InlineChangeOptions::new();
    inline_options.semantic_cleanup(true);

    let mut rows = Vec::new();
    let mut previous_old_end = 0usize;
    for group in text_diff.grouped_ops(context) {
        let Some(first) = group.first() else {
            continue;
        };
        let group_old_start = first.old_range().start;
        if group_old_start > previous_old_end {
            rows.push(gap_row((group_old_start - previous_old_end) as u32));
        }
        for op in &group {
            if op.tag() == DiffTag::Equal {
                let old_range = op.old_range();
                let new_range = op.new_range();
                for at in 0..old_range.len() {
                    let old_index = old_range.start + at;
                    let new_index = new_range.start + at;
                    let line = new_lines[new_index].clone();
                    rows.push(DiffRow {
                        kind: "context".into(),
                        old_line: Some(old_index as u32 + 1),
                        new_line: Some(new_index as u32 + 1),
                        side_start: line.start as u32,
                        text: new_source[line].to_string(),
                        emphasis: Vec::new(),
                        count: None,
                    });
                }
                continue;
            }
            for change in text_diff.iter_inline_changes_with_options(op, inline_options) {
                let (kind, source, lines, index) = match change.tag() {
                    ChangeTag::Delete => {
                        ("del", &old_source, &old_lines, change.old_index().unwrap())
                    }
                    ChangeTag::Insert => {
                        ("add", &new_source, &new_lines, change.new_index().unwrap())
                    }
                    ChangeTag::Equal => {
                        ("context", &new_source, &new_lines, change.new_index().unwrap())
                    }
                };
                let line = lines[index].clone();
                let text_len = line.len() as u32;
                let mut emphasis = Vec::new();
                let mut cursor = 0u32;
                for (emphasized, value) in change.values() {
                    let value_len = value.len() as u32;
                    if *emphasized {
                        let run_start = cursor;
                        let run_end = (cursor + value_len).min(text_len);
                        if run_start < run_end {
                            emphasis.push(DiffEmphasis {
                                start: run_start,
                                end: run_end,
                            });
                        }
                    }
                    cursor += value_len;
                }
                rows.push(DiffRow {
                    kind: kind.into(),
                    old_line: change.old_index().map(|i| i as u32 + 1),
                    new_line: change.new_index().map(|i| i as u32 + 1),
                    side_start: line.start as u32,
                    text: source[line].to_string(),
                    emphasis,
                    count: None,
                });
            }
        }
        previous_old_end = group.last().map_or(previous_old_end, |op| op.old_range().end);
    }
    if old_lines.len() > previous_old_end {
        rows.push(gap_row((old_lines.len() - previous_old_end) as u32));
    }
    rows
}

#[cfg(test)]
mod tests {
    use super::*;

    fn kinds(rows: &[DiffRow]) -> String {
        rows.iter()
            .map(|r| match r.kind.as_str() {
                "context" => ' ',
                "del" => '-',
                "add" => '+',
                "gap" => '~',
                _ => '?',
            })
            .collect()
    }

    #[test]
    fn produces_context_del_add_and_gap_rows() {
        let old = "a\nb\nc\nd\ne\nf\ng\nh\ni\nj\nk\n";
        let new = "a\nb\nc\nd\nE\nf\ng\nh\ni\nj\nk\n";
        let rows = diff(old.into(), new.into(), Some(2));
        assert_eq!(kinds(&rows), "~  -+  ~");
        let del = rows.iter().find(|r| r.kind == "del").unwrap();
        assert_eq!(del.text, "e");
        assert_eq!(del.old_line, Some(5));
        assert_eq!(&old[del.side_start as usize..][..1], "e");
        let add = rows.iter().find(|r| r.kind == "add").unwrap();
        assert_eq!(add.text, "E");
        assert_eq!(add.new_line, Some(5));
        assert_eq!(&new[add.side_start as usize..][..1], "E");
        assert_eq!(rows[0].count, Some(2));
        assert_eq!(rows.last().unwrap().count, Some(4));

        let rows = diff("a\nx\nb\n".into(), "a\nb\nc\n".into(), None);
        let del = rows.iter().find(|r| r.kind == "del").unwrap();
        assert_eq!((del.old_line, del.new_line), (Some(2), None));
        let add = rows.iter().find(|r| r.kind == "add").unwrap();
        assert_eq!((add.old_line, add.new_line), (None, Some(3)));
    }

    #[test]
    fn emphasis_marks_the_changed_word_only() {
        let old = "let count = old_value + 1;\n";
        let new = "let count = new_value + 1;\n";
        let rows = diff(old.into(), new.into(), None);
        let del = rows.iter().find(|r| r.kind == "del").unwrap();
        assert_eq!(del.emphasis.len(), 1);
        let e = &del.emphasis[0];
        assert_eq!(&del.text[e.start as usize..e.end as usize], "old_value");
        let add = rows.iter().find(|r| r.kind == "add").unwrap();
        let e = &add.emphasis[0];
        assert_eq!(&add.text[e.start as usize..e.end as usize], "new_value");

        let old = "completely different content here\n";
        let new = "nothing shared with that line\n";
        let rows = diff(old.into(), new.into(), None);
        for row in rows {
            assert!(row.emphasis.is_empty(), "no emphasis on unrelated lines");
        }
    }

    #[test]
    fn new_file_is_all_additions() {
        let rows = diff(String::new(), "one\ntwo\n".into(), None);
        assert_eq!(kinds(&rows), "++");
        assert_eq!(rows[0].text, "one");
        assert_eq!(rows[1].new_line, Some(2));
    }

    #[test]
    fn a_lone_carriage_return_ends_a_line() {
        let old = "a\rb\rc\n";
        let new = "a\rB\rc\n";
        let rows = diff(old.into(), new.into(), None);
        assert_eq!(kinds(&rows), " -+ ");
        let texts: Vec<_> = rows.iter().map(|r| r.text.as_str()).collect();
        assert_eq!(texts, ["a", "b", "B", "c"]);
        assert_eq!((rows[1].old_line, rows[2].new_line), (Some(2), Some(2)));
        assert_eq!((rows[1].side_start, rows[3].side_start), (2, 4));
    }

    #[test]
    fn lines_after_a_lone_carriage_return_keep_their_own_text() {
        let old = "10%\r100%\ndone\nold\nend\n";
        let new = "10%\r100%\ndone\nnew\nend\n";
        let rows = diff(old.into(), new.into(), Some(1));
        assert_eq!(kinds(&rows), "~ -+ ");
        assert_eq!(rows[0].count, Some(2));
        let texts: Vec<_> = rows[1..].iter().map(|r| r.text.as_str()).collect();
        assert_eq!(texts, ["done", "old", "new", "end"]);
    }

    #[test]
    fn mixed_line_endings_never_reach_the_row_text() {
        let old = "a\r\nb\rc\nd\r\r\ne";
        let new = "a\r\nb\rC\nd\r\r\ne";
        for (from, to) in [(old, new), (new, old), (old, ""), ("", old)] {
            for row in diff(from.into(), to.into(), None) {
                assert!(!row.text.contains(['\r', '\n']), "{:?}", row.text);
            }
        }
    }
}
