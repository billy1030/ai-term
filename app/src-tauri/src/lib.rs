use std::fs;
use std::io::Write;
use std::net::{SocketAddr, TcpStream};
use std::path::PathBuf;
use std::process::{Child, Command};
use std::sync::Mutex;
use std::thread;
use std::time::Duration;
use tauri::Manager;

#[cfg(embedded_backend)]
static EMBEDDED_BACKEND: &[u8] = include_bytes!(env!("AITERM_BACKEND_PATH"));
#[cfg(embedded_backend)]
static EMBEDDED_BACKEND_HASH: &str = env!("AITERM_BACKEND_HASH");

struct BackendProcess(Mutex<Option<Child>>);

fn cache_base_dir() -> PathBuf {
    let root = if cfg!(target_os = "windows") {
        std::env::var_os("LOCALAPPDATA")
            .map(PathBuf::from)
            .unwrap_or_else(std::env::temp_dir)
    } else {
        std::env::var_os("XDG_CACHE_HOME")
            .map(PathBuf::from)
            .or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".cache")))
            .unwrap_or_else(std::env::temp_dir)
    };
    root.join("ai-term")
}

fn log_launcher(msg: &str) {
    let dir = cache_base_dir();
    let _ = fs::create_dir_all(&dir);
    if let Ok(mut f) = fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(dir.join("launcher.log"))
    {
        let _ = writeln!(f, "{}", msg);
    }
}

fn backend_is_running() -> bool {
    let addr: SocketAddr = "127.0.0.1:18765".parse().unwrap();
    TcpStream::connect_timeout(&addr, Duration::from_millis(250)).is_ok()
}

fn current_exe_dir() -> Option<PathBuf> {
    std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|d| d.to_path_buf()))
}

fn find_standalone_backend() -> Option<(PathBuf, PathBuf)> {
    let dir = current_exe_dir()?;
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

#[cfg(embedded_backend)]
fn extract_embedded_backend() -> Option<(PathBuf, PathBuf)> {
    let work_dir = current_exe_dir().or_else(|| std::env::current_dir().ok())?;
    let bin_dir = cache_base_dir().join("bin");
    if let Err(e) = fs::create_dir_all(&bin_dir) {
        log_launcher(&format!("Failed to create bin_dir: {}", e));
        return None;
    }

    let ext = if cfg!(target_os = "windows") {
        ".exe"
    } else {
        ""
    };
    let target_name = format!("aiterm-backend-{}{}", EMBEDDED_BACKEND_HASH, ext);
    let target_path = bin_dir.join(&target_name);

    let needs_write = match fs::metadata(&target_path) {
        Ok(meta) => meta.len() != EMBEDDED_BACKEND.len() as u64,
        Err(_) => true,
    };

    if needs_write {
        let tmp_path = bin_dir.join(format!("{}.tmp", target_name));
        if let Err(e) = fs::write(&tmp_path, EMBEDDED_BACKEND) {
            log_launcher(&format!("Failed to write embedded backend tmp: {}", e));
            return None;
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(&tmp_path, fs::Permissions::from_mode(0o755));
        }
        let _ = fs::remove_file(&target_path);
        if let Err(e) = fs::rename(&tmp_path, &target_path) {
            log_launcher(&format!("Failed to rename embedded backend: {}", e));
            return None;
        }

        // Best-effort cleanup of older cached backend binaries
        if let Ok(entries) = fs::read_dir(&bin_dir) {
            for entry in entries.flatten() {
                let name = entry.file_name();
                let name_str = name.to_string_lossy();
                if name_str.starts_with("aiterm-backend-") && name_str != target_name {
                    let _ = fs::remove_file(entry.path());
                }
            }
        }
    }

    Some((target_path, work_dir))
}

#[cfg(not(embedded_backend))]
fn extract_embedded_backend() -> Option<(PathBuf, PathBuf)> {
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

fn spawn_with_retry(mut cmd: Command) -> Option<Child> {
    // On Windows, real-time antivirus (Defender) can briefly lock a freshly extracted .exe
    // with ERROR_SHARING_VIOLATION (os error 32) or ERROR_ACCESS_DENIED (os error 5).
    for attempt in 1..=10 {
        match cmd.spawn() {
            Ok(child) => return Some(child),
            Err(e) => {
                log_launcher(&format!("Spawn attempt {}/10 failed: {}", attempt, e));
                thread::sleep(Duration::from_millis(400));
            }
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
        c.current_dir(&work_dir);
        let cfg = work_dir.join("config.toml");
        if cfg.is_file() {
            c.env("AITERM_CONFIG_FILE", cfg);
        }
        c
    } else if let Some((backend_exe, work_dir)) = extract_embedded_backend() {
        let mut c = Command::new(backend_exe);
        c.current_dir(&work_dir);
        let cfg = work_dir.join("config.toml");
        if cfg.is_file() {
            c.env("AITERM_CONFIG_FILE", cfg);
        }
        c
    } else if let Some((python_exe, backend_dir)) = find_dev_backend_python() {
        let mut c = Command::new(python_exe);
        c.args(["-m", "aiterm"]).current_dir(backend_dir);
        c
    } else {
        log_launcher("No backend executable or dev venv found.");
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

    spawn_with_retry(cmd)
}

fn terminate_backend(mut proc: Child) {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        let pid = proc.id().to_string();
        let _ = Command::new("taskkill")
            .args(["/F", "/T", "/PID", &pid])
            .creation_flags(CREATE_NO_WINDOW)
            .output();
    }
    let _ = proc.kill();
}

fn default_downloads_dir() -> Option<PathBuf> {
    let home = std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from)?;
    let downloads = home.join("Downloads");
    if downloads.is_dir() {
        Some(downloads)
    } else if home.is_dir() {
        Some(home)
    } else {
        None
    }
}

#[tauri::command]
async fn save_markdown_file(
    default_name: String,
    content: String,
) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut dialog = rfd::FileDialog::new()
            .set_file_name(&default_name)
            .add_filter("Markdown", &["md"])
            .add_filter("All Files", &["*"]);
        if let Some(dir) = default_downloads_dir() {
            dialog = dialog.set_directory(dir);
        }
        match dialog.save_file() {
            Some(path) => {
                fs::write(&path, content.as_bytes())
                    .map_err(|e| format!("Failed to save file: {}", e))?;
                Ok(Some(path.to_string_lossy().to_string()))
            }
            None => Ok(None),
        }
    })
    .await
    .map_err(|e| format!("Dialog task failed: {}", e))?
}

