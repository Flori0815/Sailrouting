//! Neue Fassung vom Repo holen. Läuft als eigener Befehl (`bord update`, systemd-Timer), damit auch
//! eine kaputte neue Fassung wieder zurückgenommen werden kann.
//!
//! `<root>/versions/<Fassung>/{bord,web,VERSION}`, `<root>/current` zeigt auf die benutzte.
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::fs;
use std::os::unix::fs::symlink;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Duration;

pub const RELEASES: &str = "https://github.com/Flori0815/Sailrouting/releases/latest/download";
type Res<T> = Result<T, Box<dyn std::error::Error + Send + Sync>>;

/// Letzter Lauf, für die Anzeige im Plotter
pub const REPORT: &str = "update.json";

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Report {
    /// Unixzeit
    pub time: f64,
    pub text: String,
    pub running: bool,
    pub failed: bool,
}

const UNITS: &str = "/etc/systemd/system";
/// Der Server darf das Programm nicht ändern. Schreibt er diese Datei, startet systemd das Update
const BELL: &str = "[Unit]
Description=Update des Plotters auf Knopfdruck

[Path]
PathChanged=/var/lib/obrigado/update-wunsch
Unit=obrigado-update.service

[Install]
WantedBy=multi-user.target
";

/// Richtet den Knopf ein. Läuft bei jedem Update mit, damit auch ältere Installationen ihn bekommen
pub fn bell() -> Res<()> {
    let (service, path) = (Path::new(UNITS).join("obrigado-update.service"), Path::new(UNITS).join("obrigado-update.path"));
    if !service.exists() || fs::read_to_string(&path).is_ok_and(|t| t == BELL) {
        return Ok(());
    }
    fs::write(&path, BELL)?;
    for args in [&["daemon-reload"][..], &["enable", "--now", "-q", "obrigado-update.path"]] {
        if !Command::new("systemctl").args(args).status()?.success() {
            // Beim nächsten Lauf noch einmal
            let _ = fs::remove_file(&path);
            return Err("Der Knopf für Updates ließ sich nicht einrichten".into());
        }
    }
    Ok(())
}

#[derive(Deserialize)]
struct Release {
    version: String,
    file: String,
    sha256: String,
}

pub struct Update {
    pub root: PathBuf,
    pub releases: String,
    /// Adresse des laufenden Servers
    pub server: String,
    /// Befehl zum Neustart
    pub restart: Vec<String>,
    pub patience: Duration,
}

impl Update {
    fn point(&self, version: &str) -> Res<()> {
        let side = self.root.join("current.neu");
        let _ = fs::remove_file(&side);
        symlink(Path::new("versions").join(version), &side)?;
        fs::rename(side, self.root.join("current"))?;
        let ok = Command::new(&self.restart[0]).args(&self.restart[1..]).status()?;
        if ok.success() {
            Ok(())
        } else {
            Err("Neustart gescheitert".into())
        }
    }

    async fn healthy(&self, http: &reqwest::Client, version: &str) -> bool {
        let end = tokio::time::Instant::now() + self.patience;
        while tokio::time::Instant::now() < end {
            tokio::time::sleep(Duration::from_secs(1)).await;
            let Ok(r) = http.get(format!("{}/api/system", self.server)).send().await else { continue };
            let Ok(text) = r.text().await else { continue };
            if serde_json::from_str::<Value>(&text).is_ok_and(|v| v["version"] == version) {
                return true;
            }
        }
        false
    }

    /// Unterwegs, vor Anker oder mit laufender Route bleibt alles, wie es ist
    async fn busy(&self, http: &reqwest::Client) -> Option<&str> {
        let Ok(r) = http.get(format!("{}/api/state", self.server)).send().await else { return None };
        let Ok(s) = r.text().await.map_err(drop).and_then(|t| serde_json::from_str::<Value>(&t).map_err(drop)) else { return None };
        if !s["simulation"].is_null() {
            return Some("nach der Simulation");
        }
        (s["values"]["sog"].as_f64().is_some_and(|v| v > 1.0) || !s["route"].is_null() || !s["anchor"].is_null()).then_some("im Hafen")
    }

