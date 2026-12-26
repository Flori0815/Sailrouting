//! Verteilt die empfangenen NMEA-Sätze im Bordnetz: OpenCPN, AvNav und Navi-Apps verbinden sich per TCP.
//! Nur hinaus: Was ein Teilnehmer schickt, wird verworfen und erreicht nie die Instrumente.
use crate::web::App;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::broadcast;
use tokio::task::JoinSet;
use tokio::time::{sleep, timeout};

/// Bei IANA für NMEA 0183 eingetragen
pub const PORT: u16 = 10110;
const MOST: usize = 32;

pub struct Share {
    lines: broadcast::Sender<Arc<str>>,
    clients: AtomicUsize,
    error: Mutex<Option<String>>,
}

impl Default for Share {
    fn default() -> Self {
        Self { lines: broadcast::channel(1024).0, clients: Default::default(), error: Default::default() }
    }
}

impl Share {
    pub fn send(&self, sentence: &str) {
        if self.lines.receiver_count() > 0 {
            let _ = self.lines.send(format!("{sentence}\r\n").into());
        }
    }

    pub fn clients(&self) -> usize {
        self.clients.load(Ordering::Relaxed)
    }

    pub fn error(&self) -> Option<String> {
        self.error.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }

    fn report(&self, e: Option<String>) {
        *self.error.lock().unwrap_or_else(|e| e.into_inner()) = e;
    }
}

/// Zählt mit, auch wenn die Aufgabe abgebrochen wird
struct Seat(Arc<App>);
impl Drop for Seat {
    fn drop(&mut self) {
        self.0.share.clients.fetch_sub(1, Ordering::Relaxed);
    }
}

pub async fn run(app: Arc<App>, port: u16) {
    let listener = loop {
        match TcpListener::bind(("0.0.0.0", port)).await {
            Ok(l) => break l,
            Err(e) => app.share.report(Some(format!("Port {port}: {e}"))),
        }
        sleep(Duration::from_secs(10)).await;
    };
    app.share.report(None);
    // Endet diese Aufgabe, enden alle Verbindungen mit
    let mut all = JoinSet::new();
    loop {
        tokio::select! {
            new = listener.accept() => match new {
                Ok((socket, _)) if app.share.clients() < MOST => {
                    app.share.clients.fetch_add(1, Ordering::Relaxed);
                    let seat = Seat(app.clone());
                    all.spawn(async move { feed(socket, &seat.0).await });
                }
                Ok(_) => (),
                Err(_) => sleep(Duration::from_secs(1)).await,
            },
            Some(_) = all.join_next() => (),
        }
    }
}

async fn feed(mut socket: TcpStream, app: &App) {
    let mut lines = app.share.lines.subscribe();
    let (mut from, mut to) = socket.split();
    let mut ignored = [0; 512];
    loop {
        tokio::select! {
            line = lines.recv() => match line {
                Ok(l) => if !matches!(timeout(Duration::from_secs(10), to.write_all(l.as_bytes())).await, Ok(Ok(()))) { return },
                // Zu langsam: Lieber Sätze auslassen als alte nachliefern
                Err(broadcast::error::RecvError::Lagged(_)) => (),
                Err(broadcast::error::RecvError::Closed) => return,
            },
            n = from.read(&mut ignored) => if !matches!(n, Ok(1..)) { return },
        }
    }
}
