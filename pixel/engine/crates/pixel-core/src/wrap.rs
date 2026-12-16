use std::ops::Range;

use crate::text_metrics::{char_advance, kern_after, measure_marked};
use crate::text_input::Mark;

pub const WRAP_SLACK: f32 = 1.0;

pub fn wrap_lines(
    text: &str,
    font: &crate::fonts::Font,
    px: f32,
    max_width: Option<f32>,
    marks: &[Mark],
) -> Vec<Range<usize>> {
    let mut lines = Vec::new();
    let mut start = 0;
    loop {
        let end = text[start..].find('\n').map_or(text.len(), |i| start + i);
        match max_width {
            None => lines.push(start..end),
            Some(width) => wrap_logical_line(text, start..end, font, px, width, marks, &mut lines),
        }
        if end == text.len() {
            break;
        }
        start = end + 1;
    }
    lines
}

#[allow(clippy::too_many_arguments)]
fn wrap_logical_line(
    text: &str,
    line: Range<usize>,
    font: &crate::fonts::Font,
    px: f32,
    max_width: f32,
    marks: &[Mark],
    out: &mut Vec<Range<usize>>,
) {
    if line.is_empty() {
        out.push(line);
        return;
    }
    let mut line_start = line.start;
    let mut pen = 0.0f32;
    let mut cursor = line.start;
    while cursor < line.end {
        let chunk_end = next_break(text, cursor, line.end);
        let word_end = text[cursor..chunk_end]
            .trim_end_matches(' ')
            .len()
            .checked_add(cursor)
            .expect("in bounds");
        let word_w = measure_marked(font, text, cursor..word_end, px, marks);
        let joint = if pen > 0.0 { text[line_start..cursor].chars().next_back().map_or(0.0, |before| kern_after(font, before, text[cursor..].chars().next(), px)) } else { 0.0 };
        if pen > 0.0 && pen + joint + word_w > max_width {
            out.push(line_start..cursor);
            line_start = cursor;
            pen = 0.0;
        } else {
            pen += joint;
        }
        if pen == 0.0 && word_w > max_width {
            pen = break_long_word(
                text,
                cursor..word_end,
                font,
                px,
                max_width,
                marks,
                &mut line_start,
                out,
            );
            pen += measure_marked(font, text, word_end..chunk_end, px, marks);
            cursor = chunk_end;
            continue;
        }
        pen += measure_marked(font, text, cursor..chunk_end, px, marks);
        cursor = chunk_end;
    }
    out.push(line_start..line.end);
}

fn next_break(text: &str, from: usize, limit: usize) -> usize {
    let bytes = text.as_bytes();
    let mut i = from;
    while i < limit && bytes[i] != b' ' {
        i += 1;
        while i < limit && !text.is_char_boundary(i) {
            i += 1;
        }
    }
    while i < limit && bytes[i] == b' ' {
        i += 1;
    }
    i
}

#[allow(clippy::too_many_arguments)]
fn break_long_word(
    text: &str,
    word: Range<usize>,
    font: &crate::fonts::Font,
    px: f32,
    max_width: f32,
    marks: &[Mark],
    line_start: &mut usize,
    out: &mut Vec<Range<usize>>,
) -> f32 {
    let mut pen = 0.0f32;
    let mut previous: Option<char> = None;
    for (i, c) in text[word.clone()].char_indices() {
        let at = word.start + i;
        let advance = char_advance(font, c, at, px, marks);
        let kern = previous.map_or(0.0, |previous| kern_after(font, previous, Some(c), px));
        if pen > 0.0 && pen + kern + advance > max_width {
            out.push(*line_start..at);
            *line_start = at;
            pen = advance;
        } else {
            pen += kern + advance;
        }
        previous = Some(c);
    }
    pen
}

