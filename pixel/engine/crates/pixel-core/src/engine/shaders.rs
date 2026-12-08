use std::time::Instant;

use super::{Engine, EngineEvent};
use crate::surfaces::Rect;
use crate::tree::NodeId;

impl Engine {
    pub(super) fn shaders_running(&self) -> bool {
        self.comp.active_views().into_iter().any(|view| self.comp.views[view].shaders_running)
    }

    pub(super) fn tick_shaders(&mut self) {
        let now = Instant::now();
        for index in self.comp.active_views() {
            let view = &mut self.comp.views[index];
            if !view.shaders {
                view.shaders_running = false;
                continue;
            }
            let (width, height) = view.size;
            let mut ended = Vec::new();
            let mut damage = Vec::new();
            let mut running = false;
            std::sync::Arc::make_mut(&mut view.scene.root).shader_runs_mut(&mut |run| {
                if run.ended {
                    return;
                }
                if let Some(start) = run.start {
                    run.t = now.saturating_duration_since(start).as_secs_f32() * 1000.0;
                }
                let frame = run.frame();
                let finished = frame.ended();
                if finished {
                    ended.push((run.node, run.id.clone()));
                }
                let empty = run.region.w <= 0.0 || run.region.h <= 0.0;
                if run.start.is_none() || !run.program.0.is_animated() || (empty && !finished && frame.duration().is_none()) {
                    return;
                }
                if finished {
                    run.ended = true;
                } else {
                    running = true;
                    return;
                }
                let r = run.region;
                let (x, y) = (r.x.max(0.0), r.y.max(0.0));
                damage.push(Rect { x: x as u32, y: y as u32, w: (r.x + r.w - x).max(0.0) as u32, h: (r.y + r.h - y).max(0.0) as u32 }.clamped(width, height));
            });
            view.shaders_running = running;
            view.shader_pass |= running;
            for rect in damage.into_iter().filter(|r| !r.is_empty()) {
                view.add_damage(rect);
            }
            for (node, shader) in ended {
                let node = NodeId::from_bits(node);
                if view.tree.end_shader(node, &shader) {
                    let key = view.tree.key_of(node).map(str::to_string);
                    self.pending.push(EngineEvent::ShaderEnd { view: index, node, key, shader });
                }
            }
        }
    }
}
