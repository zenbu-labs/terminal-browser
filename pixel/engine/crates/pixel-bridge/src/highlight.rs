use std::collections::HashMap;
use std::path::Path;
use std::sync::{OnceLock, RwLock};

use tree_sitter::Language;
use tree_sitter_highlight::{Highlight, HighlightConfiguration, HighlightEvent, Highlighter};
use tree_sitter_language::LanguageFn;

pub const CAPTURE_NAMES: &[&str] = &[
    "attribute",
    "comment",
    "constant",
    "constructor",
    "embedded",
    "escape",
    "function",
    "keyword",
    "number",
    "operator",
    "property",
    "punctuation",
    "string",
    "tag",
    "type",
    "variable",
];
type Configured = Result<HighlightConfiguration, String>;

struct Grammar {
    name: String,
    build: Box<dyn Fn() -> Configured + Send + Sync>,
    config: OnceLock<Option<HighlightConfiguration>>,
}

impl Grammar {
    fn config(&self) -> Option<&HighlightConfiguration> {
        self.config
            .get_or_init(|| match (self.build)() {
                Ok(mut config) => {
                    config.configure(CAPTURE_NAMES);
                    Some(config)
                }
                Err(e) => {
                    pixel_core::logging::error("highlight", format!("{}: {e}", self.name));
                    None
                }
            })
            .as_ref()
    }
}

type Registry = HashMap<String, &'static Grammar>;

fn register(
    registry: &mut Registry,
    name: &str,
    aliases: &[&str],
    build: impl Fn() -> Configured + Send + Sync + 'static,
) {
    let grammar: &'static Grammar = Box::leak(Box::new(Grammar {
        name: name.into(),
        build: Box::new(build),
        config: OnceLock::new(),
    }));
    for key in std::iter::once(&name).chain(aliases) {
        registry.insert(key.to_string(), grammar);
    }
}

fn registry() -> &'static RwLock<Registry> {
    static REGISTRY: OnceLock<RwLock<Registry>> = OnceLock::new();
    REGISTRY.get_or_init(|| {
        let mut registry = Registry::new();
        built_in(&mut registry);
        RwLock::new(registry)
    })
}

fn find(language: &str) -> Option<&'static HighlightConfiguration> {
    let grammar = *registry()
        .read()
        .unwrap()
        .get(&language.to_ascii_lowercase())?;
    grammar.config()
}

pub fn prepare() {
    std::thread::spawn(|| {
        for name in [
            "javascript",
            "typescript",
            "tsx",
            "rust",
            "python",
            "json",
            "bash",
        ] {
            find(name);
        }
    });
}

fn configure(
    name: &str,
    language: Language,
    highlights: &str,
    injections: &str,
    locals: &str,
) -> Configured {
    HighlightConfiguration::new(language, name, highlights, injections, locals)
        .map_err(|e| e.to_string())
}

fn built_in(registry: &mut Registry) {
    register(registry, "javascript", &["js", "jsx", "mjs", "cjs"], || {
        configure(
            "javascript",
            tree_sitter_javascript::LANGUAGE.into(),
            &format!(
                "{}\n{}",
                tree_sitter_javascript::HIGHLIGHT_QUERY,
                tree_sitter_javascript::JSX_HIGHLIGHT_QUERY
            ),
            tree_sitter_javascript::INJECTIONS_QUERY,
            tree_sitter_javascript::LOCALS_QUERY,
        )
    });
    register(registry, "typescript", &["ts"], || {
        configure(
            "typescript",
            tree_sitter_typescript::LANGUAGE_TYPESCRIPT.into(),
            &format!(
                "{}\n{}",
                tree_sitter_javascript::HIGHLIGHT_QUERY,
                tree_sitter_typescript::HIGHLIGHTS_QUERY
            ),
            "",
            tree_sitter_typescript::LOCALS_QUERY,
        )
    });
    register(registry, "tsx", &[], || {
        configure(
            "tsx",
            tree_sitter_typescript::LANGUAGE_TSX.into(),
            &format!(
                "{}\n{}\n{}",
                tree_sitter_javascript::HIGHLIGHT_QUERY,
                tree_sitter_javascript::JSX_HIGHLIGHT_QUERY,
                tree_sitter_typescript::HIGHLIGHTS_QUERY
            ),
            "",
            tree_sitter_typescript::LOCALS_QUERY,
        )
    });
    register(registry, "rust", &["rs"], || {
        configure(
            "rust",
            tree_sitter_rust::LANGUAGE.into(),
            tree_sitter_rust::HIGHLIGHTS_QUERY,
            tree_sitter_rust::INJECTIONS_QUERY,
            "",
        )
    });
    register(registry, "python", &["py"], || {
        configure(
            "python",
            tree_sitter_python::LANGUAGE.into(),
            tree_sitter_python::HIGHLIGHTS_QUERY,
            "",
            "",
        )
    });
    register(registry, "json", &["jsonc"], || {
        configure(
            "json",
            tree_sitter_json::LANGUAGE.into(),
            tree_sitter_json::HIGHLIGHTS_QUERY,
            "",
            "",
        )
    });
    register(registry, "bash", &["sh", "shell", "zsh"], || {
        configure(
            "bash",
            tree_sitter_bash::LANGUAGE.into(),
            tree_sitter_bash::HIGHLIGHT_QUERY,
            "",
            "",
        )
    });
}

#[derive(serde::Deserialize)]
struct Manifest {
    name: String,
    aliases: Vec<String>,
    symbol: String,
    library: String,
    highlights: String,
    injections: String,
    locals: String,
}

