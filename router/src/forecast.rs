//! Vorhersageraster aus `tools/forecast.py`.
use crate::geo::{Pos, Vector};
use serde::Deserialize;
use std::collections::HashMap;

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
    data: Vec<u8>,
}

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
        Ok(Self { meta, data })
    }

    pub fn end(&self) -> f64 {
        self.meta.start + 3600.0 * self.meta.hours[self.meta.hours.len() - 1]
    }

    fn value(&self, k: usize, t: usize, cell: usize) -> Option<f64> {
        let m = &self.meta;
        let b = self.data[(k * m.hours.len() + t) * m.cols * m.rows + cell];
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
        Some([
            (i, (1.0 - fx) * (1.0 - fy)),
            (i + 1, fx * (1.0 - fy)),
            (i + m.cols, (1.0 - fx) * fy),
            (i + m.cols + 1, fx * fy),
        ])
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
    rasters: HashMap<String, Raster>,
}

impl Forecast {
    pub fn add(&mut self, name: &str, r: Raster) {
        self.rasters.insert(name.into(), r);
    }

    fn all<'a>(&'a self, names: &'static [&'static str]) -> impl Iterator<Item = &'a Raster> {
        names.iter().filter_map(|n| self.rasters.get(*n))
    }

    const CURRENT: &'static [&'static str] = &["current_db", "current_wb", "current_far"];

    /// Liegt hier Wasser? `None`: kein Strömungsmodell
    pub fn wet(&self, p: Pos) -> Option<bool> {
        self.all(Self::CURRENT).find_map(|r| r.wet(p))
    }

    /// Letzte Zeit mit Windvorhersage
    pub fn end(&self) -> f64 {
        self.all(&["wind_near", "wind_far"]).map(Raster::end).fold(0.0, f64::max)
    }

    fn current(&self, p: Pos, time: f64) -> Option<(Vector, bool)> {
        self.all(Self::CURRENT).find_map(|r| {
            let past = ((time - r.end()) / TIDES).ceil().max(0.0);
            let v = r.sample(p, time - past * TIDES, |v: [f64; 2]| [v[1] * KN, v[0] * KN])?;
            Some((v, past > 0.0))
        })
    }

    /// `None`: kein Wind für Ort oder Zeit
    pub fn at(&self, p: Pos, time: f64) -> Option<Weather> {
        let [n, e, gust] = self
            .all(&["wind_near", "wind_far"])
            .find_map(|r| r.sample(p, time, |v: [f64; 3]| [v[1] * KN, v[0] * KN, v[2] * KN]))?;
        let (current, tide_repeated) = self.current(p, time).unwrap_or_default();
        // Richtung als Einheitsvektor mitteln
        let waves = self.all(&["waves_near", "waves_far"]).find_map(|r| {
            r.sample(p, time, |v: [f64; 3]| {
                let (s, c) = (v[2] * crate::geo::RAD).sin_cos();
                [v[0], v[1] * PEAK, c, s]
            })
        });
        let [hs, tp, c, s] = waves.unwrap_or([0.0, 4.0, 1.0, 0.0]);
        Some(Weather {
            wind: [n, e],
            gust: gust.max(n.hypot(e)),
            current,
            tide_repeated,
            hs,
            tp: tp.max(1.0),
            wave_from: crate::geo::polar([c, s]).1,
        })
    }
}
