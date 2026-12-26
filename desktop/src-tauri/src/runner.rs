//! "Run AI on this computer": the desktop app keeps Totem's runner going
//! (`runner/totem-runner.ts`, its types stripped by build.rs and bundled into this
//! app as plain JavaScript) so the
//! owner's Totem can start Claude Code or Codex here. docs/agent-hosts.md.
//!
//! The runner is a Node script, so this needs Node 22 or later on the computer
//! (Claude Code and Codex mostly bring it anyway). A Mac app starts with almost
//! no PATH, so the login shell's PATH is read once and given to the runner: it is
//! where `node`, `claude` and `codex` live.
//!
//! The page drives it with cancelled `totem-desktop://runner/…` navigations
//! (`pair?server=&code=&name=`, `on`, `off`, `forget`, `access?max=`) and hears
//! back through `window.__TOTEM_DESKTOP__.runner` plus a `totem-desktop-runner`
//! event, like the updater. The runner's stdin is this app: when the app quits
//! or dies the pipe closes and the runner stops, agents and all. Each request
//! carries the key the app gave the page (`k=`, `asked_by_page`).

use std::{
    io::{BufRead, BufReader},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::Mutex,
    time::Duration,
};

use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use crypto_box::aead::{rand_core::RngCore, OsRng};
use serde::Serialize;
use tauri::{AppHandle, Manager, Url};

/// The runner as this build ships it.
const RUNNER_SOURCE: &str = include_str!(concat!(env!("OUT_DIR"), "/totem-runner.mjs"));
const NODE_MAJOR: u32 = 22;

#[derive(Serialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    /// off · starting · connecting · online · offline · unpaired · removed ·
    /// replaced · no-node · error. The runner's own states pass through.
    pub state: String,
    pub detail: String,
    /// The owner switched it on (kept in desktop.json).
    pub enabled: bool,
    pub paired: bool,
    /// The id Totem gave this computer when it was paired (not a secret).
    pub host_id: String,
    pub node: String,
}

#[derive(Default)]
pub struct Runner {
    inner: Mutex<Inner>,
    /// One start at a time: a switch flicked while the app launches would otherwise
    /// start two runners on one pairing, which knock each other off.
    starting: Mutex<()>,
}

#[derive(Default)]
struct Inner {
    child: Option<Child>,
    status: Status,
    /// Bumped on every start and stop, so a reader thread of an older child
    /// never reports or restarts over a newer one.
    generation: u64,
    path: Option<String>,
    node: Option<PathBuf>,
}

fn dir(app: &AppHandle) -> PathBuf {
    app.path().app_config_dir().unwrap_or_else(|_| PathBuf::from(".")).join("runner")
}
fn config_path(app: &AppHandle) -> PathBuf { dir(app).join("config.json") }
fn script_path(app: &AppHandle) -> PathBuf { dir(app).join("totem-runner.mjs") }

/// Writes this build's runner beside its config, if what is there differs.
fn install_script(app: &AppHandle) -> Result<PathBuf, String> {
    let path = script_path(app);
    std::fs::create_dir_all(dir(app)).map_err(|e| e.to_string())?;
    if std::fs::read_to_string(&path).ok().as_deref() != Some(RUNNER_SOURCE) {
        std::fs::write(&path, RUNNER_SOURCE).map_err(|e| e.to_string())?;
    }
    Ok(path)
}

fn read_config(app: &AppHandle) -> Option<serde_json::Value> {
    std::fs::read_to_string(config_path(app)).ok().and_then(|t| serde_json::from_str::<serde_json::Value>(&t).ok())
}

/// Whether the runner's config holds a pairing (it never shows the token here).
fn paired(app: &AppHandle) -> bool {
    read_config(app).map(|v| v.get("token").and_then(|t| t.as_str()).is_some_and(|t| t.len() >= 20)).unwrap_or(false)
}

fn host_id(app: &AppHandle) -> String {
    read_config(app).and_then(|v| v.get("hostId").and_then(|t| t.as_str()).map(str::to_string)).unwrap_or_default()
}