#[allow(unsafe_code)]
fn open(library: &Path, symbol: &str) -> Result<Language, String> {
    // SAFETY: the file is a tree-sitter parser listed by its own manifest. Its symbol is the
    // parser's entry point, and the library stays loaded for the life of the process.
    let language: Language = unsafe {
        let library = Box::leak(Box::new(
            libloading::Library::new(library).map_err(|e| e.to_string())?,
        ));
        let entry = library
            .get::<unsafe extern "C" fn() -> *const ()>(symbol.as_bytes())
            .map_err(|e| e.to_string())?;
        LanguageFn::from_raw(*entry).into()
    };
    let (abi, supported) = (
        language.abi_version(),
        tree_sitter::MIN_COMPATIBLE_LANGUAGE_VERSION..=tree_sitter::LANGUAGE_VERSION,
    );
    if !supported.contains(&abi) {
        // fixme: placeholder copy
        return Err(format!(
            "parser version {abi} is not supported, expected {} to {}",
            supported.start(),
            supported.end()
        ));
    }
    Ok(language)
}

#[cfg(feature = "napi")]
fn load(dir: &Path) -> Result<(), String> {
    let file = dir.join("language.json");
    let json = std::fs::read_to_string(&file).map_err(|e| format!("{}: {e}", file.display()))?;
    let manifests: Vec<Manifest> =
        serde_json::from_str(&json).map_err(|e| format!("{}: {e}", file.display()))?;
    for manifest in manifests {
        if registry().read().unwrap().contains_key(&manifest.name) {
            continue;
        }
        let library = dir.join(&manifest.library);
        std::fs::metadata(&library).map_err(|e| format!("{}: {e}", library.display()))?;
        let name = manifest.name.clone();
        let aliases = manifest.aliases.clone();
        let aliases: Vec<&str> = aliases.iter().map(String::as_str).collect();
        register(
            &mut registry().write().unwrap(),
            &name,
            &aliases,
            move || {
                configure(
                    &manifest.name,
                    open(&library, &manifest.symbol)?,
                    &manifest.highlights,
                    &manifest.injections,
                    &manifest.locals,
                )
            },
        );
    }
    Ok(())
}

#[cfg(feature = "napi")]
#[napi_derive::napi]
pub fn load_languages(dirs: Vec<String>) -> napi::Result<()> {
    dirs.iter()
        .try_for_each(|dir| load(Path::new(dir)))
        // fixme: placeholder copy
        .map_err(|e| napi::Error::from_reason(format!("can't load the highlight language {e}")))
}

#[cfg_attr(feature = "napi", napi_derive::napi(object))]
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HighlightSpan {
    pub start: u32,
    pub end: u32,
    pub capture: u32,
}

#[cfg_attr(feature = "napi", napi_derive::napi)]
pub fn highlight(source: String, language: String) -> Vec<HighlightSpan> {
    let Some(config) = find(&language) else {
        return Vec::new();
    };
    let mut highlighter = Highlighter::new();
    let Ok(events) = highlighter.highlight(config, source.as_bytes(), None, |lang| find(lang))
    else {
        return Vec::new();
    };
    let mut spans = Vec::new();
    let mut active: Vec<u32> = Vec::new();
    for event in events {
        match event {
            Ok(HighlightEvent::HighlightStart(Highlight(i))) => active.push(i as u32),
            Ok(HighlightEvent::HighlightEnd) => {
                active.pop();
            }
            Ok(HighlightEvent::Source { start, end }) => {
                if let Some(&capture) = active.last() {
                    spans.push(HighlightSpan {
                        start: start as u32,
                        end: end as u32,
                        capture,
                    });
                }
            }
            Err(_) => break,
        }
    }
    spans
}

#[cfg_attr(test, allow(dead_code))]
#[cfg_attr(feature = "napi", napi_derive::napi)]
pub fn highlight_captures() -> Vec<String> {
    CAPTURE_NAMES.iter().map(|s| s.to_string()).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn capture_of(source: &str, language: &str, token: &str) -> Option<&'static str> {
        let at = source.find(token).unwrap() as u32;
        let spans = highlight(source.into(), language.into());
        assert!(!spans.is_empty(), "no spans for {language}");
        spans
            .iter()
            .find(|s| s.start <= at && at < s.end)
            .map(|s| CAPTURE_NAMES[s.capture as usize])
    }

    #[test]
    fn highlights_common_tokens_per_language() {
        let rust = "fn main() { let s = \"hi\"; } // done";
        assert_eq!(capture_of(rust, "rust", "fn"), Some("keyword"));
        assert_eq!(capture_of(rust, "rust", "\"hi\""), Some("string"));
        assert_eq!(capture_of(rust, "rust", "// done"), Some("comment"));

        let ts = "const n: number = 42;";
        assert_eq!(capture_of(ts, "ts", "const"), Some("keyword"));
        assert_eq!(capture_of(ts, "ts", "number"), Some("type"));
        assert_eq!(capture_of(ts, "ts", "42"), Some("number"));

        let py = "def greet():\n    return 'hey'\n";
        assert_eq!(capture_of(py, "python", "def"), Some("keyword"));
        assert_eq!(capture_of(py, "python", "greet"), Some("function"));

        assert_eq!(capture_of("{\"a\": 1}", "json", "\"a\""), Some("string"));
        assert_eq!(capture_of("echo $HOME", "bash", "echo"), Some("function"));

        assert!(highlight("fn main() {}".into(), "brainfuck".into()).is_empty());
    }
}
