#[cfg(target_os = "linux")]
mod backend;

#[cfg(target_os = "linux")]
fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    std::process::exit(backend::serve::serve(&args));
}

#[cfg(not(target_os = "linux"))]
fn main() {}
