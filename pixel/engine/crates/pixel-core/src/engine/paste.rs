use std::collections::VecDeque;
use std::io;
use std::time::{Duration, Instant};

use super::{clipboard, Engine, EngineEvent};
use crate::backend::Event;
use crate::text_input::InputReply;
use crate::tree::NodeId;

const ANSWER_DEADLINE: Duration = Duration::from_secs(1);

struct HeldPaste {
    token: u64,
    view: usize,
    node: NodeId,
    text: String,
    deadline: Instant,
}

#[derive(Default)]
pub(super) struct PasteHold {
    held: Option<HeldPaste>,
    waiting: VecDeque<Event>,
    next_token: u64,
}

impl PasteHold {
    pub fn deadline(&self) -> Option<Instant> {
        self.held.as_ref().map(|held| held.deadline)
    }

    pub fn holds(&self, event: &Event) -> bool {
        self.held.is_some() && matches!(event, Event::Key(_) | Event::Mouse(_) | Event::Paste(_))
    }

    pub fn wait(&mut self, event: Event) {
        self.waiting.push_back(event);
    }
}

impl Engine {
    pub(super) fn paste(&mut self, text: String, out: &mut Vec<EngineEvent>) -> io::Result<()> {
        let path = crate::clipboard_image::pasted_path(&text);
        let Some((view, focus)) = self.live_focus() else {
            out.push(EngineEvent::Paste { view: self.active_view, node: None, key: None, token: None, text, path });
            return Ok(());
        };
        if !self.comp.views[view].tree.takes_pastes(focus) {
            return self.insert_paste(view, focus, &text, out);
        }
        let hold = &mut self.paste_hold;
        hold.next_token += 1;
        let token = hold.next_token;
        hold.held = Some(HeldPaste { token, view, node: focus, text: text.clone(), deadline: Instant::now() + ANSWER_DEADLINE });
        let key = self.comp.views[view].tree.key_of(focus).map(str::to_string);
        out.push(EngineEvent::Paste { view, node: Some(focus), key, token: Some(token), text, path });
        Ok(())
    }

    pub fn resolve_paste(&mut self, token: u64, prevented: bool) {
        if self.paste_hold.held.as_ref().is_none_or(|held| held.token != token) {
            return;
        }
        let mut out = std::mem::take(&mut self.pending);
        if let Err(error) = self.release_paste(prevented, &mut out) {
            crate::logging::warn("engine", format!("paste failed: {error}"));
        }
        self.pending = out;
    }

    pub(super) fn expire_paste(&mut self, out: &mut Vec<EngineEvent>) -> io::Result<()> {
        if self.paste_hold.deadline().is_some_and(|deadline| Instant::now() >= deadline) {
            crate::logging::warn("engine", "paste was not answered in time, inserting it");
            self.release_paste(false, out)?;
        }
        Ok(())
    }

    fn release_paste(&mut self, prevented: bool, out: &mut Vec<EngineEvent>) -> io::Result<()> {
        let Some(held) = self.paste_hold.held.take() else {
            return Ok(());
        };
        if !prevented {
            self.insert_paste(held.view, held.node, &held.text, out)?;
        }
        while self.paste_hold.held.is_none()
            && let Some(event) = self.paste_hold.waiting.pop_front()
        {
            self.handle_event(event, out)?;
        }
        Ok(())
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
