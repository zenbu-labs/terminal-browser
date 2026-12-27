// remindme: in vscode terminal disable, since it overlaps with their context menu
use crate::text_metrics::measure_text;
use crate::desc::Desc;
use crate::style::{
    Align, Border, Color, Dimension, Edges, FlexDirection, Inset, Justify, Position, Style,
};
use crate::text_input::InputAction;
use crate::tree::{HitTarget, NodeId, Tree};

pub const CONTEXT_MENU_KEY: &str = "context-menu";

#[derive(Debug, Clone, PartialEq)]
pub struct MenuItem {
    pub label: String,
    pub shortcut: Option<String>,
    pub enabled: bool,
    pub key: String,
}

impl MenuItem {
    pub fn new(label: &str, shortcut: Option<&str>, enabled: bool, key: &str) -> Self {
        Self {
            label: label.into(),
            shortcut: shortcut.map(str::to_string),
            enabled,
            key: key.into(),
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub enum MenuEntry {
    Item(MenuItem),
    Separator,
}

impl From<MenuItem> for MenuEntry {
    fn from(item: MenuItem) -> Self {
        MenuEntry::Item(item)
    }
}

pub struct MenuStyle {
    pub background: Color,
    pub foreground: Color,
    pub disabled: Color,
    pub hover: Color,
    pub shortcut: Color,
    pub border: Color,
}

impl MenuStyle {
    pub fn from_colors(colors: &crate::backend::HostColors) -> Self {
        let Some(bg) = colors.background else {
            return Self::default();
        };
        let Some(fg) = colors.foreground else {
            return Self::default();
        };
        Self {
            background: mix(bg, fg, 0.06),
            foreground: fg,
            disabled: mix(fg, bg, 0.55),
            hover: mix(bg, fg, 0.16),
            shortcut: mix(fg, bg, 0.4),
            border: mix(bg, fg, 0.22),
        }
    }
}

fn mix(base: Color, toward: Color, t: f32) -> Color {
    let channel = |b: u8, t2: u8| (b as f32 + (t2 as f32 - b as f32) * t) as u8;
    [
        channel(base[0], toward[0]),
        channel(base[1], toward[1]),
        channel(base[2], toward[2]),
        base[3],
    ]
}

impl Default for MenuStyle {
    fn default() -> Self {
        Self {
            background: [30, 31, 36, 252],
            foreground: [222, 224, 230, 255],
            disabled: [110, 112, 122, 255],
            hover: [62, 66, 80, 255],
            shortcut: [138, 141, 152, 255],
            border: [72, 75, 86, 255],
        }
    }
}

pub(crate) enum MenuClick {
    KeepOpen,
    Dismissed,
    Action(InputAction),
    Devtools {
        /*
        this used to be "inspect element" and we still track
        the target node we are inspecting at open

        we should remove this its not a helpful feature
         */
        target: Option<NodeId>,
        at: (f32, f32),
    },
}

#[derive(Clone, Copy, PartialEq, Eq, Debug, Default)]
pub enum MenuMode {
    #[default]
    Off,
    Draw,
    Delegate,
}

#[derive(Default)]
pub(crate) struct MenuController {
    open: Option<OpenMenu>,
    delegated: Option<DelegatedMenu>,
}

struct OpenMenu {
    view: usize,
    root: NodeId,
    target: Option<NodeId>,
    at: (f32, f32),
}

pub(crate) struct DelegatedMenu {
    pub(crate) view: usize,
    pub(crate) input: Option<NodeId>,
    pub(crate) input_selection: Option<SavedInputSelection>,
    pub(crate) doc_selection: Option<(crate::selection::DocSelection, Option<NodeId>)>,
    target: Option<NodeId>,
    at: (f32, f32),
}

pub(crate) struct SavedInputSelection {
    pub(crate) text: String,
    pub(crate) anchor: usize,
    pub(crate) caret: usize,
}

pub(crate) struct MenuContents {
    pub(crate) entries: Vec<MenuEntry>,
    pub(crate) input: Option<NodeId>,
}

pub(crate) fn menu_contents(tree: &Tree, at: (f32, f32), include_inspect: bool) -> MenuContents {
    let input_target = match tree.hit_target(at.0, at.1) {
        Some(HitTarget::Input(id)) => Some(id),
        _ => None,
    };
    let mac = cfg!(target_os = "macos");
    let item = |label: &str, shortcut: Option<&str>, enabled: bool, key: &str| {
        MenuEntry::Item(MenuItem::new(label, shortcut, enabled, key))
    };
    let undo = if mac { "⌘Z" } else { "Ctrl+Z" };
    let redo = if mac { "⇧⌘Z" } else { "Ctrl+Shift+Z" };
    let cut = if mac { "⌘X" } else { "Ctrl+X" };
    let copy = if mac { "⌘C" } else { "Ctrl+C" };
    let paste = if mac { "⌘V" } else { "Ctrl+V" };
    let select_all = mac.then_some("⌘A");
    let mut entries: Vec<MenuEntry> = Vec::new();
    if let Some(id) = input_target
        && let Some(input) = tree.input(id)
    {
        let has_selection = input.selection().is_some();
        entries.push(item("Undo", Some(undo), input.can_undo(), "menu:undo"));
        entries.push(item("Redo", Some(redo), input.can_redo(), "menu:redo"));
        entries.push(MenuEntry::Separator);
        entries.push(item("Cut", Some(cut), has_selection, "menu:cut"));
        entries.push(item("Copy", Some(copy), has_selection, "menu:copy"));
        entries.push(item("Paste", Some(paste), true, "menu:paste"));
        entries.push(item("Select All", select_all, true, "menu:select-all"));
        entries.push(MenuEntry::Separator);
    }
    if input_target.is_none() {
        let over_text = matches!(tree.hit_target(at.0, at.1), Some(HitTarget::Text(_)));
        let has_selection = tree.doc_selected_text().is_some();
        if over_text || has_selection {
            entries.push(item("Copy", Some(copy), has_selection, "menu:copy"));
            entries.push(item("Select All", select_all, true, "menu:select-all"));
            entries.push(MenuEntry::Separator);
        }
    }
    if include_inspect {
        entries.push(MenuEntry::Item(MenuItem::new(
            "Open Devtools",
            None,
            true,
            "menu:devtools",
        )));
    }
    while matches!(entries.last(), Some(MenuEntry::Separator)) {
        entries.pop();
    }
    MenuContents {
        entries,
        input: input_target,
    }
}

fn click_for(key: &str, target: Option<NodeId>, at: (f32, f32)) -> MenuClick {
    match key {
        "menu:undo" => MenuClick::Action(InputAction::Undo),
        "menu:redo" => MenuClick::Action(InputAction::Redo),
        "menu:cut" => MenuClick::Action(InputAction::Cut),
        "menu:copy" => MenuClick::Action(InputAction::Copy),
        "menu:paste" => MenuClick::Action(InputAction::Paste),
        "menu:select-all" => MenuClick::Action(InputAction::SelectAll),
        "menu:devtools" => MenuClick::Devtools { target, at },
        _ => MenuClick::Dismissed,
    }
}

impl MenuController {
    pub(crate) fn is_open(&self) -> bool {
        self.open.is_some()
    }

    pub(crate) fn view(&self) -> Option<usize> {
        self.open.as_ref().map(|open| open.view)
    }

    #[allow(clippy::too_many_arguments)]
    pub(crate) fn open(
        &mut self,
        tree: &mut Tree,
        view: usize,
        local: (f32, f32),
        at: (f32, f32),
        size: (f32, f32),
        px: f32,
        font: &crate::fonts::Font,
        include_inspect: bool,
        style: &MenuStyle,
    ) -> Option<NodeId> {
        let target = tree.hit_any(local.0, local.1);
        let MenuContents { entries, input } = menu_contents(tree, local, include_inspect);
        if entries.is_empty() {
            return input;
        }
        let desc = context_menu(entries, at, size, px, font, style);
        let root = tree.root();
        let menu_root = tree.mount(root, desc);
        self.open = Some(OpenMenu {
            view,
            root: menu_root,
            target,
            at,
        });
        input
    }

    pub(crate) fn delegate(
        &mut self,
        tree: &Tree,
        view: usize,
        at: (f32, f32),
        include_inspect: bool,
    ) -> MenuContents {
        let contents = menu_contents(tree, at, include_inspect);
        let input_selection = contents.input.and_then(|id| tree.input(id)).and_then(|input| {
            let range = input.selection()?;
            let caret = input.cursor();
            let anchor = if caret == range.start { range.end } else { range.start };
            Some(SavedInputSelection {
                text: input.text().to_string(),
                anchor,
                caret,
            })
        });
        self.delegated = (!contents.entries.is_empty()).then(|| DelegatedMenu {
            view,
            input: contents.input,
            input_selection,
            doc_selection: tree.doc_selection().map(|selection| (selection, tree.doc_scope())),
            target: tree.hit_any(at.0, at.1),
            at,
        });
        contents
    }

    pub(crate) fn take_delegated(&mut self, key: &str) -> Option<(DelegatedMenu, MenuClick)> {
        let menu = self.delegated.take()?;
        let click = click_for(key, menu.target, menu.at);
        Some((menu, click))
    }

    pub(crate) fn dismiss_delegated(&mut self) {
        self.delegated = None;
    }

    pub(crate) fn close(&mut self, tree: &mut Tree) {
        if let Some(open) = self.open.take() {
            tree.remove(open.root);
        }
    }

    pub(crate) fn click(&mut self, tree: &mut Tree, local: (f32, f32)) -> MenuClick {
        let Some(open) = &self.open else {
            return MenuClick::Dismissed;
        };
        let (target, at) = (open.target, open.at);
        let key = tree
            .hit_click(local.0, local.1)
            .and_then(|hit| tree.key_of(hit))
            .map(str::to_string);
        let Some(key) = key else {
            self.close(tree);
            return MenuClick::Dismissed;
        };
        if key == CONTEXT_MENU_KEY {
            return MenuClick::KeepOpen;
        }
        self.close(tree);
        click_for(&key, target, at)
    }
}

pub fn context_menu(
    entries: Vec<MenuEntry>,
    at: (f32, f32),
    window: (f32, f32),
    px: f32,
    font: &crate::fonts::Font,
    style: &MenuStyle,
) -> Desc {
    let pad = px * 0.55;
    let item_pad = Edges::symmetric(px * 0.7, px * 0.35);
    let gap_between = px * 2.0;
    let separator_margin = px * 0.3;
    let line_h = crate::text_input::line_height(font, px);

    let width = entries
        .iter()
        .filter_map(|entry| match entry {
            MenuEntry::Item(item) => Some(
                measure_text(font, &item.label, px)
                    + item
                        .shortcut
                        .as_deref()
                        .map_or(0.0, |s| gap_between + measure_text(font, s, px)),
            ),
            MenuEntry::Separator => None,
        })
        .fold(0.0f32, f32::max)
        + item_pad.left
        + item_pad.right
        + pad * 2.0;
    let height = entries
        .iter()
        .map(|entry| match entry {
            MenuEntry::Item(_) => line_h + item_pad.top + item_pad.bottom,
            MenuEntry::Separator => 1.0 + 2.0 * separator_margin,
        })
        .sum::<f32>()
        + pad * 2.0;
    let x = at.0.min(window.0 - width).max(0.0);
    let y = at.1.min(window.1 - height).max(0.0);

    let children = entries
        .into_iter()
        .map(|entry| {
            let item = match entry {
                MenuEntry::Item(item) => item,
                MenuEntry::Separator => {
                    return Desc {
                        style: Style {
                            height: Dimension::Px(1.0),
                            margin: Edges::symmetric(0.0, separator_margin),
                            background: Some(crate::style::Paint::Solid(style.border)),
                            ..Style::default()
                        },
                        ..Desc::default()
                    };
                }
            };
            let color = if item.enabled {
                style.foreground
            } else {
                style.disabled
            };
            let mut row = Desc {
                style: Style {
                    justify_content: Some(Justify::SpaceBetween),
                    align_items: Some(Align::Center),
                    gap: gap_between,
                    padding: item_pad,
                    corner_radius: [px * 0.3; 4],
                    color: Some(color),
                    hover_background: item.enabled.then_some(style.hover),
                    ..Style::default()
                },
                key: Some(item.key),
                clickable: item.enabled,
                ..Desc::default()
            };
            row.children.push(Desc {
                text: Some(item.label),
                ..Desc::default()
            });
            if let Some(shortcut) = item.shortcut {
                row.children.push(Desc {
                    style: Style {
                        color: Some(if item.enabled {
                            style.shortcut
                        } else {
                            style.disabled
                        }),
                        font_size: Some(px * 0.85),
                        ..Style::default()
                    },
                    text: Some(shortcut),
                    ..Desc::default()
                });
            }
            row
        })
        .collect();

    Desc {
        style: Style {
            position: Position::Absolute,
            inset: Inset::top_left(x, y),
            flex_direction: FlexDirection::Column,
            padding: Edges::all(pad),
            background: Some(crate::style::Paint::Solid(style.background)),
            corner_radius: [px * 0.5; 4],
            border: Some(Border::hairline(style.border)),
            ..Style::default()
        },
        key: Some(CONTEXT_MENU_KEY.into()),
        clickable: true,
        children,
        ..Desc::default()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tree::Tree;

    static FONT_BYTES: &[u8] =
        include_bytes!("../../../assets/fonts/JetBrainsMono-Regular.ttf");

    fn font() -> crate::fonts::Font {
        crate::fonts::Font::single(fontdue::Font::from_bytes(FONT_BYTES, fontdue::FontSettings::default()).unwrap())
    }

    fn style() -> MenuStyle {
        MenuStyle {
            background: [30, 30, 40, 255],
            foreground: [220, 220, 230, 255],
            disabled: [120, 120, 130, 255],
            hover: [60, 60, 80, 255],
            shortcut: [140, 140, 150, 255],
            border: [80, 80, 90, 255],
        }
    }

    fn items() -> Vec<MenuEntry> {
        vec![
            MenuItem::new("Copy", Some("⌘C"), true, "menu:copy").into(),
            MenuItem::new("Paste", Some("⌘V"), false, "menu:paste").into(),
        ]
    }

    fn menu_tree(at: (f32, f32)) -> Tree {
        let mut tree = Tree::new((400.0, 300.0));
        let f = font();
        tree.reconcile(Desc {
            children: vec![context_menu(
                items(),
                at,
                (400.0, 300.0),
                16.0,
                &f,
                &style(),
            )],
            ..Desc::default()
        });
        tree.flush_layout(&mut crate::fonts::FontRegistry::bundled(), 16.0);
        tree
    }

    #[test]
    fn menu_dispatches_enabled_items_and_swallows_the_rest() {
        let tree = menu_tree((100.0, 50.0));
        let menu = tree.find(CONTEXT_MENU_KEY).unwrap();
        let rect = tree.rect(menu).unwrap();
        assert_eq!((rect.x, rect.y), (100.0, 50.0));

        let row_h = (rect.h - 2.0 * 16.0 * 0.55) / 2.0;
        let first_row = (rect.x + rect.w / 2.0, rect.y + rect.h / 2.0 - row_h / 2.0);
        let hit = tree.hit_click(first_row.0, first_row.1).unwrap();
        assert_eq!(tree.key_of(hit), Some("menu:copy"));

        let second_row = (rect.x + rect.w / 2.0, rect.y + rect.h / 2.0 + row_h / 2.0);
        let hit = tree.hit_click(second_row.0, second_row.1).unwrap();
        assert_eq!(
            tree.key_of(hit),
            Some(CONTEXT_MENU_KEY),
            "disabled row still swallows the click via the container"
        );
    }

    #[test]
    fn menu_shifts_inside_the_window() {
        let tree = menu_tree((395.0, 295.0));
        let rect = tree.rect(tree.find(CONTEXT_MENU_KEY).unwrap()).unwrap();
        assert!(rect.x + rect.w <= 400.0, "clamped horizontally: {rect:?}");
        assert!(rect.y + rect.h <= 300.0, "clamped vertically: {rect:?}");
    }
}