/// The PATH a login shell has, where the CLIs are. Read once; a GUI app's own is bare.
fn shell_path() -> String {
    let own = std::env::var("PATH").unwrap_or_default();
    if cfg!(windows) {
        return own;
    }
    let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".into());
    // Interactive too (-i), so a PATH set in .zshrc (nvm, fnm) counts. Its output is
    // read between markers: an rc file may print its own lines.
    let child = Command::new(&shell)
        .args(["-i", "-l", "-c", "printf '__TOTEM_PATH__%s__TOTEM_PATH__' \"$PATH\""])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn();
    let Ok(mut child) = child else { return own };
    // A login shell that hangs (a prompt in .zprofile) must not hold the app.
    for _ in 0..50 {
        if let Ok(Some(_)) = child.try_wait() {
            break;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    if child.try_wait().ok().flatten().is_none() {
        let _ = child.kill();
        return own;
    }
    let mut out = String::new();
    if let Some(mut stdout) = child.stdout.take() {
        let _ = std::io::Read::read_to_string(&mut stdout, &mut out);
    }
    match between_markers(&out) {
        Some(found) if !found.is_empty() => merge_paths(found, &own),
        _ => own,
    }
}

pub(crate) fn between_markers(out: &str) -> Option<&str> {
    const MARK: &str = "__TOTEM_PATH__";
    let start = out.find(MARK)? + MARK.len();
    let end = out[start..].find(MARK)? + start;
    Some(out[start..end].trim())
}

pub(crate) fn merge_paths(first: &str, second: &str) -> String {
    let sep = if cfg!(windows) { ';' } else { ':' };
    let mut seen = Vec::new();
    for part in first.split(sep).chain(second.split(sep)) {
        if !part.is_empty() && !seen.iter().any(|p: &&str| *p == part) {
            seen.push(part);
        }
    }
    seen.join(&sep.to_string())
}

/// `v22.11.0` → 22.
pub(crate) fn node_major(version: &str) -> Option<u32> {
    version.trim().trim_start_matches('v').split('.').next()?.parse().ok()
}

/// Node 22 or later on `path`, or in the places installers put it.
fn find_node(path: &str) -> Option<(PathBuf, String)> {
    let sep = if cfg!(windows) { ';' } else { ':' };
    let exe = if cfg!(windows) { "node.exe" } else { "node" };
    let mut candidates: Vec<PathBuf> = path.split(sep).filter(|p| !p.is_empty()).map(|p| Path::new(p).join(exe)).collect();
    if !cfg!(windows) {
        for p in ["/opt/homebrew/bin/node", "/usr/local/bin/node", "/usr/bin/node"] {
            candidates.push(PathBuf::from(p));
        }
    }
    for c in candidates {
        if !c.is_file() {
            continue;
        }
        let Some(version) = version_of(&c) else { continue };
        if node_major(&version).is_some_and(|m| m >= NODE_MAJOR) {
            return Some((c, version));
        }
    }
    None
}

/// `node --version`, given three seconds: a broken install must not hold the app.
fn version_of(node: &Path) -> Option<String> {
    let mut child = Command::new(node).arg("--version").stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn().ok()?;
    for _ in 0..30 {
        if let Ok(Some(_)) = child.try_wait() {
            let mut out = String::new();
            std::io::Read::read_to_string(&mut child.stdout.take()?, &mut out).ok()?;
            return Some(out.trim().to_string());
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    let _ = child.kill();
    let _ = child.wait();
    None
}

/// The runner's state line: `STATE {"status":"online","detail":"…"}`.
pub(crate) fn parse_state(line: &str) -> Option<(String, String)> {
    let json = line.strip_prefix("STATE ")?;
    let v: serde_json::Value = serde_json::from_str(json).ok()?;
    let status = v.get("status")?.as_str()?.chars().take(40).collect::<String>();
    let detail = v.get("detail").and_then(|d| d.as_str()).unwrap_or("").chars().take(300).collect::<String>();
    Some((status, detail))
}

impl Runner {
    pub fn status(&self) -> Status { self.inner.lock().unwrap().status.clone() }

    fn set(&self, app: &AppHandle, f: impl FnOnce(&mut Status)) {
        let status = {
            let mut inner = self.inner.lock().unwrap();
            f(&mut inner.status);
            inner.status.clone()
        };
        push(app, &status);
    }

    /// PATH and Node, found once. Looked up outside the lock: the login shell can take
    /// seconds, and the page's status read takes the same lock.
    fn env(&self) -> (String, Option<PathBuf>, String) {
        let (path, node, version) = {
            let inner = self.inner.lock().unwrap();
            (inner.path.clone(), inner.node.clone(), inner.status.node.clone())
        };
        let path = match path {
            Some(p) => p,
            None => {
                let p = shell_path();
                self.inner.lock().unwrap().path = Some(p.clone());
                p
            }
        };
        if node.is_some() {
            return (path, node, version);
        }
        match find_node(&path) {
            Some((node, version)) => {
                let mut inner = self.inner.lock().unwrap();
                inner.node = Some(node.clone());
                inner.status.node = version.clone();
                (path, Some(node), version)
            }
            None => (path, None, version),
        }
    }
}

/// Tells the page (if it is Totem's own) how the runner is.
fn push(app: &AppHandle, status: &Status) {
    let Some(window) = app.get_webview_window(crate::MAIN) else { return };
    let json = serde_json::to_string(status).unwrap_or_else(|_| "null".into());
    let _ = window.eval(&format!(
        "(() => {{ const d = window.__TOTEM_DESKTOP__; if (!d) return; d.runner = {json}; window.dispatchEvent(new Event('totem-desktop-runner')) }})()"
    ));
}

/// The script a page gets when it loads: the state as it is now.
pub fn status_script(app: &AppHandle) -> String {
    let status = app.state::<Runner>().status();
    let json = serde_json::to_string(&status).unwrap_or_else(|_| "null".into());
    format!("(() => {{ const d = window.__TOTEM_DESKTOP__; if (!d) return; d.runner = {json}; window.dispatchEvent(new Event('totem-desktop-runner')) }})()")
}

/// At launch: start it if the owner switched it on.
pub fn init(app: &AppHandle, enabled: bool) {
    let runner = app.state::<Runner>();
    runner.set(app, |s| {
        s.enabled = enabled;
        s.paired = paired(app);
        s.host_id = host_id(app);
        s.state = if enabled { "starting".into() } else { "off".into() };
    });
    if enabled {
        let app = app.clone();
        std::thread::spawn(move || start(&app));
    }
}

fn start(app: &AppHandle) {
    let runner = app.state::<Runner>();
    let _one = runner.starting.lock().unwrap();
    // Switched off while this waited its turn: stay off.
    if !runner.status().enabled {
        return;
    }
    stop_child(&runner);
    if !paired(app) {
        runner.set(app, |s| { s.paired = false; s.state = "unpaired".into(); s.detail = "Pair this computer from Settings → Providers → Computers.".into() });
        return;
    }
    let script = match install_script(app) {
        Ok(p) => p,
        Err(e) => return runner.set(app, |s| { s.state = "error".into(); s.detail = format!("Could not write the runner: {e}") }),
    };
    let (path, node, _) = runner.env();
    let Some(node) = node else {
        return runner.set(app, |s| {
            s.state = "no-node".into();
            s.detail = format!("Running AI here needs Node {NODE_MAJOR} or later (nodejs.org). Install it, then switch this off and on.");
        });
    };
    let mut cmd = Command::new(&node);
    cmd.arg(&script)
        .arg("run")
        .arg("--config")
        .arg(config_path(app))
        .env("PATH", &path)
        .env("TOTEM_RUNNER_STATE_LINES", "1")
        .env("TOTEM_RUNNER_PARENT_STDIN", "1")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(e) => return runner.set(app, |s| { s.state = "error".into(); s.detail = format!("Could not start the runner: {e}") }),
    };
    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    let generation = {
        let mut inner = runner.inner.lock().unwrap();
        inner.generation += 1;
        inner.child = Some(child);
        inner.generation
    };
    let id = host_id(app);
    runner.set(app, |s| { s.state = "connecting".into(); s.detail = String::new(); s.paired = true; s.host_id = id });
    if let Some(err) = stderr {
        std::thread::spawn(move || {
            for line in BufReader::new(err).lines().map_while(Result::ok) {
                eprintln!("totem-runner: {line}");
            }
        });
    }
    let app = app.clone();
    std::thread::spawn(move || {
        if let Some(out) = stdout {
            for line in BufReader::new(out).lines().map_while(Result::ok) {
                if let Some((state, detail)) = parse_state(&line) {
                    let runner = app.state::<Runner>();
                    if runner.inner.lock().unwrap().generation != generation {
                        return;
                    }
                    runner.set(&app, |s| { s.state = state; s.detail = detail });
                }
            }
        }
        // Its output ended: it exited. Started again unless it was stopped on purpose,
        // or told it is no longer paired (pairing again starts it).
        let runner = app.state::<Runner>();
        let again = {
            let mut inner = runner.inner.lock().unwrap();
            if inner.generation != generation {
                return;
            }
            if let Some(mut child) = inner.child.take() {
                let _ = child.wait();
            }
            // Not when the server removed it, or another runner took the pairing over:
            // starting again would only knock that one off in turn.
            inner.status.enabled && !matches!(inner.status.state.as_str(), "removed" | "unpaired" | "replaced")
        };
        if again {
            runner.set(&app, |s| { s.state = "starting".into(); s.detail = "The runner stopped; starting it again.".into() });
            std::thread::sleep(Duration::from_secs(5));
            if runner.inner.lock().unwrap().generation == generation && runner.status().enabled {
                start(&app);
            }
        }
    });
}

fn stop_child(runner: &Runner) {
    let mut inner = runner.inner.lock().unwrap();
    inner.generation += 1;
    if let Some(mut child) = inner.child.take() {
        // Closing its stdin is how it is asked to stop (it stops its agents first).
        drop(child.stdin.take());
        std::thread::spawn(move || {
            for _ in 0..30 {
                if let Ok(Some(_)) = child.try_wait() {
                    return;
                }
                std::thread::sleep(Duration::from_millis(100));
            }
            let _ = child.kill();
            let _ = child.wait();
        });
    }
}

/// The app is quitting.
pub fn shutdown(app: &AppHandle) { stop_child(&app.state::<Runner>()); }

/// A new key for the server's page, made each time the window is built.
pub fn page_key() -> String {
    let mut bytes = [0u8; 32];
    OsRng.fill_bytes(&mut bytes);
    URL_SAFE_NO_PAD.encode(bytes)
}

/// Whether a `totem-desktop://runner/…` navigation carries the page's key.
pub fn asked_by_page(url: &Url, key: &str) -> bool {
    url.query_pairs().any(|(k, v)| k == "k" && v == key)
}

/// A `totem-desktop://runner/…` navigation from the server's page.
pub fn action(app: &AppHandle, url: &Url, server: Option<&Url>, save_enabled: impl Fn(bool) + Send + 'static) {
    let path = url.path().to_string();
    let query: Vec<(String, String)> = url.query_pairs().map(|(k, v)| (k.into_owned(), v.into_owned())).collect();
    let get = move |k: &str| query.iter().find(|(key, _)| key == k).map(|(_, v)| v.clone()).unwrap_or_default();
    let app = app.clone();
    let server = server.cloned();
    std::thread::spawn(move || {
        let runner = app.state::<Runner>();
        match path.as_str() {
            "/pair" => {
                // The address the runner connects to: the page's own server unless it named another.
                let address = Some(get("server")).filter(|s| !s.is_empty()).or_else(|| server.map(|s| s.origin().ascii_serialization())).unwrap_or_default();
                let code = get("code");
                let name = get("name");
                if address.is_empty() || code.is_empty() {
                    return;
                }
                runner.set(&app, |s| { s.state = "pairing".into(); s.detail = String::new() });
                let script = match install_script(&app) {
                    Ok(p) => p,
                    Err(e) => return runner.set(&app, |s| { s.state = "error".into(); s.detail = e }),
                };
                let (path, node, _) = runner.env();
                let Some(node) = node else {
                    return runner.set(&app, |s| { s.state = "no-node".into(); s.detail = format!("Running AI here needs Node {NODE_MAJOR} or later (nodejs.org).") });
                };
                let mut cmd = Command::new(&node);
                cmd.arg(&script).arg("pair").arg(&address).arg(&code).arg("--config").arg(config_path(&app)).env("PATH", &path).stdin(Stdio::null());
                if !name.is_empty() {
                    cmd.arg("--name").arg(&name);
                }
                #[cfg(windows)]
                {
                    use std::os::windows::process::CommandExt;
                    cmd.creation_flags(0x0800_0000);
                }
                match cmd.output() {
                    Ok(out) if out.status.success() => {
                        save_enabled(true);
                        runner.set(&app, |s| { s.enabled = true; s.paired = true });
                        start(&app);
                    }
                    Ok(out) => {
                        let text = String::from_utf8_lossy(&out.stderr).trim().replace("Pairing failed: ", "");
                        runner.set(&app, |s| { s.state = "error".into(); s.detail = text.chars().take(300).collect() });
                    }
                    Err(e) => runner.set(&app, |s| { s.state = "error".into(); s.detail = e.to_string() }),
                }
            }
            "/on" => {
                save_enabled(true);
                runner.set(&app, |s| { s.enabled = true; s.state = "starting".into() });
                start(&app);
            }
            "/off" => {
                save_enabled(false);
                // Off first, then wait out any start in progress (it sees `enabled` and stops).
                runner.set(&app, |s| { s.enabled = false; s.state = "off".into(); s.detail = String::new() });
                let _one = runner.starting.lock().unwrap();
                stop_child(&runner);
                // A start that was already past its check said "connecting": off is the truth.
                runner.set(&app, |s| { s.state = "off".into(); s.detail = String::new() });
            }
            "/access" => {
                let max = get("max");
                if !["supervised", "edits", "auto", "full"].contains(&max.as_str()) {
                    return;
                }
                let (path, node, _) = runner.env();
                let (Ok(script), Some(node)) = (install_script(&app), node) else { return };
                let _ = Command::new(&node).arg(&script).arg("set").arg("max-access").arg(&max).arg("--config").arg(config_path(&app)).env("PATH", &path).stdin(Stdio::null()).output();
                // A running runner reads its settings when it connects: start it again.
                if runner.status().enabled {
                    start(&app);
                }
            }
            "/forget" => {
                save_enabled(false);
                runner.set(&app, |s| s.enabled = false);
                let _one = runner.starting.lock().unwrap();
                stop_child(&runner);
                let (path, node, _) = runner.env();
                if let (Ok(script), Some(node)) = (install_script(&app), node) {
                    let _ = Command::new(&node).arg(&script).arg("unpair").arg("--config").arg(config_path(&app)).env("PATH", &path).stdin(Stdio::null()).output();
                }
                runner.set(&app, |s| { s.enabled = false; s.paired = false; s.host_id = String::new(); s.state = "off".into(); s.detail = String::new() });
            }
            _ => {}
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_state_lines() {
        assert_eq!(parse_state(r#"STATE {"status":"online","detail":"http://x"}"#), Some(("online".into(), "http://x".into())));
        assert_eq!(parse_state(r#"STATE {"status":"off"}"#), Some(("off".into(), String::new())));
        assert_eq!(parse_state("connected to x"), None);
        assert_eq!(parse_state("STATE not json"), None);
    }

    #[test]
    fn takes_requests_only_with_the_pages_key() {
        let key = page_key();
        assert_ne!(key, page_key());
        let asked = |url: &str| asked_by_page(&Url::parse(url).unwrap(), &key);
        assert!(asked(&format!("totem-desktop://runner/pair?code=1&server=x&k={key}")));
        assert!(!asked("totem-desktop://runner/pair?code=1&server=x"));
        assert!(!asked("totem-desktop://runner/off?k="));
        assert!(!asked("totem-desktop://runner/access?max=full&k=guess"));
    }

    #[test]
    fn reads_the_path_between_markers() {
        assert_eq!(between_markers("Welcome!\n__TOTEM_PATH__/a:/b__TOTEM_PATH__"), Some("/a:/b"));
        assert_eq!(between_markers("no markers"), None);
    }

    #[test]
    fn reads_node_versions() {
        assert_eq!(node_major("v22.11.0\n"), Some(22));
        assert_eq!(node_major("v18.0.0"), Some(18));
        assert_eq!(node_major("nope"), None);
    }

    #[test]
    fn merges_paths_without_repeats() {
        let sep = if cfg!(windows) { ";" } else { ":" };
        let a = ["/opt/homebrew/bin", "/usr/bin"].join(sep);
        let b = ["/usr/bin", "/bin"].join(sep);
        assert_eq!(merge_paths(&a, &b), ["/opt/homebrew/bin", "/usr/bin", "/bin"].join(sep));
    }

    #[test]
    fn bundles_the_runner() {
        assert!(RUNNER_SOURCE.contains("export const RUNNER_VERSION"));
        assert!(RUNNER_SOURCE.contains("TOTEM_RUNNER_PARENT_STDIN"));
    }
}
