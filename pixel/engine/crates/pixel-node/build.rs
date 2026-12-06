fn main() {
    napi_build::setup();
    // Test binaries link the napi registrations too; node provides those symbols at load time.
    match std::env::var("CARGO_CFG_TARGET_OS").as_deref() {
        Ok("macos") => println!("cargo:rustc-link-arg=-Wl,-undefined,dynamic_lookup"),
        // Linux has no dynamic_lookup: leave them unresolved and bind lazily so tests that never call napi still load.
        // Debug only, so the released addon keeps its eager binding.
        Ok("linux") if std::env::var("PROFILE").as_deref() == Ok("debug") => {
            println!("cargo:rustc-link-arg=-Wl,--unresolved-symbols=ignore-all");
            println!("cargo:rustc-link-arg=-Wl,-z,lazy");
        }
        _ => {}
    }
}
