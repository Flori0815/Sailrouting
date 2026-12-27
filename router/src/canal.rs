//! Nord-Ostsee-Kanal: unter Motor auf fester Linie, mit Schleusen und Tagfahrzeit. Herkunft der Daten: tools/canal.py
use crate::geo::{polar, Pos};
use crate::route::{Plan, Sample};
use serde::Deserialize;

/// Teilschritt im Kanal, dort gibt es kein Segelwetter
pub const CANAL: u8 = 64;
/// Schleuse, Warten davor oder Nacht am Liegeplatz
pub const WAIT: u8 = 128;
const KM: f64 = 1.852;
/// So weit neben der Mitte gehört ein Punkt noch zum Kanal, sm
const WIDE: f64 = 0.4;
const DAY: f64 = 86_400.0;

#[derive(Deserialize)]
pub struct Lock {
    pub km: f64,
    pub name: String,
    gate: [f64; 2],
}
#[derive(Deserialize)]
pub struct Berth {
    pub km: f64,
    pub name: String,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Canal {
    first: f64,
    marks: Vec<[f64; 2]>,
    pub locks: [Lock; 2],
    lock_minutes: f64,
    kmh: f64,
    berths: Vec<Berth>,
    daylight: Vec<(u32, u32, f64, f64)>,
}

/// Punkt im Kanal: Kilometer und genau die Stelle, die angefragt war
pub type Spot = (f64, Pos);

/// Monat und Tag nach dem Verfahren von Howard Hinnant, chrono-Compatible Low-Level Date Algorithms, civil_from_days
fn date(days: i64) -> (u32, u32) {
    let doe = (days + 719_468).rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    ((if mp < 10 { mp + 3 } else { mp - 9 }) as u32, (doy - (153 * mp + 2) / 5 + 1) as u32)
}

impl Default for Canal {
    fn default() -> Self {
        serde_json::from_str(include_str!("../../data/canal.json")).expect("data/canal.json")
    }
}

impl Canal {
    pub fn gate(&self, east: bool) -> Pos {
        let g = self.locks[usize::from(east)].gate;
        Pos { lat: g[0], lon: g[1] }
    }

    pub fn at(&self, km: f64) -> Pos {
        let x = (km - self.first).clamp(0.0, (self.marks.len() - 1) as f64);
        let i = (x as usize).min(self.marks.len() - 2);
        let p = |i: usize| Pos { lat: self.marks[i][0], lon: self.marks[i][1] };
        if x == i as f64 {
            return p(i);
        }
        if x == (i + 1) as f64 {
            return p(i + 1);
        }
        p(i).lerp(p(i + 1), x - i as f64)
    }

    /// Kilometer eines Punkts zwischen den Schleusen
    pub fn find(&self, p: Pos) -> Option<f64> {
        let mut best = (WIDE, None);
        for i in 0..self.marks.len() - 1 {
            let a = self.at(self.first + i as f64);
            let (v, d) = (a.to(self.at(self.first + i as f64 + 1.0)), a.to(p));
            let f = ((v[0] * d[0] + v[1] * d[1]) / (v[0] * v[0] + v[1] * v[1])).clamp(0.0, 1.0);
            let far = (d[0] - f * v[0]).hypot(d[1] - f * v[1]);
            if far < best.0 {
                best = (far, Some(self.first + i as f64 + f));
            }
        }
        // Vor den Schleusen beginnt die See, die Schleusen selbst gehören dazu
        let [w, e] = [self.locks[0].km, self.locks[1].km];
        best.1.filter(|km| *km > w - 0.02 && *km < e - 0.02 || p.distance(self.at(e)) < 0.03).map(|km| {
            // Auf 100 m gerundet, wenn es bis auf 1 m passt: So bleiben Marken, Schleusen und Liegeplätze sie selbst
            let round = (10.0 * km).round() / 10.0;
            if (km - round).abs() < 1e-3 { round } else { km }.clamp(w, e)
        })
    }

    /// Tagfahrzeit, in der `t` liegt, oder die nächste
    pub fn daylight(&self, t: f64) -> (f64, f64) {
        let mut day = ((t + 3600.0) / DAY).floor();
        loop {
            let (month, d) = date(day as i64);
            let row = self.daylight.iter().rev().find(|r| (r.0, r.1) <= (month, d)).expect("beginnt am 1.1.");
            let clock = |h: f64| day * DAY + (h - 1.0) * 3600.0;
            if t < clock(row.3) {
                return (clock(row.2), clock(row.3));
            }
            day += 1.0;
        }
    }

    /// Früheste Abfahrt, wenn bis zum nächsten Liegeplatz `need` s nötig sind
    fn start(&self, t: f64, need: f64) -> Option<f64> {
        let mut at = t;
        for _ in 0..3 {
            let (from, to) = self.daylight(at);
            if at.max(from) + need <= to {
                return Some(at.max(from));
            }
            at = to;
        }
        None
    }

