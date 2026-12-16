// used for importing cookies on macos
#![allow(unsafe_code, clippy::undocumented_unsafe_blocks, non_upper_case_globals)]

use std::ffi::c_void;
use std::ptr;

type CFTypeRef = *const c_void;

const UTF8: u32 = 0x0800_0100;
const SUCCESS: i32 = 0;

#[link(name = "CoreFoundation", kind = "framework")]
unsafe extern "C" {
    static kCFTypeDictionaryKeyCallBacks: u8;
    static kCFTypeDictionaryValueCallBacks: u8;
    static kCFBooleanTrue: CFTypeRef;
    fn CFStringCreateWithBytes(alloc: CFTypeRef, bytes: *const u8, len: isize, encoding: u32, external: u8) -> CFTypeRef;
    fn CFDictionaryCreate(
        alloc: CFTypeRef,
        keys: *const CFTypeRef,
        values: *const CFTypeRef,
        count: isize,
        key_callbacks: *const c_void,
        value_callbacks: *const c_void,
    ) -> CFTypeRef;
    fn CFDataGetBytePtr(data: CFTypeRef) -> *const u8;
    fn CFDataGetLength(data: CFTypeRef) -> isize;
    fn CFRelease(cf: CFTypeRef);
}

#[link(name = "Security", kind = "framework")]
unsafe extern "C" {
    static kSecClass: CFTypeRef;
    static kSecClassGenericPassword: CFTypeRef;
    static kSecAttrService: CFTypeRef;
    static kSecAttrAccount: CFTypeRef;
    static kSecReturnData: CFTypeRef;
    static kSecMatchLimit: CFTypeRef;
    static kSecMatchLimitOne: CFTypeRef;
    fn SecItemCopyMatching(query: CFTypeRef, result: *mut CFTypeRef) -> i32;
}

struct Owned(CFTypeRef);

impl Drop for Owned {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe { CFRelease(self.0) };
        }
    }
}

fn cf_string(text: &str) -> Owned {
    Owned(unsafe { CFStringCreateWithBytes(ptr::null(), text.as_ptr(), text.len() as isize, UTF8, 0) })
}


pub fn generic_password(service: &str, account: &str) -> Result<Vec<u8>, i32> {
    let service = cf_string(service);
    let account = cf_string(account);
    let keys = unsafe { [kSecClass, kSecAttrService, kSecAttrAccount, kSecReturnData, kSecMatchLimit] };
    let values = unsafe { [kSecClassGenericPassword, service.0, account.0, kCFBooleanTrue, kSecMatchLimitOne] };
    let query = Owned(unsafe {
        CFDictionaryCreate(
            ptr::null(),
            keys.as_ptr(),
            values.as_ptr(),
            keys.len() as isize,
            (&raw const kCFTypeDictionaryKeyCallBacks).cast(),
            (&raw const kCFTypeDictionaryValueCallBacks).cast(),
        )
    });
    let mut result: CFTypeRef = ptr::null();
    let status = unsafe { SecItemCopyMatching(query.0, &mut result) };
    let data = Owned(result);
    if status != SUCCESS {
        return Err(status);
    }
    if data.0.is_null() {
        return Ok(Vec::new());
    }
    let bytes = unsafe {
        std::slice::from_raw_parts(CFDataGetBytePtr(data.0), CFDataGetLength(data.0) as usize)
    };
    Ok(bytes.to_vec())
}
