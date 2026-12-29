use std::io;

use super::{ChangeSource, Engine, EngineEvent};
use crate::input::{KeyEvent, KeyKind};
use crate::text_input::InputReply;

fn key_label(key: &KeyEvent) -> String {
    let mut label = String::from("key ");
    if key.mods.ctrl {
        label.push_str("ctrl+");
    }
    if key.mods.alt {
        label.push_str("alt+");
    }
    if key.mods.sup {
        label.push_str("cmd+");
    }
    let name = match key.key {
        crate::input::Key::Char(c) => {
            if key.mods.shift {
                label.push_str("shift+");
            }
            label.push(c);
            return label;
        }
        crate::input::Key::Up => "up",
        crate::input::Key::Down => "down",
        crate::input::Key::Left => "left",
        crate::input::Key::Right => "right",
        crate::input::Key::Home => "home",
        crate::input::Key::End => "end",
        crate::input::Key::Insert => "insert",
        crate::input::Key::PageUp => "pageup",
        crate::input::Key::PageDown => "pagedown",
        crate::input::Key::Function(number) => {
            label.push('f');
            label.push_str(&number.to_string());
            return label;
        }
        crate::input::Key::LeftShift => "leftshift",
        crate::input::Key::LeftControl => "leftcontrol",
        crate::input::Key::LeftAlt => "leftalt",
        crate::input::Key::LeftSuper => "leftsuper",
        crate::input::Key::RightShift => "rightshift",
        crate::input::Key::RightControl => "rightcontrol",
        crate::input::Key::RightAlt => "rightalt",
        crate::input::Key::RightSuper => "rightsuper",
        crate::input::Key::Enter => "enter",
        crate::input::Key::Backspace => "backspace",
        crate::input::Key::Delete => "delete",
        crate::input::Key::Escape => "escape",
        crate::input::Key::Tab => "tab",
        crate::input::Key::Unknown => "unknown",
    };
    if key.mods.shift {
        label.push_str("shift+");
    }
    label.push_str(name);
    label
}

fn is_plain_enter(key: &KeyEvent) -> bool {
    key.key == crate::input::Key::Enter
        && !key.mods.shift
        && !key.mods.ctrl
        && !key.mods.alt
        && !key.mods.sup
}

fn capture_matches(name: &str, key: &KeyEvent) -> bool {
    let mut mods = crate::input::Mods::default();
    let mut rest = name;
    loop {
        if let Some(tail) = rest.strip_prefix("ctrl+") {
            mods.ctrl = true;
            rest = tail;
        } else if let Some(tail) = rest.strip_prefix("alt+") {
            mods.alt = true;
            rest = tail;
        } else if let Some(tail) = rest.strip_prefix("shift+") {
            mods.shift = true;
            rest = tail;
        } else if let Some(tail) = rest
            .strip_prefix("super+")
            .or_else(|| rest.strip_prefix("cmd+"))
        {
            mods.sup = true;
            rest = tail;
        } else {
            break;
        }
    }
    if mods == key.mods {
        return key_matches(rest, key);
    }
    let shifted = crate::input::Mods {
        shift: true,
        ..Default::default()
    };
    mods == crate::input::Mods::default()
        && key.mods == shifted
        && rest.chars().count() == 1
        && key.text.as_deref() == Some(rest)
}

fn key_matches(name: &str, key: &KeyEvent) -> bool {
    use crate::input::Key;
    match key.key {
        Key::Char(c) => {
            name.chars().eq(std::iter::once(c))
                || (key.mods.shift && name.chars().eq(c.to_lowercase()))
        }
        Key::Up => name == "up",
        Key::Down => name == "down",
        Key::Left => name == "left",
        Key::Right => name == "right",
        Key::Home => name == "home",
        Key::End => name == "end",
        Key::Insert => name == "insert",
        Key::PageUp => name == "pageup",
        Key::PageDown => name == "pagedown",
        Key::Function(number) => name == format!("f{number}"),
        Key::LeftShift => name == "leftshift",
        Key::LeftControl => name == "leftcontrol",
        Key::LeftAlt => name == "leftalt",
        Key::LeftSuper => name == "leftsuper",
        Key::RightShift => name == "rightshift",
        Key::RightControl => name == "rightcontrol",
        Key::RightAlt => name == "rightalt",
        Key::RightSuper => name == "rightsuper",
        Key::Enter => name == "enter",
        Key::Backspace => name == "backspace",
        Key::Delete => name == "delete",
        Key::Escape => name == "escape",
        Key::Tab => name == "tab",
        Key::Unknown => false,
    }
}

