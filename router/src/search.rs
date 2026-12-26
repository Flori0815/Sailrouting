//! Suche nach der schnellsten Route.
//!
//! Isochronen in Reinform (qtVlm, OpenCPN) schieben alle Punkte im gleichen Zeitschritt vor und
//! stutzen sie nach Sektoren; an Inseln und in Fahrwassern verlieren sie dabei Wege. Hier rücken
//! stattdessen Zustände in der Reihenfolge ihrer frühesten möglichen Ankunft vor (A*). Orte bleiben
//! dabei frei, nur zum Vergleichen gibt es ein Raster: je Zelle und Bug zählt der erste. Im freien
//! Wasser sind Schritte und Zellen groß, an Land klein.
use crate::chart::{Area, Distances, BLOCKED, NEAR, UNCHARTED};
use crate::forecast::{Forecast, Weather};
use crate::geo::{polar, vector, wrap, Pos, RAD};
use crate::polar::{period_in_water, Limits, Performance, Polar, Sea, Slice};
use serde::Deserialize;
use std::cell::RefCell;
use std::cmp::Ordering;
use std::collections::{BinaryHeap, HashMap, HashSet};

/// Kein Segel, Maschine läuft
pub const MOTOR: usize = usize::MAX;
/// Kürzester Schritt, sm: rund zwei Kartenzellen
const FINE: f64 = 0.1;
/// Zelle für den Vergleich zweier Wege, Anteil der Schrittweite
const CELL: f64 = 0.6;
const STATES: usize = 600_000;

#[derive(Clone, Debug, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Settings {
    pub limits: Limits,
    /// Geringste Kartentiefe, m. Seekarten kennen meist nur Stufen (0, 2, 5, 10 m): Schon 2,5 m
    /// schließt alle Flächen von 2 bis 5 m aus, etwa den Fehmarnsund.
    pub depth: f64,
    pub avoid_restricted: bool,
    /// Zeitverlust, s
    pub tack: f64,
    pub gybe: f64,
    /// Motor, sobald der Wind schwächer ist, kn; 0 = nie
    pub motor_below: f64,
    pub motor_speed: f64,
    /// Unter Motor aus dem Hafen und hinein, sm
    pub harbour: f64,
    /// Darüber wird es unkomfortabel: Die Suche weicht aus, wo sie kann
    pub max_wind: f64,
    pub max_hs: f64,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            limits: Limits::default(),
            depth: 2.0,
            avoid_restricted: false,
            tack: 40.0,
            gybe: 60.0,
            motor_below: 5.0,
            motor_speed: 5.5,
            harbour: 1.0,
            max_wind: 27.0,
            max_hs: 2.5,
        }
    }
}

/// Zeit unter ungewollten Bedingungen zählt für die Suche mehrfach
const UNCOMFORTABLE: f64 = 3.0;
/// So viel Grad über der Grenze in der Böe, bis der volle Zuschlag gilt (gesetzt)
const GUST_RAMP: f64 = 10.0;
/// Kurze Schläge nur, wo nichts anderes geht
const SHORT: f64 = 3.0;
/// Dicht am Flach
const CLOSE: f64 = 1.3;
/// Ohne Tiefenangaben lieber dort fahren, wo es Karten gibt, wenn es kaum länger dauert
const BLIND: f64 = 1.03;
/// So viel langsamer darf das stehende Segel sein, bevor gewechselt wird
const KEEP: f64 = 0.98;
/// Ausgerefft wird erst, wenn es mehr bringt (gesetzt)
const SHAKE_OUT: f64 = 0.93;

/// Wie das Boot gerade fährt
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Trim {
    pub sail: usize,
    /// Wind von Steuerbord 1, von Backbord -1, unter Motor 0
    pub side: i8,
}

pub struct World<'a> {
    pub polar: &'a Polar,
    pub forecast: &'a Forecast,
    pub area: &'a Area,
    pub settings: &'a Settings,
    /// Hier darf in jedem Fall motort werden
    pub harbours: [Pos; 2],
    /// Kürzester Seeweg, `Area::guide`, und seine Engstellen
    pub guide: Vec<Pos>,
    pub tight: Vec<Pos>,
    /// Die Linie steht fest: auch über Hindernisse rechnen und sie nur melden
    pub fixed: bool,
}

