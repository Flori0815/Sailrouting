//! Logbuch als Ordner mit einer JSON-Datei je Eintrag, im Format des bisherigen Repos `Logbuch`.
//! Eigene Dateien je Eintrag geben beim Abgleich mit der Homepage keine Konflikte. `LOGBUCH.md` ist
//! eine lesbare Fassung und wird immer neu erzeugt.
use crate::demo::iso;
use crate::state::Values;
use crate::store::{save, write};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

pub const DEVICE: &str = "bord";

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Entry {
    pub id: String,
    /// 2026-10-11T16:01:12Z
    pub ts: String,
    #[serde(rename = "type")]
    pub kind: String,
    pub text: String,
    #[serde(default)]
    pub source: String,
    /// Lage beim Eintrag
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub nav: Option<Value>,
    /// Felder, die diese Fassung nicht kennt, bleiben erhalten
    #[serde(flatten)]
    pub other: Map<String, Value>,
}

/// Aus der Oberfläche
#[derive(Debug, Deserialize)]
pub struct Draft {
    #[serde(rename = "type")]
    pub kind: String,
    pub text: String,
    #[serde(default)]
    pub template_id: Option<String>,
    #[serde(default)]
    pub fields: Option<Value>,
}

pub fn new_id() -> String {
    format!("{:08x}", fastrand::u32(..))
}

