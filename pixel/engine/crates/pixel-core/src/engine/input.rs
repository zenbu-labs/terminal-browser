use std::io;

use super::{ChangeSource, Engine, EngineEvent, MarkRef};
use crate::logging;
use crate::input::Mouse;
use crate::text_input::{InputAction, InputReply};
use crate::tree::{Invalidation, NodeId, PxRect};

impl Engine {
    pub fn splice_input(&mut self, view: usize, id: NodeId, start: usize, end: usize, text: &str) {
        fn char_floor(text: &str, mut at: usize) -> usize {
            while at > 0 && !text.is_char_boundary(at) {
                at -= 1;
            }
            at
        }
        {
            let Some(input) = self.comp.views[view].tree.input_mut(id) else {
                return;
            };
            let len = input.text().len();
            let start = char_floor(input.text(), start.min(len));
            let end = char_floor(input.text(), end.min(len)).max(start);
            input.set_cursor(start, false);
            if end > start {
                input.set_cursor(end, true);
            }
            input.insert(text);
        }
        self.comp.views[view].tree.sync_input_text(id);
        self.reveal = true;
        let mut events = Vec::new();
        self.push_change(view, id, ChangeSource::Edit, &mut events);
        self.pending.append(&mut events);
    }

    pub fn select_all_input(&mut self, view: usize, id: NodeId) {
        let Some(input) = self.comp.views[view].tree.input_mut(id) else {
            return;
        };
        input.select_all();
        self.comp.views[view].tree.invalidate(id, Invalidation::Paint);
        let mut events = Vec::new();
        self.push_caret(view, id, &mut events);
        self.pending.append(&mut events);
    }

    pub fn apply_input_action(
        &mut self,
        action: InputAction,
        out: &mut Vec<EngineEvent>,
    ) -> io::Result<()> {
        let Some((view, focus)) = self.focused() else {
            return self.apply_doc_action(action);
        };
        let Some(input) = self.comp.views[view].tree.input_mut(focus) else {
            return Ok(());
        };
        let reply = input.apply(action);
        if reply == InputReply::None {
            return self.apply_doc_action(action);
        }
        self.finish_reply(view, focus, reply, ChangeSource::Edit, out)
    }

    pub(super) fn forward_mouse(
        &mut self,
        view: usize,
        id: NodeId,
        mouse: &Mouse,
        at: (f32, f32),
        out: &mut Vec<EngineEvent>,
    ) -> io::Result<()> {
        let Some(geometry) = self.comp.views[view].tree.input_geometry(id) else {
            return Ok(());
        };
        let fonts = &self.fonts;
        let Some(input) = self.comp.views[view].tree.input_mut(id) else {
            return Ok(());
        };
        let reply = input.handle_mouse(mouse, at, geometry, fonts);
        if reply != InputReply::None {
            self.finish_reply(view, id, reply, ChangeSource::Edit, out)?;
        }
        Ok(())
    }

    pub(super) fn finish_reply(
        &mut self,
        view: usize,
        id: NodeId,
        reply: InputReply,
        source: ChangeSource,
        out: &mut Vec<EngineEvent>,
    ) -> io::Result<()> {
        match reply {
            InputReply::None => {}
            InputReply::Selected => {
                self.reveal = true;
                self.comp.views[view].tree.invalidate(id, Invalidation::Paint);
                self.push_caret(view, id, out);
            }
            InputReply::Moved => {
                self.reveal = true;
                self.comp.views[view].tree.invalidate(id, Invalidation::Paint);
                self.push_caret(view, id, out);
            }
            InputReply::Edited => {
                self.comp.views[view].tree.sync_input_text(id);
                self.reveal = true;
                self.push_change(view, id, source, out);
            }
            InputReply::Copy(text, marks) => {
                let marks = marks.iter().map(|m| (id, m.clone())).collect();
                self.begin_rich_capture(view, text.clone(), marks)?;
                let start = self.comp.views[view].tree.input(id).and_then(|input| input.selection()).map_or(0, |s| s.start);
                self.push_input_copy(view, id, text, start);
            }
            InputReply::Cut(text, marks) => {
                let marks = marks.iter().map(|m| (id, m.clone())).collect();
                self.begin_rich_capture(view, text.clone(), marks)?;
                let start = self.comp.views[view].tree.input(id).map_or(0, |input| input.cursor());
                self.push_input_copy(view, id, text, start);
                self.comp.views[view].tree.sync_input_text(id);
                self.reveal = true;
                self.push_change(view, id, source, out);
            }
            InputReply::RequestPaste => match self.copied_non_image_files() {
                Some(files) => self.paste_files(&files, out)?,
                None => self.clipboard.request_paste(self.backend.as_ref(), view, id),
            },
        }
        Ok(())
    }

