//! Fassung des Programms: nachsehen, ob es eine neue gibt, den Wunsch nach einem Update weitergeben und
//! zeigen, was die installierten Fassungen gebracht haben.
//!
//! Der Server läuft ohne Rechte am Programm. Er legt nur `update-wunsch` in seinen Datenordner; systemd
//! startet darauf `bord update` als root (`obrigado-update.path`). Dessen Bericht steht in `<root>/update.json`.
use crate::store::{load, save};
use crate::update::{Report, REPORT};
use crate::web::system_clock;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

pub const WISH: &str = "update-wunsch";
const SEEN: &str = "versions.json";
type Res<T> = Result<T, Box<dyn std::error::Error + Send + Sync>>;

/// Eintrag im Änderungsprotokoll, wie es `tools/changelog.py` schreibt, neueste zuerst
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct Entry {
    pub version: String,
    pub changes: Vec<String>,
}

/// Seit wann eine Fassung hier läuft
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Seen {
    pub version: String,
    pub time: f64,
}

#[derive(Default)]
struct Found {
    checked: f64,
    latest: Option<Entry>,
}

pub struct Program {
    pub version: String,
    /// Mit `VERSION` daneben, also nicht aus dem Quelltext gestartet
    data: PathBuf,
    root: PathBuf,
    releases: String,
    log: Vec<Entry>,
    seen: Vec<Seen>,
    found: Mutex<Found>,
    asked: Mutex<f64>,
}

/// Was seit `before` dazukam, bis einschließlich `version`. Fassungen heißen nach ihrer Zeit, das lässt sich
/// vergleichen. Ohne `before` nur die eigene
fn changes(log: &[Entry], before: Option<&str>, version: &str) -> Vec<String> {
    log.iter().filter(|e| before.map_or(e.version == version, |b| *e.version > *b && *e.version <= *version)).flat_map(|e| e.changes.clone()).collect()
}

impl Program {
    pub fn new(data: &Path, web: &Path, releases: String) -> Self {
        // Einmal beim Start: Ein Update legt den Verweis um, bevor der Server neu startet
        let named = std::fs::read_to_string(web.join("../VERSION")).ok().map(|v| v.trim().to_string());
        let mut seen: Vec<Seen> = load(&data.join(SEEN));
        if let Some(v) = named.as_ref().filter(|v| seen.last().is_none_or(|s| s.version != **v)) {
            seen.push(Seen { version: v.clone(), time: system_clock() });
            let old = seen.len().saturating_sub(100);
            seen.drain(..old);
            if let Err(e) = save(&data.join(SEEN), &seen) {
                eprintln!("{SEEN}: {e}");
            }
        }
        // web ist <root>/current/web, der Verweis führt nach <root>/versions/<Fassung>/web
        let root = std::fs::canonicalize(web).ok().and_then(|p| Some(p.ancestors().nth(3)?.to_path_buf())).unwrap_or_default();
        Self {
            version: named.unwrap_or("Entwicklung".into()),
            data: data.into(),
            root,
            releases,
            log: load(&web.join("changelog.json")),
            seen,
            found: Default::default(),
            asked: Default::default(),
        }
    }

    /// Fragt GitHub nach der neuesten Fassung, ohne etwas zu installieren
    pub async fn check(&self) -> Res<()> {
        let http = crate::feeds::client();
        let get = async |file: &str| http.get(format!("{}/{file}", self.releases)).send().await?.error_for_status()?.bytes().await;
        let latest: Value = serde_json::from_slice(&get("version.json").await?)?;
        let version = latest["version"].as_str().ok_or("Release ohne Fassung")?.to_string();
        // Ohne Protokoll geht es auch, dann eben ohne Text
        let log: Vec<Entry> = get("changelog.json").await.ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
        let entry = Entry { changes: changes(&log, Some(&self.version), &version), version };
        *self.found.lock().unwrap_or_else(|e| e.into_inner()) = Found { checked: system_clock(), latest: Some(entry) };
        Ok(())
    }

    pub fn install(&self) -> Res<()> {
        if self.report().is_none() {
            return Err("Der Updatedienst ist noch nicht so weit. Updates kommen bis dahin von selbst".into());
        }
        // Kein Umbenennen: systemd achtet darauf, dass jemand die Datei schreibt und schließt
        std::fs::write(self.data.join(WISH), format!("{}\n", system_clock()))?;
        *self.asked.lock().unwrap_or_else(|e| e.into_inner()) = system_clock();
        Ok(())
    }

    fn report(&self) -> Option<Report> {
        serde_json::from_slice(&std::fs::read(self.root.join(REPORT)).ok()?).ok()
    }

    pub fn show(&self) -> Value {
        let installed: Vec<Value> = (0..self.seen.len())
            .rev()
            .map(|i| {
                let (s, before) = (&self.seen[i], i.checked_sub(1).map(|b| self.seen[b].version.as_str()));
                json!({ "version": s.version, "time": s.time, "changes": changes(&self.log, before, &s.version), "back": before.is_some_and(|b| *b > *s.version) })
            })
            .collect();
        let (found, asked, report) = (self.found.lock().unwrap_or_else(|e| e.into_inner()), *self.asked.lock().unwrap_or_else(|e| e.into_inner()), self.report());
        // Der Dienst meldet sich nach wenigen Sekunden
        let waiting = asked > 0.0 && report.as_ref().is_none_or(|r| r.time < asked);
        json!({
            "version": self.version,
            "installed": installed,
            "checked": found.checked,
            "latest": found.latest,
            "ready": report.is_some(),
            "waiting": waiting,
            "silent": waiting && system_clock() - asked > 30.0,
            "report": report,
        })
    }
}
