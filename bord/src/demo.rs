//! Simulation: ein ausgedachtes Boot, das die aktive Route abfährt und dabei NMEA-Sätze schickt wie die
//! Instrumente an Bord, oder eine Aufzeichnung noch einmal. Solange sie läuft, schweigen die echten Quellen,
//! und Track und Logbuch bleiben unberührt (`web.rs`).
use crate::ais::encode;
use crate::geo::{turn, wrap, Pos};
use crate::nmea::sentence;
use crate::web::App;
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use std::time::Duration;

pub const LABEL: &str = "Simulation";
/// Ohne Route: eine Runde vor Kiel
const PATH: [(f64, f64); 5] = [(54.4205, 10.2010), (54.4600, 10.2450), (54.4720, 10.3200), (54.4550, 10.5000), (54.4205, 10.2010)];
/// Missweisung, Grad Ost; gesetzt
const VARIATION: f64 = 4.5;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Setup {
    /// Name der Aufzeichnung, sonst fährt das ausgedachte Boot
    pub replay: Option<String>,
    /// Wahrer Wind, kn und Grad
    pub wind: f64,
    pub from: f64,
    /// Fahrt, kn. Sie hängt nicht vom Wind ab: Wie das Boot segelt, zeigt der SailSim
    pub speed: f64,
    /// Zeitraffer
    pub rate: u32,
}

impl Default for Setup {
    fn default() -> Self {
        Self { replay: None, wind: 13.0, from: 250.0, speed: 5.8, rate: 1 }
    }
}

impl Setup {
    pub fn check(&self) -> Result<(), String> {
        let good = (0.0..=60.0).contains(&self.wind) && (0.0..=360.0).contains(&self.from) && (0.0..=12.0).contains(&self.speed) && [1, 5, 20].contains(&self.rate);
        if good {
            Ok(())
        } else {
            Err("Wind bis 60 kn, Fahrt bis 12 kn, Zeitraffer 1, 5 oder 20".into())
        }
    }
}

/// Was sich zum Üben auslösen lässt
#[derive(Clone, Copy, Debug, PartialEq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Event {
    Gust,
    Shallow,
    Collision,
    Gps,
}

struct Other {
    mmsi: u32,
    name: &'static str,
    pos: Pos,
    sog: f64,
    cog: f64,
}

pub struct Boat {
    pub pos: Pos,
    clock: f64,
    heading: f64,
    sog: f64,
    log: f64,
    ships: Vec<Other>,
    /// Ausgaben seit dem Start, etwa eine je Sekunde
    beat: u32,
    /// Bis zu welcher Ausgabe Böe, Flach und GPS-Ausfall dauern
    until: [u32; 3],
    /// Nächster Punkt der Runde
    round: usize,
}

/// (Abstand, Peilung, Fahrt, Kurs) der anderen Schiffe beim Erscheinen, sm und kn
const OTHERS: [(u32, &str, f64, f64, f64, f64); 3] =
    [(211_000_001, "FAEHRE UEBUNG", 4.5, 40.0, 14.0, 190.0), (211_000_002, "SEGLER UEBUNG", 2.5, 60.0, 5.0, 300.0), (211_000_003, "ANKERLIEGER", 3.0, 55.0, 0.0, 0.0)];

impl Boat {
    pub fn new(pos: Pos, clock: f64) -> Self {
        Self { pos, clock, heading: f64::NAN, sog: 0.0, log: 0.0, ships: vec![], beat: 0, until: [0; 3], round: 1 }
    }

    pub fn home() -> Pos {
        Pos { lat: PATH[0].0, lon: PATH[0].1 }
    }

    /// Das nächste Ziel der Runde vor Kiel
    pub fn round(&mut self) -> Pos {
        let at = |i: usize| Pos { lat: PATH[i].0, lon: PATH[i].1 };
        if self.pos.distance(at(self.round)) < 0.05 {
            self.round = self.round % (PATH.len() - 1) + 1;
        }
        at(self.round)
    }