pub fn line_of_offset(lines: &[Range<usize>], offset: usize) -> usize {
    lines
        .iter()
        .rposition(|line| line.start <= offset)
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::text_metrics::measure_text;
    use crate::style::{CutAt, Ellipsis};

    static FONT_BYTES: &[u8] =
        include_bytes!("../../../assets/fonts/JetBrainsMono-Regular.ttf");

    fn font() -> crate::fonts::Font {
        crate::fonts::Font::single(fontdue::Font::from_bytes(FONT_BYTES, fontdue::FontSettings::default()).unwrap())
    }

    fn parts<'a>(text: &'a str, lines: &[Range<usize>]) -> Vec<&'a str> {
        lines.iter().map(|r| &text[r.clone()]).collect()
    }

    #[test]
    fn no_max_width_gives_logical_lines() {
        let f = font();
        let lines = wrap_lines("one\ntwo\n\nthree", &f, 16.0, None, &[]);
        assert_eq!(
            parts("one\ntwo\n\nthree", &lines),
            ["one", "two", "", "three"]
        );
    }

    #[test]
    fn wraps_at_word_boundaries_and_covers_every_byte() {
        let f = font();
        let ch = measure_text(&f, "a", 16.0);
        let text = "alpha beta gamma delta";
        let lines = wrap_lines(text, &f, 16.0, Some(ch * 12.0), &[]);
        assert!(lines.len() > 1, "{lines:?}");
        for pair in lines.windows(2) {
            assert_eq!(pair[0].end, pair[1].start, "contiguous coverage");
        }
        assert_eq!(lines[0].start, 0);
        assert_eq!(lines.last().unwrap().end, text.len());
        for line in &lines {
            let visible = text[line.clone()].trim_end_matches(' ');
            assert!(
                measure_text(&f, visible, 16.0) <= ch * 12.0 + 0.5,
                "visible part fits: {:?}",
                &text[line.clone()]
            );
            assert!(!text[line.clone()].starts_with(' '), "no leading spaces");
        }
    }

    #[test]
    fn breaks_overlong_words_by_character() {
        let f = font();
        let ch = measure_text(&f, "a", 16.0);
        let text = "aaaaaaaaaaaaaaaaaaaa";
        let lines = wrap_lines(text, &f, 16.0, Some(ch * 6.0), &[]);
        assert!(lines.len() >= 3, "{lines:?}");
        for line in &lines {
            assert!(line.end - line.start <= 6);
            assert!(line.end > line.start, "always makes progress");
        }
        assert_eq!(lines.last().unwrap().end, text.len());
    }

    #[test]
    fn overlong_words_next_to_short_words_stay_inside_the_width() {
        let f = font();
        let ch = measure_text(&f, "a", 16.0);
        for text in ["aaaaaaaaaaaaaaaa bb aaaaaaaaaaaaaaaa", "bb aaaaaaaaaaaaaaaa cc", "aaaaaaaaaaaaaaaa bb"] {
            let lines = wrap_lines(text, &f, 16.0, Some(ch * 6.0), &[]);
            for line in &lines {
                let visible = text[line.clone()].trim_end_matches(' ');
                assert!(visible.len() <= 6, "{text:?} -> {:?}", parts(text, &lines));
                assert!(!visible.starts_with(' '), "{text:?} -> {:?}", parts(text, &lines));
            }
            assert_eq!(lines.last().unwrap().end, text.len());
        }
    }

    #[test]
    fn line_of_offset_puts_boundaries_on_the_next_line() {
        let lines = vec![0..6, 6..11];
        assert_eq!(line_of_offset(&lines, 0), 0);
        assert_eq!(line_of_offset(&lines, 5), 0);
        assert_eq!(
            line_of_offset(&lines, 6),
            1,
            "wrap boundary starts the next line"
        );
        assert_eq!(
            line_of_offset(&lines, 11),
            1,
            "text end stays on the last line"
        );
    }

    #[test]
    fn empty_text_is_one_empty_line() {
        let f = font();
        let lines = wrap_lines("", &f, 16.0, Some(100.0), &[]);
        assert_eq!(lines, vec![0..0]);
    }

    fn shown(text: &str, cut: Option<Cut>) -> String {
        match cut {
            Some(cut) => format!("{}{}{}", &text[..cut.from], cut.marker, &text[cut.to..]),
            None => text.to_string(),
        }
    }

    #[test]
    fn a_line_that_fits_is_left_whole() {
        let f = font();
        let text = "Bash(ls)";
        let room = measure_text(&f, text, 16.0);
        assert_eq!(cut_line(text, 0..text.len(), &Ellipsis::default(), &f, 16.0, room), None);
    }

    #[test]
    fn the_range_gives_way_and_what_is_around_it_stays() {
        let f = font();
        let text = "Bash(cd ~/terminal-projects/pixelcode && pnpm typecheck)";
        let args = 5..text.len() - 1;
        let room = measure_text(&f, "Bash(cd ~/terminal-proje…)", 16.0);
        let at = |at| Ellipsis { marker: None, range: Some(args.clone()), at };
        let end = shown(text, cut_line(text, 0..text.len(), &at(CutAt::End), &f, 16.0, room));
        assert_eq!(end, "Bash(cd ~/terminal-proje…)");
        let start = shown(text, cut_line(text, 0..text.len(), &at(CutAt::Start), &f, 16.0, room));
        assert!(start.starts_with("Bash(…") && start.ends_with("typecheck)"), "{start}");
        let middle = shown(text, cut_line(text, 0..text.len(), &at(CutAt::Middle), &f, 16.0, room));
        assert!(middle.starts_with("Bash(cd ~/te") && middle.ends_with("check)") && middle.contains('…'), "{middle}");
        for cut in [&end, &start, &middle] {
            assert!(measure_text(&f, cut, 16.0) <= room, "{cut} does not fit");
        }
    }

    #[test]
    fn a_custom_marker_counts_toward_the_room() {
        let f = font();
        let text = "GitHub - zenbu-labs";
        let room = measure_text(&f, "GitHub - z...", 16.0);
        let ellipsis = Ellipsis { marker: Some("...".into()), ..Ellipsis::default() };
        assert_eq!(shown(text, cut_line(text, 0..text.len(), &ellipsis, &f, 16.0, room)), "GitHub - z...");
    }

    #[test]
    fn too_little_room_for_what_is_around_the_range_cuts_the_whole_line() {
        let f = font();
        let text = "Bash(cd ~/somewhere)";
        let room = measure_text(&f, "Bas…", 16.0);
        let ellipsis = Ellipsis { marker: None, range: Some(5..text.len() - 1), at: CutAt::End };
        assert_eq!(shown(text, cut_line(text, 0..text.len(), &ellipsis, &f, 16.0, room)), "Bas…");
    }
}

