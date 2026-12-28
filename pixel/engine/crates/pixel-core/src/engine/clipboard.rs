use std::io;
use std::time::{Duration, Instant};

use super::EngineEvent;
use crate::clipboard_image::PastedImage;
use crate::logging;
use crate::backend::{Backend, ClipboardRead};
use crate::text_input::MARK_CHAR;
use crate::tree::NodeId;

pub const MARK_TOKEN_OPEN: char = '⟦';
pub const MARK_TOKEN_CLOSE: char = '⟧';

/**
 * meh this is not great, the mime type we prefer in the clipboard
 */
const PASTE_IMAGE_MIMES: [(&str, &str); 6] = [
    ("image/png", "png"),
    ("image/jpeg", "jpg"),
    ("image/webp", "webp"),
    ("image/gif", "gif"),
    ("image/tiff", "tiff"),
    ("image/bmp", "bmp"),
];

struct TypedPaste {
    view: usize,
    node: NodeId,
    stage: TypedPasteStage,
    deadline: Instant,
    from_terminal: bool,
}

enum TypedPasteStage {
    Types,
    Data { ext: &'static str },
    Text,
}

const TEXT_MIME: &str = "text/plain";

struct RichClip {
    token: u64,
    text: String,
    slots: Vec<RichSlot>,
}

struct RichSlot {
    offset: usize,
    data: Option<String>,
}

fn enrich_clipboard_text(text: &str, slots: &[RichSlot]) -> Option<String> {
    if !slots.iter().any(|s| s.data.is_some()) {
        return None;
    }
    let mut out = String::with_capacity(text.len() * 2);
    for (i, ch) in text.char_indices() {
        if ch == MARK_CHAR {
            let data = slots
                .iter()
                .find(|s| s.offset == i)
                .and_then(|s| s.data.as_deref());
            if let Some(data) = data {
                out.push(MARK_TOKEN_OPEN);
                out.push_str(data);
                out.push(MARK_TOKEN_CLOSE);
            }
        } else {
            out.push(ch);
        }
    }
    Some(out)
}

pub(super) fn parse_rich_paste(text: &str) -> Option<(String, Vec<(usize, String)>)> {
    if !text.contains(MARK_TOKEN_OPEN) {
        return None;
    }
    let mut out = String::with_capacity(text.len());
    let mut marks = Vec::new();
    let mut rest = text;
    loop {
        let Some(open) = rest.find(MARK_TOKEN_OPEN) else {
            out.push_str(rest);
            break;
        };
        let after = &rest[open + MARK_TOKEN_OPEN.len_utf8()..];
        let Some(close) = after.find(MARK_TOKEN_CLOSE) else {
            out.push_str(&rest[..open + MARK_TOKEN_OPEN.len_utf8()]);
            rest = after;
            continue;
        };
        out.push_str(&rest[..open]);
        marks.push((out.len(), after[..close].to_string()));
        out.push(MARK_CHAR);
        rest = &after[close + MARK_TOKEN_CLOSE.len_utf8()..];
    }
    (!marks.is_empty()).then_some((out, marks))
}

fn request_text_clipboard(host: &mut dyn Backend) {
    if let Err(error) = host.read_clipboard(ClipboardRead::Text) {
        logging::warn("engine", format!("clipboard request failed: {error}"));
    }
}

pub(super) struct ClipboardFlows {
    rich: Option<RichClip>,
    rich_token: u64,
    typed_paste: Option<TypedPaste>,
    pending_pastes: Vec<(u64, usize, NodeId)>,
}

impl ClipboardFlows {
    pub fn new() -> Self {
        Self {
            rich: None,
            rich_token: 0,
            typed_paste: None,
            pending_pastes: Vec::new(),
        }
    }

