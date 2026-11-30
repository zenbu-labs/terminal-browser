use std::path::PathBuf;
use std::sync::mpsc::{Sender, channel};
use std::sync::{Arc, Mutex, OnceLock};
use std::sync::atomic::{AtomicU64, Ordering};

use napi::bindgen_prelude::*;
use napi::{Env, JsObject};
use napi::Result;
use napi_derive::napi;
use serde_json::json;

#[derive(Default)]
pub struct VideoInbox(Mutex<Vec<pixel_video::Command>>);

impl VideoInbox {
    pub fn push(&self, command: pixel_video::Command) {
        self.0.lock().unwrap_or_else(|error| error.into_inner()).push(command);
    }

    pub fn take(&self) -> Vec<pixel_video::Command> {
        std::mem::take(&mut *self.0.lock().unwrap_or_else(|error| error.into_inner()))
    }
}

type Job = Box<dyn FnOnce() + Send>;

const WORKERS: usize = 2;

fn run(job: Job) {
    static QUEUE: OnceLock<Mutex<Sender<Job>>> = OnceLock::new();
    let queue = QUEUE.get_or_init(|| {
        let (send, receive) = channel::<Job>();
        let receive = Arc::new(Mutex::new(receive));
        for n in 0..WORKERS {
            let receive = receive.clone();
            let _ = std::thread::Builder::new().name(format!("pixel-video-{n}")).spawn(move || {
                loop {
                    let job = receive.lock().unwrap_or_else(|error| error.into_inner()).recv();
                    match job {
                        Ok(job) => job(),
                        Err(_) => break,
                    }
                }
            });
        }
        Mutex::new(send)
    });
    let _ = queue.lock().unwrap_or_else(|error| error.into_inner()).send(job);
}

type Resolve = Box<dyn FnOnce(Env) -> Result<String> + Send>;

fn spawn_promise(env: Env, work: impl FnOnce() -> std::result::Result<String, String> + Send + 'static) -> Result<JsObject> {
    let (deferred, promise) = env.create_deferred::<String, Resolve>()?;
    run(Box::new(move || match work() {
        Ok(json) => deferred.resolve(Box::new(move |_env| Ok(json))),
        Err(error) => deferred.reject(Error::from_reason(error)),
    }));
    Ok(promise)
}

pub fn stills_dir() -> PathBuf {
    std::env::temp_dir().join(format!("pixel-video-stills-{}", std::process::id()))
}

fn next_still_path() -> Result<PathBuf> {
    static NEXT: AtomicU64 = AtomicU64::new(1);
    let dir = stills_dir();
    std::fs::create_dir_all(&dir).map_err(|error| Error::from_reason(format!("{}: {error}", dir.display())))?;
    Ok(dir.join(format!("still-{}.png", NEXT.fetch_add(1, Ordering::Relaxed))))
}

#[napi(ts_return_type = "Promise<string>")]
pub fn video_still(env: Env, path: String, ms: f64, width: u32, height: u32, exact: bool) -> Result<JsObject> {
    let out = next_still_path()?;
    spawn_promise(env, move || {
        let still = pixel_video::still(&PathBuf::from(path), ms, width, height, exact)?;
        still.save_png(&out)?;
        Ok(json!({ "path": out, "width": still.width, "height": still.height }).to_string())
    })
}

#[napi(ts_return_type = "Promise<string>")]
pub fn video_info(env: Env, path: String) -> Result<JsObject> {
    spawn_promise(env, move || {
        let info = pixel_video::info(&PathBuf::from(path))?;
        Ok(json!({
            "durationMs": info.duration_ms,
            "width": info.width,
            "height": info.height,
            "frameRate": info.frame_rate,
            "hasAudio": info.has_audio,
            "rotation": info.rotation,
        })
        .to_string())
    })
}

#[napi]
pub fn remove_video_stills() {
    let _ = std::fs::remove_dir_all(stills_dir());
}
