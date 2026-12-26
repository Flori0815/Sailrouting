//! Fahrt der Obrigado aus `data/polar.json` (SailSim, `sailsim polars`).
//!
//! Gleiche Regeln wie `polars/polar.js` dort; `tests/polar.rs` vergleicht beide.
use crate::geo::{polar, wrap, RAD};
use serde::Deserialize;

/// g in kn/s, für die Wellen im Strom
const G: f64 = 9.81 / (1852.0 / 3600.0);

#[derive(Deserialize)]
struct Sail {
    id: String,
    name: String,
    code0: f64,
}

#[derive(Deserialize)]
struct Data {
    tws: Vec<f64>,
    twa: Vec<f64>,
    hs: Vec<f64>,
    tp: Vec<f64>,
    wave: Vec<f64>,
    sails: Vec<Sail>,
    speed: Vec<f32>,
    heel: Vec<f32>,
    leeway: Vec<f32>,
}

pub struct Polar {
    data: Data,
    /// [tws][hs][tp][Segel][twa][Welle][Fahrt, Krängung, Abdrift]: Was zu einem Ort gehört, liegt beisammen
    table: Vec<f32>,
    /// Schnellster Wert der Tabelle, kn
    pub top: f64,
}

#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Limits {
    pub heel: f64,
    /// Kleinster Winkel zum wahren Wind, Grad. Das Modell kreuzt in glattem Wasser am besten mit 31 bis 36°,
    /// zwei ORC-Messbriefe der Dehler 37 nennen 39 bis 45°: 42° ist daraus gesetzt, nicht gemessen.
    pub close: f64,
    pub code0_aws: f64,
    pub code0_awa: [f64; 2],
    /// Faktor auf den Zusatzwiderstand im Seegang
    pub wave_drag: f64,
    /// nicht an Bord
    pub without: Vec<String>,
}

/// Grad
const MARGIN: f64 = 1.5;

impl Default for Limits {
    fn default() -> Self {
        Self { heel: 25.0, close: 42.0, code0_aws: 16.0, code0_awa: [45.0, 110.0], wave_drag: 1.0, without: vec![] }
    }
}

/// Seegang, wie ihn das Boot im Wasser sieht
#[derive(Clone, Copy, Debug, Default)]
pub struct Sea {
    pub hs: f64,
    pub tp: f64,
    pub from: f64,
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Performance {
    pub speed: f64,
    pub heel: f64,
    pub leeway: f64,
    pub sail: usize,
    /// Krängung in der Böe auf diesem Kurs
    pub gust_heel: f64,
    /// Dieselbe, raumschots aber bei halbem Wind: Daran misst sich, ob das Segel passt
    pub strain: f64,
    /// Kein Segel hält die Grenze der Krängung, auch nicht in der Böe
    pub over: bool,
}

fn cell(x: &[f64], v: f64) -> (usize, f64) {
    let i = x.partition_point(|a| *a < v).clamp(1, x.len() - 1);
    (i - 1, ((v - x[i - 1]) / (x[i] - x[i - 1])).clamp(0.0, 1.0))
}

/// Polare für festen Wind und Seegang: je Segel über Windwinkel und Wellenrichtung
pub struct Slice<'a> {
    polar: &'a Polar,
    limits: &'a Limits,
    tws: f64,
    twd: f64,
    sea: Sea,
    /// [Segel][twa][Welle] [Fahrt, Krängung, Abdrift]
    table: Vec<f32>,
    gust: Option<Gust>,
}

/// Wind der Böe über dem Wasser und die Polare dafür
struct Gust {
    tws: f64,
    twd: f64,
    table: Vec<f32>,
}

impl Polar {
    pub fn parse(json: &str) -> Result<Self, String> {
        let mut data: Data = serde_json::from_str(json).map_err(|e| format!("Polare: {e}"))?;
        let n = [&data.tws, &data.twa, &data.hs, &data.tp, &data.wave].iter().fold(data.sails.len(), |n, a| n * a.len());
        if data.speed.len() != n || data.heel.len() != n || data.leeway.len() != n {
            return Err("Polare unvollständig".into());
        }
        let top = data.speed.iter().fold(0.0f32, |a, b| a.max(*b)) as f64 / 100.0;
        let mut table = vec![0.0; 3 * n];
        let (na, nh, np, nw) = (data.twa.len(), data.hs.len(), data.tp.len(), data.wave.len());
        let ns = data.sails.len();
        for i in 0..n {
            let (w, p, h) = (i % nw, i / nw % np, i / (nw * np) % nh);
            let (a, t, s) = (i / (nw * np * nh) % na, i / (nw * np * nh * na) % data.tws.len(), i / (nw * np * nh * na * data.tws.len()));
            let to = 3 * (((((t * nh + h) * np + p) * ns + s) * na + a) * nw + w);
            table[to] = data.speed[i] / 100.0;
            table[to + 1] = data.heel[i] / 10.0;
            table[to + 2] = data.leeway[i] / 10.0;
        }
        (data.speed, data.heel, data.leeway) = Default::default();
        Ok(Self { data, table, top })
    }