    pub fn begin_rich_capture(
        &mut self,
        host: &mut dyn Backend,
        view: usize,
        text: String,
        marks: Vec<(NodeId, crate::text_input::Mark)>,
    ) -> io::Result<Option<EngineEvent>> {
        let projection: String = text.chars().filter(|&c| c != MARK_CHAR).collect();
        host.write_clipboard(&projection)?;
        if marks.is_empty() {
            self.rich = None;
            return Ok(None);
        }
        self.rich_token += 1;
        let slots = marks
            .iter()
            .map(|(_, m)| RichSlot {
                offset: m.offset,
                data: m.data.clone(),
            })
            .collect();
        let request = marks
            .iter()
            .enumerate()
            .map(|(index, (node, m))| (*node, m.id, index))
            .collect();
        self.rich = Some(RichClip {
            token: self.rich_token,
            text,
            slots,
        });
        Ok(Some(EngineEvent::SerializeMarks {
            view,
            token: self.rich_token,
            marks: request,
        }))
    }

    pub fn attach_rich(&mut self, host: &mut dyn Backend, token: u64, marks: Vec<(usize, String)>) {
        let Some(rich) = self.rich.as_mut().filter(|r| r.token == token) else {
            return;
        };
        for (index, data) in marks {
            if let Some(slot) = rich.slots.get_mut(index) {
                slot.data = Some(data);
            }
        }
        let rich = self.rich.take().expect("checked above");
        if let Some(enriched) = enrich_clipboard_text(&rich.text, &rich.slots)
            && let Err(error) = host.write_clipboard(&enriched)
        {
            logging::warn("engine", format!("clipboard write failed: {error}"));
        }
    }

    pub fn request_paste(&mut self, host: &dyn Backend, view: usize, node: NodeId) {
        let seq = crate::image_cache::queue_clipboard_read(host.system_clipboard());
        self.pending_pastes.push((seq, view, node));
    }

    pub fn resolve_pastes(
        &mut self,
        host: &mut dyn Backend,
        pastes: Vec<(u64, Option<PastedImage>)>,
    ) -> Vec<(usize, NodeId, PastedImage)> {
        let mut delivered = Vec::new();
        for (seq, pasted) in pastes {
            let Some(i) = self.pending_pastes.iter().position(|(s, ..)| *s == seq) else {
                continue;
            };
            let (_, view, node) = self.pending_pastes.remove(i);
            match pasted {
                Some(image) => delivered.push((view, node, image)),
                None => {
                    if self.typed_paste.is_none()
                        && host.clipboard_has_types()
                        && host.read_clipboard(ClipboardRead::Types).is_ok()
                    {
                        self.typed_paste = Some(TypedPaste {
                            view,
                            node,
                            stage: TypedPasteStage::Types,
                            deadline: Instant::now() + Duration::from_secs(3),
                            from_terminal: false,
                        });
                    } else {
                        request_text_clipboard(host);
                    }
                }
            }
        }
        if let Some(paste) = &self.typed_paste
            && Instant::now() > paste.deadline
        {
            let from_terminal = paste.from_terminal;
            self.typed_paste = None;
            if !from_terminal {
                request_text_clipboard(host);
            }
        }
        delivered
    }

    pub fn paste_from_terminal(
        &mut self,
        host: &mut dyn Backend,
        view: usize,
        node: NodeId,
        mimes: &[String],
        password: Option<&str>,
        primary: bool,
    ) {
        let offered = |mime: &str| mimes.iter().any(|offered| offered == mime);
        let image = PASTE_IMAGE_MIMES.iter().find(|(mime, _)| offered(mime));
        let (mime, stage, wait) = match image {
            _ if offered(TEXT_MIME) => (TEXT_MIME, TypedPasteStage::Text, 5),
            Some(&(mime, ext)) => (mime, TypedPasteStage::Data { ext }, 20),
            None if !primary && mimes.iter().any(|mime| mime.starts_with("image/")) => return self.request_paste(host, view, node),
            None => return,
        };
        match host.read_clipboard(ClipboardRead::Item { mime, password, primary }) {
            Ok(()) => {
                self.typed_paste = Some(TypedPaste {
                    view,
                    node,
                    stage,
                    deadline: Instant::now() + Duration::from_secs(wait),
                    from_terminal: true,
                });
            }
            Err(error) => logging::warn("engine", format!("clipboard request failed: {error}")),
        }
    }

