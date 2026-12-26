//! Dateien des Servers: Einstellungen, Track (SQLite), Seekarten (MBTiles).
use crate::geo::Pos;
use crate::sources::Source;
use crate::state::{Limits, Values};
use rusqlite::{params, Connection, OpenFlags, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::fs;
use std::io;
use std::path::Path;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Config {
    pub sources: Vec<Source>,
    pub limits: Limits,
    /// Privates Repo fürs Logbuch, `git@github.com:Name/Repo.git`. Leer = nur auf dem Pi
    pub logbook: String,
    /// Karten von freenauticalchart.net/download
    pub charts: Vec<String>,
    /// Karten höchstens so oft erneuern, Tage. 0 = nur auf Knopfdruck; ein Satz hat rund 550 MB
    pub chart_days: u32,
    /// Stündlicher Eintrag in Fahrt, Ablegen und Ankommen
    pub auto_log: bool,
}

impl Default for Config {
    fn default() -> Self {
        Self {
            sources: vec![Source::Udp { port: 10110 }],
            limits: Limits::default(),
            logbook: String::new(),
            charts: vec!["fnc-de".into()],
            chart_days: 30,
            auto_log: true,
        }
    }
}

impl Config {
    pub fn check(&self) -> Result<(), String> {
        let name = |s: &str| !s.is_empty() && s.chars().all(|c| c.is_ascii_lowercase() || c == '-');
        if !self.charts.iter().all(|c| name(c)) {
            return Err("Unbekannte Karte".into());
        }
        // git kennt auch Adressen, die Befehle ausführen
        let repo = self.logbook.strip_prefix("git@github.com:").unwrap_or(&self.logbook);
        if !repo.is_empty() && (repo == self.logbook || !repo.chars().all(|c| c.is_ascii_alphanumeric() || "/-_.".contains(c))) {
            return Err("Das Logbuch-Repo hat die Form git@github.com:Name/Repo.git".into());
        }
        let l = &self.limits;
        if ![l.depth, l.cpa, l.tcpa, l.arrival].iter().all(|v| v.is_finite() && *v >= 0.0) {
            return Err("Grenzwerte dürfen nicht negativ sein".into());
        }
        Ok(())
    }
}

/// Erst daneben schreiben, dann umbenennen: Bei Stromausfall bleibt die alte Datei heil
pub fn write(path: &Path, data: &[u8]) -> io::Result<()> {
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir)?;
    }
    let side = path.with_extension("neu");
    let mut f = fs::File::create(&side)?;
    io::Write::write_all(&mut f, data)?;
    f.sync_all()?;
    fs::rename(side, path)
}

/// Wie `save`, aber nur für den Dienst selbst lesbar
pub fn save_secret<T: Serialize>(path: &Path, value: &T) -> io::Result<()> {
    use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
    let side = path.with_extension("neu");
    fs::OpenOptions::new().create(true).write(true).truncate(true).mode(0o600).open(&side)?;
    fs::set_permissions(&side, fs::Permissions::from_mode(0o600))?;
    save(path, value)
}

pub fn save<T: Serialize>(path: &Path, value: &T) -> io::Result<()> {
    write(path, &serde_json::to_vec_pretty(value)?)
}

pub fn load<T: for<'a> Deserialize<'a> + Default>(path: &Path) -> T {
    match fs::read(path) {
        Ok(b) => serde_json::from_slice(&b).unwrap_or_else(|e| {
            eprintln!("{}: {e}, es gelten die Vorgaben", path.display());
            let _ = fs::rename(path, path.with_extension("defekt"));
            T::default()
        }),
        Err(_) => T::default(),
    }
}

/// Fahrt mit allen Messwerten; taugt später auch zum Prüfen der Polaren
pub struct Track(Connection);

#[derive(Clone, Debug, Serialize)]
pub struct Point {
    pub time: f64,
    pub lat: f64,
    pub lon: f64,
    pub sog: Option<f64>,
    pub depth: Option<f64>,
    pub tws: Option<f64>,
}

impl Track {
    pub fn open(path: &Path) -> rusqlite::Result<Self> {
        let c = Connection::open(path)?;
        c.execute_batch(
            "pragma journal_mode = wal;
             pragma synchronous = normal;
             create table if not exists track (time real primary key, lat real not null, lon real not null, sog real, cog real, heading real,
               stw real, depth real, awa real, aws real, twa real, tws real, twd real) without rowid;",
        )?;
        Ok(Self(c))
    }

    pub fn add(&self, time: f64, p: Pos, v: &Values) -> rusqlite::Result<()> {
        self.0
            .prepare_cached("insert or replace into track values (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13)")?
            .execute(params![time, p.lat, p.lon, v.sog, v.cog, v.heading, v.stw, v.depth, v.awa, v.aws, v.twa, v.tws, v.twd])?;
        Ok(())
    }

    /// Höchstens `max` Punkte, gleichmäßig ausgedünnt
    pub fn between(&self, from: f64, to: f64, max: usize) -> rusqlite::Result<Vec<Point>> {
        let n: usize = self.0.query_row("select count(*) from track where time between ?1 and ?2", [from, to], |r| r.get(0))?;
        let step = n.div_ceil(max.max(1)).max(1);
        let mut q = self.0.prepare_cached("select time, lat, lon, sog, depth, tws from track where time between ?1 and ?2 order by time")?;
        let rows = q.query_map([from, to], |r| Ok(Point { time: r.get(0)?, lat: r.get(1)?, lon: r.get(2)?, sog: r.get(3)?, depth: r.get(4)?, tws: r.get(5)? }))?;
        rows.enumerate().filter(|(i, _)| i % step == 0 || i + 1 == n).map(|(_, r)| r).collect()
    }

    /// Gefahrene Strecke, sm. Lücken über 10 min zählen nicht
    pub fn distance(&self, from: f64, to: f64) -> rusqlite::Result<f64> {
        let mut q = self.0.prepare_cached("select time, lat, lon from track where time between ?1 and ?2 order by time")?;
        let list: Vec<(f64, Pos)> = q.query_map([from, to], |r| Ok((r.get(0)?, Pos { lat: r.get(1)?, lon: r.get(2)? })))?.collect::<Result<_, _>>()?;
        Ok(list.windows(2).filter(|p| p[1].0 - p[0].0 < 600.0).map(|p| p[0].1.distance(p[1].1)).sum())
    }
}

/// Kacheln einer MBTiles-Datei
pub struct Tiles(Connection);

impl Tiles {
    pub fn open(path: &Path) -> rusqlite::Result<Self> {
        let c = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX)?;
        c.query_row("select 1 from tiles limit 1", [], |_| Ok(()))?;
        Ok(Self(c))
    }

    pub fn get(&self, z: u32, x: u32, y: u32) -> rusqlite::Result<Option<Vec<u8>>> {
        // MBTiles zählt die Zeilen von Süden
        let Some(row) = 1u32.checked_shl(z).and_then(|n| n.checked_sub(1 + y)) else { return Ok(None) };
        self.0.prepare_cached("select tile_data from tiles where zoom_level = ?1 and tile_column = ?2 and tile_row = ?3")?.query_row([z, x, row], |r| r.get(0)).optional()
    }

    /// Angaben der Datei: name, bounds, minzoom, maxzoom …
    pub fn info(&self) -> rusqlite::Result<serde_json::Map<String, serde_json::Value>> {
        let mut q = self.0.prepare("select name, value from metadata where name in ('name', 'bounds', 'minzoom', 'maxzoom', 'format')")?;
        let rows = q.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?.into())))?;
        rows.collect()
    }
}
