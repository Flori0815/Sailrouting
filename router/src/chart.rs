//! Tiefenkarte aus `tools/chart.py` und daraus das befahrbare Gebiet für eine Route.
use crate::forecast::Forecast;
use crate::geo::Pos;
use serde::Deserialize;
use std::cmp::Reverse;
use std::collections::BinaryHeap;

const UNKNOWN: u8 = 127;
const LIMITED: u8 = 0x80;

#[derive(Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Meta {
    pub west: f64,
    pub south: f64,
    pub per_lon: f64,
    pub per_lat: f64,
    pub cols: usize,
    pub rows: usize,
}

pub struct Chart {
    pub meta: Meta,
    data: Vec<u8>,
}

impl Chart {
    pub fn new(meta: Meta, data: Vec<u8>) -> Result<Self, String> {
        if data.len() != meta.cols * meta.rows {
            return Err("Karte passt nicht zur Beschreibung".into());
        }
        Ok(Self { meta, data })
    }
    fn at(&self, p: Pos) -> u8 {
        let m = &self.meta;
        let (x, y) = ((p.lon - m.west) * m.per_lon, (p.lat - m.south) * m.per_lat);
        if x < 0.0 || y < 0.0 || x >= m.cols as f64 || y >= m.rows as f64 {
            return UNKNOWN;
        }
        self.data[y as usize * m.cols + x as usize]
    }

    /// Geringste Tiefe unter Kartennull auf der geraden Strecke, m. `None`: nirgends eine Karte.
    /// Die Karte nennt Tiefenbereiche, hier zählt immer ihr flaches Ende
    pub fn shallowest(&self, a: Pos, b: Pos) -> Option<f64> {
        // Halbe Zelle je Schritt wie `Area::samples`
        let n = (a.distance(b) / 0.025).ceil().max(1.0) as usize;
        (0..=n).map(|i| self.at(a.lerp(b, i as f64 / n as f64)) & 127).filter(|d| *d != UNKNOWN).min().map(|d| f64::from(d.max(1) - 1) / 2.0)
    }
}

/// Grenzen des Rechengebiets: Süd, West, Nord, Ost
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Bounds {
    pub south: f64,
    pub west: f64,
    pub north: f64,
    pub east: f64,
}

pub const BLOCKED: u8 = 1;
/// Näher als etwa 0,1 sm an Land oder Flach
pub const NEAR: u8 = 2;
pub const RESTRICTED: u8 = 4;
/// Keine Tiefen, nur Wasser laut Strömungsmodell
pub const UNCHARTED: u8 = 8;
/// Weniger als 1 m Wasser unter dem Kiel, bezogen auf Kartennull
pub const SHALLOW: u8 = 16;
/// Tiefgang der Obrigado mit Ausrüstung, m (SailSim, boats/obrigado.toml)
pub const DRAFT: f64 = 1.537;

/// Befahrbares Gebiet im Raster der Karte
pub struct Area {
    pub bounds: Bounds,
    per_lon: f64,
    per_lat: f64,
    cols: usize,
    rows: usize,
    flags: Vec<u8>,
    /// Grobes Raster aus Blöcken von `k` x `k` Zellen
    k: usize,
    wide: usize,
    high: usize,
    open: Vec<bool>,
    /// Abstand zum nächsten Block mit Hindernis, sm
    clear: Vec<f32>,
}

/// Obergrenze für das grobe Raster
const BLOCKS: usize = 400_000;

