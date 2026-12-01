use std::fs::{DirBuilder, OpenOptions};
use std::io::{BufWriter, Read};
use std::os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt, PermissionsExt};
use std::path::{Path, PathBuf};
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

static STILLS: OnceLock<std::result::Result<PathBuf, String>> = OnceLock::new();

fn stills_dir() -> std::result::Result<&'static Path, String> {
    let dir = STILLS.get_or_init(|| {
        let dir = std::env::temp_dir().join(format!("pixel-video-stills-{}", random_name()?));
        create_private_dir(&dir)?;
        Ok(dir)
    });
    dir.as_deref().map_err(Clone::clone)
}

fn random_name() -> std::result::Result<String, String> {
    let mut bytes = [0u8; 16];
    std::fs::File::open("/dev/urandom").and_then(|mut random| random.read_exact(&mut bytes)).map_err(|error| error.to_string())?;
    Ok(bytes.iter().map(|byte| format!("{byte:02x}")).collect())
}

fn create_private_dir(dir: &Path) -> std::result::Result<(), String> {
    let describe = |error: std::io::Error| format!("{}: {error}", dir.display());
    DirBuilder::new().mode(0o700).create(dir).map_err(describe)?;
    let folder = std::fs::symlink_metadata(dir).map_err(describe)?;
    let owned = folder.uid() == rustix::process::geteuid().as_raw();
    if !folder.is_dir() || !owned || folder.permissions().mode() & 0o077 != 0 {
        // fixme: placeholder copy
        return Err(format!("{} is not a private folder owned by this user", dir.display()));
    }
    Ok(())
}

fn save_still(still: &pixel_video::Still) -> std::result::Result<PathBuf, String> {
    static NEXT: AtomicU64 = AtomicU64::new(1);
    let path = stills_dir()?.join(format!("still-{}.png", NEXT.fetch_add(1, Ordering::Relaxed)));
    let file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(&path)
        .map_err(|error| format!("{}: {error}", path.display()))?;
    still.write_png(BufWriter::new(file))?;
    Ok(path)
}

#[napi(ts_return_type = "Promise<string>")]
pub fn video_still(env: Env, path: String, ms: f64, width: u32, height: u32, exact: bool) -> Result<JsObject> {
    spawn_promise(env, move || {
        let still = pixel_video::still(&PathBuf::from(path), ms, width, height, exact)?;
        let out = save_still(&still)?;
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
    if let Some(Ok(dir)) = STILLS.get() {
        let _ = std::fs::remove_dir_all(dir);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stills_go_in_a_private_folder_with_an_unguessable_name() {
        let still = pixel_video::Still { width: 2, height: 2, bgra: vec![255; 16] };
        let path = save_still(&still).unwrap();
        let dir = path.parent().unwrap();
        let folder = std::fs::symlink_metadata(dir).unwrap();
        assert_eq!(folder.permissions().mode() & 0o777, 0o700);
        assert_eq!(folder.uid(), rustix::process::geteuid().as_raw());
        assert!(!dir.to_string_lossy().contains(&std::process::id().to_string()), "{}", dir.display());
        assert_eq!(std::fs::metadata(&path).unwrap().permissions().mode() & 0o777, 0o600);
        assert_eq!(save_still(&still).unwrap().parent(), Some(dir));
    }

    #[test]
    fn a_folder_that_already_exists_is_refused() {
        let existing = std::env::temp_dir().join(format!("pixel-video-stills-test-{}", std::process::id()));
        std::fs::create_dir_all(&existing).unwrap();
        let refused = create_private_dir(&existing);
        std::fs::remove_dir_all(&existing).unwrap();
        assert!(refused.is_err());
    }
}