/// Wind und Wasser an einem Ort, wie das Boot sie sieht
pub struct Local<'a> {
    pub weather: Weather,
    pub tws: f64,
    pub twd: f64,
    pub sea: Sea,
    slice: Slice<'a>,
    motor: bool,
    settings: &'a Settings,
}

#[derive(Clone, Copy, Debug)]
pub struct Step {
    pub trim: Trim,
    pub performance: Performance,
    pub track: f64,
    pub twa: f64,
    pub sog: f64,
    pub cog: f64,
    /// Kurze Schläge statt eines Kurses
    pub short: bool,
}

impl<'a> World<'a> {
    pub fn local(&self, p: Pos, time: f64) -> Option<Local<'a>> {
        let weather = self.forecast.at(p, time)?;
        // Wind über dem Wasser: Der Strom nimmt das Boot mit
        let air = [weather.wind[0] - weather.current[0], weather.wind[1] - weather.current[1]];
        let (tws, to) = polar(air);
        let twd = (to + 180.0) % 360.0;
        let run = vector(1.0, weather.wave_from + 180.0);
        let along = run[0] * weather.current[0] + run[1] * weather.current[1];
        let sea = Sea { hs: weather.hs, tp: period_in_water(weather.tp, along), from: weather.wave_from };
        let motor = tws < self.settings.motor_below
            || self.harbours.iter().any(|h| h.distance(p) < self.settings.harbour)
            || (self.settings.harbour > 0.0 && self.area.narrow(p));
        // Die Böe weht aus der Richtung des mittleren Winds
        let k = weather.gust / weather.wind[0].hypot(weather.wind[1]).max(0.1);
        let (gust, to) = polar([0, 1].map(|i| weather.wind[i] * k - weather.current[i]));
        let slice = self.polar.slice(&self.settings.limits, tws, twd, sea).in_gust(gust, (to + 180.0) % 360.0);
        Some(Local { weather, tws, twd, sea, slice, motor, settings: self.settings })
    }

    /// Kosten einer Strecke in s für die Suche: Fahrzeit mit Zuschlägen
    fn cost(&self, l: &Local, s: &Step, from: Option<Trim>, seconds: f64, flags: u8) -> (f64, f64) {
        let set = self.settings;
        let turn = match from {
            Some(f) if f.side * s.trim.side < 0 => {
                if s.twa.abs() < 90.0 {
                    set.tack
                } else {
                    set.gybe
                }
            }
            _ => 0.0,
        };
        let p = &s.performance;
        let mut factor = if p.heel > set.limits.heel || l.tws > set.max_wind || l.sea.hs > set.max_hs {
            UNCOMFORTABLE
        } else {
            // Nur in Böen darüber: gleitend, sonst lohnt für ein Grad schon ein großer Umweg
            1.0 + (UNCOMFORTABLE - 1.0) * ((p.gust_heel - set.limits.heel) / GUST_RAMP).clamp(0.0, 1.0)
        };
        if s.short {
            // Eigener Zuschlag: Sonst wären sie bei viel Wind umsonst und schlügen das echte Kreuzen
            factor *= SHORT;
        }
        if flags & NEAR != 0 {
            factor *= CLOSE;
        }
        if flags & UNCHARTED != 0 {
            factor *= BLIND;
        }
        (seconds + turn, seconds * factor + turn)
    }

    /// Gerade über Grund von `a` nach `b`: (Zeit, Kosten, Trimm) am Ende. `each` bekommt jeden Teilschritt.
    pub fn leg(
        &self,
        a: Pos,
        b: Pos,
        start: (f64, f64),
        mut trim: Option<Trim>,
        step: f64,
        mut each: impl FnMut(Pos, f64, &Local, &Step, u8),
    ) -> Option<(f64, f64, Option<Trim>)> {
        if !self.fixed {
            self.area.line(a, b)?;
        }
        let d = a.to(b);
        let (length, _) = polar(d);
        let n = (length / step).ceil().max(1.0) as usize;
        let (mut time, mut cost) = start;
        for i in 0..n {
            let (p, q) = (a.lerp(b, i as f64 / n as f64), a.lerp(b, (i + 1) as f64 / n as f64));
            let l = self.local(p.lerp(q, 0.5), time)?;
            let v = p.to(q);
            let s = l.toward(polar(v).1, trim)?;
            let mut flags = self.area.part(p, q);
            if self.fixed && self.area.line(p, q).is_none() {
                flags |= BLOCKED;
            }
            let (seconds, price) = self.cost(&l, &s, trim, v[0].hypot(v[1]) / s.sog * 3600.0, flags);
            each(p, time, &l, &s, flags);
            time += seconds;
            cost += price;
            trim = Some(s.trim);
        }
        Some((time, cost, trim))
    }
}

