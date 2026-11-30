use serde::{Deserialize, Serialize};

use crate::Status;

#[derive(Debug, Serialize, Deserialize)]
pub struct Request {
    pub seq: u64,
    #[serde(flatten)]
    pub op: Op,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "camelCase")]
pub enum Op {
    Playing { on: bool },
    Seek { ms: f64, exact: bool },
    Rate { rate: f64 },
    Volume { volume: f64 },
    Muted { muted: bool },
    Size { size: Option<(u32, u32)> },
    Release { memory: u64, slot: usize },
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Reply {
    Status { seq: u64, status: Status },
    Memory { id: u64, path: String, slot_bytes: usize },
    Frame { slot: usize, width: u32, height: u32, stride: usize },
}

pub const SLOTS: usize = 2;
