use napi_derive::napi;
use pixel_terminal::display;

#[napi(object)]
pub struct Display {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub hz: f64,
    pub scale: f64,
}

#[napi]
pub fn active_displays() -> Vec<Display> {
    display::displays()
        .into_iter()
        .map(|display::Display { bounds, scale, hz }| Display { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height, hz, scale })
        .collect()
}

#[napi]
pub fn display_scale() -> Option<f64> {
    display::current_scale().map(f64::from)
}
