pub mod profiles;

use crate::tree::NodeId;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Axis {
    X,
    Y,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum ScrollAlign {
    #[default]
    Start,
    Nearest,
}

impl Axis {
    pub const BOTH: [Axis; 2] = [Axis::Y, Axis::X];
}

pub trait ScrollProfile: std::fmt::Debug + Send + Sync {
    fn land(&self, _state: &mut ScrollState, _max: f32) {}
    fn tick(&self, _state: &mut ScrollState, _delta: f32, _max: f32) {}
    fn step(&self, state: &mut ScrollState, dt: f32, max: f32);
}

#[derive(Debug, Clone, Copy, Default)]
pub struct ScrollState {
    pub position: f32,
    pub target: f32,
    pub velocity: f32,
    pub anchored: i64,
    pub reveal: bool,
    pub follow: Option<f32>,
    pub(crate) seek: Option<(NodeId, f32)>,
    idle: f32,
}

impl ScrollState {
    pub fn tick<P: ScrollProfile + ?Sized>(&mut self, profile: &P, delta: f32, max: f32) {
        self.idle = 0.0;
        self.reveal = true;
        self.seek = None;
        if self.follow.take().is_some() && delta < 0.0 {
            self.target = self.position;
        }
        profile.land(self, max);
        self.target = (self.target + delta).clamp(0.0, max);
        profile.tick(self, delta, max);
    }

    pub fn set_target(&mut self, pos: f32) {
        self.target = pos.max(0.0);
        self.velocity = 0.0;
        self.follow = None;
        self.seek = None;
    }

    pub(crate) fn seeking(&self) -> Option<(NodeId, f32)> {
        self.seek.filter(|_| !self.settled())
    }

    pub fn shown(&self) -> f32 {
        self.position.round()
    }

    pub fn settled(&self) -> bool {
        self.position == self.target && self.velocity == 0.0
    }

    pub fn step<P: ScrollProfile + ?Sized>(&mut self, profile: &P, dt: f32, max: f32) -> bool {
        let before = self.position;
        self.idle += dt;
        match self.follow {
            Some(tau) => {
                self.velocity = 0.0;
                self.chase(tau, dt);
            }
            None => profile.step(self, dt, max),
        }
        self.position != before
    }

    pub fn idle(&self) -> f32 {
        self.idle
    }

    pub fn glide_to_end(&mut self, tau: f32, end: f32, view: f32) {
        self.target = end;
        if self.position > end || end - self.position > view {
            self.position = end;
        }
        self.follow = Some(tau);
    }

    pub fn chase(&mut self, tau: f32, dt: f32) {
        let gap = self.target - self.position;
        let next = self.position + gap * (1.0 - (-dt / tau).exp());
        self.position = if gap.abs() < 0.5 || next == self.position { self.target } else { next };
    }
}

#[cfg(test)]
pub(crate) fn settle(state: &mut ScrollState, profile: &dyn ScrollProfile, max: f32) -> usize {
    let mut steps = 0;
    while !state.settled() {
        state.step(profile, 1.0 / 60.0, max);
        steps += 1;
        assert!(steps < 1000, "never settled");
    }
    steps
}

#[cfg(test)]
mod tests {
    #[test]
    fn a_wheel_tick_during_a_follow_glide_moves_from_where_the_box_is() {
        let notch = crate::scroll::profiles::Notch { rows: 1.0, tau: 0.05 };
        let mut state = ScrollState { position: 320.0, target: 400.0, follow: Some(0.06), ..ScrollState::default() };
        state.tick(&notch, -20.0, 400.0);
        assert_eq!(state.target, 300.0);
        assert_eq!(state.follow, None);
    }

    #[test]
    fn a_downward_wheel_tick_during_a_follow_glide_keeps_heading_for_the_end() {
        let notch = crate::scroll::profiles::Notch { rows: 1.0, tau: 0.05 };
        let mut state = ScrollState { position: 320.0, target: 400.0, follow: Some(0.06), ..ScrollState::default() };
        state.tick(&notch, 20.0, 400.0);
        assert_eq!(state.target, 400.0);
    }

    #[test]
    fn a_slow_glide_far_down_a_long_list_settles_on_its_target() {
        let profile = crate::scroll::profiles::Smooth { tau: 0.08, brake: 0.025 };
        let mut state = ScrollState { position: 439_400.0, target: 439_444.0, follow: Some(2.0), ..ScrollState::default() };
        let mut steps = 0;
        while !state.settled() {
            state.step(&profile, 0.001, 500_000.0);
            steps += 1;
            assert!(steps < 100_000, "never settled at {}", state.position);
        }
        assert_eq!(state.position, 439_444.0);
    }

    use super::profiles::Smooth;
    use super::*;

    #[test]
    fn ticks_clamp_but_follow_targets_may_lead_content_growth() {
        let smooth = Smooth {
            tau: 0.08,
            brake: 0.025,
        };
        let mut state = ScrollState::default();
        state.tick(&smooth, 300.0, 200.0);
        settle(&mut state, &smooth, 200.0);
        assert_eq!(state.position, 200.0);

        state.set_target(230.0);
        settle(&mut state, &smooth, 200.0);
        assert_eq!(state.position, 230.0, "follow may outrun a stale max");
    }
}
