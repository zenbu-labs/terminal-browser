use pixel_core::backend::UNKNOWN_DISPLAY_SCALES;

use crate::terminal::SessionEnv;

#[cfg(target_os = "linux")]
mod linux;
#[cfg(target_os = "macos")]
mod macos;

#[cfg(target_os = "linux")]
use linux as system;
#[cfg(target_os = "macos")]
use macos as system;

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Display {
    pub bounds: Rect,
    pub scale: f64,
    pub hz: f64,
}

#[derive(Debug, Clone, PartialEq)]
pub enum DisplayScale {
    Fixed(f32),
    Unknown,
    OnThisMachine { tty: Option<String>, env: SessionEnv },
}

impl DisplayScale {
    pub fn of(env: &SessionEnv, tty: Option<String>, streamed: bool) -> Self {
        let set = env.var("PIXEL_DISPLAY_SCALE").and_then(|value| value.parse::<f32>().ok()).filter(|scale| scale.is_finite() && *scale > 0.0);
        let css_pixels = env.var("TERM_PROGRAM").as_deref() == Some("vscode") || env.var("VSCODE_INJECTION").is_some();
        let remote = streamed || ["SSH_CONNECTION", "SSH_CLIENT", "SSH_TTY"].iter().any(|key| env.var(key).is_some_and(|value| !value.is_empty()));
        match set {
            Some(scale) => Self::Fixed(scale),
            None if css_pixels => Self::Fixed(1.0),
            None if remote => Self::Unknown,
            None => Self::OnThisMachine { tty, env: env.clone() },
        }
    }

    pub fn all(&self) -> Vec<f32> {
        match self {
            Self::Fixed(scale) => vec![*scale],
            Self::Unknown => UNKNOWN_DISPLAY_SCALES.to_vec(),
            Self::OnThisMachine { env, .. } => {
                let scales = distinct_scales(&system::displays(env));
                if scales.is_empty() { vec![1.0] } else { scales }
            }
        }
    }

    pub fn of_window(&self) -> Option<f32> {
        match self {
            Self::Fixed(scale) => Some(*scale),
            Self::Unknown => None,
            Self::OnThisMachine { tty, env } => {
                let window = system::only_window(tty.as_deref())?;
                scale_at(&system::displays(env), window).map(|scale| scale as f32)
            }
        }
    }

    pub fn get(&self) -> Vec<f32> {
        match self {
            Self::Fixed(scale) => vec![*scale],
            Self::Unknown => UNKNOWN_DISPLAY_SCALES.to_vec(),
            Self::OnThisMachine { tty, env } => {
                let displays = system::displays(env);
                let scales = distinct_scales(&displays);
                if scales.is_empty() {
                    return vec![1.0];
                }
                if scales.len() == 1 {
                    return scales;
                }
                system::place(tty.as_deref()).and_then(|place| scale_at(&displays, place)).map_or(scales, |scale| vec![scale as f32])
            }
        }
    }
}

pub fn displays() -> Vec<Display> {
    system::displays(&SessionEnv::of_process())
}

pub fn current_scale() -> Option<f32> {
    DisplayScale::OnThisMachine { tty: None, env: SessionEnv::of_process() }.get().first().copied()
}

fn distinct_scales(displays: &[Display]) -> Vec<f32> {
    let mut scales: Vec<f32> = displays.iter().map(|display| display.scale as f32).collect();
    scales.sort_by(f32::total_cmp);
    scales.dedup_by(|a, b| (*a - *b).abs() < 0.001);
    scales
}

fn scale_at(displays: &[Display], place: Rect) -> Option<f64> {
    let overlap = |display: &Display| {
        let bounds = display.bounds;
        let width = (place.x + place.width).min(bounds.x + bounds.width) - place.x.max(bounds.x);
        let height = (place.y + place.height).min(bounds.y + bounds.height) - place.y.max(bounds.y);
        width.max(0.0) * height.max(0.0)
    };
    let (display, area) = displays.iter().map(|display| (display, overlap(display))).max_by(|a, b| a.1.total_cmp(&b.1))?;
    (area > 0.0).then_some(display.scale)
}

#[cfg(test)]
mod tests {
    use super::*;

    const LAPTOP: Display = Display { bounds: Rect { x: 0.0, y: 0.0, width: 1512.0, height: 982.0 }, scale: 2.0, hz: 120.0 };
    const MONITOR: Display = Display { bounds: Rect { x: 1512.0, y: 0.0, width: 2560.0, height: 1440.0 }, scale: 1.0, hz: 60.0 };

    fn env(vars: &[(&str, &str)]) -> SessionEnv {
        SessionEnv::of_session(vars.iter().map(|(key, value)| (key.to_string(), value.to_string())).collect())
    }

    fn of(vars: &[(&str, &str)]) -> DisplayScale {
        DisplayScale::of(&env(vars), None, false)
    }

    #[test]
    fn displays_that_agree_need_no_window() {
        assert_eq!(distinct_scales(&[LAPTOP]), [2.0]);
        assert_eq!(distinct_scales(&[MONITOR, MONITOR]), [1.0]);
        assert_eq!(distinct_scales(&[LAPTOP, MONITOR, LAPTOP]), [1.0, 2.0]);
        assert!(distinct_scales(&[]).is_empty());
    }

    #[test]
    fn a_window_takes_the_scale_of_the_display_it_covers_most() {
        let at = |x: f64| scale_at(&[LAPTOP, MONITOR], Rect { x, y: 100.0, width: 800.0, height: 600.0 });
        assert_eq!(at(100.0), Some(2.0));
        assert_eq!(at(1000.0), Some(2.0));
        assert_eq!(at(1300.0), Some(1.0));
        assert_eq!(at(9000.0), None);
    }

    #[test]
    fn a_set_scale_wins_over_everything() {
        assert_eq!(of(&[("PIXEL_DISPLAY_SCALE", "1.5"), ("SSH_TTY", "/dev/pts/0"), ("TERM_PROGRAM", "vscode")]), DisplayScale::Fixed(1.5));
        assert_eq!(of(&[("PIXEL_DISPLAY_SCALE", "0"), ("SSH_TTY", "/dev/pts/0")]), DisplayScale::Unknown);
    }

    #[test]
    fn a_terminal_on_another_machine_could_be_at_either_scale() {
        assert_eq!(of(&[("SSH_CONNECTION", "a 1 b 22")]).get(), [1.0, 2.0]);
        assert_eq!(DisplayScale::of(&env(&[]), None, true), DisplayScale::Unknown);
    }

    #[test]
    fn a_terminal_that_counts_css_pixels_is_at_one() {
        assert_eq!(of(&[("TERM_PROGRAM", "vscode")]), DisplayScale::Fixed(1.0));
    }
}