const FIT_SLACK: f32 = 0.01;

#[derive(Debug, Clone, PartialEq)]
pub struct Cut {
    pub from: usize,
    pub to: usize,
    pub marker: String,
}

pub fn cut_line(text: &str, line: Range<usize>, ellipsis: &crate::style::Ellipsis, font: &crate::fonts::Font, px: f32, room: f32) -> Option<Cut> {
    use crate::style::CutAt;
    let measure = |r: Range<usize>| crate::text_metrics::measure_text(font, &text[r], px);
    if measure(line.clone()) <= room {
        return None;
    }
    let marker = ellipsis.marker.clone().unwrap_or_else(|| if font.lookup_glyph_index('\u{2026}') != 0 { "\u{2026}" } else { "..." }.to_string());
    let budget = room - crate::text_metrics::measure_text(font, &marker, px);
    let give = ellipsis
        .range
        .clone()
        .map(|r| r.start.clamp(line.start, line.end)..r.end.clamp(line.start, line.end))
        .filter(|r| r.start < r.end && text.is_char_boundary(r.start) && text.is_char_boundary(r.end))
        .unwrap_or(line.clone());
    let left = budget - measure(line.start..give.start) - measure(give.end..line.end);
    if left < 0.0 && give != line {
        return cut_line(text, line, &crate::style::Ellipsis { marker: Some(marker), range: None, at: ellipsis.at }, font, px, room);
    }
    let bounds: Vec<usize> = text[give.clone()].char_indices().map(|(i, _)| give.start + i).chain([give.end]).collect();
    let keep_head = |width: f32| bounds[bounds.partition_point(|&b| measure(give.start..b) <= width + FIT_SLACK).saturating_sub(1)];
    let keep_tail = |width: f32| bounds[bounds.partition_point(|&b| measure(b..give.end) > width + FIT_SLACK).min(bounds.len() - 1)];
    let (from, to) = match ellipsis.at {
        CutAt::End => (keep_head(left), give.end),
        CutAt::Start => (give.start, keep_tail(left)),
        CutAt::Middle => {
            let from = keep_head(left / 2.0);
            (from, keep_tail(left - measure(give.start..from)))
        }
    };
    let from = give.start + text[give.start..from].trim_end().len();
    let to = give.end - text[to..give.end].trim_start().len();
    Some(Cut { from, to: to.max(from), marker })
}

