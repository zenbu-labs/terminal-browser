use std::io;

use super::{clipboard, Engine, EngineEvent};
use crate::text_input::InputReply;
use crate::tree::NodeId;

impl Engine {
    pub(super) fn paste(&mut self, text: String, out: &mut Vec<EngineEvent>) -> io::Result<()> {
        if text.is_empty() {
            self.paste_clipboard_image();
            return Ok(());
        }
        let path = crate::clipboard_image::pasted_path(&text);
        let Some((view, focus)) = self.live_focus() else {
            out.push(EngineEvent::Paste { view: self.active_view, node: None, key: None, token: None, text, path });
            return Ok(());
        };
        match self.defaults.replaying() {
            Some(true) => return Ok(()),
            Some(false) => return self.insert_paste(view, focus, &text, out),
            None => {}
        }
        let tree = &self.comp.views[view].tree;
        if !tree.takes_pastes(focus) {
            return self.insert_paste(view, focus, &text, out);
        }
        let key = tree.key_of(focus).map(str::to_string);
        if !tree.cancels_pastes(focus) {
            self.insert_paste(view, focus, &text, out)?;
            out.push(EngineEvent::Paste { view, node: Some(focus), key, token: None, text, path });
            return Ok(());
        }
        let token = self.hold_default(crate::backend::Event::Paste(text.clone()));
        out.push(EngineEvent::Paste { view, node: Some(focus), key, token: Some(token), text, path });
        Ok(())
    }

    fn paste_clipboard_image(&mut self) {
        match self.live_focus() {
            Some((view, focus)) if self.comp.views[view].tree.input(focus).is_some() => {
                self.clipboard.request_paste(self.backend.as_ref(), view, focus)
            }
            Some((view, _)) => self.request_clipboard_image(view),
            None => self.request_clipboard_image(self.active_view),
        }
    }

    fn insert_paste(&mut self, view: usize, node: NodeId, text: &str, out: &mut Vec<EngineEvent>) -> io::Result<()> {
        let rich = clipboard::parse_rich_paste(text);
        let first_id = self.next_pasted_mark;
        if let Some((_, marks)) = &rich {
            self.next_pasted_mark += marks.len() as u64;
        }
        let Some(input) = self.comp.views[view].tree.input_mut(node) else {
            return Ok(());
        };
        match rich {
            Some((rich_text, marks)) => input.insert_rich(&rich_text, &marks, first_id),
            None => input.insert(text),
        }
        self.finish_reply(view, node, InputReply::Edited, super::ChangeSource::Paste, out)
    }
}