/// Kennungen und Tage kommen auch aus Anfragen und werden zu Dateinamen
pub fn safe(name: &str) -> bool {
    !name.is_empty() && name.len() < 40 && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

fn round(v: Option<f64>, digits: i32) -> Option<f64> {
    v.map(|v| (v * 10f64.powi(digits)).round() / 10f64.powi(digits))
}

pub fn nav(v: &Values) -> Option<Value> {
    let p = v.pos?;
    let list =
        [("sog", round(v.sog, 1)), ("cog", round(v.cog, 0)), ("tws", round(v.tws, 1)), ("twd", round(v.twd, 0)), ("depth", round(v.depth, 1)), ("log", round(v.log, 1))];
    let mut m = Map::from_iter([("lat".into(), json!(round(Some(p.lat), 5))), ("lon".into(), json!(round(Some(p.lon), 5)))]);
    m.extend(list.into_iter().filter_map(|(k, v)| Some((k.to_string(), json!(v?)))));
    Some(Value::Object(m))
}

#[derive(Clone)]
pub struct Logbook {
    pub dir: PathBuf,
    key: PathBuf,
}

impl Logbook {
    pub fn new(data: &Path) -> Self {
        Self { dir: data.join("logbuch"), key: data.join("ssh/id_ed25519") }
    }

    fn path(&self, e: &Entry) -> Option<PathBuf> {
        let (day, clock) = (e.ts.get(..10)?, e.ts.get(11..19)?.replace(':', ""));
        (safe(day) && safe(&clock) && safe(&e.id)).then(|| self.dir.join(format!("entries/{day}/{clock}_{}.json", e.id)))
    }

    pub fn add(&self, draft: Draft, source: &str, clock: f64, v: &Values) -> io::Result<Entry> {
        let ts = iso(clock);
        let other = json!({ "template_id": draft.template_id, "fields": draft.fields, "created": ts, "device": DEVICE });
        let Value::Object(other) = other else { unreachable!() };
        let e = Entry { id: new_id(), ts, kind: draft.kind, text: draft.text, source: source.into(), nav: nav(v), other };
        self.put(&e)?;
        Ok(e)
    }

    pub fn put(&self, e: &Entry) -> io::Result<()> {
        let path = self.path(e).ok_or_else(|| io::Error::other("Ungültiger Zeitpunkt"))?;
        save(&path, e)?;
        self.digest()
    }

    /// Tage mit Einträgen, neueste zuerst
    pub fn days(&self) -> Vec<String> {
        let mut days: Vec<String> =
            fs::read_dir(self.dir.join("entries")).into_iter().flatten().flatten().filter_map(|d| d.file_name().into_string().ok()).filter(|d| safe(d)).collect();
        days.sort_by(|a, b| b.cmp(a));
        days
    }

    pub fn day(&self, day: &str) -> Vec<Entry> {
        if !safe(day) {
            return vec![];
        }
        let files = fs::read_dir(self.dir.join("entries").join(day)).into_iter().flatten().flatten();
        let mut list: Vec<Entry> =
            files.filter(|f| f.path().extension().is_some_and(|e| e == "json")).filter_map(|f| serde_json::from_slice(&fs::read(f.path()).ok()?).ok()).collect();
        list.sort_by(|a, b| a.ts.cmp(&b.ts));
        list
    }

    pub fn change(&self, day: &str, id: &str, text: Option<String>, clock: f64) -> io::Result<()> {
        let mut e = self.day(day).into_iter().find(|e| e.id == id).ok_or_else(|| io::Error::other("Diesen Eintrag gibt es nicht"))?;
        let Some(text) = text else {
            // In git bleibt der Eintrag erhalten
            fs::remove_file(self.path(&e).ok_or_else(|| io::Error::other("Ungültiger Zeitpunkt"))?)?;
            return self.digest();
        };
        e.text = text;
        e.other.insert("updated".into(), json!(iso(clock)));
        self.put(&e)
    }

    fn digest(&self) -> io::Result<()> {
        let mut s = String::from("# Logbuch Obrigado\n\n");
        for day in self.days().iter().rev() {
            s += &format!("\n## {day}\n\n");
            for e in self.day(day) {
                let mut kind = e.kind.clone();
                if let Some(c) = kind.get_mut(..1) {
                    c.make_ascii_uppercase();
                }
                let place = e.nav.as_ref().and_then(|n| Some(format!(" ({:.4}, {:.4})", n["lat"].as_f64()?, n["lon"].as_f64()?))).unwrap_or_default();
                s += &format!("- **{}Z** [{kind}] {}{place}\n", e.ts.get(11..16).unwrap_or(""), e.text.replace('\n', " "));
            }
        }
        write(&self.dir.join("LOGBUCH.md"), s.as_bytes())
    }

    pub fn templates(&self) -> Value {
        let own = fs::read(self.dir.join("templates.json")).ok().and_then(|b| serde_json::from_slice(&b).ok());
        own.unwrap_or_else(|| serde_json::from_str(include_str!("../templates.json")).expect("Vorlagen"))
    }

    /// Gespeicherte Routen (`routes`) oder eigene Orte (`places`), nach Namen
    pub fn saved(&self, kind: &str) -> Vec<Value> {
        let files = fs::read_dir(self.dir.join(kind)).into_iter().flatten().flatten();
        let mut list: Vec<Value> = files.filter_map(|f| serde_json::from_slice(&fs::read(f.path()).ok()?).ok()).collect();
        list.sort_by_key(|r| r["name"].as_str().unwrap_or("").to_lowercase());
        list
    }

    pub fn put_saved(&self, kind: &str, id: &str, value: Option<&Value>) -> io::Result<()> {
        if !safe(id) {
            return Err(io::Error::other("Ungültige Kennung"));
        }
        let path = self.dir.join(format!("{kind}/{id}.json"));
        match value {
            Some(v) => save(&path, v),
            None => fs::remove_file(path),
        }
    }

    /// Track eines Tages (UTC) als GPX, damit ihn auch die Homepage zeigt
    pub fn put_track(&self, day: &str, points: &[crate::store::Point]) -> io::Result<()> {
        let list: String = points.iter().map(|p| format!("<trkpt lat=\"{:.5}\" lon=\"{:.5}\"><time>{}</time></trkpt>\n", p.lat, p.lon, iso(p.time))).collect();
        let text = format!("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<gpx version=\"1.1\" creator=\"Obrigado\" xmlns=\"http://www.topografix.com/GPX/1/1\"><trk><name>{day}</name><trkseg>\n{list}</trkseg></trk></gpx>\n");
        let path = self.dir.join(format!("tracks/{day}.gpx"));
        if fs::read(&path).is_ok_and(|old| old == text.as_bytes()) {
            return Ok(());
        }
        write(&path, text.as_bytes())
    }

    // Abgleich

    fn git(&self, args: &[&str]) -> Result<String, String> {
        let ssh = format!("ssh -i '{}' -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new -o ConnectTimeout=15 -o BatchMode=yes", self.key.display());
        let out = Command::new("git")
            .current_dir(&self.dir)
            .args(["-c", "user.name=Obrigado", "-c", "user.email=bord@obrigado.invalid"])
            .args(args)
            .env("GIT_SSH_COMMAND", ssh)
            .env("GIT_TERMINAL_PROMPT", "0")
            .stdin(Stdio::null())
            .output()
            .map_err(|e| format!("git: {e}"))?;
        if out.status.success() {
            return Ok(String::from_utf8_lossy(&out.stdout).trim().into());
        }
        let text = String::from_utf8_lossy(&out.stderr);
        Err(text.lines().rev().find(|l| !l.trim().is_empty()).unwrap_or("git ist gescheitert").trim().to_string())
    }

    /// Öffentlicher Teil des Schlüssels für GitHub, beim ersten Mal erzeugt
    pub fn public_key(&self) -> Result<String, String> {
        if !self.key.exists() {
            fs::create_dir_all(self.key.parent().unwrap()).map_err(|e| e.to_string())?;
            let ok = Command::new("ssh-keygen")
                .args(["-q", "-t", "ed25519", "-N", "", "-C", "obrigado-bord", "-f"])
                .arg(&self.key)
                .stdin(Stdio::null())
                .status()
                .map_err(|e| format!("ssh-keygen: {e}"))?;
            if !ok.success() {
                return Err("ssh-keygen ist gescheitert".into());
            }
        }
        fs::read_to_string(self.key.with_extension("pub")).map(|s| s.trim().into()).map_err(|e| e.to_string())
    }

    /// Eigenes sichern, Fremdes holen, beides hochladen. `remote` leer: nur örtlich
    pub fn sync(&self, remote: &str) -> Result<(), String> {
        fs::create_dir_all(&self.dir).map_err(|e| e.to_string())?;
        if !self.dir.join(".git").exists() {
            self.git(&["init", "-q", "-b", "main"])?;
        }
        self.commit()?;
        if remote.is_empty() {
            return Ok(());
        }
        if self.git(&["remote", "set-url", "origin", remote]).is_err() {
            self.git(&["remote", "add", "origin", remote])?;
        }
        self.git(&["fetch", "-q", "origin"])?;
        if self.git(&["rev-parse", "-q", "--verify", "origin/main"]).is_ok() {
            // Beide Seiten behalten; ist dieselbe Datei geändert, gilt die Fassung vom Boot
            if let Err(e) = self.git(&["merge", "-q", "--no-edit", "--allow-unrelated-histories", "-X", "ours", "origin/main"]) {
                // Hier geändert, dort gelöscht: Das löst git nicht selbst. Die Fassung hier bleibt
                if self.git(&["rev-parse", "-q", "--verify", "MERGE_HEAD"]).is_err() {
                    return Err(e);
                }
                self.git(&["add", "-A"])?;
                self.git(&["commit", "-q", "--no-edit"])?;
            }
            self.digest().map_err(|e| e.to_string())?;
            self.commit()?;
        }
        if self.git(&["rev-parse", "-q", "--verify", "HEAD"]).is_ok() {
            self.git(&["push", "-q", "origin", "HEAD:main"])?;
        }
        Ok(())
    }

    fn commit(&self) -> Result<(), String> {
        self.git(&["add", "-A"])?;
        if self.git(&["status", "--porcelain"])?.is_empty() {
            return Ok(());
        }
        self.git(&["commit", "-q", "-m", "Logbuch von Bord"]).map(drop)
    }
}
