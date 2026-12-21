use std::{
    io::{self, BufRead, BufReader, Write},
    net::{Ipv4Addr, SocketAddrV4},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::{Mutex, mpsc},
    thread,
    time::{Duration, Instant},
};

use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use serde::Serialize;

const READY_PREFIX: &str = "gRPC Web proxy started at: ";
const STARTUP_TIMEOUT: Duration = Duration::from_secs(25);
const SHUTDOWN_TIMEOUT: Duration = Duration::from_secs(4);

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Connection {
    server_address: String,
    data_path: PathBuf,
    local_api_secret: String,
}

pub struct Heart {
    connection: Connection,
    child: Mutex<Option<Child>>,
}

impl Heart {
    pub fn start(binary: &Path, root: &Path) -> io::Result<Self> {
        let data_path = root.join("vault");
        std::fs::create_dir_all(&data_path)?;

        let mut bytes = [0; 32];
        getrandom::fill(&mut bytes).map_err(|error| io::Error::other(error.to_string()))?;
        let secret = URL_SAFE_NO_PAD.encode(bytes);

        let mut command = Command::new(binary);
        command
            .args(["127.0.0.1:0", "127.0.0.1:0"])
            .current_dir(root)
            .env("ANYTYPE_PARENT_LIFELINE", "stdin")
            .env(
                "ANYTYPE_GRPCWEB_ALLOWED_ORIGINS",
                "http://tauri.localhost,tauri://localhost",
            )
            .env("ANYTYPE_GRPCWEB_ENABLE_WEBSOCKETS", "0")
            .env("ANYTYPE_GATEWAY_ADDR", "127.0.0.1:0")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());

        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            command.creation_flags(CREATE_NO_WINDOW);
        }

        let mut child = command.spawn()?;
        match wait_ready(&mut child, &secret) {
            Ok(address) => Ok(Self {
                connection: Connection {
                    server_address: format!("http://{address}"),
                    data_path,
                    local_api_secret: secret,
                },
                child: Mutex::new(Some(child)),
            }),
            Err(error) => {
                stop_child(&mut child);
                Err(error)
            }
        }
    }

    pub fn connection(&self) -> Connection {
        self.connection.clone()
    }

    pub fn stop(&self) {
        if let Ok(mut child) = self.child.lock()
            && let Some(mut child) = child.take()
        {
            stop_child(&mut child);
        }
    }
}

impl Drop for Heart {
    fn drop(&mut self) {
        self.stop();
    }
}

fn wait_ready(child: &mut Child, secret: &str) -> io::Result<SocketAddrV4> {
    let output = child
        .stdout
        .take()
        .ok_or_else(|| io::Error::other("Missing helper output pipe"))?;
    let (sender, receiver) = mpsc::sync_channel(1);
    thread::spawn(move || {
        let mut sender = Some(sender);
        for line in BufReader::new(output).lines().map_while(Result::ok) {
            if let Some(address) = ready_address(&line)
                && let Some(sender) = sender.take()
            {
                let _ = sender.send(address);
            }
        }
    });
    let input = child
        .stdin
        .as_mut()
        .ok_or_else(|| io::Error::other("Missing helper input pipe"))?;
    writeln!(input, "secret {secret}")?;
    receiver.recv_timeout(STARTUP_TIMEOUT).map_err(|error| {
        let message = match error {
            mpsc::RecvTimeoutError::Timeout => "The document engine did not finish starting",
            mpsc::RecvTimeoutError::Disconnected => "The document engine exited while starting",
        };
        io::Error::other(message)
    })
}

fn ready_address(line: &str) -> Option<SocketAddrV4> {
    let address: SocketAddrV4 = line.strip_prefix(READY_PREFIX)?.trim().parse().ok()?;
    (address.ip() == &Ipv4Addr::LOCALHOST && address.port() != 0).then_some(address)
}

fn stop_child(child: &mut Child) {
    if let Some(mut input) = child.stdin.take() {
        let _ = input.write_all(b"shutdown\n");
    }
    let until = Instant::now() + SHUTDOWN_TIMEOUT;
    while Instant::now() < until {
        match child.try_wait() {
            Ok(Some(_)) => return,
            Ok(None) => thread::sleep(Duration::from_millis(40)),
            Err(_) => break,
        }
    }
    let _ = child.kill();
    let _ = child.wait();
}
