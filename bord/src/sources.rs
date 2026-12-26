//! Quellen für NMEA: TCP- und UDP-Verbindungen. Jede läuft für sich und verbindet neu.
use crate::web::App;
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, BufReader};
use tokio::net::{TcpStream, UdpSocket};
use tokio::time::{sleep, timeout};

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Source {
    /// NMEA-Gateway im Bordnetz: `host:port`
    Tcp { address: String },
    /// Auf Rundrufe im Bordnetz hören
    Udp { port: u16 },
    /// Startet mit der Simulation statt mit den Instrumenten
    Demo,
}

impl Source {
    pub fn label(&self) -> String {
        match self {
            Source::Tcp { address } => format!("TCP {address}"),
            Source::Udp { port } => format!("UDP {port}"),
            Source::Demo => crate::demo::LABEL.into(),
        }
    }
}

/// Liest, bis die Aufgabe abgebrochen wird
pub async fn run(app: Arc<App>, source: Source) {
    let label = source.label();
    loop {
        let end = match &source {
            Source::Tcp { address } => tcp(&app, &label, address).await,
            Source::Udp { port } => udp(&app, &label, *port).await,
            Source::Demo => return,
        };
        app.source_status(&label, Err(end));
        sleep(Duration::from_secs(5)).await;
    }
}

async fn tcp(app: &App, label: &str, address: &str) -> String {
    let stream = match timeout(Duration::from_secs(8), TcpStream::connect(address)).await {
        Ok(Ok(s)) => s,
        Ok(Err(e)) => return format!("keine Verbindung: {e}"),
        Err(_) => return "keine Antwort".into(),
    };
    // Am eigenen Verteiler hörte der Plotter nur sich selbst, immer im Kreis
    if let (Ok(here), Ok(there)) = (stream.local_addr(), stream.peer_addr()) {
        if here.ip() == there.ip() && there.port() == app.config().share {
            return "Das ist der Plotter selbst".into();
        }
    }
    app.source_status(label, Ok(0));
    let mut reader = BufReader::new(stream);
    let mut line = vec![];
    loop {
        line.clear();
        // Ein Gateway, das nie eine Zeile beendet, darf den Speicher nicht füllen
        match timeout(Duration::from_secs(30), (&mut reader).take(1024).read_until(b'\n', &mut line)).await {
            Ok(Ok(0)) => return "Verbindung beendet".into(),
            Ok(Ok(_)) => app.receive(label, &String::from_utf8_lossy(&line)),
            Ok(Err(e)) => return e.to_string(),
            Err(_) => return "30 s keine Daten".into(),
        }
    }
}

async fn udp(app: &App, label: &str, port: u16) -> String {
    let socket = match UdpSocket::bind(("0.0.0.0", port)).await {
        Ok(s) => s,
        Err(e) => return e.to_string(),
    };
    app.source_status(label, Ok(0));
    let mut buffer = [0; 4096];
    loop {
        match socket.recv(&mut buffer).await {
            Ok(n) => String::from_utf8_lossy(&buffer[..n]).lines().for_each(|l| app.receive(label, l)),
            Err(e) => return e.to_string(),
        }
    }
}

/// Gateway des Bordnetzes auf übliche NMEA-Anschlüsse prüfen. 1000 ist die Vorgabe mancher
/// Umsetzer laut Handbuch, 10110 bei IANA für NMEA 0183 eingetragen, 2000 und 60001 häufig
pub async fn discover() -> Vec<String> {
    let table = std::fs::read_to_string("/proc/net/route").unwrap_or_default();
    let mut found = vec![];
    let mut seen = vec![];
    for line in table.lines().skip(1) {
        let f: Vec<&str> = line.split_whitespace().collect();
        let Some(gateway) = f.get(2).filter(|_| f[1] == "00000000").and_then(|g| u32::from_str_radix(g, 16).ok()) else { continue };
        let ip = std::net::Ipv4Addr::from(gateway.to_le_bytes());
        if seen.contains(&ip) {
            continue;
        }
        seen.push(ip);
        for port in [1000, 10110, 2000, 60001] {
            let Ok(Ok(stream)) = timeout(Duration::from_secs(1), TcpStream::connect((ip, port))).await else { continue };
            // Nur wer von selbst NMEA schickt, zählt
            let mut lines = BufReader::new(stream.take(4096)).lines();
            let speaks = timeout(Duration::from_secs(4), async {
                while let Ok(Some(l)) = lines.next_line().await {
                    if l.contains('*') && l.contains(['$', '!']) {
                        return true;
                    }
                }
                false
            });
            if speaks.await == Ok(true) {
                found.push(format!("{ip}:{port}"));
            }
        }
    }
    found
}