impl Local<'_> {
    /// Kurs durchs Wasser `track`
    fn through_water(&self, track: f64, before: Option<Trim>) -> Step {
        let twa = wrap(self.twd - track);
        let mut p = self.slice.best(track);
        if let Some(t) = before.filter(|t| t.sail != MOTOR && t.sail != p.sail) {
            // Nicht für jede Zehntel Knoten reffen
            let keep = |o: &Performance| !o.over && o.speed >= p.speed * if o.strain < p.strain { SHAKE_OUT } else { KEEP };
            if let Some(old) = self.slice.with(t.sail, track).filter(keep) {
                p = old;
            }
        }
        let mut trim = Trim { sail: p.sail, side: if twa >= 0.0 { 1 } else { -1 } };
        if self.motor && self.settings.motor_speed > p.speed {
            p = Performance { speed: self.settings.motor_speed, sail: MOTOR, ..Default::default() };
            trim = Trim { sail: MOTOR, side: 0 };
        }
        let v = vector(p.speed, track);
        let (sog, cog) = polar([v[0] + self.weather.current[0], v[1] + self.weather.current[1]]);
        Step { trim, performance: p, track, twa, sog, cog, short: false }
    }

    /// Über Grund in Richtung `cog`, egal wie
    fn toward(&self, cog: f64, before: Option<Trim>) -> Option<Step> {
        self.over_ground(cog, before).or_else(|| self.short_tacks(cog)).or_else(|| self.between_sails(cog, before))
    }

    /// Vorhalten, damit der Kurs über Grund stimmt
    fn over_ground(&self, cog: f64, before: Option<Trim>) -> Option<Step> {
        let c = self.weather.current;
        let (s, k) = (cog * RAD).sin_cos();
        let across = c[1] * k - c[0] * s;
        // Mit 5,5 kn geschätzt: Der Kurs über Grund selbst kann im toten Winkel liegen
        let mut track = cog - (across / 5.5).clamp(-1.0, 1.0).asin() / RAD;
        for _ in 0..12 {
            let step = self.through_water(track, before);
            if step.performance.speed <= across.abs().max(0.2) {
                return None;
            }
            let next = cog - (across / step.performance.speed).asin() / RAD;
            if wrap(next - track).abs() < 0.3 {
                // Nur wenn es dabei auch vorangeht
                return (step.sog > 0.2 && wrap(step.cog - cog).abs() < 5.0).then_some(step);
            }
            track = 0.5 * (track + next) + if (next - track).abs() < 2.0 { 0.5 * (next - track) } else { 0.0 };
        }
        None
    }

    /// Wie `over_ground`, wenn dessen Näherung nicht hinfindet, weil die Fahrt an einem Segelwechsel springt:
    /// Beim gesuchten Kurs wechselt der Versatz quer zum Ziel das Vorzeichen
    fn between_sails(&self, cog: f64, before: Option<Trim>) -> Option<Step> {
        let c = self.weather.current;
        let (s, k) = (cog * RAD).sin_cos();
        let across = c[1] * k - c[0] * s;
        let side = -across.signum();
        let ahead = |lead: f64| {
            let step = self.through_water(cog + side * lead, before);
            let over = step.performance.speed * (lead * RAD).sin() >= across.abs();
            (step, over)
        };
        let mut hi = (1..=10).map(|i| 5.0 * i as f64).find(|lead| ahead(*lead).1)?;
        let mut lo = hi - 5.0;
        for _ in 0..5 {
            let mid = 0.5 * (lo + hi);
            if ahead(mid).1 {
                hi = mid
            } else {
                lo = mid
            }
        }
        // Nicht am toten Winkel: Neben dem Stillstand schenkte die Abweichung Höhe
        let step = ahead(hi).0;
        (ahead(lo).0.performance.speed > 0.0 && step.sog > 0.2 && wrap(step.cog - cog).abs() < 3.0).then_some(step)
    }

    /// Liegt der Kurs auf einem Schlag nicht mehr an, geht es mit kurzen Schlägen weiter. Der Strom versetzt
    /// beide Schläge; ihr Verhältnis ist so gewählt, dass sie zusammen auf `cog` führen.
    /// `cost` macht das teuer, damit echte Schläge gewinnen.
    fn short_tacks(&self, cog: f64) -> Option<Step> {
        let (up, _) = self.slice.vmg();
        let (dir, c) = (vector(1.0, cog), self.weather.current);
        let [a, b] = [up, -up].map(|twa| {
            let s = self.through_water(self.twd - twa, None);
            let v = vector(s.sog, s.cog);
            (s, v, dir[0] * v[1] - dir[1] * v[0])
        });
        // Quer zum Ziel müssen sich die Schläge aufheben
        if a.2 * b.2 >= 0.0 {
            return None;
        }
        let share = b.2 / (b.2 - a.2);
        let sog = [(a.1, share), (b.1, 1.0 - share)].iter().map(|(v, k)| k * (dir[0] * v[0] + dir[1] * v[1])).sum::<f64>();
        // Zwischen den Schlägen liegt auch die Gegenrichtung, wenn der Strom beide zurückwirft
        let mut s = if share >= 0.5 { a.0 } else { b.0 };
        (sog > 0.2 && s.performance.speed > c[0].hypot(c[1])).then(|| {
            (s.sog, s.cog, s.short) = (sog, cog, true);
            s
        })
    }

    fn angles(&self) -> [f64; 4] {
        let (up, down) = self.slice.vmg();
        [self.twd - up, self.twd + up, self.twd - down, self.twd + down]
    }
}