    fn push_input_copy(&mut self, view: usize, id: NodeId, text: String, start: usize) {
        let end = start + text.len();
        self.push_copy(view, id, text, vec![(id, start..end)]);
    }

    pub(super) fn push_paste_image(
        &mut self,
        view: usize,
        id: NodeId,
        image: crate::clipboard_image::PastedImage,
        out: &mut Vec<EngineEvent>,
    ) {
        logging::info(
            "engine",
            format!("paste image {}x{} {}", image.width, image.height, image.path),
        );
        out.push(EngineEvent::PasteImage {
            view,
            node: id,
            key: self.comp.views[view].tree.key_of(id).map(str::to_string),
            path: image.path,
            width: image.width,
            height: image.height,
            source: image.source,
        });
    }

    pub fn insert_input_mark(&mut self, view: usize, id: NodeId, mark: u64, offset: Option<usize>) {
        {
            let Some(input) = self.comp.views[view].tree.input_mut(id) else {
                return;
            };
            input.insert_mark(mark, offset);
        }
        self.comp.views[view].tree.sync_input_text(id);
        self.reveal = true;
        let mut events = Vec::new();
        self.push_change(view, id, ChangeSource::Edit, &mut events);
        self.pending.append(&mut events);
    }

    pub fn remove_input_mark(&mut self, view: usize, id: NodeId, mark: u64) {
        {
            let Some(input) = self.comp.views[view].tree.input_mut(id) else {
                return;
            };
            input.remove_mark(mark);
        }
        self.comp.views[view].tree.sync_input_text(id);
        let mut events = Vec::new();
        self.push_change(view, id, ChangeSource::Edit, &mut events);
        self.pending.append(&mut events);
    }

    fn input_marks(&self, view: usize, id: NodeId) -> Vec<MarkRef> {
        self.comp.views[view].tree.input(id).map_or(Vec::new(), |input| {
            input
                .marks()
                .iter()
                .map(|m| MarkRef {
                    id: m.id,
                    offset: m.offset,
                    data: m.data.clone(),
                })
                .collect()
        })
    }

    pub(super) fn submit_input(
        &mut self,
        view: usize,
        id: NodeId,
        out: &mut Vec<EngineEvent>,
    ) -> io::Result<()> {
        let text = self.comp.views[view]
            .tree
            .input_text(id)
            .unwrap_or_default()
            .to_string();
        out.push(EngineEvent::Submit {
            view,
            node: id,
            key: self.comp.views[view].tree.key_of(id).map(str::to_string),
            text,
            marks: self.input_marks(view, id),
        });
        self.comp.views[view]
            .tree
            .edit_input(id, |input| input.replace_all(""));
        self.finish_reply(view, id, InputReply::Edited, ChangeSource::Edit, out)
    }

    fn push_change(
        &mut self,
        view: usize,
        id: NodeId,
        source: ChangeSource,
        out: &mut Vec<EngineEvent>,
    ) {
        let Some((cursor, caret, selection)) = self.caret_state(view, id) else {
            return;
        };
        let Some(text) = self.comp.views[view].tree.input_text(id) else {
            return;
        };
        let text = text.to_string();
        let change = self.comp.views[view].tree.count_input_change(id);
        let token = self.hold_paint_for_change();
        out.push(EngineEvent::Change {
            view,
            node: id,
            key: self.comp.views[view].tree.key_of(id).map(str::to_string),
            text,
            marks: self.input_marks(view, id),
            cursor,
            caret,
            selection,
            source,
            change,
            token,
        });
    }

    pub(super) fn emit_input_lines(&mut self, out: &mut Vec<EngineEvent>) {
        if !self.host_visible {
            return;
        }
        for view in self.comp.active_views() {
            if !self.comp.views[view].tree.has_line_inputs() {
                continue;
            }
            let fonts = &mut self.fonts;
            let base_px = self.base_px;
            let tree = &mut self.comp.views[view].tree;
            tree.flush_layout(fonts, base_px);
            for (node, lines) in tree.take_line_changes(fonts) {
                let key = tree.key_of(node).map(str::to_string);
                out.push(EngineEvent::Lines { view, node, key, lines });
            }
        }
    }