impl Area {
    pub fn new(chart: &Chart, forecast: &Forecast, bounds: Bounds, depth: f64, avoid_restricted: bool, zones: &[Vec<Pos>]) -> Self {
        let (per_lon, per_lat) = (chart.meta.per_lon, chart.meta.per_lat);
        // Zellen genau auf denen der Karte, sonst gehen schmale Rinnen verloren
        let bounds = Bounds {
            south: chart.meta.south + ((bounds.south - chart.meta.south) * per_lat).floor() / per_lat,
            west: chart.meta.west + ((bounds.west - chart.meta.west) * per_lon).floor() / per_lon,
            ..bounds
        };
        let cols = ((bounds.east - bounds.west) * per_lon).ceil() as usize;
        let rows = ((bounds.north - bounds.south) * per_lat).ceil() as usize;
        // Bis zu diesem Schlüssel zu flach
        let shallow = (2.0 * depth).ceil() as u8;
        let mut flags = vec![0u8; cols * rows];
        for r in 0..rows {
            let lat = bounds.south + (r as f64 + 0.5) / per_lat;
            for c in 0..cols {
                let p = Pos { lat, lon: bounds.west + (c as f64 + 0.5) / per_lon };
                let v = chart.at(p);
                let d = v & 127;
                let mut f = if v & LIMITED != 0 { RESTRICTED } else { 0 };
                if d == UNKNOWN {
                    f = if forecast.wet(p) == Some(true) { UNCHARTED } else { BLOCKED };
                } else if d <= shallow || (avoid_restricted && f != 0) {
                    f |= BLOCKED;
                } else if f64::from(d - 1) / 2.0 < DRAFT + 1.0 {
                    f |= SHALLOW;
                }
                flags[r * cols + c] = f;
            }
        }
        let mut area = Self { bounds, per_lon, per_lat, cols, rows, flags, k: 1, wide: 0, high: 0, open: vec![], clear: vec![] };
        for z in zones {
            area.block(z);
        }
        area.mark_near();
        area.coarsen();
        area
    }

    fn block(&mut self, zone: &[Pos]) {
        if zone.len() < 3 {
            return;
        }
        for r in 0..self.rows {
            let lat = self.bounds.south + (r as f64 + 0.5) / self.per_lat;
            let mut cuts: Vec<f64> = (0..zone.len())
                .filter_map(|i| {
                    let (a, b) = (zone[i], zone[(i + 1) % zone.len()]);
                    ((a.lat > lat) != (b.lat > lat)).then(|| a.lon + (lat - a.lat) / (b.lat - a.lat) * (b.lon - a.lon))
                })
                .collect();
            cuts.sort_by(f64::total_cmp);
            for pair in cuts.chunks_exact(2) {
                let x = |lon: f64| ((lon - self.bounds.west) * self.per_lon).clamp(0.0, self.cols as f64) as usize;
                self.flags[r * self.cols + x(pair[0])..r * self.cols + x(pair[1])].iter_mut().for_each(|f| *f |= BLOCKED);
            }
        }
    }

    fn mark_near(&mut self) {
        let n = self.cols;
        // Erst waagerecht, dann senkrecht je zwei Zellen weit
        let mut side = vec![false; self.flags.len()];
        for (row, out) in self.flags.chunks(n).zip(side.chunks_mut(n)) {
            for c in 0..n {
                if row[c] & BLOCKED != 0 {
                    out[c.saturating_sub(2)..(c + 3).min(n)].fill(true);
                }
            }
        }
        for r in 0..self.rows {
            for q in r.saturating_sub(2)..(r + 3).min(self.rows) {
                for c in 0..n {
                    if side[q * n + c] {
                        self.flags[r * n + c] |= NEAR;
                    }
                }
            }
        }
    }

    fn coarsen(&mut self) {
        let mut k = 2;
        while self.cols.div_ceil(k) * self.rows.div_ceil(k) > BLOCKS {
            k += 1;
        }
        let (wide, high) = (self.cols.div_ceil(k), self.rows.div_ceil(k));
        let mut open = vec![false; wide * high];
        let mut clear = vec![f32::MAX; wide * high];
        for r in 0..self.rows {
            for c in 0..self.cols {
                let i = r / k * wide + c / k;
                if self.flags[r * self.cols + c] & BLOCKED == 0 {
                    open[i] = true;
                } else {
                    clear[i] = 0.0;
                }
            }
        }
        (self.k, self.wide, self.high, self.open) = (k, wide, high, open);
        // Zwei Durchgänge genügen für den Abstand entlang gerader und schräger Nachbarn
        for forward in [true, false] {
            for i in 0..wide * high {
                let i = if forward { i } else { wide * high - 1 - i };
                let (r, c) = (i / wide, i % wide);
                let (x, y) = self.block_size(r);
                let s: isize = if forward { -1 } else { 1 };
                for (dr, dc) in [(0, s), (s, 0), (s, -1), (s, 1)] {
                    let (q, p) = (r as isize + dr, c as isize + dc);
                    if q >= 0 && p >= 0 && (q as usize) < high && (p as usize) < wide {
                        let d = (dr as f64 * y).hypot(dc as f64 * x) as f32;
                        clear[i] = clear[i].min(clear[q as usize * wide + p as usize] + d);
                    }
                }
            }
        }
        // Vom Blockrand aus gerechnet und die 8 % Umweg der Nachbarschritte abgezogen
        let (x, y) = self.block_size(high / 2);
        let margin = x.hypot(y) as f32;
        clear.iter_mut().for_each(|d| *d = (*d * 0.92 - margin).max(0.0));
        self.clear = clear;
    }