    pub fn report(&self, text: &str, running: bool, failed: bool) {
        let r = Report { time: crate::web::system_clock(), text: text.into(), running, failed };
        if let Err(e) = crate::store::save(&self.root.join(REPORT), &r) {
            eprintln!("{REPORT}: {e}");
        }
    }

    pub async fn run(&self) -> Res<String> {
        self.report("Sucht nach einer neuen Fassung", true, false);
        let done = self.work().await;
        match &done {
            Ok(t) => self.report(t, false, false),
            Err(e) => self.report(&if e.is::<reqwest::Error>() { "Kein Internet oder GitHub antwortet nicht".into() } else { e.to_string() }, false, true),
        }
        done
    }

    async fn work(&self) -> Res<String> {
        let http = crate::feeds::client();
        let r: Release = serde_json::from_slice(&http.get(format!("{}/version.json", self.releases)).send().await?.error_for_status()?.bytes().await?)?;
        let plain = |s: &str| !s.is_empty() && !s.starts_with('.') && s.chars().all(|c| c.is_ascii_alphanumeric() || "-._".contains(c));
        if !plain(&r.version) || !plain(&r.file) {
            return Err("Ungültige Angaben zur neuen Fassung".into());
        }
        let link = self.root.join("current");
        let current = fs::read_link(&link).ok().and_then(|p| Some(p.file_name()?.to_str()?.to_string()));
        if current.as_deref() == Some(&r.version) {
            return Ok(format!("{} ist aktuell", r.version));
        }
        let bad = self.root.join("versions").join(format!("{}.defekt", r.version));
        if bad.exists() {
            return Ok(format!("{} lief hier nicht und wird übersprungen", r.version));
        }
        let target = self.root.join("versions").join(&r.version);
        if !target.exists() {
            self.report(&format!("Lädt {}", r.version), true, false);
            let body = http.get(format!("{}/{}", self.releases, r.file)).send().await?.error_for_status()?.bytes().await?;
            let sum: String = Sha256::digest(&body).iter().map(|b| format!("{b:02x}")).collect();
            if sum != r.sha256.to_lowercase() {
                return Err("Prüfsumme stimmt nicht".into());
            }
            let side = self.root.join("versions/neu");
            let _ = fs::remove_dir_all(&side);
            fs::create_dir_all(&side)?;
            tar::Archive::new(flate2::read::GzDecoder::new(&body[..])).unpack(&side)?;
            fs::write(side.join("VERSION"), &r.version)?;
            Command::new("sync").status()?;
            fs::rename(side, &target)?;
        }
        if let Some(when) = self.busy(&http).await {
            return Ok(format!("{} liegt bereit, wird aber erst {when} eingespielt", r.version));
        }
        self.report(&format!("Startet {}", r.version), true, false);
        let started = self.point(&r.version);
        if started.is_ok() && self.healthy(&http, &r.version).await {
            self.tidy(&r.version, current.as_deref());
            return Ok(format!("{} läuft", r.version));
        }
        fs::write(bad, "")?;
        let Some(old) = current else { return Err(format!("{} startet nicht", r.version).into()) };
        self.point(&old)?;
        Err(format!("{} startet nicht, zurück auf {old}", r.version).into())
    }

    /// Nur die laufende und die vorige Fassung behalten
    fn tidy(&self, now: &str, before: Option<&str>) {
        for d in fs::read_dir(self.root.join("versions")).into_iter().flatten().flatten() {
            let name = d.file_name();
            if d.path().is_dir() && name != now && Some(name.to_string_lossy().as_ref()) != before {
                let _ = fs::remove_dir_all(d.path());
            }
        }
    }
}
