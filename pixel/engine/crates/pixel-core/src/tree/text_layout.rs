use super::{NodeId, PxRect, Tree};
use crate::text_input::line_height;
use crate::text_metrics::char_advance;
use crate::scene::TextStyle;
use crate::wrap::{line_of_offset, wrap_lines};

#[derive(Debug, Clone, PartialEq)]
pub struct TextLayout {
    pub scope: NodeId,
    pub clip: PxRect,
    pub leaves: Vec<TextLeaf>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct TextLeaf {
    pub node: NodeId,
    pub text: String,
    pub lines: Vec<TextLine>,
    pub links: Vec<super::TextLink>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct TextLine {
    pub start: usize,
    pub end: usize,
    pub y: f32,
    pub height: f32,
    pub carets: Vec<f32>,
}

impl Tree {
    pub fn text_document_at(&self, point: (f32, f32)) -> Option<NodeId> {
        self.nodes_at(point.0, point.1).into_iter().find(|&id| self.node(id).selection_events)
    }

    pub fn text_layout(&mut self, scope: NodeId, fonts: &[crate::fonts::Font]) -> Option<TextLayout> {
        let clip = self.get(scope)?.visible;
        let mut leaves = Vec::new();
        let mut stack = vec![scope];
        while let Some(id) = stack.pop() {
            let node = self.node(id);
            if node.hidden || (node.mark.is_some() && !node.mark_visible) || (node.slot.is_some() && !node.slot_visible) {
                continue;
            }
            stack.extend(node.children.iter().rev());
            if self.selectable_text_leaf(id) {
                leaves.push(TextLeaf {
                    node: id,
                    text: self.text_of(id).unwrap_or_default().to_string(),
                    lines: self.drawn_lines(id, clip, fonts),
                    links: self.node(id).links.clone(),
                });
            }
        }
        Some(TextLayout { scope, clip, leaves })
    }

    fn drawn_lines(&self, id: NodeId, clip: PxRect, fonts: &[crate::fonts::Font]) -> Vec<TextLine> {
        let node = self.node(id);
        let visible = node.visible;
        let shown = !node.offscreen && visible.w > 0.0 && visible.h > 0.0 && visible.y < clip.y + clip.h && visible.y + visible.h > clip.y;
        let (Some(geometry), Some(text)) = (self.text_geometry(id), self.text_of(id)) else {
            return Vec::new();
        };
        if !shown || fonts.is_empty() {
            return Vec::new();
        }
        let font = &fonts[geometry.font.min(fonts.len() - 1)];
        let marks = node.marks();
        let height = line_height(font, geometry.px);
        wrap_lines(text, font, geometry.px, geometry.max_width, marks)
            .into_iter()
            .enumerate()
            .map(|(row, range)| {
                let mut pen = geometry.origin.0;
                let mut carets = vec![pen];
                for (i, c) in text[range.clone()].char_indices() {
                    pen += char_advance(font, c, range.start + i, geometry.px, marks);
                    carets.push(pen);
                }
                TextLine { start: range.start, end: range.end, y: geometry.origin.1 + row as f32 * height, height, carets }
            })
            .collect()
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct TextRangeChar {
    pub start: usize,
    pub end: usize,
    pub x: f32,
    pub width: f32,
}

#[derive(Debug, Clone, PartialEq)]
pub struct TextRangeRun {
    pub text: crate::scene::Text,
    pub ink: std::ops::Range<usize>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct TextRangeRow {
    pub start: usize,
    pub end: usize,
    pub top: f32,
    pub height: f32,
    pub baseline: i32,
    pub chars: Vec<TextRangeChar>,
    pub runs: Vec<TextRangeRun>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct TextRange {
    pub node: PxRect,
    pub rows: Vec<TextRangeRow>,
}

impl Tree {
    pub fn text_range(&self, id: NodeId, range: std::ops::Range<usize>, fonts: &[crate::fonts::Font]) -> Option<TextRange> {
        let node = self.get(id)?;
        let text = self.text_of(id)?;
        if fonts.is_empty() {
            return None;
        }
        let geometry = match node.input {
            Some(_) => self.input_geometry(id)?,
            None => self.text_geometry(id)?,
        };
        let font = &fonts[geometry.font.min(fonts.len() - 1)];
        let px = geometry.px;
        let metrics = font.horizontal_line_metrics(px)?;
        let floor = |at: usize| {
            let mut at = at.min(text.len());
            while !text.is_char_boundary(at) {
                at -= 1;
            }
            at
        };
        let start = floor(range.start);
        let end = floor(range.end).max(start);
        let runs = crate::record::TextRuns::of(self, id, fonts, geometry.origin.0, node.resolved.color)?;
        let line_h = metrics.new_line_size;
        let lines = wrap_lines(text, font, px, self.drawn_wrap_width(id), node.marks());
        let touched = if start == end {
            let at = line_of_offset(&lines, start);
            at..at + 1
        } else {
            lines.iter().position(|l| l.end > start || (l.start == l.end && l.start >= start)).unwrap_or(lines.len())
                ..lines.iter().position(|l| l.start >= end).unwrap_or(lines.len())
        };
        let mut rows = Vec::new();
        for (i, line) in lines.iter().enumerate().take(touched.end).skip(touched.start) {
            let top = geometry.origin.1 + line_h * i as f32;
            let mut chars = Vec::new();
            let mut ink_runs = Vec::new();
            for run in runs.line(line.clone(), top) {
                let Some(source) = run.source else { continue };
                let t = &run.text;
                let mut pen = match t.style {
                    TextStyle::Run => t.x.trunc(),
                    _ => t.x,
                };
                let mut ink: Option<std::ops::Range<usize>> = None;
                for (offset, ch) in t.text.char_indices() {
                    let at = source + offset;
                    let advance = char_advance(font, ch, offset, px, &t.marks);
                    if at >= start && at < end && ch != '\n' {
                        chars.push(TextRangeChar { start: at, end: at + ch.len_utf8(), x: pen, width: advance });
                        let bytes = offset..offset + ch.len_utf8();
                        ink = Some(ink.map_or(bytes.clone(), |ink| ink.start..bytes.end));
                    }
                    pen += advance;
                }
                if let Some(ink) = ink {
                    ink_runs.push(TextRangeRun { text: run.text, ink });
                }
            }
            rows.push(TextRangeRow {
                start: line.start.max(start).min(line.end),
                end: line.end.min(end).max(line.start.max(start).min(line.end)),
                top,
                height: line_h,
                baseline: (top + metrics.ascent) as i32,
                chars,
                runs: ink_runs,
            });
        }
        Some(TextRange { node: self.rect(id)?, rows })
    }
}
