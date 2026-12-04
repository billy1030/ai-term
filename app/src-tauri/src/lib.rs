use std::net::TcpStream;
use std::path::PathBuf;
use std::process::{Child, Command};
use std::sync::Mutex;
use tauri::Manager;

struct BackendProcess(Mutex<Option<Child>>);

fn backend_is_running() -> bool {
    TcpStream::connect("127.0.0.1:18765").is_ok()
}

fn find_standalone_backend() -> Option<(PathBuf, PathBuf)> {
    let exe = std::env::current_exe().ok()?;
    let dir = exe.parent()?.to_path_buf();
    let bin_name = if cfg!(target_os = "windows") {
        "aiterm-backend.exe"
    } else {
        "aiterm-backend"
    };
    let candidate = dir.join(bin_name);
    if candidate.is_file() {
        return Some((candidate, dir));
    }
    None
}

fn find_dev_backend_python() -> Option<(PathBuf, PathBuf)> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(cwd) = std::env::current_dir() {
        candidates.push(cwd.clone());
        if let Some(p) = cwd.parent() {
            candidates.push(p.to_path_buf());
            if let Some(p2) = p.parent() {
                candidates.push(p2.to_path_buf());
            }
        }
    }
    if let Ok(exe) = std::env::current_exe() {
        let mut cur = exe.parent().map(|p| p.to_path_buf());
        for _ in 0..5 {
            if let Some(dir) = cur {
                candidates.push(dir.clone());
                cur = dir.parent().map(|p| p.to_path_buf());
            }
        }
    }

    for base in candidates {
        let backend_dir = base.join("backend");
        let win_py = backend_dir.join(".venv").join("Scripts").join("python.exe");
        if win_py.is_file() {
            return Some((win_py, backend_dir));
        }
        let unix_py = backend_dir.join(".venv").join("bin").join("python");
        if unix_py.is_file() {
            return Some((unix_py, backend_dir));
        }
    }
    None
}

fn spawn_backend() -> Option<Child> {
    if backend_is_running() {
        return None;
    }

    let mut cmd = if let Some((backend_exe, work_dir)) = find_standalone_backend() {
        let mut c = Command::new(backend_exe);
        c.current_dir(work_dir);
        c
    } else if let Some((python_exe, backend_dir)) = find_dev_backend_python() {
        let mut c = Command::new(python_exe);
        c.args(["-m", "aiterm"]).current_dir(backend_dir);
        c
    } else {
        return None;
    };

    cmd.env("AITERM_HOST", "127.0.0.1")
        .env("AITERM_PORT", "18765");

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    cmd.spawn().ok()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let child = spawn_backend();

    tauri::Builder::default()
        .manage(BackendProcess(Mutex::new(child)))
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::Destroyed = event {
                let state = window.state::<BackendProcess>();
                if let Ok(mut guard) = state.0.lock() {
                    if let Some(mut proc) = guard.take() {
                        let _ = proc.kill();
                    }
                };
            }
        })
        .run(tauri::generate_context!())
        .expect("error while running AI Term Tauri application");
}
