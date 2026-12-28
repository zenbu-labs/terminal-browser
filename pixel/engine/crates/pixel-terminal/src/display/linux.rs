use std::collections::HashMap;
use std::os::unix::net::UnixStream;
use std::path::PathBuf;
use std::sync::mpsc;
use std::time::Duration;

use wayland_client::protocol::{wl_output, wl_registry};
use wayland_client::{Connection, Dispatch, Proxy, QueueHandle, WEnum, delegate_noop};
use wayland_protocols::xdg::xdg_output::zv1::client::{zxdg_output_manager_v1, zxdg_output_v1};
use x11rb::connection::Connection as _;
use x11rb::protocol::xproto::{AtomEnum, ConnectionExt};

use super::{Display, Rect};
use crate::terminal::SessionEnv;

const REPLY_WAIT: Duration = Duration::from_millis(250);

pub fn displays(env: &SessionEnv) -> Vec<Display> {
    let env = env.clone();
    let (reply, answer) = mpsc::sync_channel(1);
    let asked = std::thread::Builder::new().name("displays".into()).spawn(move || {
        let _ = reply.send(wayland(&env).or_else(|| x11(&env)).unwrap_or_default());
    });
    asked.ok().and_then(|_| answer.recv_timeout(REPLY_WAIT).ok()).unwrap_or_default()
}

pub fn only_window(_: Option<&str>) -> Option<Rect> {
    None
}

pub fn place(_: Option<&str>) -> Option<Rect> {
    None
}

fn x11(env: &SessionEnv) -> Option<Vec<Display>> {
    let name = env.var("DISPLAY").filter(|name| !name.is_empty())?;
    let (connection, screen) = x11rb::connect(Some(&name)).ok()?;
    let screen = &connection.setup().roots[screen];
    let resources = connection.get_property(false, screen.root, AtomEnum::RESOURCE_MANAGER, AtomEnum::STRING, 0, 1 << 16).ok()?.reply().ok()?;
    let scale = dpi(&String::from_utf8_lossy(&resources.value)).map_or(1.0, |dpi| dpi / 96.0);
    let bounds = Rect { x: 0.0, y: 0.0, width: f64::from(screen.width_in_pixels), height: f64::from(screen.height_in_pixels) };
    Some(vec![Display { bounds, scale, hz: 0.0 }])
}

fn dpi(resources: &str) -> Option<f64> {
    let value = resources.lines().find_map(|line| line.strip_prefix("Xft.dpi:"))?;
    value.trim().parse().ok().filter(|dpi| *dpi > 0.0)
}

#[derive(Default, Clone, Copy)]
struct Output {
    scale: i32,
    mode: Option<(i32, i32, i32)>,
    sideways: bool,
    position: (i32, i32),
    logical: Option<(i32, i32)>,
}

impl Output {
    fn display(&self) -> Option<Display> {
        let (width, height, refresh) = self.mode?;
        let (width, height) = if self.sideways { (height, width) } else { (width, height) };
        let whole = f64::from(self.scale.max(1));
        let (logical_width, logical_height) = self.logical.filter(|(width, height)| *width > 0 && *height > 0).map_or((f64::from(width) / whole, f64::from(height) / whole), |(width, height)| (f64::from(width), f64::from(height)));
        let bounds = Rect { x: f64::from(self.position.0), y: f64::from(self.position.1), width: logical_width, height: logical_height };
        Some(Display { bounds, scale: nearest_step(f64::from(width) / logical_width), hz: f64::from(refresh) / 1000.0 })
    }
}

fn nearest_step(scale: f64) -> f64 {
    (scale * 120.0).round() / 120.0
}

#[derive(Default)]
struct Outputs {
    found: HashMap<u32, Output>,
    bound: Vec<(u32, wl_output::WlOutput)>,
    manager: Option<zxdg_output_manager_v1::ZxdgOutputManagerV1>,
}

