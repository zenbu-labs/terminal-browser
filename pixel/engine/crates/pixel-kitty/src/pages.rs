use std::ops::{Deref, DerefMut};

#[derive(Debug, Default)]
pub(super) struct Pages {
    ptr: usize,
    len: usize,
}

impl Pages {
    #[allow(unsafe_code)]
    pub fn zeroed(len: usize) -> Self {
        if len == 0 {
            return Self::default();
        }
        let flags = rustix::mm::ProtFlags::READ | rustix::mm::ProtFlags::WRITE;
        let ptr = unsafe { rustix::mm::mmap_anonymous(std::ptr::null_mut(), len, flags, rustix::mm::MapFlags::PRIVATE) }.expect("memory for a stripe");
        Self { ptr: ptr as usize, len }
    }

    #[allow(unsafe_code)]
    pub fn pixels(&self) -> &[u32] {
        if self.len == 0 { &[] } else { unsafe { std::slice::from_raw_parts(self.ptr as *const u32, self.len / 4) } }
    }

    #[allow(unsafe_code)]
    pub fn pixels_mut(&mut self) -> &mut [u32] {
        if self.len == 0 { &mut [] } else { unsafe { std::slice::from_raw_parts_mut(self.ptr as *mut u32, self.len / 4) } }
    }
}

impl Deref for Pages {
    type Target = [u8];

    #[allow(unsafe_code)]
    fn deref(&self) -> &[u8] {
        if self.len == 0 { &[] } else { unsafe { std::slice::from_raw_parts(self.ptr as *const u8, self.len) } }
    }
}

impl DerefMut for Pages {
    #[allow(unsafe_code)]
    fn deref_mut(&mut self) -> &mut [u8] {
        if self.len == 0 { &mut [] } else { unsafe { std::slice::from_raw_parts_mut(self.ptr as *mut u8, self.len) } }
    }
}

impl Drop for Pages {
    #[allow(unsafe_code)]
    fn drop(&mut self) {
        if self.len > 0 {
            let _ = unsafe { rustix::mm::munmap(self.ptr as *mut std::ffi::c_void, self.len) };
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pages_start_zeroed_and_keep_what_is_written() {
        let mut pages = Pages::zeroed(70_000);
        assert!(pages.len() == 70_000 && pages.iter().all(|&byte| byte == 0));
        pages[69_999] = 7;
        assert_eq!(pages[69_999], 7);
        assert!(Pages::default().is_empty() && Pages::zeroed(0).is_empty());
    }
}