    pub fn sail(&self, i: usize) -> (&str, &str) {
        self.data.sails.get(i).map_or(("motor", "Motor"), |s| (&s.id, &s.name))
    }

    /// `tws`, `twd`: Wind über dem Wasser
    pub fn slice<'a>(&'a self, limits: &'a Limits, tws: f64, twd: f64, sea: Sea) -> Slice<'a> {
        Slice { polar: self, limits, tws, twd, sea, table: self.table_at(limits, tws, sea), gust: None }
    }

    fn table_at(&self, limits: &Limits, tws: f64, sea: Sea) -> Vec<f32> {
        let d = &self.data;
        let hs = sea.hs * limits.wave_drag.max(0.0).sqrt();
        let axes = [cell(&d.tws, tws), cell(&d.hs, hs), cell(&d.tp, sea.tp)];
        let size = 3 * d.sails.len() * d.twa.len() * d.wave.len();
        let mut table = vec![0.0f32; size];
        for corner in 0..8 {
            let up = [corner & 1, corner >> 1 & 1, corner >> 2];
            let w = (0..3).map(|k| if up[k] == 1 { axes[k].1 } else { 1.0 - axes[k].1 }).product::<f64>() as f32;
            if w > 0.0 {
                let [t, h, p]: [usize; 3] = std::array::from_fn(|k| axes[k].0 + up[k]);
                let from = ((t * d.hs.len() + h) * d.tp.len() + p) * size;
                table.iter_mut().zip(&self.table[from..from + size]).for_each(|(out, v)| *out += w * v);
            }
        }
        // Unter dem kleinsten Wind der Tabelle linear bis null
        let calm = (tws / d.tws[0]).clamp(0.0, 1.0) as f32;
        if calm < 1.0 {
            table.iter_mut().step_by(3).for_each(|v| *v *= calm);
        }
        table
    }
}