    pub fn holds_input(&self) -> bool {
        matches!(&self.typed_paste, Some(TypedPaste { stage: TypedPasteStage::Text, .. }))
    }

    pub fn handle_clipboard_data(
        &mut self,
        host: &mut dyn Backend,
        items: Vec<(String, Vec<u8>)>,
        ok: bool,
    ) -> Option<String> {
        let paste = self.typed_paste.take()?;
        let fall_back = |host: &mut dyn Backend| {
            if !paste.from_terminal {
                request_text_clipboard(host);
            }
        };
        if !ok {
            fall_back(host);
            return None;
        }
        match paste.stage {
            TypedPasteStage::Text => {
                return items
                    .into_iter()
                    .find(|(mime, _)| mime.starts_with(TEXT_MIME))
                    .map(|(_, data)| String::from_utf8_lossy(&data).replace("\r\n", "\n").replace('\r', "\n"));
            }
            TypedPasteStage::Types => {
                let offered = items
                    .iter()
                    .find(|(mime, _)| mime == "." || mime.is_empty())
                    .map(|(_, data)| String::from_utf8_lossy(data).into_owned())
                    .unwrap_or_default();
                let pick = PASTE_IMAGE_MIMES
                    .iter()
                    .find(|(mime, _)| offered.split_whitespace().any(|o| o == *mime));
                match pick {
                    Some(&(mime, ext)) if host.read_clipboard(ClipboardRead::Item { mime, password: None, primary: false }).is_ok() => {
                        self.typed_paste = Some(TypedPaste {
                            stage: TypedPasteStage::Data { ext },
                            deadline: Instant::now() + Duration::from_secs(20),
                            ..paste
                        });
                    }
                    _ => request_text_clipboard(host),
                }
            }
            TypedPasteStage::Data { ext } => {
                let data = items
                    .into_iter()
                    .find(|(mime, data)| mime.starts_with("image/") && !data.is_empty())
                    .map(|(_, data)| data);
                match data {
                    Some(data) => {
                        let seq = crate::image_cache::queue_pasted_bytes(
                            data,
                            ext,
                            crate::clipboard_image::PasteSource::Osc,
                        );
                        self.pending_pastes.push((seq, paste.view, paste.node));
                    }
                    None => fall_back(host),
                }
            }
        }
        None
    }

    pub fn typed_paste_deadline(&self) -> Option<Instant> {
        self.typed_paste.as_ref().map(|paste| paste.deadline)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn enrich_inlines_data_and_strips_dataless_sentinels() {
        let m = MARK_CHAR;
        let text = format!("a{m}b{m}c");
        let slots = vec![
            RichSlot {
                offset: 1,
                data: Some("one".into()),
            },
            RichSlot {
                offset: 1 + m.len_utf8() + 1,
                data: None,
            },
        ];
        assert_eq!(
            enrich_clipboard_text(&text, &slots).unwrap(),
            format!("a{MARK_TOKEN_OPEN}one{MARK_TOKEN_CLOSE}bc")
        );
        let none = vec![RichSlot {
            offset: 1,
            data: None,
        }];
        assert!(enrich_clipboard_text(&text, &none).is_none());
    }

    #[test]
    fn parse_round_trips_and_tolerates_unmatched_delimiters() {
        let m = MARK_CHAR;
        let pasted = format!("x{MARK_TOKEN_OPEN}one{MARK_TOKEN_CLOSE}y{MARK_TOKEN_OPEN}two{MARK_TOKEN_CLOSE}");
        let (text, marks) = parse_rich_paste(&pasted).unwrap();
        assert_eq!(text, format!("x{m}y{m}"));
        assert_eq!(marks, vec![(1, "one".into()), (2 + m.len_utf8(), "two".into())]);

        assert!(parse_rich_paste("plain text").is_none());
        let unmatched = format!("a{MARK_TOKEN_OPEN}never closed");
        assert!(parse_rich_paste(&unmatched).is_none(), "unmatched keeps text plain");
    }
}