struct State {
    pos: Pos,
    time: f64,
    cost: f64,
    trim: Option<Trim>,
    from: u32,
    /// Liegt genau auf diesem Knick der Leitlinie
    knot: Option<usize>,
}

struct Entry {
    rank: f64,
    state: u32,
    goal: bool,
}
impl PartialEq for Entry {
    fn eq(&self, o: &Self) -> bool {
        self.rank == o.rank
    }
}
impl Eq for Entry {}
impl PartialOrd for Entry {
    fn partial_cmp(&self, o: &Self) -> Option<Ordering> {
        Some(self.cmp(o))
    }
}
impl Ord for Entry {
    fn cmp(&self, o: &Self) -> Ordering {
        o.rank.total_cmp(&self.rank)
    }
}

pub struct Found {
    pub path: Vec<Pos>,
    pub arrival: f64,
    /// Erreichte Orte mit Zeit, für die Isochronen
    pub reached: Vec<(Pos, f64)>,
    pub step: f64,
}

/// `coarse`: Schrittweite im freien Wasser, sm. An Land wird sie kleiner, abseits von Engstellen
/// erst einmal nicht unter ein Viertel davon; findet sich so kein Weg, sucht ein zweiter Lauf überall fein.
pub fn search(w: &World, start: Pos, goal: Pos, departure: f64, dist: &Distances, coarse: f64) -> Result<Found, String> {
    let quick = attempt(w, start, goal, departure, dist, coarse, true);
    if matches!(&quick, Err(e) if e == NO_WAY) {
        return attempt(w, start, goal, departure, dist, coarse, false);
    }
    quick
}

const NO_WAY: &str = "Kein Weg zum Ziel gefunden";