impl Engine {
    pub(super) fn handle_key(&mut self, key: KeyEvent, out: &mut Vec<EngineEvent>) -> io::Result<()> {
        crate::profiler::mark("key", self.active_view as u32, || key_label(&key));
        if self.key_passthrough {
            self.forward_key(self.active_view, key, out);
            return Ok(());
        }
        if key.kind == KeyKind::Release {
            self.forward_key(self.active_view, key, out);
            return Ok(());
        }
        if key.key == crate::input::Key::Escape {
            if self.menu.is_open() {
                self.close_menu();
                return Ok(());
            }
            if self.inspect_mode {
                self.set_inspect_mode(false);
                return Ok(());
            }
        }
        if self.dispatch_node_key(&key, out) {
            return Ok(());
        }
        let focused = self.live_focus().and_then(|(view, id)| {
            self.comp.views[view]
                .tree
                .input_meta(id)
                .map(|(resolved, submit)| (view, id, resolved, submit))
        });
        match focused {
            Some((view, focus, _, true)) if is_plain_enter(&key) => {
                self.submit_input(view, focus, out)?;
            }
            Some((view, focus, resolved, _)) => {
                let tree = &self.comp.views[view].tree;
                let geometry = tree.input_geometry(focus);
                let wrap = geometry.as_ref().and_then(|g| g.max_width);
                let end_row = geometry.zip(tree.input(focus)).is_some_and(|(g, input)| g.end_row(input.text(), input.marks(), &self.fonts).is_some());
                let font = &self.fonts[resolved.font.min(self.fonts.len() - 1)];
                let input = self.comp.views[view]
                    .tree
                    .input_mut(focus)
                    .expect("checked above");
                let typed = (key.text.is_some()
                    || matches!(key.key, crate::input::Key::Char(_)))
                    && !key.mods.ctrl
                    && !key.mods.sup
                    && !key.mods.alt;
                let source = if typed {
                    ChangeSource::Type
                } else {
                    ChangeSource::Edit
                };
                let reply = input.handle_key(key.clone(), font, resolved.px, wrap, end_row);

                if reply == InputReply::None {
                    if !self.handle_doc_key(&key)? {
                        self.forward_key(self.active_view, key, out);
                    }
                } else {
                    self.clear_doc_selections(None);
                    self.finish_reply(view, focus, reply, source, out)?;
                }
            }
            None => {
                if !self.handle_doc_key(&key)? {
                    self.forward_key(self.active_view, key, out);
                }
            }
        }
        Ok(())
    }

    fn dispatch_node_key(&mut self, key: &KeyEvent, out: &mut Vec<EngineEvent>) -> bool {
        match self.defaults.replaying() {
            Some(prevented) => return prevented,
            None => {}
        }
        let Some((view, focus)) = self.live_focus() else {
            return false;
        };
        let tree = &self.comp.views[view].tree;
        let path = tree.path_where(&tree.ancestry(focus), |n| n.key_events);
        if path.is_empty() {
            return false;
        }
        let cancel = !tree
            .path_where(&path, |n| n.key_cancel && (n.cancel_keys.is_empty() || n.cancel_keys.iter().any(|name| capture_matches(name, key))))
            .is_empty();
        let token = cancel.then(|| self.hold_default(crate::backend::Event::Key(key.clone())));
        out.push(EngineEvent::NodeKey { view, path, event: key.clone(), token });
        token.is_some()
    }
}

#[cfg(test)]
mod tests {
    use super::capture_matches;
    use crate::input::{Key, KeyEvent, Mods};

    fn key(key: Key, mods: Mods, text: Option<&str>) -> KeyEvent {
        KeyEvent {
            key,
            mods,
            text: text.map(str::to_string),
            ..KeyEvent::plain(key)
        }
    }

    const SHIFT: Mods = Mods {
        shift: true,
        alt: false,
        ctrl: false,
        sup: false,
    };
    const CTRL: Mods = Mods {
        shift: false,
        alt: false,
        ctrl: true,
        sup: false,
    };
    const SUPER: Mods = Mods {
        shift: false,
        alt: false,
        ctrl: false,
        sup: true,
    };

    #[test]
    fn bare_names_match_unmodified_keys_only() {
        assert!(capture_matches("a", &KeyEvent::plain(Key::Char('a'))));
        assert!(capture_matches("enter", &KeyEvent::plain(Key::Enter)));
        assert!(!capture_matches("a", &key(Key::Char('a'), SUPER, None)));
        assert!(!capture_matches(
            "a",
            &key(Key::Char('a'), SHIFT, Some("A"))
        ));
        assert!(!capture_matches("enter", &key(Key::Enter, SHIFT, None)));
    }

    #[test]
    fn chords_match_their_exact_modifiers() {
        let shift_v = key(Key::Char('v'), SHIFT, Some("V"));
        assert!(capture_matches("shift+v", &shift_v));
        assert!(capture_matches("ctrl+r", &key(Key::Char('r'), CTRL, None)));
        assert!(capture_matches(
            "shift+enter",
            &key(Key::Enter, SHIFT, None)
        ));
        assert!(capture_matches("ctrl++", &key(Key::Char('+'), CTRL, None)));
        assert!(!capture_matches(
            "ctrl+r",
            &key(
                Key::Char('r'),
                Mods {
                    ctrl: true,
                    shift: true,
                    ..Mods::default()
                },
                None
            )
        ));
        assert!(!capture_matches(
            "shift+v",
            &KeyEvent::plain(Key::Char('v'))
        ));
    }

    #[test]
    fn bare_characters_match_the_text_shift_produces() {
        assert!(capture_matches("V", &KeyEvent::plain(Key::Char('V'))));
        assert!(capture_matches("V", &key(Key::Char('v'), SHIFT, Some("V"))));
        assert!(capture_matches(":", &key(Key::Char(';'), SHIFT, Some(":"))));
        assert!(capture_matches(
            "shift+v",
            &key(Key::Char('V'), SHIFT, Some("V"))
        ));
        assert!(!capture_matches(
            "V",
            &key(
                Key::Char('v'),
                Mods {
                    shift: true,
                    ctrl: true,
                    ..Mods::default()
                },
                Some("V")
            )
        ));
    }
}
