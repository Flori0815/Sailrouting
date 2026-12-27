//! Vorhersageraster aus `tools/forecast.py`.
//!
//! Je Größe (Wind, Wellen, Strom) dürfen beliebig viele Raster übereinanderliegen. Es gilt das feinste,
//! das am Ort etwas weiß; ein neues Detailmodell braucht hier keinen Eintrag, nur einen Namen `current_…`.
use crate::geo::{Pos, Vector};
use serde::Deserialize;

/// kn je m/s
const KN: f64 = 3600.0 / 1852.0;
/// Zwei Tiden (doppelte M2-Periode), s. Nach dem Ende der Vorhersage wiederholt sich der Strom.
const TIDES: f64 = 24.8412 * 3600.0;
/// Peak- zu mittlerer Energieperiode Tm-1,0 bei JONSWAP mit γ = 3,3; nachgerechnet in tests/forecast.rs
pub const PEAK: f64 = 1.106;

#[derive(Deserialize, Clone)]
pub struct Meta {
    pub west: f64,
    pub south: f64,
    pub dlon: f64,
    pub dlat: f64,
    pub cols: usize,
    pub rows: usize,
    pub start: f64,
    pub hours: Vec<f64>,
    /// Wert je Stufe; negativ: Werte mit Vorzeichen
    pub scale: Vec<f64>,
    pub delta: bool,
}

pub struct Raster {
    pub meta: Meta,
    /// Nur Zellen, die je einen Wert haben: [Größe][Zeit][Platz]. Die Elbe füllt ihr Rechteck nur zu einem Zehntel
    data: Vec<u8>,
    /// Zelle → Platz in `data`
    slot: Vec<u32>,
    used: usize,
}

const DRY: u32 = u32::MAX;

impl Raster {
    pub fn new(meta: Meta, mut data: Vec<u8>) -> Result<Self, String> {
        let n = meta.cols * meta.rows;
        if data.len() != n * meta.hours.len() * meta.scale.len() || meta.cols < 2 || meta.rows < 2 || meta.hours.is_empty() {
            return Err(format!("Raster hat {} Byte, passt nicht zur Beschreibung", data.len()));
        }
        if meta.delta {
            for part in data.chunks_mut(n * meta.hours.len()) {
                for i in n..part.len() {
                    part[i] = part[i].wrapping_add(part[i - n]);
                }
            }
        }
        let mut slot = vec![DRY; n];
        for (k, part) in data.chunks(n * meta.hours.len()).enumerate() {
            let none = if meta.scale[k] < 0.0 { 0x80 } else { 0xff };
            part.iter().enumerate().filter(|(_, b)| **b != none).for_each(|(i, _)| slot[i % n] = 0);
        }
        let mut used = 0;
        for s in slot.iter_mut().filter(|s| **s != DRY) {
            *s = used as u32;
            used += 1;
        }
        // Vorn zusammenschieben: Die Plätze liegen nie hinter ihrer Zelle
        let mut to = 0;
        for i in 0..data.len() {
            if slot[i % n] != DRY {
                data[to] = data[i];
                to += 1;
            }
        }
        data.truncate(to);
        data.shrink_to_fit();
        Ok(Self { meta, data, slot, used })
    }

    pub fn end(&self) -> f64 {
        self.meta.start + 3600.0 * self.meta.hours[self.meta.hours.len() - 1]
    }

    fn value(&self, k: usize, t: usize, cell: usize) -> Option<f64> {
        let m = &self.meta;
        let slot = self.slot[cell];
        if slot == DRY {
            return None;
        }
        let b = self.data[(k * m.hours.len() + t) * self.used + slot as usize];
        let s = m.scale[k];
        match (s < 0.0, b) {
            (true, 0x80) | (false, 0xff) => None,
            (true, b) => Some(f64::from(b as i8) * -s),
            (false, b) => Some(f64::from(b) * s),
        }
    }

    /// Umgebende Zellen mit Gewicht
    fn cells(&self, p: Pos) -> Option<[(usize, f64); 4]> {
        let m = &self.meta;
        let (x, y) = ((p.lon - m.west) / m.dlon, (p.lat - m.south) / m.dlat);
        if !(x >= 0.0 && y >= 0.0 && x <= (m.cols - 1) as f64 && y <= (m.rows - 1) as f64) {
            return None;
        }
        let (c, r) = ((x as usize).min(m.cols - 2), (y as usize).min(m.rows - 2));
        let (fx, fy) = (x - c as f64, y - r as f64);
        let i = r * m.cols + c;
        Some([(i, (1.0 - fx) * (1.0 - fy)), (i + 1, fx * (1.0 - fy)), (i + m.cols, (1.0 - fx) * fy), (i + m.cols + 1, fx * fy)])
    }

    /// Abstand zum Rand des Rechtecks in Grad Breite
    fn inside(&self, p: Pos) -> f64 {
        let m = &self.meta;
        let (x, y) = (p.lon - m.west, p.lat - m.south);
        let (w, h) = (m.dlon * (m.cols - 1) as f64, m.dlat * (m.rows - 1) as f64);
        (x.min(w - x) * (p.lat * crate::geo::RAD).cos()).min(y.min(h - y))
    }

    /// Wasserzelle des Strömungsmodells?
    pub fn wet(&self, p: Pos) -> Option<bool> {
        let c = self.cells(p)?;
        let near = c.iter().max_by(|a, b| a.1.total_cmp(&b.1))?;
        Some(self.value(0, 0, near.0).is_some())
    }