    /// Breite und Höhe eines Blocks in sm
    fn block_size(&self, r: usize) -> (f64, f64) {
        let lat = self.bounds.south + ((r * self.k) as f64) / self.per_lat;
        (60.0 * self.k as f64 / self.per_lon * (lat * crate::geo::RAD).cos(), 60.0 * self.k as f64 / self.per_lat)
    }

    fn cell(&self, p: Pos) -> Option<(usize, usize)> {
        let (x, y) = ((p.lon - self.bounds.west) * self.per_lon, (p.lat - self.bounds.south) * self.per_lat);
        (x >= 0.0 && y >= 0.0 && x < self.cols as f64 && y < self.rows as f64).then_some((y as usize, x as usize))
    }

    pub fn flags(&self, p: Pos) -> u8 {
        self.cell(p).map_or(BLOCKED, |(r, c)| self.flags[r * self.cols + c])
    }

    /// Zahl der Blöcke und Block eines Orts, zum Merken von Werten je Gegend
    pub fn blocks(&self) -> usize {
        self.open.len()
    }

    pub fn coarse(&self, p: Pos) -> Option<usize> {
        self.cell(p).map(|(r, c)| r / self.k * self.wide + c / self.k)
    }

    /// Mindestens so weit ist ringsum frei, sm
    pub fn clearance(&self, p: Pos) -> f64 {
        self.coarse(p).map_or(0.0, |i| f64::from(self.clear[i]))
    }

    /// Alle Merkmale entlang der Strecke; `None`, wenn sie über ein Hindernis führt
    pub fn line(&self, a: Pos, b: Pos) -> Option<u8> {
        self.samples(a, b).try_fold(0, |all, f| (f & BLOCKED == 0).then_some(all | f))
    }

    /// Wie `line` für ein Teilstück einer schon geprüften Strecke
    pub fn part(&self, a: Pos, b: Pos) -> u8 {
        self.samples(a, b).fold(0, |all, f| all | f) & !BLOCKED
    }

