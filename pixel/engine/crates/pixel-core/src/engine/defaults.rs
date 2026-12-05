use std::io;
use std::time::{Duration, Instant};

use super::{Engine, EngineEvent};
use crate::backend::Event;

const ANSWER_DEADLINE: Duration = Duration::from_secs(1);

struct HeldDefault {
    token: u64,
    event: Event,
    deadline: Instant,
}

#[derive(Default)]
pub(super) struct Defaults {
    held: Option<HeldDefault>,
    next_token: u64,
    replaying: Option<bool>,
}

impl Defaults {
    pub fn deadline(&self) -> Option<Instant> {
        self.held.as_ref().map(|held| held.deadline)
    }

    pub fn is_held(&self) -> bool {
        self.held.is_some()
    }

    pub fn replaying(&self) -> Option<bool> {
        self.replaying
    }
}

impl Engine {
    pub(super) fn hold_default(&mut self, event: Event) -> u64 {
        let defaults = &mut self.defaults;
        defaults.next_token += 1;
        let token = defaults.next_token;
        defaults.held = Some(HeldDefault { token, event, deadline: Instant::now() + ANSWER_DEADLINE });
        token
    }

    pub fn resolve_event(&mut self, token: u64, prevented: bool) {
        if self.defaults.held.as_ref().is_none_or(|held| held.token != token) {
            return;
        }
        let mut out = std::mem::take(&mut self.pending);
        if let Err(error) = self.release_default(prevented, &mut out) {
            crate::logging::warn("engine", format!("running a default action failed: {error}"));
        }
        self.pending = out;
    }

    pub(super) fn expire_default(&mut self, out: &mut Vec<EngineEvent>) -> io::Result<()> {
        if self.defaults.deadline().is_some_and(|deadline| Instant::now() >= deadline) {
            crate::logging::warn("engine", "an event was not answered in time, running its default action");
            self.release_default(false, out)?;
        }
        Ok(())
    }

    fn release_default(&mut self, prevented: bool, out: &mut Vec<EngineEvent>) -> io::Result<()> {
        let Some(held) = self.defaults.held.take() else {
            return Ok(());
        };
        self.defaults.replaying = Some(prevented);
        let result = self.handle_event(held.event, out);
        self.defaults.replaying = None;
        result?;
        self.replay_held_input(out)
    }
}