    /// Linear in Ort und Zeit; fehlende Nachbarn zählen nicht mit. `f` macht aus den Rohwerten
    /// einer Zelle etwas, das sich mitteln lässt.
    fn sample<const N: usize, const M: usize>(&self, p: Pos, time: f64, f: impl Fn([f64; N]) -> [f64; M]) -> Option<[f64; M]> {
        let h = (time - self.meta.start) / 3600.0;
        let hours = &self.meta.hours;
        if h < hours[0] - 1.0 || h > hours[hours.len() - 1] + 1e-6 {
            return None;
        }
        let cells = self.cells(p)?;
        let i = hours.partition_point(|x| *x <= h).clamp(1, hours.len() - 1);
        let ft = ((h - hours[i - 1]) / (hours[i] - hours[i - 1])).clamp(0.0, 1.0);
        let (mut sum, mut weight) = ([0.0; M], 0.0);
        for (t, wt) in [(i - 1, 1.0 - ft), (i, ft)] {
            for (c, w) in cells {
                let w = w * wt;
                let mut raw = [0.0; N];
                if w > 0.0 && raw.iter_mut().enumerate().all(|(k, r)| self.value(k, t, c).map(|v| *r = v).is_some()) {
                    f(raw).iter().zip(&mut sum).for_each(|(v, s)| *s += w * v);
                    weight += w;
                }
            }
        }
        (weight > 0.05).then(|| sum.map(|s| s / weight))
    }
}

#[derive(Clone, Copy, Debug, Default)]
pub struct Weather {
    /// Wind über Grund als Bewegung der Luft, kn
    pub wind: Vector,
    pub gust: f64,
    pub current: Vector,
    /// Strom über das Ende der Vorhersage fortgeschrieben
    pub tide_repeated: bool,
    pub hs: f64,
    pub tp: f64,
    pub wave_from: f64,
}

#[derive(Default)]
pub struct Forecast {
    /// Je Größe das feinste zuerst
    wind: Vec<(String, Raster)>,
    waves: Vec<(String, Raster)>,
    current: Vec<(String, Raster)>,
}

impl Forecast {
    pub fn add(&mut self, name: &str, r: Raster) {
        let list = match name.split('_').next() {
            Some("wind") => &mut self.wind,
            Some("waves") => &mut self.waves,
            _ => &mut self.current,
        };
        list.retain(|(n, _)| n != name);
        list.push((name.into(), r));
        // Bei gleichen Maschen das kürzere: Feinere Modelle rechnen weniger weit voraus
        let key = |r: &Raster| ((r.meta.dlat * 1e5).round(), r.end() - r.meta.start);
        list.sort_by(|(n, a), (o, b)| key(a).partial_cmp(&key(b)).unwrap_or(std::cmp::Ordering::Equal).then_with(|| n.cmp(o)));
    }

    /// Liegt hier Wasser? `None`: kein Strömungsmodell
    pub fn wet(&self, p: Pos) -> Option<bool> {
        self.current.iter().find_map(|(_, r)| r.wet(p))
    }

    /// Letzte Zeit mit Windvorhersage
    pub fn end(&self) -> f64 {
        self.wind.iter().map(|(_, r)| r.end()).fold(0.0, f64::max)
    }

    /// Das feinste Modell, an seinem Rand über eine Masche des gröberen in dieses überblendet. Sonst fände
    /// die Suche an der Naht Strom, den es nicht gibt.
    /// Auch nach seinem Ende geht das feine vor: Auf der Elbe lag es mit der Tide von vor 24,8 h um 0,2 bis
    /// 0,3 kn daneben, das grobe mit eigener Vorhersage um 0,6 bis 0,9 kn (27./28.12.2026)
    fn current(&self, p: Pos, time: f64) -> Option<(Vector, bool)> {
        let mut found: Option<(Vector, bool)> = None;
        // Anteil, der für die gröberen bleibt, und wie weit das vorige vom Rand weg ist
        let (mut rest, mut edge) = (1.0, 0.0);
        for (_, r) in &self.current {
            let past = ((time - r.end()) / TIDES).ceil().max(0.0);
            let Some(v) = r.sample(p, time - past * TIDES, |v: [f64; 2]| [v[1] * KN, v[0] * KN]) else { continue };
            match &mut found {
                None => found = Some((v, past > 0.0)),
                Some((sum, _)) => {
                    rest *= 1.0 - (edge / r.meta.dlat).clamp(0.0, 1.0);
                    // Bisherige Summe behält 1 - rest
                    *sum = [sum[0] + rest * (v[0] - sum[0]), sum[1] + rest * (v[1] - sum[1])];
                }
            }
            edge = r.inside(p);
            // Weiter innen als die gröbste Masche mischt nichts mehr
            if rest <= 0.0 || self.current.last().is_some_and(|(_, l)| edge >= l.meta.dlat) {
                break;
            }
        }
        found
    }

    /// `None`: kein Wind für Ort oder Zeit
    pub fn at(&self, p: Pos, time: f64) -> Option<Weather> {
        let [n, e, gust] = self.wind.iter().find_map(|(_, r)| r.sample(p, time, |v: [f64; 3]| [v[1] * KN, v[0] * KN, v[2] * KN]))?;
        let (current, tide_repeated) = self.current(p, time).unwrap_or_default();
        // Richtung als Einheitsvektor mitteln
        let waves = self.waves.iter().find_map(|(_, r)| {
            r.sample(p, time, |v: [f64; 3]| {
                let (s, c) = (v[2] * crate::geo::RAD).sin_cos();
                [v[0], v[1] * PEAK, c, s]
            })
        });
        let [hs, tp, c, s] = waves.unwrap_or([0.0, 4.0, 1.0, 0.0]);
        Some(Weather { wind: [n, e], gust: gust.max(n.hypot(e)), current, tide_repeated, hs, tp: tp.max(1.0), wave_from: crate::geo::polar([c, s]).1 })
    }
}
