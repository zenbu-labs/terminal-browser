use std::collections::{HashMap, VecDeque};
use std::io;
use std::sync::mpsc::{Receiver, Sender, channel};
use std::sync::{Arc, Mutex};

const READY_BYTES_PER_SIZE: usize = 20 << 20;
const MOST_READY_PER_SIZE: usize = 10;
const SIZES_KEPT: usize = 8;
const SMALLEST_CLASS: usize = 64 * 1024;

pub(super) struct ShmPool {
    ready: Arc<Mutex<HashMap<usize, VecDeque<Region>>>>,
    wanted: Option<Sender<(usize, usize)>>,
    refill: Option<std::thread::JoinHandle<()>>,
}

pub(super) struct Region {
    pub name: String,
    ptr: usize,
    len: usize,
    _fd: rustix::fd::OwnedFd,
}

impl Region {
    #[allow(unsafe_code)]
    pub fn bytes(&mut self) -> &mut [u8] {
        unsafe { std::slice::from_raw_parts_mut(self.ptr as *mut u8, self.len) }
    }
}

impl Drop for Region {
    #[allow(unsafe_code)]
    fn drop(&mut self) {
        unsafe {
            let _ = rustix::mm::munmap(self.ptr as *mut std::ffi::c_void, self.len);
        }
    }
}

impl ShmPool {
    pub(super) fn new(prefix: String) -> Self {
        let ready = Arc::new(Mutex::new(HashMap::new()));
        let (wanted, requests) = channel();
        let filled = ready.clone();
        let refill = std::thread::Builder::new().name("shm-pool".into()).spawn(move || refill(prefix, requests, filled)).ok();
        Self { ready, wanted: Some(wanted), refill }
    }

    pub(super) fn has_ready(&self, len: usize) -> bool {
        let class = len.next_power_of_two().max(SMALLEST_CLASS);
        self.ready.lock().ok().is_some_and(|ready| ready.get(&class).is_some_and(|r| !r.is_empty()))
    }

    pub(super) fn take(&self, len: usize) -> Option<Region> {
        let class = len.next_power_of_two().max(SMALLEST_CLASS);
        let region = self.ready.lock().ok()?.get_mut(&class).and_then(VecDeque::pop_front);
        if let Some(wanted) = &self.wanted {
            let _ = wanted.send((class, len));
        }
        region
    }
}

impl Drop for ShmPool {
    fn drop(&mut self) {
        drop(self.wanted.take());
        if let Some(refill) = self.refill.take() {
            let _ = refill.join();
        }
        if let Ok(mut ready) = self.ready.lock() {
            for region in ready.drain().flat_map(|(_, regions)| regions) {
                let _ = rustix::shm::unlink(&region.name);
            }
        }
    }
}

fn refill(prefix: String, requests: Receiver<(usize, usize)>, ready: Arc<Mutex<HashMap<usize, VecDeque<Region>>>>) {
    let mut seq = 0u64;
    let mut recent: VecDeque<usize> = VecDeque::new();
    while let Ok((len, used)) = requests.recv() {
        recent.retain(|&l| l != len);
        recent.push_back(len);
        if recent.len() > SIZES_KEPT {
            let dropped = recent.pop_front();
            if let (Some(dropped), Ok(mut ready)) = (dropped, ready.lock()) {
                for region in ready.remove(&dropped).into_iter().flatten() {
                    let _ = rustix::shm::unlink(&region.name);
                }
            }
        }
        let wanted = ready_per_size(len);
        loop {
            let have = ready.lock().map(|r| r.get(&len).map_or(0, VecDeque::len)).unwrap_or(wanted);
            if have >= wanted {
                break;
            }
            seq += 1;
            let Ok(region) = create(&format!("{prefix}-p{seq}"), len, used) else { break };
            match ready.lock() {
                Ok(mut ready) => ready.entry(len).or_default().push_back(region),
                Err(_) => return,
            }
        }
    }
}

fn ready_per_size(class: usize) -> usize {
    (READY_BYTES_PER_SIZE / class).clamp(1, MOST_READY_PER_SIZE)
}

#[allow(unsafe_code)]
fn create(name: &str, len: usize, used: usize) -> io::Result<Region> {
    let fd = rustix::shm::open(
        name,
        rustix::shm::OFlags::CREATE | rustix::shm::OFlags::EXCL | rustix::shm::OFlags::RDWR,
        rustix::fs::Mode::RUSR | rustix::fs::Mode::WUSR,
    )?;
    rustix::fs::ftruncate(&fd, len as u64)?;
    let ptr = unsafe {
        rustix::mm::mmap(std::ptr::null_mut(), len, rustix::mm::ProtFlags::READ | rustix::mm::ProtFlags::WRITE, rustix::mm::MapFlags::SHARED, &fd, 0)?
    };
    let mut region = Region { name: name.to_string(), ptr: ptr as usize, len, _fd: fd };
    for page in region.bytes()[..used.min(len)].chunks_mut(4096) {
        page[0] = 0;
    }
    Ok(region)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dropping_the_pool_right_after_asking_for_regions_leaves_no_shared_memory_behind() {
        let prefix = format!("/px-pool-test-{}", std::process::id());
        let pool = ShmPool::new(prefix.clone());
        pool.take(SMALLEST_CLASS);
        pool.take(SMALLEST_CLASS * 4);
        drop(pool);
        let left: Vec<String> = (1..=2 * MOST_READY_PER_SIZE as u64)
            .map(|seq| format!("{prefix}-p{seq}"))
            .filter(|name| rustix::shm::open(name.as_str(), rustix::shm::OFlags::RDONLY, rustix::fs::Mode::empty()).is_ok())
            .collect();
        assert_eq!(left, Vec::<String>::new());
    }

    #[test]
    fn small_sizes_keep_ten_regions_ready_and_frame_sized_ones_keep_one() {
        assert_eq!(ready_per_size(SMALLEST_CLASS), 10);
        assert_eq!(ready_per_size(2 << 20), 10);
        assert_eq!(ready_per_size(4 << 20), 5);
        assert_eq!(ready_per_size(8 << 20), 2);
        assert_eq!(ready_per_size(16 << 20), 1);
        assert_eq!(ready_per_size(64 << 20), 1);
    }

    #[test]
    fn a_frame_sized_request_leaves_one_region_ready() {
        let pool = ShmPool::new(format!("/px-pool-frame-{}", std::process::id()));
        let class = 16 << 20;
        pool.take(class);
        let started = std::time::Instant::now();
        while !pool.has_ready(class) {
            assert!(started.elapsed() < std::time::Duration::from_secs(5), "the pool never made a region");
            std::thread::yield_now();
        }
        std::thread::sleep(std::time::Duration::from_millis(50));
        assert_eq!(pool.ready.lock().unwrap()[&class].len(), 1);
    }
}