    pub fn cause(&mut self, e: Event) {
        match e {
            Event::Gust => self.until[0] = self.beat + 60,
            Event::Shallow => self.until[1] = self.beat + 60,
            Event::Gps => self.until[2] = self.beat + 40,
            Event::Collision => {
                // In 6 min am selben Ort, kommt von Steuerbord vorn
                let cog = turn(self.heading - 110.0);
                let pos = self.pos.moved(self.heading, self.sog * 0.1).moved(cog + 180.0, 0.8);
                self.ships.retain(|s| s.mmsi != 211_000_009);
                self.ships.push(Other { mmsi: 211_000_009, name: "GEGNER UEBUNG", pos, sog: 8.0, cog });
            }
        }
    }

    /// Eine Ausgabe weiter, also `rate` Sekunden Fahrt. `target`: Ziel und ob es das letzte ist
    pub fn step(&mut self, setup: &Setup, target: Option<(Pos, bool)>) -> Vec<String> {
        self.beat += 1;
        let t = f64::from(self.beat);
        let wobble = |period: f64| (t / period * std::f64::consts::TAU).sin();
        for _ in 0..setup.rate {
            self.clock += 1.0;
            for s in &mut self.ships {
                s.pos = s.pos.moved(s.cog, s.sog / 3600.0);
            }
            let way = setup.speed / 3600.0;
            self.sog = 0.0;
            let Some((to, last)) = target else { continue };
            let left = self.pos.distance(to);
            if last && left <= way.max(0.02) {
                continue;
            }
            let course = self.pos.bearing(to);
            // Dreht 6° je Sekunde: rund 30 m Drehkreis bei 6 kn
            self.heading = if self.heading.is_nan() { course } else { turn(self.heading + wrap(course - self.heading).clamp(-6.0, 6.0)) };
            self.pos = self.pos.moved(self.heading, way);
            self.log += way;
            self.sog = setup.speed;
        }
        if self.heading.is_nan() {
            self.heading = 0.0;
        }
        // Wer aus der Nähe ist, taucht neu auf
        for (mmsi, name, distance, bearing, sog, cog) in OTHERS {
            if !self.ships.iter().any(|s| s.mmsi == mmsi && s.pos.distance(self.pos) < 7.0) {
                self.ships.retain(|s| s.mmsi != mmsi);
                self.ships.push(Other { mmsi, name, pos: self.pos.moved(turn(self.heading + bearing), distance), sog, cog });
            }
        }
        let on = self.until.map(|u| self.beat < u);
        let sog = if self.sog > 0.0 { (self.sog + 0.3 * wobble(47.0)).max(0.0) } else { 0.0 };
        let cog = self.heading;
        let heading = turn(cog + 2.0 * wobble(9.0));
        let (tws, twd) = (setup.wind * if on[0] { 1.5 } else { 1.0 + 0.1 * wobble(61.0) }, setup.from + 6.0 * wobble(83.0));
        let twa = (twd - heading).to_radians();
        let (x, y) = (tws * twa.cos() + sog, tws * twa.sin());
        let (awa, aws) = (turn(y.atan2(x).to_degrees()), x.hypot(y));
        let seconds = self.clock.rem_euclid(86_400.0) as u32;
        let hms = format!("{:02}{:02}{:02}.00", seconds / 3600, seconds / 60 % 60, seconds % 60);
        let (y, m, d) = date(self.clock);
        let compass = turn(heading - VARIATION);
        let mut list = vec![
            format!("IIHDG,{compass:.1},,,{VARIATION:.1},E"),
            format!("IIVHW,,T,{compass:.1},M,{:.2},N,,K", (sog - 0.2).max(0.0)),
            format!("IIDPT,{:.1},0.4", if on[1] { 0.8 } else { 9.0 + 5.0 * wobble(700.0) }),
            format!("IIMWV,{awa:.1},R,{aws:.1},N,A"),
            "IIMTW,14.2,C".to_string(),
            format!("IIVLW,{:.1},N,{:.2},N", 1200.0 + self.log, self.log),
        ];
        if !on[2] {
            // S am Ende heißt in NMEA „Simulator“: So erkennen auch andere Programme die Übung
            list.insert(0, format!("GPRMC,{hms},A,{},{sog:.1},{cog:.1},{d:02}{m:02}{:02},{VARIATION:.1},E,S", place(self.pos), y % 100));
        }
        let mut out: Vec<String> = list.iter().map(|b| sentence('$', b)).collect();
        for (i, s) in self.ships.iter().enumerate() {
            if self.beat as usize % 6 == i % 6 {
                out.extend(encode(s.mmsi, s.pos, s.sog, s.cog, s.name));
            }
        }
        out
    }
}