    fn push_caret(&mut self, view: usize, id: NodeId, out: &mut Vec<EngineEvent>) {
        let Some((cursor, caret, selection)) = self.caret_state(view, id) else {
            return;
        };
        out.push(EngineEvent::Caret {
            view,
            node: id,
            key: self.comp.views[view].tree.key_of(id).map(str::to_string),
            cursor,
            caret,
            selection,
        });
    }

    fn caret_state(&mut self, view: usize, id: NodeId) -> Option<(usize, PxRect, Option<std::ops::Range<usize>>)> {
        let fonts = &mut self.fonts;
        let base_px = self.base_px;
        self.comp.views[view].tree.flush_layout(fonts, base_px);
        let tree = &self.comp.views[view].tree;
        let geometry = tree.input_geometry(id)?;
        let input = tree.input(id)?;
        let cursor = input.cursor();
        Some((
            cursor,
            geometry.caret_rect(input.text(), input.marks(), cursor, fonts),
            input.selection(),
        ))
    }

    pub(super) fn reveal_caret(&mut self) {
        let Some((view, focus)) = self.focused() else {
            return;
        };
        let fonts = &mut self.fonts;
        let base_px = self.base_px;
        self.comp.views[view].tree.flush_layout(fonts, base_px);
        self.reveal_caret_x(view, focus);
        self.reveal_caret_y(view, focus);
    }

    fn reveal_caret_x(&mut self, view: usize, focus: NodeId) {
        let fonts = &self.fonts;
        let tree = &self.comp.views[view].tree;
        let Some(geometry) = tree.input_geometry(focus) else {
            return;
        };
        if geometry.max_width.is_some() {
            return;
        }
        let Some(width) = tree.content_width(focus) else {
            return;
        };
        let Some(input) = tree.input(focus) else {
            return;
        };
        let font = &fonts[geometry.font.min(fonts.len() - 1)];
        let px = geometry.px;
        let text = input.text();
        let marks = input.marks();
        let current = input.scroll_x();
        let widest = crate::wrap::wrap_lines(text, font, px, None, marks)
            .into_iter()
            .map(|line| crate::text_metrics::measure_marked(font, text, line, px, marks))
            .fold(0.0f32, f32::max);
        let caret_w =
            crate::text_input::caret_width(geometry.caret, text, input.cursor(), font, px, marks);
        let max_scroll = (widest + caret_w - width).max(0.0);
        let full_selection = input
            .selection()
            .is_some_and(|range| range.start == 0 && range.end == text.len());
        let target = if full_selection {
            0.0
        } else {
            let (caret_x, _) = crate::text_input::offset_to_point(
                text,
                input.cursor(),
                font,
                px,
                None,
                marks,
            );
            let mut next = current;
            if caret_x + caret_w - next > width {
                next = caret_x + caret_w - width;
            }
            if caret_x < next {
                next = caret_x;
            }
            next
        };
        let target = target.clamp(0.0, max_scroll);
        if target != current {
            let tree = &mut self.comp.views[view].tree;
            if let Some(input) = tree.input_mut(focus) {
                input.set_scroll_x(target);
                tree.invalidate(focus, Invalidation::Paint);
            }
        }
    }

    fn reveal_caret_y(&mut self, view: usize, focus: NodeId) {
        let tree = &self.comp.views[view].tree;
        let Some(scroller) = tree.parent(focus).and_then(|p| tree.scroll_parent(p, crate::scroll::Axis::Y)) else {
            return;
        };
        let Some(area) = tree.scroll_area(scroller) else {
            return;
        };
        let Some(geometry) = tree.input_geometry(focus) else {
            return;
        };
        let Some(input) = tree.input(focus) else {
            return;
        };
        let text = input.text().to_string();
        let marks = input.marks().to_vec();
        let cursor = input.cursor();
        let Some(px) = tree.resolved_px(focus) else {
            return;
        };
        let caret = geometry.caret_rect(&text, &marks, cursor, &self.fonts);
        let margin = px * 1.1;
        let current = tree.scroll_state(scroller, crate::scroll::Axis::Y).map_or(0.0, |s| s.target);
        let max = tree.scroll_max(scroller, crate::scroll::Axis::Y);
        let tree = &mut self.comp.views[view].tree;
        if let Some(target) = area.target_to_reveal(caret, current, margin).map(|target| target.clamp(0.0, max))
            && let Some(state) = tree.scroll_state_mut(scroller, crate::scroll::Axis::Y)
        {
            state.reveal = false;
            state.set_target(target);
            state.position = state.target;
            tree.invalidate(scroller, Invalidation::Place);
        }
    }
}
