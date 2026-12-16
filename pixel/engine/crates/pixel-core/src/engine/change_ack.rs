use std::time::{Duration, Instant};

use super::Engine;

pub const CHANGE_ACK_TIMEOUT: Duration = Duration::from_millis(100);

#[derive(Default)]
pub(super) struct ChangeAck {
    latest_token: u64,
    paint_held_until: Option<Instant>,
    app_slow: bool,
}

impl ChangeAck {
    pub fn deadline(&self) -> Option<Instant> {
        self.paint_held_until
    }
}

impl Engine {
    pub(super) fn hold_paint_for_change(&mut self) -> u64 {
        let ack = &mut self.change_ack;
        ack.latest_token += 1;
        if !ack.app_slow && ack.paint_held_until.is_none() {
            ack.paint_held_until = Some(Instant::now() + CHANGE_ACK_TIMEOUT);
        }
        ack.latest_token
    }

    pub fn ack_change(&mut self, token: u64) {
        let ack = &mut self.change_ack;
        ack.app_slow = false;
        if token == ack.latest_token {
            ack.paint_held_until = None;
        }
    }

    pub(super) fn expire_change_ack(&mut self) {
        if self.change_ack.deadline().is_none_or(|deadline| Instant::now() < deadline) {
            return;
        }
        // fixme: placeholder copy
        crate::logging::warn("engine", "the app did not acknowledge an input change in time, painting without waiting");
        self.change_ack.paint_held_until = None;
        self.change_ack.app_slow = true;
    }
}