/// Breite und Länge, wie NMEA sie schreibt: Grad und Minuten ohne Trennung
fn place(p: Pos) -> String {
    let part = |v: f64, width: usize, side: [char; 2]| {
        // Erst runden, sonst entstehen 60 Minuten
        let m = (v.abs() * 600_000.0).round() / 10_000.0;
        let degrees = (m / 60.0).floor();
        format!("{:0width$}{:07.4},{}", degrees as u32, m - 60.0 * degrees, side[usize::from(v < 0.0)])
    };
    format!("{},{}", part(p.lat, 2, ['N', 'S']), part(p.lon, 3, ['E', 'W']))
}

/// Das ausgedachte Boot. Eine neue Route beginnt an ihrem ersten Punkt
pub async fn sail(app: Arc<App>) {
    let mut boat = Boat::new(Boat::home(), crate::web::system_clock());
    let mut route: Option<Vec<Pos>> = None;
    let mut beat = tokio::time::interval(Duration::from_secs(1));
    beat.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    loop {
        beat.tick().await;
        let Some((setup, events)) = app.practice() else { return };
        let active = app.snapshot().route;
        let target = match &active {
            Some(r) => {
                if route.as_ref() != Some(&r.points) {
                    route = Some(r.points.clone());
                    boat = Boat::new(r.points[0], boat.clock);
                    app.clear_practice_track();
                }
                r.points.get(r.leg).map(|p| (*p, r.leg + 1 == r.points.len()))
            }
            // Wer die Route beendet, bleibt liegen
            None if route.is_some() => None,
            None => Some((boat.round(), false)),
        };
        events.into_iter().for_each(|e| boat.cause(e));
        boat.step(&setup, target).iter().for_each(|s| app.receive(LABEL, s));
    }
}

/// Eine Aufzeichnung im Takt von damals; Pausen über 2 s entfallen
pub async fn replay(app: Arc<App>, path: std::path::PathBuf) {
    match crate::record::read(&path) {
        Ok(lines) => {
            let mut before = f64::INFINITY;
            // Kurze Abstände sammeln, der Wecker schläft nur ganze Millisekunden
            let mut owed = 0.0;
            for (time, sentence) in lines {
                let Some((setup, _)) = app.practice() else { return };
                owed += (time - before).clamp(0.0, 2.0) / f64::from(setup.rate);
                before = time;
                if owed > 0.02 {
                    tokio::time::sleep(Duration::from_secs_f64(owed)).await;
                    owed = 0.0;
                }
                app.receive(LABEL, &sentence);
            }
        }
        Err(e) => app.source_status(LABEL, Err(e.to_string())),
    }
    app.practice_over();
}

/// Jahr, Monat, Tag (Hinnant, civil_from_days)
pub fn date(clock: f64) -> (i64, i64, i64) {
    let z = (clock / 86_400.0).floor() as i64 + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    (yoe + era * 400 + i64::from(m <= 2), m, doy - (153 * mp + 2) / 5 + 1)
}

/// 2026-10-11T16:01:12Z
pub fn iso(clock: f64) -> String {
    let (y, m, d) = date(clock);
    let s = clock.rem_euclid(86_400.0) as u32;
    format!("{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}Z", s / 3600, s / 60 % 60, s % 60)
}