fn attempt(w: &World, start: Pos, goal: Pos, departure: f64, dist: &Distances, coarse: f64, quick: bool) -> Result<Found, String> {
    if w.forecast.at(start, departure).is_none() {
        return Err("Für die Abfahrt gibt es keine Windvorhersage".into());
    }
    let top = fastest(w, departure, dist.at(w.area, start));
    let bound = |p: Pos| dist.at(w.area, p) / top * 3600.0;
    let mut states = vec![State { pos: start, time: departure, cost: 0.0, trim: None, from: u32::MAX, knot: None }];
    let mut queue = BinaryHeap::from([Entry { rank: bound(start), state: 0, goal: false }]);
    let mut closed = HashSet::new();
    // Billigster bekannter Weg je Zelle und Bug; was teurer ist, kommt gar nicht erst in die Schlange
    let mut open: HashMap<(i32, i32, i32, i8), f64> = HashMap::new();
    let mut reached = vec![];
    let mut late = false;
    let cos = (start.lat * RAD).cos();
    // Abstand zu Start, Ziel und Engstellen, einmal je Block gerechnet
    let hard = RefCell::new(vec![f32::NAN; w.area.blocks()]);
    // Schrittweite in Zweierstufen nach dem freien Raum und dem Rest der Strecke
    let size_at = |p: Pos| {
        let wide = (0.25 * coarse).max(FINE);
        let floor = match w.area.coarse(p) {
            Some(i) if quick => {
                let mut known = hard.borrow_mut();
                if known[i].is_nan() {
                    known[i] = w.tight.iter().map(|q| p.distance(*q)).fold(p.distance(start).min(p.distance(goal)), f64::min) as f32;
                }
                (0.15 * f64::from(known[i])).clamp(FINE, wide)
            }
            _ => FINE,
        };
        let room = w.area.clearance(p).min(p.distance(goal) / 3.0);
        let mut size = coarse;
        while size > room && 0.5 * size > floor - 1e-9 {
            size *= 0.5;
        }
        size
    };
    let key_at = |p: Pos, size: f64, trim: Option<Trim>| {
        let per = 60.0 / (CELL * size);
        ((p.lat * per) as i32, (p.lon * cos * per) as i32, (size * 1000.0) as i32, trim.map_or(0, |t| t.side))
    };
    while let Some(e) = queue.pop() {
        let State { pos, time, cost, trim, knot, .. } = states[e.state as usize];
        if e.goal {
            let mut path = vec![];
            let mut i = e.state;
            while i != u32::MAX {
                path.push(states[i as usize].pos);
                i = states[i as usize].from;
            }
            path.reverse();
            return Ok(Found { path, arrival: time, reached, step: coarse });
        }
        let remain = pos.distance(goal);
        let size = size_at(pos);
        // Knicke der Leitlinie haben eigene Schlüssel: Von dort geht es sicher weiter
        let key = knot.map_or_else(|| key_at(pos, size, trim), |k| (k as i32, 0, -1, trim.map_or(0, |t| t.side)));
        if !closed.insert(key) {
            continue;
        }
        reached.push((pos, time));
        let Some(l) = w.local(pos, time) else {
            late = true;
            continue;
        };
        if remain < 3.0 * size || remain < 0.3 {
            if let Some((t, c, trim)) = w.leg(pos, goal, (time, cost), trim, 0.5, |_, _, _, _, _| ()) {
                states.push(State { pos: goal, time: t, cost: c, trim, from: e.state, knot: None });
                queue.push(Entry { rank: c, state: states.len() as u32 - 1, goal: true });
            }
        }
        let (off, ahead) = beside(&w.guide, pos);
        if off < 0.6 {
            let first = knot.map_or(ahead, |k| k + 1);
            for k in first..(first + 3).min(w.guide.len() - 1) {
                if knot.is_none() && pos.distance(w.guide[k]) > 4.0 * size {
                    continue;
                }
                let Some((t, c, trim)) = w.leg(pos, w.guide[k], (time, cost), trim, 0.5, |_, _, _, _, _| ()) else { continue };
                let known = open.entry((k as i32, 0, -1, trim.map_or(0, |t| t.side))).or_insert(f64::INFINITY);
                let rank = c + bound(w.guide[k]);
                if c < *known && rank.is_finite() {
                    *known = c;
                    states.push(State { pos: w.guide[k], time: t, cost: c, trim, from: e.state, knot: Some(k) });
                    queue.push(Entry { rank, state: states.len() as u32 - 1, goal: false });
                }
            }
        }
        let free = w.area.clearance(pos) > 1.1 * size;
        for track in (0..36).map(|i| 10.0 * i as f64).chain(l.angles()) {
            let s = l.through_water(track, trim);
            if s.sog < 0.3 || s.performance.speed < 0.3 || (s.trim.sail != MOTOR && !l.slice.holds(s.twa)) {
                continue;
            }
            let to = pos.offset(vector(size, s.cog));
            let flags = if free { Some(w.area.flags(to)) } else { w.area.line(pos, to) };
            let Some(flags) = flags else { continue };
            let (seconds, price) = w.cost(&l, &s, trim, size / s.sog * 3600.0, flags);
            let rank = cost + price + bound(to);
            if rank.is_finite() {
                let key = key_at(to, size_at(to), Some(s.trim));
                let known = open.entry(key).or_insert(f64::INFINITY);
                if cost + price >= *known {
                    continue;
                }
                *known = cost + price;
                states.push(State { pos: to, time: time + seconds, cost: cost + price, trim: Some(s.trim), from: e.state, knot: None });
                queue.push(Entry { rank, state: states.len() as u32 - 1, goal: false });
            }
        }
        if closed.len() > STATES {
            return Err("Die Suche ist zu groß geworden, bitte Wegpunkte setzen".into());
        }
    }
    Err(if late { "Die Vorhersage endet vor der Ankunft".into() } else { NO_WAY.to_string() })
}