    fn samples(&self, a: Pos, b: Pos) -> impl Iterator<Item = u8> + '_ {
        // Halbe Zelle je Schritt, schneidet höchstens Ecken
        let n = (a.distance(b) / 0.025).ceil().max(1.0) as usize;
        (0..=n).map(move |i| self.flags(a.lerp(b, i as f64 / n as f64)))
    }

    /// Nächster befahrbarer Punkt, der nicht in einem abgeschlossenen Becken liegt
    pub fn launch(&self, p: Pos, reach: f64) -> Option<Pos> {
        let (r0, c0) = self.cell(p)?;
        let high = 60.0 / self.per_lat;
        let wide = 60.0 / self.per_lon * (p.lat * crate::geo::RAD).cos();
        let (h, w) = ((reach / high) as isize, (reach / wide) as isize);
        let mut near: Vec<(f64, usize, usize)> = vec![];
        for dr in -h..=h {
            for dc in -w..=w {
                let (r, c) = (r0 as isize + dr, c0 as isize + dc);
                if r < 0 || c < 0 || r as usize >= self.rows || c as usize >= self.cols {
                    continue;
                }
                let (r, c) = (r as usize, c as usize);
                let d = (dr as f64 * high).hypot(dc as f64 * wide);
                if d <= reach && self.flags[r * self.cols + c] & BLOCKED == 0 {
                    near.push((d, r, c));
                }
            }
        }
        near.sort_by(|a, b| a.0.total_cmp(&b.0));
        let mut seen = std::collections::HashSet::new();
        for (_, r, c) in near {
            if self.roomy(r, c, &mut seen) {
                if (r, c) == (r0, c0) {
                    return Some(p);
                }
                return Some(Pos { lat: self.bounds.south + (r as f64 + 0.5) / self.per_lat, lon: self.bounds.west + (c as f64 + 0.5) / self.per_lon });
            }
        }
        None
    }

    /// Hängt die Zelle mit mindestens 5000 weiteren zusammen (rund 10 sm²)?
    fn roomy(&self, r: usize, c: usize, seen: &mut std::collections::HashSet<usize>) -> bool {
        let start = r * self.cols + c;
        if !seen.insert(start) {
            return false;
        }
        let mut stack = std::collections::VecDeque::from([start]);
        let mut n = 0;
        while let Some(i) = stack.pop_front() {
            n += 1;
            if n > 5000 {
                return true;
            }
            let (r, c) = (i / self.cols, i % self.cols);
            for (q, p) in [(r.wrapping_sub(1), c), (r + 1, c), (r, c.wrapping_sub(1)), (r, c + 1)] {
                let j = q.wrapping_mul(self.cols).wrapping_add(p);
                if q < self.rows && p < self.cols && self.flags[j] & BLOCKED == 0 && seen.insert(j) {
                    stack.push_back(j);
                }
            }
        }
        false
    }

    fn centre(&self, i: usize) -> Pos {
        let (r, c) = (i / self.cols, i % self.cols);
        Pos { lat: self.bounds.south + (r as f64 + 0.5) / self.per_lat, lon: self.bounds.west + (c as f64 + 0.5) / self.per_lon }
    }

    /// Kürzester Seeweg in voller Auflösung als Linienzug, möglichst mit Abstand zum Flach.
    /// Er führt die Suche durch Engstellen, die sie mit festen Kurswinkeln nicht träfe.
    pub fn guide(&self, start: Pos, goal: Pos, dist: &Distances) -> Option<Vec<Pos>> {
        const HUG: f64 = 1.5;
        let index = |p: Pos| self.cell(p).map(|(r, c)| r * self.cols + c);
        let (first, last) = (index(start)?, index(goal)?);
        let mut cost = vec![f32::INFINITY; self.flags.len()];
        let mut from = vec![u32::MAX; self.flags.len()];
        cost[first] = 0.0;
        let mut queue = BinaryHeap::from([Reverse((0u32, first))]);
        while let Some(Reverse((_, i))) = queue.pop() {
            if i == last {
                break;
            }
            let (r, c) = ((i / self.cols) as isize, (i % self.cols) as isize);
            let here = self.centre(i);
            let wide = 60.0 / self.per_lon * (here.lat * crate::geo::RAD).cos();
            let high = 60.0 / self.per_lat;
            for (dr, dc) in [(0, 1), (1, 0), (0, -1), (-1, 0), (1, 1), (1, -1), (-1, 1), (-1, -1)] {
                let (q, p) = (r + dr, c + dc);
                if q < 0 || p < 0 || q as usize >= self.rows || p as usize >= self.cols {
                    continue;
                }
                let j = q as usize * self.cols + p as usize;
                let f = self.flags[j];
                let step = (dr as f64 * high).hypot(dc as f64 * wide) * if f & NEAR != 0 { HUG } else { 1.0 };
                let e = cost[i] + step as f32;
                if f & BLOCKED == 0 && e < cost[j] {
                    cost[j] = e;
                    from[j] = i as u32;
                    let rank = f64::from(e) + dist.at(self, self.centre(j));
                    if rank.is_finite() {
                        queue.push(Reverse(((rank as f32).to_bits(), j)));
                    }
                }
            }
        }
        if cost[last].is_infinite() {
            return None;
        }
        let mut path = vec![goal];
        let mut i = from[last];
        while i != u32::MAX && i as usize != first {
            path.push(self.centre(i as usize));
            i = from[i as usize];
        }
        path.push(start);
        path.reverse();
        // Straffen: so weit wie möglich geradeaus, ohne dafür näher ans Flach zu gehen
        let mut line = vec![path[0]];
        let mut i = 0;
        while i + 1 < path.len() {
            let mut next = i + 1;
            let mut hug = self.flags(path[i]) | self.flags(path[next]);
            let mut gap = 2;
            while i + gap < path.len() {
                let j = i + gap;
                (next + 1..=j).for_each(|k| hug |= self.flags(path[k]));
                match self.line(path[i], path[j]) {
                    Some(f) if f & NEAR <= hug & NEAR => next = j,
                    _ => break,
                }
                gap += (gap / 4).max(1);
            }
            line.push(path[next]);
            i = next;
        }
        Some(line)
    }

    /// Engstellen entlang der Leitlinie
    pub fn tight(&self, guide: &[Pos]) -> Vec<Pos> {
        let mut all = vec![];
        for pair in guide.windows(2) {
            let n = (pair[0].distance(pair[1]) / 0.1).ceil() as usize;
            all.extend((0..n).map(|i| pair[0].lerp(pair[1], i as f64 / n as f64)).filter(|p| self.narrow(*p)));
        }
        all
    }

    /// Engstelle: auf beiden Seiten Land oder Flach innerhalb von 0,2 sm
    pub fn narrow(&self, p: Pos) -> bool {
        self.flags(p) & NEAR != 0
            && (0..8).any(|i| {
                let a = 22.5 * i as f64;
                [a, a + 180.0].iter().all(|a| self.line(p, p.offset(crate::geo::vector(0.2, *a))).is_none())
            })
    }

    /// Kürzester Seeweg zum Ziel für jeden Block, sm. Nie länger als der wahre, darum taugt er als
    /// untere Schranke der Suche: Ein Block gilt als offen, sobald eine Zelle darin offen ist.
    pub fn distances(&self, goal: Pos) -> Distances {
        const STEPS: [(isize, isize); 16] =
            [(0, 1), (1, 0), (0, -1), (-1, 0), (1, 1), (1, -1), (-1, 1), (-1, -1), (1, 2), (2, 1), (-1, 2), (-2, 1), (1, -2), (2, -1), (-1, -2), (-2, -1)];
        let mut dist = vec![f32::INFINITY; self.open.len()];
        let mut queue = BinaryHeap::new();
        // Positive f32 sortieren sich wie ihre Bits
        if let Some(i) = self.coarse(goal) {
            dist[i] = 0.0;
            queue.push(Reverse((0u32, i)));
        }
        while let Some(Reverse((d, i))) = queue.pop() {
            let d = f32::from_bits(d);
            if d > dist[i] {
                continue;
            }
            let (r, c) = ((i / self.wide) as isize, (i % self.wide) as isize);
            let (x, y) = self.block_size(i / self.wide);
            for (dr, dc) in STEPS {
                let (q, p) = (r + dr, c + dc);
                if q < 0 || p < 0 || q as usize >= self.high || p as usize >= self.wide {
                    continue;
                }
                let j = q as usize * self.wide + p as usize;
                let e = d + (dr as f64 * y).hypot(dc as f64 * x) as f32;
                if self.open[j] && e < dist[j] {
                    dist[j] = e;
                    queue.push(Reverse((e.to_bits(), j)));
                }
            }
        }
        let (x, y) = self.block_size(self.high / 2);
        // 16 Richtungen sind bis 2,7 % länger als die Gerade; dazu die Lage im Block
        dist.iter_mut().for_each(|d| *d = (*d * 0.973 - x.hypot(y) as f32).max(0.0));
        Distances { dist }
    }
}

pub struct Distances {
    dist: Vec<f32>,
}

impl Distances {
    pub fn at(&self, area: &Area, p: Pos) -> f64 {
        area.coarse(p).map_or(f64::INFINITY, |i| f64::from(self.dist[i]))
    }
}
