use std::env;
use std::fs;
use std::path::PathBuf;

fn fnv1a_64(bytes: &[u8]) -> u64 {
    let mut hash: u64 = 0xcbf29ce484222325;
    for &b in bytes {
        hash ^= b as u64;
        hash = hash.wrapping_mul(0x100000001b3);
    }
    hash
}

fn main() {
    println!("cargo:rustc-check-cfg=cfg(embedded_backend)");

    let profile = env::var("PROFILE").unwrap_or_default();
    let target_os = env::var("CARGO_CFG_TARGET_OS").unwrap_or_default();
    let bin_name = if target_os == "windows" {
        "aiterm-backend.exe"
    } else {
        "aiterm-backend"
    };

    let manifest_dir = PathBuf::from(env::var("CARGO_MANIFEST_DIR").unwrap());
    let backend_path = manifest_dir
        .join("..")
        .join("..")
        .join("backend")
        .join("dist")
        .join(bin_name);

    println!("cargo:rerun-if-changed={}", backend_path.display());

    if profile == "release" && backend_path.is_file() {
        let data = fs::read(&backend_path).expect("failed to read backend binary for embedding");
        let hash = fnv1a_64(&data);
        let resolved = fs::canonicalize(&backend_path).unwrap_or(backend_path);
        let clean_path = resolved
            .to_string_lossy()
            .trim_start_matches(r"\\?\")
            .to_string();
        println!("cargo:rustc-cfg=embedded_backend");
        println!("cargo:rustc-env=AITERM_BACKEND_PATH={}", clean_path);
        println!("cargo:rustc-env=AITERM_BACKEND_HASH={:016x}", hash);
    }

    tauri_build::build()
}