/// Abstand zum Linienzug und der nächste Knick voraus
fn beside(line: &[Pos], p: Pos) -> (f64, usize) {
    let mut best = (f64::INFINITY, 1);
    for i in 1..line.len() {
        let (a, b) = (p.to(line[i - 1]), p.to(line[i]));
        let d = [b[0] - a[0], b[1] - a[1]];
        let f = (-(a[0] * d[0] + a[1] * d[1]) / (d[0] * d[0] + d[1] * d[1]).max(1e-12)).clamp(0.0, 1.0);
        let off = (a[0] + f * d[0]).hypot(a[1] + f * d[1]);
        if off < best.0 {
            best = (off, i);
        }
    }
    best
}

/// Höchste Fahrt über Grund, die im Gebiet zu erwarten ist, für die Schranke der Suche
fn fastest(w: &World, departure: f64, distance: f64) -> f64 {
    let b = w.area.bounds;
    let mut top = w.settings.motor_speed;
    let mut stream = 0.0f64;
    for i in 0..125 {
        let f = |k: usize| (k as f64 + 0.5) / 5.0;
        let p = Pos { lat: b.south + f(i % 5) * (b.north - b.south), lon: b.west + f(i / 5 % 5) * (b.east - b.west) };
        if let Some(l) = w.local(p, departure + f(i / 25) * distance / 4.0 * 3600.0) {
            stream = stream.max(polar(l.weather.current).0);
            for a in [50.0, 70.0, 90.0, 110.0, 130.0, 150.0] {
                top = top.max(l.slice.best(l.twd - a).speed);
            }
        }
    }
    1.08 * top + stream
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Jeder Kurs über Grund ist fahrbar, solange der Strom schwächer ist als das Boot: direkt oder mit kurzen Schlägen.
    /// Beide Schläge samt Strom müssen zusammen genau in Richtung `cog` führen.
    #[test]
    fn no_gap_beside_the_dead_angle() {
        let polar_ = Polar::parse(include_str!("../../data/polar.json")).unwrap();
        let settings = Settings { motor_below: 0.0, harbour: 0.0, ..Default::default() };
        let (mut short, mut wrong) = (0, vec![]);
        for (tws, hs) in [(10.0, 0.3), (18.0, 0.6), (24.0, 1.2)] {
            for (drift, set) in [(0.0, 0.0), (0.3, 60.0), (0.6, 90.0), (0.6, 270.0), (1.5, 200.0), (1.5, 330.0)] {
                let sea = Sea { hs, tp: 3.5, from: 20.0 };
                let slice = polar_.slice(&settings.limits, tws, 0.0, sea);
                let l = Local { weather: Weather { current: vector(drift, set), ..Default::default() }, tws, twd: 0.0, sea, slice, motor: false, settings: &settings };
                for cog in (0..360).map(f64::from) {
                    let Some(s) = l.toward(cog, None) else {
                        wrong.push((tws, drift, set, cog));
                        continue;
                    };
                    if s.short {
                        short += 1;
                        // Im mitbewegten Wasser: Was nach Abzug des Stroms bleibt, kann höchstens die Höhe der Schläge haben
                        let v = vector(s.sog, cog);
                        let c = l.weather.current;
                        let up = l.slice.vmg().0;
                        let best = [up, -up].map(|a| l.through_water(a, None).performance.speed * (a * RAD).cos());
                        let made = v[0] - c[0];
                        assert!(made <= best[0].max(best[1]) + 1e-6 && made >= best[0].min(best[1]) - 1e-6, "{tws} {drift} {set} {cog}: {made} {best:?}");
                    }
                }
            }
        }
        assert!(short > 500, "{short}");
        assert!(wrong.is_empty(), "{} Lücken: {:?}", wrong.len(), &wrong[..wrong.len().min(12)]);
    }
}
