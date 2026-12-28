// HZ OS 0.1 native companion — tracked processes launched by the runtime.
// HZ OS can only list, read logs from and terminate processes it started itself.
use crate::util::{now_ms, ApiErr, ApiResult};
use crate::json;
use crate::json::Value;
use std::collections::BTreeMap;
use std::io::Read;
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

const MAX_LOG_CHARS: usize = 32_000;

#[derive(Default)]
pub struct LogBuf {
    pub text: String,
    pub truncated: bool,
}

pub struct ProcessInfo {
    pub id: String,
    pub pid: u32,
    pub app_id: String,
    pub name: String,
    pub started_at: u64,
    pub running: bool,
    pub exit_code: Option<i32>,
    pub stdout: Arc<Mutex<LogBuf>>,
    pub stderr: Arc<Mutex<LogBuf>>,
}

struct Inner {
    next_id: u64,
    items: BTreeMap<String, ProcessInfo>,
}

#[derive(Clone)]
pub struct ProcessRegistry {
    inner: Arc<Mutex<Inner>>,
}

fn read_stream<R: Read + Send + 'static>(mut reader: R, buf: Arc<Mutex<LogBuf>>) {
    thread::spawn(move || {
        let mut chunk = [0u8; 4096];
        loop {
            match reader.read(&mut chunk) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    let text = String::from_utf8_lossy(&chunk[..n]).to_string();
                    if let Ok(mut guard) = buf.lock() {
                        if guard.text.chars().count() < MAX_LOG_CHARS {
                            let remaining = MAX_LOG_CHARS - guard.text.chars().count();
                            let piece: String = text.chars().take(remaining).collect();
                            guard.text.push_str(&piece);
                            if piece.chars().count() < text.chars().count() {
                                guard.truncated = true;
                                // Keep draining the pipe so the child does not block, but discard output.
                            }
                        } else {
                            guard.truncated = true;
                        }
                    }
                }
            }
        }
    });
}

impl ProcessRegistry {
    pub fn new() -> Self {
        Self { inner: Arc::new(Mutex::new(Inner { next_id: 1, items: BTreeMap::new() })) }
    }

    pub fn spawn_tracked(
        &self,
        program: &Path,
        args: &[String],
        envs: &[(String, String)],
        cwd: Option<&Path>,
        app_id: &str,
        name: &str,
    ) -> ApiResult<(String, u32)> {
        let mut cmd = Command::new(program);
        cmd.args(args);
        for (k, v) in envs {
            cmd.env(k, v);
        }
        if let Some(dir) = cwd {
            cmd.current_dir(dir);
        }
        cmd.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
        let mut child: Child = cmd
            .spawn()
            .map_err(|e| ApiErr::new(500, "SPAWN_FAILED", format!("Could not start {}: {}", program.display(), e)))?;
        let pid = child.id();
        let stdout_buf = Arc::new(Mutex::new(LogBuf::default()));
        let stderr_buf = Arc::new(Mutex::new(LogBuf::default()));
        if let Some(out) = child.stdout.take() {
            read_stream(out, stdout_buf.clone());
        }
        if let Some(err) = child.stderr.take() {
            read_stream(err, stderr_buf.clone());
        }
        let id = {
            let mut inner = self.inner.lock().map_err(|_| ApiErr::new(500, "STATE_LOCK", "Process registry lock failed"))?;
            let id = format!("proc-{}", inner.next_id);
            inner.next_id += 1;
            inner.items.insert(id.clone(), ProcessInfo {
                id: id.clone(),
                pid,
                app_id: app_id.to_string(),
                name: name.to_string(),
                started_at: now_ms(),
                running: true,
                exit_code: None,
                stdout: stdout_buf,
                stderr: stderr_buf,
            });
            id
        };
        let registry = self.clone();
        let wait_id = id.clone();
        thread::spawn(move || {
            let status = child.wait();
            let code = status.ok().and_then(|s| s.code());
            if let Ok(mut inner) = registry.inner.lock() {
                if let Some(info) = inner.items.get_mut(&wait_id) {
                    info.running = false;
                    info.exit_code = code;
                }
            }
        });
        Ok((id, pid))
    }

    pub fn list_json(&self) -> Value {
        let inner = match self.inner.lock() { Ok(v) => v, Err(_) => return json!([]) };
        let list: Vec<Value> = inner
            .items
            .values()
            .map(|p| json!({
                "id": &p.id,
                "pid": p.pid,
                "appId": &p.app_id,
                "name": &p.name,
                "startedAt": p.started_at,
                "running": p.running,
                "exitCode": p.exit_code,
            }))
            .collect();
        json!(list)
    }

    pub fn logs_json(&self, id: &str) -> ApiResult<Value> {
        let inner = self.inner.lock().map_err(|_| ApiErr::new(500, "STATE_LOCK", "Process registry lock failed"))?;
        let proc = inner.items.get(id).ok_or_else(|| ApiErr::not_found("Unknown process id"))?;
        let out = proc.stdout.lock().map(|g| (g.text.clone(), g.truncated)).unwrap_or_default();
        let err = proc.stderr.lock().map(|g| (g.text.clone(), g.truncated)).unwrap_or_default();
        Ok(json!({
            "id": &proc.id,
            "appId": &proc.app_id,
            "name": &proc.name,
            "pid": proc.pid,
            "running": proc.running,
            "exitCode": proc.exit_code,
            "startedAt": proc.started_at,
            "stdout": out.0,
            "stderr": err.0,
            "truncated": out.1 || err.1,
            "stdoutTruncated": out.1,
            "stderrTruncated": err.1,
        }))
    }

    pub fn is_running(&self, id: &str) -> Option<bool> {
        let inner = self.inner.lock().ok()?;
        inner.items.get(id).map(|p| p.running)
    }

    pub fn terminate(&self, id: &str) -> ApiResult<Value> {
        let (pid, running) = {
            let inner = self.inner.lock().map_err(|_| ApiErr::new(500, "STATE_LOCK", "Process registry lock failed"))?;
            let proc = inner.items.get(id).ok_or_else(|| ApiErr::not_found("Unknown process id"))?;
            (proc.pid, proc.running)
        };
        if !running {
            return Ok(json!({ "ok": true, "processId": id, "message": "Process already exited" }));
        }
        let pid_str = pid.to_string();
        let kill_program = if Path::new("/bin/kill").exists() { "/bin/kill" } else { "kill" };
        let sent = Command::new(kill_program).args(["-TERM", &pid_str]).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).status();
        if let Err(e) = sent {
            return Err(ApiErr::new(500, "TERMINATE_FAILED", format!("Could not send terminate signal: {}", e)));
        }
        let registry = self.clone();
        let id_owned = id.to_string();
        let pid_owned = pid_str;
        thread::spawn(move || {
            thread::sleep(Duration::from_millis(2000));
            if registry.is_running(&id_owned) == Some(true) {
                let _ = Command::new(if Path::new("/bin/kill").exists() { "/bin/kill" } else { "kill" })
                    .args(["-KILL", &pid_owned])
                    .stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).status();
            }
        });
        Ok(json!({ "ok": true, "processId": id, "pid": pid, "message": "Terminate signal sent to tracked process" }))
    }
}
