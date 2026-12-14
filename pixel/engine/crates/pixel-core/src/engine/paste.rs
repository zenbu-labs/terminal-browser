use std::io;
use std::path::{Path, PathBuf};

use super::{clipboard, Engine, EngineEvent};
use crate::text_input::InputReply;
use crate::tree::NodeId;

impl Engine {
    pub(super) fn bracketed_paste(&mut self, text: String, out: &mut Vec<EngineEvent>) -> io::Result<()> {
        if self.defaults.replaying().is_some() {
            return self.paste(text, out);
        }
        let files = if text.is_empty() || could_be_file_names(&text) { self.copied_files() } else { Vec::new() };
        if !text.is_empty() && !names_the_files(&text, &files) {
            return self.paste(text, out);
        }
        if files.iter().all(|file| is_image(file)) {
            self.paste_clipboard_image();
            return Ok(());
        }
        self.paste_files(&files, out)
    }

    pub(super) fn copied_non_image_files(&self) -> Option<Vec<PathBuf>> {
        let files = self.copied_files();
        (!files.iter().all(|file| is_image(file))).then_some(files)
    }

    pub(super) fn paste_files(&mut self, files: &[PathBuf], out: &mut Vec<EngineEvent>) -> io::Result<()> {
        for (i, file) in files.iter().enumerate() {
            let mut text = escape_path(&file.to_string_lossy());
            if i + 1 < files.len() {
                text.push(' ');
            }
            self.handle_event(crate::backend::Event::ClipboardText(text), out)?;
        }
        Ok(())
    }

    fn copied_files(&self) -> Vec<PathBuf> {
        self.backend.system_clipboard().map(|clipboard| clipboard.files()).unwrap_or_default()
    }

    pub(super) fn paste(&mut self, text: String, out: &mut Vec<EngineEvent>) -> io::Result<()> {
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

    pub(super) fn paste_clipboard_image(&mut self) {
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

fn could_be_file_names(text: &str) -> bool {
    text.len() < 16 * 1024 && !text.contains('/')
}

fn names_the_files(text: &str, files: &[PathBuf]) -> bool {
    let names: Vec<_> = files.iter().filter_map(|file| file.file_name()?.to_str()).collect();
    !names.is_empty() && text.trim().lines().map(str::trim).eq(names.iter().copied())
}

fn is_image(file: &Path) -> bool {
    file.is_file()
        && image::ImageReader::open(file)
        .and_then(|reader| reader.with_guessed_format())
        .is_ok_and(|reader| reader.format().is_some())
}

fn escape_path(path: &str) -> String {
    let mut out = String::with_capacity(path.len());
    for c in path.chars() {
        if c.is_whitespace() || "\\'\"()[]{}&;|<>*?$`!#".contains(c) {
            out.push('\\');
        }
        out.push(c);
    }
    out
}