fn wayland(env: &SessionEnv) -> Option<Vec<Display>> {
    let name = env.var("WAYLAND_DISPLAY").filter(|name| !name.is_empty())?;
    let path = if name.starts_with('/') { PathBuf::from(name) } else { PathBuf::from(env.var("XDG_RUNTIME_DIR")?).join(name) };
    let connection = Connection::from_socket(UnixStream::connect(path).ok()?).ok()?;
    let mut queue = connection.new_event_queue::<Outputs>();
    let handle = queue.handle();
    connection.display().get_registry(&handle, ());
    let mut outputs = Outputs::default();
    queue.roundtrip(&mut outputs).ok()?;
    if let Some(manager) = &outputs.manager {
        for (id, output) in &outputs.bound {
            manager.get_xdg_output(output, &handle, *id);
        }
    }
    queue.roundtrip(&mut outputs).ok()?;
    let displays: Vec<Display> = outputs.bound.iter().filter_map(|(id, _)| outputs.found.get(id)?.display()).collect();
    (!displays.is_empty()).then_some(displays)
}

impl Dispatch<wl_registry::WlRegistry, ()> for Outputs {
    fn event(state: &mut Self, registry: &wl_registry::WlRegistry, event: wl_registry::Event, (): &(), _: &Connection, handle: &QueueHandle<Self>) {
        let wl_registry::Event::Global { name, interface, version } = event else { return };
        if interface == wl_output::WlOutput::interface().name {
            state.found.insert(name, Output::default());
            state.bound.push((name, registry.bind(name, version.min(2), handle, name)));
        } else if interface == zxdg_output_manager_v1::ZxdgOutputManagerV1::interface().name {
            state.manager = Some(registry.bind(name, version.min(2), handle, ()));
        }
    }
}

impl Dispatch<wl_output::WlOutput, u32> for Outputs {
    fn event(state: &mut Self, _: &wl_output::WlOutput, event: wl_output::Event, id: &u32, _: &Connection, _: &QueueHandle<Self>) {
        let output = state.found.entry(*id).or_default();
        match event {
            wl_output::Event::Scale { factor } => output.scale = factor,
            wl_output::Event::Mode { flags: WEnum::Value(flags), width, height, refresh } if flags.contains(wl_output::Mode::Current) => output.mode = Some((width, height, refresh)),
            wl_output::Event::Geometry { x, y, transform: WEnum::Value(transform), .. } => {
                output.position = (x, y);
                output.sideways = matches!(transform, wl_output::Transform::_90 | wl_output::Transform::_270 | wl_output::Transform::Flipped90 | wl_output::Transform::Flipped270);
            }
            _ => {}
        }
    }
}

impl Dispatch<zxdg_output_v1::ZxdgOutputV1, u32> for Outputs {
    fn event(state: &mut Self, _: &zxdg_output_v1::ZxdgOutputV1, event: zxdg_output_v1::Event, id: &u32, _: &Connection, _: &QueueHandle<Self>) {
        let output = state.found.entry(*id).or_default();
        match event {
            zxdg_output_v1::Event::LogicalPosition { x, y } => output.position = (x, y),
            zxdg_output_v1::Event::LogicalSize { width, height } => output.logical = Some((width, height)),
            _ => {}
        }
    }
}

delegate_noop!(Outputs: ignore zxdg_output_manager_v1::ZxdgOutputManagerV1);

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_dpi_setting_is_read_from_the_resources() {
        assert_eq!(dpi("Xcursor.size:\t48\nXft.dpi:\t192\nXft.antialias:\t1\n"), Some(192.0));
        assert_eq!(dpi("Xcursor.size:\t48\n"), None);
        assert_eq!(dpi("Xft.dpi:\t0\n"), None);
    }

    #[test]
    fn a_fractional_output_reports_its_exact_scale() {
        let output = Output { scale: 2, mode: Some((3840, 2160, 60_000)), logical: Some((3072, 1728)), ..Default::default() };
        assert_eq!(output.display().unwrap().scale, 1.25);
        assert_eq!(Output { logical: None, ..output }.display().unwrap().scale, 2.0);
    }

    #[test]
    fn a_turned_output_compares_matching_sides() {
        let output = Output { scale: 1, mode: Some((3840, 2160, 60_000)), sideways: true, logical: Some((1440, 2560)), ..Default::default() };
        assert_eq!(output.display().unwrap().scale, 1.5);
    }

    #[test]
    fn no_session_means_no_displays() {
        assert!(displays(&SessionEnv::of_session(HashMap::new())).is_empty());
    }
}
