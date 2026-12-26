//! Aufzeichnung aller NMEA-Sätze, gepackt, mit Zeit als TAG-Block nach NMEA 0183 4.x (`\c:<ms>*hh\$…`).
//! Eine Datei je Start und höchstens 6 h; die ältesten weichen, wenn der Platz voll ist.
use crate::demo::iso;
use crate::nmea::{checksum, valid};
use flate2::read::GzDecoder;
use flate2::write::GzEncoder;
use flate2::Compression;
use serde::Serialize;
use std::fs::{self, File};
use std::io::{self, BufRead, BufReader, Write};
use std::path::{Path, PathBuf};

const END: &str = ".nmea.gz";
/// Setzungen: s je Datei, s bis zum Sichern auf die Karte, Platz insgesamt in Bytes
const LONGEST: f64 = 6.0 * 3600.0;
const FLUSH: f64 = 30.0;
const SPACE: u64 = 2_000_000_000;

struct Open {
    out: GzEncoder<File>,
    start: f64,
    flushed: f64,
}

pub struct Recorder {
    dir: PathBuf,
    space: u64,
    open: Option<Open>,
    pub error: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct Recording {
    pub name: String,
    pub size: u64,
    /// Unixzeit der letzten Änderung
    pub end: f64,
}

impl Recorder {
    pub fn new(dir: PathBuf) -> Self {
        Self { dir, space: SPACE, open: None, error: None }
    }

    pub fn with_space(dir: PathBuf, space: u64) -> Self {
        Self { space, ..Self::new(dir) }
    }

    pub fn write(&mut self, sentence: &str, clock: f64) {
        self.error = self.append(sentence, clock).err().map(|e| e.to_string());
        if self.error.is_some() {
            self.open = None;
        }
    }

    fn append(&mut self, sentence: &str, clock: f64) -> io::Result<()> {
        // Stellt das GPS die Uhr weit um, beginnt eine neue Datei
        if self.open.as_ref().is_none_or(|o| !(-60.0..LONGEST).contains(&(clock - o.start))) {
            self.close();
            self.open = Some(Open { out: GzEncoder::new(self.create(clock)?, Compression::default()), start: clock, flushed: clock });
        }
        let Some(o) = &mut self.open else { return Ok(()) };
        let tag = format!("c:{}", (clock * 1000.0) as i64);
        writeln!(o.out, "\\{tag}*{:02X}\\{sentence}", checksum(&tag))?;
        if (clock - o.flushed).abs() >= FLUSH {
            // Nach einem Stromausfall ist die Datei bis hier lesbar
            o.out.flush()?;
            o.flushed = clock;
        }
        Ok(())
    }

    fn create(&self, clock: f64) -> io::Result<File> {
        fs::create_dir_all(&self.dir)?;
        let mut list = self.list();
        let mut total: u64 = list.iter().map(|r| r.size).sum();
        // Neueste zuerst, also von hinten
        while total > self.space {
            let Some(old) = list.pop() else { break };
            fs::remove_file(self.dir.join(&old.name))?;
            total -= old.size;
        }
        let name = iso(clock).replace([':', '-'], "");
        let mut n = 1;
        loop {
            let path = self.dir.join(if n == 1 { format!("{name}{END}") } else { format!("{name}_{n}{END}") });
            match File::create_new(path) {
                Err(e) if e.kind() == io::ErrorKind::AlreadyExists && n < 100 => n += 1,
                r => return r,
            }
        }
    }

    pub fn flush(&mut self) {
        if let Some(o) = &mut self.open {
            let _ = o.out.flush();
        }
    }

    pub fn close(&mut self) {
        if let Some(o) = self.open.take() {
            let _ = o.out.finish();
        }
    }

    /// Neueste zuerst
    pub fn list(&self) -> Vec<Recording> {
        let mut all: Vec<Recording> = fs::read_dir(&self.dir)
            .into_iter()
            .flatten()
            .flatten()
            .filter_map(|f| {
                let (name, m) = (f.file_name().into_string().ok()?, f.metadata().ok()?);
                let end = m.modified().ok()?.duration_since(std::time::UNIX_EPOCH).ok()?.as_secs_f64();
                name.ends_with(END).then_some(Recording { name, size: m.len(), end })
            })
            .collect();
        all.sort_by(|a, b| b.name.cmp(&a.name));
        all
    }

    pub fn path(&self, name: &str) -> Option<PathBuf> {
        let plain = name.strip_suffix(END).is_some_and(|n| n.chars().all(|c| c.is_ascii_alphanumeric() || c == '_'));
        Some(self.dir.join(name)).filter(|p| plain && p.is_file())
    }
}

/// Sätze einer Aufzeichnung mit ihrer Zeit. Reißt die Datei mittendrin ab, endet sie dort
pub fn read(path: &Path) -> io::Result<impl Iterator<Item = (f64, String)>> {
    let lines = BufReader::new(GzDecoder::new(File::open(path)?)).lines();
    Ok(lines.map_while(Result::ok).filter_map(|l| {
        let time = l.strip_prefix("\\c:")?.split_once('*')?.0.parse::<f64>().ok()? / 1000.0;
        Some((time, valid(&l)?.to_string()))
    }))
}