impl Slice<'_> {
    /// Segel so wählen, dass sie auch diese Böe aushalten. Wind über dem Wasser
    pub fn in_gust(mut self, tws: f64, twd: f64) -> Self {
        // Bei fast gleichem Wind reicht die vorhandene Tabelle
        let table = if tws <= self.tws + 0.1 { self.table.clone() } else { self.polar.table_at(self.limits, tws, self.sea) };
        self.gust = Some(Gust { tws, twd, table });
        self
    }

    fn at(&self, table: &[f32], sail: usize, a: (usize, f64), w: (usize, f64)) -> [f64; 3] {
        let nw = self.polar.data.wave.len();
        let i = (sail * self.polar.data.twa.len() + a.0) * nw + w.0;
        let (fa, fw) = (a.1 as f32, w.1 as f32);
        std::array::from_fn(|k| {
            let row = |i: usize| table[3 * i + k] * (1.0 - fw) + table[3 * i + 3 + k] * fw;
            f64::from(row(i) * (1.0 - fa) + row(i + nw) * fa)
        })
    }

    /// Ein bestimmtes Segel; `None`, wenn es hier nicht gefahren wird
    pub fn with(&self, i: usize, track: f64) -> Option<Performance> {
        let d = &self.polar.data;
        let twa = wrap(self.twd - track).abs();
        if twa < self.closest() || self.tws <= 0.0 || self.tws > d.tws[d.tws.len() - 1] || i >= d.sails.len() {
            return None;
        }
        self.one(i, twa, cell(&d.twa, twa), cell(&d.wave, wrap(self.sea.from - track).abs()), self.gust_angles(track))
    }

    /// Windwinkel in der Böe: auf dem Kurs, und höchstens halber Wind.
    ///
    /// Vor dem Wind krängt das Boot kaum, auch mit zu viel Tuch. Es muss aber anluven können, etwa um zu
    /// reffen oder auszuweichen. In der Zeitsimulation (SailSim) lief es mit vollem Groß bei 24 kn und 120°
    /// aus dem Ruder, obwohl die Polare dort nur 19° Krängung nennt; bei halbem Wind sind es 33°.
    fn gust_angles(&self, track: f64) -> [(usize, f64); 2] {
        let twa = self.gust.as_ref().map_or(0.0, |g| wrap(g.twd - track).abs());
        [twa, twa.min(90.0)].map(|a| cell(&self.polar.data.twa, a))
    }

    fn one(&self, i: usize, twa: f64, a: (usize, f64), w: (usize, f64), gusty: [(usize, f64); 2]) -> Option<Performance> {
        let (s, l) = (&self.polar.data.sails[i], self.limits);
        if l.without.contains(&s.id) {
            return None;
        }
        let [speed, heel, leeway] = self.at(&self.table, i, a, w);
        if s.code0 > 0.0 {
            let (sin, cos) = (twa * RAD).sin_cos();
            let (aws, awa) = polar([self.tws * cos + speed, self.tws * sin]);
            let peak = self.gust.as_ref().map_or(aws, |g| polar([g.tws * cos + speed, g.tws * sin]).0);
            if aws.max(peak) > l.code0_aws || awa < l.code0_awa[0] || awa > l.code0_awa[1] {
                return None;
            }
        }
        let (mut gust_heel, mut strain, mut storm) = (heel, heel, false);
        if let Some(g) = &self.gust {
            let [here, abeam] = gusty.map(|a| self.at(&g.table, i, a, w)[1]);
            gust_heel = heel.max(here);
            strain = gust_heel.max(abeam);
            storm = g.tws > self.polar.data.tws[self.polar.data.tws.len() - 1];
        }
        Some(Performance { speed, heel, leeway, sail: i, gust_heel, strain, over: strain > l.heel || storm })
    }

    /// Schnellstes Segel, das auch die Böe aushält, auf Kurs `track` durchs Wasser
    pub fn best(&self, track: f64) -> Performance {
        let d = &self.polar.data;
        let twa = wrap(self.twd - track).abs();
        if twa < self.closest() || self.tws <= 0.0 || self.tws > d.tws[d.tws.len() - 1] {
            return Performance { heel: if twa < self.closest() { 0.0 } else { 90.0 }, ..Default::default() };
        }
        let (a, w) = (cell(&d.twa, twa), cell(&d.wave, wrap(self.sea.from - track).abs()));
        let gusty = self.gust_angles(track);
        let mut found: Option<Performance> = None;
        for p in (0..d.sails.len()).filter_map(|i| self.one(i, twa, a, w, gusty)) {
            let better = found.is_none_or(|b| match (p.over, b.over) {
                (false, true) => true,
                (true, false) => false,
                (false, false) => p.speed > b.speed,
                (true, true) => p.strain < b.strain || (p.strain == b.strain && p.speed > b.speed),
            });
            if better {
                found = Some(p);
            }
        }
        found.unwrap_or(Performance { heel: 90.0, over: true, ..Default::default() })
    }

    fn closest(&self) -> f64 {
        self.limits.close.max(self.polar.data.twa[0])
    }

    /// Winkel für einen Schlag, der auch beim Nachrechnen noch anliegt
    pub fn holds(&self, twa: f64) -> bool {
        twa.abs() >= self.closest() + 0.9 * MARGIN
    }

    /// Windwinkel mit der höchsten Fahrt nach Luv und nach Lee
    pub fn vmg(&self) -> (f64, f64) {
        let mut best = [(0.0, 45.0), (0.0, 170.0)];
        let mut test = |twa: f64| {
            let v = self.best(self.twd - twa).speed * (twa * RAD).cos();
            for (b, v) in best.iter_mut().zip([v, -v]) {
                if v > b.0 {
                    *b = (v, twa);
                }
            }
        };
        // Am Wind liegt es zwischen 35 und 60°, vor dem Wind oberhalb von 130°
        // Etwas Abstand zur Grenze: Genau dort bliebe der Schlag beim Nachrechnen stehen
        (0..13).for_each(|i| test((self.closest() + MARGIN).max(36.0) + 2.0 * i as f64));
        (0..11).for_each(|i| test(130.0 + 5.0 * i as f64));
        (best[0].1, best[1].1)
    }
}

/// Periode im mitbewegten Wasser, tiefes Wasser: ω = σ + σ²U/g. `along`: Strom in Laufrichtung.
/// Ist der Gegenstrom zu stark, brechen die Wellen; dann gilt die kürzeste, die noch ankommt.
pub fn period_in_water(tp: f64, along: f64) -> f64 {
    if along.abs() < 1e-6 {
        return tp;
    }
    let omega = 2.0 * std::f64::consts::PI / tp;
    let root = 1.0 + 4.0 * along * omega / G;
    if root < 0.0 {
        return 0.5 * tp;
    }
    2.0 * std::f64::consts::PI / ((root.sqrt() - 1.0) * G / (2.0 * along))
}
