use std::io;
use std::time::{Duration, Instant};

use super::{Engine, EngineEvent};
use crate::input::{KeyEvent, KeyKind};

pub const KEY_ACK_TIMEOUT: Duration = Duration::from_secs(1);

#[derive(Default)]
pub(super) struct KeyAck {
    next_token: u64,
    awaiting: Option<(u64, Instant)>,
    app_unresponsive: bool,
}

impl KeyAck {
    pub fn is_awaiting(&self) -> bool {
        self.awaiting.is_some()
    }

    pub fn deadline(&self) -> Option<Instant> {
        self.awaiting.map(|(_, deadline)| deadline)
    }
}

impl Engine {
    pub(super) fn forward_key(&mut self, view: usize, event: KeyEvent, out: &mut Vec<EngineEvent>) {
        let token = (event.kind != KeyKind::Release).then(|| self.await_ack());
        out.push(EngineEvent::Key { view, event, token });
    }

    pub(super) fn await_ack(&mut self) -> u64 {
        self.key_ack.next_token += 1;
        let token = self.key_ack.next_token;
        if !self.key_ack.app_unresponsive {
            self.key_ack.awaiting = Some((token, Instant::now() + KEY_ACK_TIMEOUT));
        }
        token
    }

    pub fn ack_key(&mut self, token: u64) {
        self.key_ack.app_unresponsive = false;
        if self.key_ack.awaiting.is_none_or(|(awaited, _)| awaited != token) {
            return;
        }
        self.key_ack.awaiting = None;
        let mut out = std::mem::take(&mut self.pending);
        if let Err(error) = self.replay_held_input(&mut out) {
            crate::logging::warn("engine", format!("replaying held input failed: {error}"));
        }
        self.pending = out;
    }

    pub(super) fn expire_key_ack(&mut self, out: &mut Vec<EngineEvent>) -> io::Result<()> {
        if self.key_ack.deadline().is_none_or(|deadline| Instant::now() < deadline) {
            return Ok(());
        }
        crate::logging::warn("engine", "the app did not acknowledge a key in time, routing input without waiting");
        self.key_ack.awaiting = None;
        self.key_ack.app_unresponsive = true;
        self.replay_held_input(out)
    }
}