    /// Fahrt durch `spots`, `enter` und `leave`: durch die Schleuse am Anfang und am Ende. Gibt die Ankunft zurück
    pub fn pass(&self, spots: &[Spot], enter: bool, leave: bool, departure: f64, motor: f64, plan: &mut Plan) -> Result<f64, String> {
        if spots.len() < 2 {
            return Err("Start und Ziel liegen aufeinander".into());
        }
        let kmh = (motor * KM).min(self.kmh);
        let lock = self.lock_minutes * 60.0;
        let mut t = departure;
        let last = spots.len() - 1;
        let mut berth_nights = vec![];
        // Umkehren mitten im Kanal kommt nur vor, wenn das Boot schon etwas weiter ist als der Punkt
        let mut i = 0;
        while i < last {
            let up = spots[i + 1].0 >= spots[i].0;
            let turn = (i + 1..last).find(|j| (spots[j + 1].0 > spots[*j].0) != up && spots[j + 1].0 != spots[*j].0).unwrap_or(last);
            let (from, to) = (spots[i].0, spots[turn].0);
            let ahead = |km: f64| if up { km } else { -km };
            let mut stops: Vec<(f64, &str)> =
                self.berths.iter().filter(|b| ahead(b.km) > ahead(from) + 0.05 && ahead(b.km) < ahead(to) - 0.05).map(|b| (b.km, b.name.as_str())).collect();
            stops.sort_by(|a, b| ahead(a.0).total_cmp(&ahead(b.0)));
            stops.push((to, ""));
            let (entering, leaving) = (enter && i == 0, leave && turn == last);
            let need = |a: f64, k: usize| (stops[k].0 - a).abs() / kmh * 3600.0 + if leaving && k + 1 == stops.len() { lock } else { 0.0 };
            let late = || "Der Kanal ist mit dieser Motorfahrt nicht in der Tagfahrzeit zu schaffen".to_string();
            let heading = polar(self.at(from).to(self.at(from + if up { 0.5 } else { -0.5 }))).1;
            if entering {
                let begin = self.start(t, lock + need(from, 0)).ok_or_else(late)?;
                let gate = self.gate(!up);
                if begin > t {
                    plan.samples.push(sample(gate, t, true, heading, 0.0, WAIT));
                }
                plan.samples.push(sample(gate, begin, begin == t, heading, 0.0, WAIT));
                t = begin + lock;
            }
            let mut km = from;
            let mut knots = spots[i..turn].iter();
            let mut pending = knots.next();
            for (k, &(end, ..)) in stops.iter().enumerate() {
                // Mitten auf der Strecke lässt sich nicht warten, an der Schleuse ist es schon geprüft
                let berth = self.berths.iter().find(|b| (b.km - km).abs() < 0.3);
                if let Some(b) = berth.filter(|_| k > 0 || !entering) {
                    let begin = self.start(t, need(km, k)).ok_or_else(late)?;
                    if begin > t {
                        let here = pending.filter(|s| (s.0 - km).abs() < 1e-9).map(|s| s.1);
                        plan.samples.push(sample(here.unwrap_or(self.at(km)), t, here.is_some(), heading, 0.0, WAIT));
                        berth_nights.push(b.name.clone());
                        t = begin;
                    }
                }
                // Teilschritte an jeder Marke und jedem Punkt der Anfrage
                while ahead(km) < ahead(end) - 1e-9 || pending.is_some_and(|s| ahead(s.0) <= ahead(km) + 1e-9 && ahead(km) < ahead(to)) {
                    let mut knot = None;
                    if let Some(s) = pending.filter(|s| ahead(s.0) <= ahead(km) + 1e-9) {
                        knot = Some(s.1);
                        pending = knots.next();
                    }
                    let mark = if up { (km + 1e-9).floor() + 1.0 } else { (km - 1e-9).ceil() - 1.0 };
                    let mut next = if ahead(mark) < ahead(end) { mark } else { end };
                    if let Some(s) = pending.filter(|s| ahead(s.0) < ahead(next)) {
                        next = s.0;
                    }
                    let course = polar(self.at(km).to(self.at(next))).1;
                    plan.samples.push(sample(knot.unwrap_or(self.at(km)), t, knot.is_some(), course, kmh / KM, 0));
                    t += (next - km).abs() / kmh * 3600.0;
                    plan.distance += (next - km).abs() / KM;
                    km = next;
                }
            }
            i = turn;
            if leaving {
                plan.samples.push(sample(spots[last].1, t, true, heading, 0.0, WAIT));
                t += lock;
            }
        }
        plan.path.extend(spots.iter().map(|s| s.1));
        let kilometres = (spots[last].0 - spots[0].0).abs();
        let mut note = format!("{kilometres:.0} km Nord-Ostsee-Kanal unter Motor mit {} km/h", format!("{kmh:.1}").replace('.', ","));
        if enter || leave {
            note += &format!(", {:.0} min je Schleuse (Annahme)", self.lock_minutes);
        }
        for b in &berth_nights {
            note += &format!(", über Nacht: {b}");
        }
        plan.notes.push(note + ". Sperrungen und Wartezeiten bei Kiel-Kanal erfragen");
        Ok(t)
    }
}

fn sample(pos: Pos, time: f64, knot: bool, heading: f64, speed: f64, wait: u8) -> Sample {
    Sample { pos, time, knot, turn: knot, sail: "motor", heading, cog: heading, stw: speed, sog: speed, flags: CANAL | wait, ..Default::default() }
}