#[tauri::command]
async fn pick_save_path(default_name: String) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut dialog = rfd::FileDialog::new()
            .set_file_name(&default_name)
            .add_filter("All Files", &["*"]);
        if default_name.to_lowercase().ends_with(".zip") {
            dialog = dialog.add_filter("AI-Term Backup", &["zip"]);
        }
        if let Some(dir) = default_downloads_dir() {
            dialog = dialog.set_directory(dir);
        }
        Ok(dialog
            .save_file()
            .map(|p| p.to_string_lossy().to_string()))
    })
    .await
    .map_err(|e| format!("Dialog task failed: {}", e))?
}

#[tauri::command]
async fn pick_open_zip_path() -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut dialog = rfd::FileDialog::new()
            .add_filter("AI-Term Backup", &["zip"])
            .add_filter("All Files", &["*"]);
        if let Some(dir) = default_downloads_dir() {
            dialog = dialog.set_directory(dir);
        }
        Ok(dialog
            .pick_file()
            .map(|p| p.to_string_lossy().to_string()))
    })
    .await
    .map_err(|e| format!("Dialog task failed: {}", e))?
}

#[tauri::command]
async fn pick_open_markdown_file() -> Result<Option<(String, String)>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut dialog = rfd::FileDialog::new()
            .add_filter("Markdown", &["md", "markdown", "txt"])
            .add_filter("All Files", &["*"]);
        if let Some(dir) = default_downloads_dir() {
            dialog = dialog.set_directory(dir);
        }
        match dialog.pick_file() {
            Some(path) => {
                let content = fs::read_to_string(&path)
                    .map_err(|e| format!("Failed to read file: {}", e))?;
                let name = path
                    .file_name()
                    .map(|n| n.to_string_lossy().to_string())
                    .unwrap_or_else(|| "imported.md".to_string());
                Ok(Some((name, content)))
            }
            None => Ok(None),
        }
    })
    .await
    .map_err(|e| format!("Dialog task failed: {}", e))?
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let child = spawn_backend();

    tauri::Builder::default()
        .manage(BackendProcess(Mutex::new(child)))
        .setup(|app| {
            if let Some(window) = app.get_webview_window("main") {
                if let Ok(Some(monitor)) = window.current_monitor() {
                    let scale = monitor.scale_factor();
                    let mon_w = (monitor.size().width as f64) / scale;
                    let mon_h = (monitor.size().height as f64) / scale;
                    let target_w = (mon_w * 0.88).clamp(960.0, 1280.0);
                    let target_h = (mon_h * 0.86).clamp(600.0, 820.0);
                    let _ = window.set_size(tauri::Size::Logical(tauri::LogicalSize::new(
                        target_w, target_h,
                    )));
                }
                let _ = window.center();
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            save_markdown_file,
            pick_save_path,
            pick_open_zip_path,
            pick_open_markdown_file
        ])
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::Destroyed = event {
                let state = window.state::<BackendProcess>();
                if let Ok(mut guard) = state.0.lock() {
                    if let Some(proc) = guard.take() {
                        terminate_backend(proc);
                    }
                };
            }
        })
        .run(tauri::generate_context!())
        .expect("error while running AI Term Tauri application");
}
