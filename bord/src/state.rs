//! Lage an Bord: letzte Messwerte, AIS-Ziele, aktive Route, Alarme.
//!
//! Zeiten doppelt: `now` läuft gleichmäßig seit dem Start (für Alter), `clock` ist Unixzeit und folgt
//! dem GPS, denn ohne Internet geht die Uhr des Pi falsch.
use crate::ais::Report;
use crate::geo::{approach, turn, wrap, Pos};
use crate::nmea::{Key, Message};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap};

/// Danach gilt ein Messwert als veraltet und verschwindet aus der Anzeige, s
const FRESH: f64 = 10.0;
/// AIS-Ziel ohne Meldung, s. Klasse B meldet vor Anker nur alle 3 min
const LOST: f64 = 600.0;
/// Quittierter Alarm bleibt still, s
const QUIET: f64 = 300.0;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Limits {
    /// Tiefenalarm, m; 0 = aus
    pub depth: f64,
    /// Nächste Annäherung, sm und min
    pub cpa: f64,
    pub tcpa: f64,
    /// Wegpunkt erreicht, sm
    pub arrival: f64,
}

impl Default for Limits {
    fn default() -> Self {
        // Setzungen, in den Einstellungen änderbar
        Self { depth: 2.5, cpa: 0.3, tcpa: 12.0, arrival: 0.05 }
    }
}

/// Punkt im Fahrplan: wann er beim Ablegen geplant war und wann das Boot wirklich dort war, Unixzeit
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Stop {
    pub pos: Pos,
    #[serde(default)]
    pub due: Option<f64>,
    /// Geplante Segel auf dem Weg hierher
    #[serde(default)]
    pub sail: Option<String>,
    #[serde(default)]
    pub real: Option<f64>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Active {
    pub name: String,
    pub points: Vec<Pos>,
    /// Nächster Wegpunkt
    #[serde(default)]
    pub leg: usize,
    /// Anfang der aktuellen Strecke
    #[serde(default)]
    pub from: Option<Pos>,
    /// Fahrplan. Endet am selben Punkt wie `points`, beginnt aber beim Ablegen, auch wenn die Route unterwegs eine andere wurde
    #[serde(default)]
    pub stops: Vec<Stop>,
    /// Am Ziel gewesen
    #[serde(default)]
    pub done: bool,
}

/// So nah gilt ein Punkt der geänderten Route als der alte, sm
const SAME: f64 = 0.03;
/// Im Hafen endet die Fahrt am Steg, nicht am Punkt der Karte, sm. Setzung
const BERTH: f64 = 0.1;

impl Active {
    /// Nächster Punkt im Fahrplan
    pub fn stop(&self) -> Option<usize> {
        (self.stops.len() + self.leg).checked_sub(self.points.len()).filter(|i| *i < self.stops.len())
    }

    /// Unterwegs geändert: Was gefahren ist, bleibt stehen, und wo die Punkte noch dieselben sind, auch die geplante Zeit
    pub fn follow(&mut self, old: &Active) {
        let Some(at) = old.stop() else { return };
        let (gone, open) = old.stops.split_at(at);
        self.stops = gone.to_vec();
        for p in &self.points[1..] {
            let known = open.iter().find(|s| s.pos.distance(*p) < SAME);
            self.stops.push(known.cloned().unwrap_or(Stop { pos: *p, due: None, sail: None, real: None }));
        }
    }

    /// Fürs Logbuch, ohne Uhrzeiten: Die Zeitzone kennt nur das Gerät, das es anzeigt
    pub fn summary(&self) -> Option<String> {
        let (first, last) = (self.stops.first()?, self.stops.last()?);
        let late = |s: &Stop| {
            let minutes = ((s.real? - s.due?) / 60.0).round() as i64;
            Some(match minutes {
                -2..=2 => "wie geplant".to_string(),
                m => format!("{} {} als geplant", span(m.abs()), if m < 0 { "früher" } else { "später" }),
            })
        };
        let took = |a: Option<f64>, b: Option<f64>| Some(span(((b? - a?) / 60.0).round() as i64));
        let mut text = match (self.done, late(last)) {
            (true, Some(l)) => format!("{}: am Ziel {l}", self.name),
            (true, None) => format!("{}: am Ziel", self.name),
            _ => format!("{}: Route beendet nach {} von {} Abschnitten", self.name, self.stop()?.checked_sub(1).filter(|n| *n > 0)?, self.stops.len() - 1),
        };
        if let Some(l) = late(first) {
            text += &format!(", abgelegt {l}");
        }
        if let (true, Some(real), Some(due)) = (self.done, took(first.real, last.real), took(first.due, last.due)) {
            text += &format!(". Unterwegs {real}, geplant {due}");
        }
        Some(text + ".")
    }
}

fn span(minutes: i64) -> String {
    if minutes < 60 {
        format!("{minutes} min")
    } else {
        format!("{} h {:02}", minutes / 60, minutes % 60)
    }
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
pub struct Anchor {
    pub pos: Pos,
    /// m
    pub radius: f64,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
pub struct Mob {
    pub pos: Pos,
    pub time: f64,
}

/// Was einen Neustart überlebt
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Marks {
    pub route: Option<Active>,
    pub anchor: Option<Anchor>,
    pub mob: Option<Mob>,
}

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Values {
    pub pos: Option<Pos>,
    pub sog: Option<f64>,
    pub cog: Option<f64>,
    /// Bug gegen Karten-Nord; fehlt die Missweisung, steht der Kompasskurs in `compass`
    pub heading: Option<f64>,
    pub compass: Option<f64>,
    pub stw: Option<f64>,
    pub depth: Option<f64>,
    /// „surface“, „keel“ oder „sensor“
    pub depth_from: &'static str,
    pub awa: Option<f64>,
    pub aws: Option<f64>,
    pub twa: Option<f64>,
    pub tws: Option<f64>,
    pub twd: Option<f64>,
    pub water_temp: Option<f64>,
    pub log: Option<f64>,
    pub trip: Option<f64>,
    pub rudder: Option<f64>,
    pub sats: Option<f64>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Steer {
    pub name: String,
    pub leg: usize,
    pub count: usize,
    pub target: Pos,
    pub bearing: f64,
    pub distance: f64,
    /// Ablage in sm, positiv = Boot steht rechts der Linie
    pub xte: f64,
    /// Annäherung an den Wegpunkt, kn
    pub vmg: Option<f64>,
    pub rest: f64,
    /// Unixzeit am Ziel mit der jetzigen Fahrt
    pub arrival: Option<f64>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Ship {
    pub mmsi: u32,
    pub pos: Pos,
    pub sog: Option<f64>,
    pub cog: Option<f64>,
    pub heading: Option<f64>,
    pub name: Option<String>,
    pub callsign: Option<String>,
    pub kind: Option<u8>,
    pub status: Option<u8>,
    pub destination: Option<String>,
    pub length: Option<u32>,
    pub beam: Option<u32>,
    pub draught: Option<f64>,
    pub class_b: bool,
    pub mark: bool,
    pub age: f64,
    pub distance: Option<f64>,
    pub cpa: Option<f64>,
    pub tcpa: Option<f64>,
    pub danger: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Alarm {
    pub id: String,
    pub text: String,
    pub quiet: bool,
}

/// Woher ein Messwert zuletzt kam und wie lange das her ist, s. Bleibt stehen, wenn der Wert veraltet
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Sensor {
    pub from: String,
    pub age: f64,
}

/// Welcher Messwert für welche Anzeige steht
const SENSORS: [(&str, &[Key]); 6] = [
    ("position", &[Key::Lat]),
    ("speed", &[Key::Sog]),
    ("water", &[Key::Stw]),
    ("depth", &[Key::Depth]),
    ("apparent", &[Key::Awa]),
    ("heading", &[Key::Heading, Key::Compass]),
];

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    pub time: f64,
    pub gps_time: bool,
    pub values: Values,
    pub steer: Option<Steer>,
    pub route: Option<Active>,
    pub anchor: Option<Anchor>,
    pub anchor_distance: Option<f64>,
    pub mob: Option<Mob>,
    pub ships: Vec<Ship>,
    pub alarms: Vec<Alarm>,
    pub sensors: BTreeMap<&'static str, Sensor>,
    /// Läuft gerade eine Simulation, dann stammt alles hier aus ihr
    pub simulation: Option<Simulation>,
}

#[derive(Clone, Debug, Serialize)]
pub struct Simulation {
    #[serde(flatten)]
    pub setup: crate::demo::Setup,
    /// Aufzeichnung zu Ende
    pub over: bool,
}

struct Target {
    seen: f64,
    /// Zeit der letzten Position
    placed: f64,
    r: Report,
}

#[derive(Default)]
pub struct State {
    /// Wert, Zeit, Nummer der Quelle
    values: HashMap<Key, (f64, f64, usize)>,
    sources: Vec<String>,
    source: usize,
    /// Letzte AIS-Meldung
    heard: Option<(f64, usize)>,
    targets: BTreeMap<u32, Target>,
    own: Option<u32>,
    pub limits: Limits,
    pub marks: Marks,
    quiet: HashMap<String, f64>,
    /// Unixzeit minus `now`
    offset: Option<f64>,
    /// Hatte schon einmal eine Position: Dann ist ihr Ausbleiben ein Alarm
    had_fix: bool,
}

impl State {
    pub fn new(limits: Limits, marks: Marks) -> Self {
        Self { limits, marks, ..Default::default() }
    }

    /// Meldung aus einer benannten Quelle
    pub fn hear(&mut self, source: &str, m: Message, now: f64) {
        self.source = self.sources.iter().position(|s| s == source).unwrap_or_else(|| {
            self.sources.push(source.into());
            self.sources.len() - 1
        });
        self.apply(m, now);
    }

    fn sensors(&self, now: f64) -> BTreeMap<&'static str, Sensor> {
        let make = |time: f64, source: usize| Sensor { from: self.sources.get(source).cloned().unwrap_or_default(), age: ((now - time) * 10.0).round() / 10.0 };
        let last = |keys: &[Key]| keys.iter().filter_map(|k| self.values.get(k)).max_by(|a, b| a.1.total_cmp(&b.1)).map(|v| make(v.1, v.2));
        let mut all: BTreeMap<_, _> = SENSORS.iter().filter_map(|(name, keys)| Some((*name, last(keys)?))).collect();
        all.extend(self.heard.map(|(t, s)| ("ais", make(t, s))));
        all
    }

    pub fn apply(&mut self, m: Message, now: f64) {
        match m {
            Message::Values(v) => self.put(v, now),
            Message::Fix(t, v) => {
                self.offset = Some(t - now);
                self.put(v, now);
            }
            Message::Ais(r) => self.ship(r, now),
        }
    }

    fn put(&mut self, list: Vec<(Key, f64)>, now: f64) {
        for (k, v) in list {
            self.had_fix |= k == Key::Lat;
            self.values.insert(k, (v, now, self.source));
        }
    }

    fn ship(&mut self, r: Report, now: f64) {
        if r.own {
            self.own = Some(r.mmsi);
        }
        self.heard = Some((now, self.source));
        if self.own == Some(r.mmsi) {
            self.targets.remove(&r.mmsi);
            return;
        }
        let t = self.targets.entry(r.mmsi).or_insert_with(|| Target { seen: now, placed: now, r: Report { mmsi: r.mmsi, ..Default::default() } });
        t.seen = now;
        if r.pos.is_some() {
            t.placed = now;
            (t.r.pos, t.r.sog, t.r.cog, t.r.heading) = (r.pos, r.sog, r.cog, r.heading);
        }
        t.r.class_b |= r.class_b;
        t.r.mark |= r.mark;
        macro_rules! keep { ($($f:ident)*) => { $(if r.$f.is_some() { t.r.$f = r.$f; })* } }
        keep!(status name callsign kind destination draught length beam);
    }

    fn get(&self, k: Key, now: f64) -> Option<f64> {
        self.values.get(&k).filter(|v| now - v.1 < FRESH).map(|v| v.0)
    }

    pub fn clock(&self, now: f64, system: f64) -> f64 {
        self.offset.map_or(system, |o| now + o)
    }

    pub fn values(&self, now: f64) -> Values {
        let get = |k| self.get(k, now);
        // Missweisung ändert sich langsam, da zählt auch ein älterer Wert
        let variation = self.values.get(&Key::Variation).map(|v| v.0);
        let compass = get(Key::Compass);
        let heading = get(Key::Heading).or_else(|| Some(turn(compass? + variation?)));
        let (sog, cog, stw) = (get(Key::Sog), get(Key::Cog), get(Key::Stw));
        let (awa, aws) = (get(Key::Awa), get(Key::Aws));
        let mut v = Values {
            pos: get(Key::Lat).zip(get(Key::Lon)).map(|(lat, lon)| Pos { lat, lon }),
            sog,
            // Im Stand würfelt das GPS den Kurs
            cog: cog.filter(|_| sog.is_none_or(|s| s > 0.3)),
            heading,
            compass,
            stw,
            awa,
            aws,
            water_temp: get(Key::WaterTemp),
            log: get(Key::Log),
            trip: get(Key::Trip),
            rudder: get(Key::Rudder),
            sats: get(Key::Sats),
            depth_from: "sensor",
            ..Default::default()
        };
        if let Some(d) = get(Key::Depth) {
            let offset = get(Key::DepthOffset).unwrap_or(0.0);
            v.depth = Some(d + offset);
            v.depth_from = if offset > 0.0 {
                "surface"
            } else if offset < 0.0 {
                "keel"
            } else {
                "sensor"
            };
        }
        if let (Some(a), Some(s), Some(boat)) = (awa, aws, stw.or(sog)) {
            let (x, y) = (s * a.to_radians().cos() - boat, s * a.to_radians().sin());
            let twa = y.atan2(x).to_degrees();
            v.tws = Some(x.hypot(y));
            v.twa = Some(twa);
            v.twd = heading.or(v.cog).map(|h| turn(h + twa));
        }
        v
    }

    /// Weiterschalten auf den nächsten Wegpunkt und den Fahrplan führen. Wahr, wenn sich die Route geändert hat
    pub fn advance(&mut self, now: f64, system: f64) -> bool {
        let clock = self.clock(now, system);
        let sog = self.values(now).sog;
        let Some(pos) = self.values(now).pos else { return false };
        let Some(r) = &mut self.marks.route else { return false };
        let from = *r.from.get_or_insert(pos);
        let Some(target) = r.points.get(r.leg).copied() else { return false };
        let (along, _) = along(from, target, pos);
        let left = pos.distance(target);
        // Auch wer den Wegpunkt mit etwas Abstand querab lässt, ist vorbei
        let passed = along > from.distance(target) && left < 10.0 * self.limits.arrival;
        let stop = r.stop();
        if r.leg + 1 < r.points.len() && (left < self.limits.arrival || passed) {
            if let Some(i) = stop {
                r.stops[i].real = Some(clock);
            }
            r.from = Some(target);
            r.leg += 1;
            return true;
        }
        // Am Steg liegt der erste Punkt schon hinter dem Boot, abgelegt hat es noch nicht
        if let (Some(1), Some(s)) = (stop, r.stops.first_mut()) {
            let still = sog.is_none_or(|v| v < 1.0) && pos.distance(s.pos) < BERTH;
            if still && s.real.is_none_or(|t| clock - t > 60.0) {
                s.real = Some(clock);
                return true;
            }
        }
        if r.leg > 0 && r.leg + 1 == r.points.len() && !r.done && left < self.limits.arrival.max(BERTH) {
            r.done = true;
            if let Some(s) = r.stops.last_mut() {
                s.real = Some(clock);
            }
            return true;
        }
        false
    }

    fn steer(&self, v: &Values, clock: f64) -> Option<Steer> {
        let (r, pos) = (self.marks.route.as_ref()?, v.pos?);
        let target = *r.points.get(r.leg)?;
        let bearing = pos.bearing(target);
        let distance = pos.distance(target);
        let rest = distance + r.points[r.leg..].windows(2).map(|p| p[0].distance(p[1])).sum::<f64>();
        Some(Steer {
            name: r.name.clone(),
            leg: r.leg,
            count: r.points.len(),
            target,
            bearing,
            distance,
            xte: along(r.from.unwrap_or(pos), target, pos).1,
            vmg: v.sog.zip(v.cog).map(|(s, c)| s * wrap(c - bearing).to_radians().cos()),
            rest,
            arrival: v.sog.filter(|s| *s > 0.5).map(|s| clock + rest / s * 3600.0),
        })
    }

    fn ships(&mut self, v: &Values, now: f64) -> Vec<Ship> {
        self.targets.retain(|_, t| now - t.seen < LOST);
        let mut list: Vec<Ship> = self
            .targets
            .values()
            .filter_map(|t| {
                let r = &t.r;
                let there = r.pos?;
                let meet = v.pos.zip(v.sog).zip(r.sog).map(|((p, s), other)| approach(p, s, v.cog.unwrap_or(0.0), there, other, r.cog.unwrap_or(0.0)));
                let moving = r.sog.is_some_and(|s| s > 0.5) && v.sog.is_some_and(|s| s > 1.0);
                Some(Ship {
                    mmsi: r.mmsi,
                    pos: there,
                    sog: r.sog,
                    cog: r.cog,
                    heading: r.heading,
                    name: r.name.clone(),
                    callsign: r.callsign.clone(),
                    kind: r.kind,
                    status: r.status,
                    destination: r.destination.clone(),
                    length: r.length,
                    beam: r.beam,
                    draught: r.draught,
                    class_b: r.class_b,
                    mark: r.mark,
                    age: now - t.placed,
                    distance: v.pos.map(|p| p.distance(there)),
                    cpa: meet.map(|m| m.0),
                    tcpa: meet.map(|m| m.1),
                    danger: !r.mark && moving && meet.is_some_and(|m| m.0 < self.limits.cpa && m.1 < self.limits.tcpa),
                })
            })
            .collect();
        list.sort_by(|a, b| b.danger.cmp(&a.danger).then(a.distance.partial_cmp(&b.distance).unwrap_or(std::cmp::Ordering::Equal)));
        list
    }

    pub fn quiet(&mut self, id: &str, now: f64) {
        self.quiet.insert(id.into(), now + QUIET);
    }

    pub fn snapshot(&mut self, now: f64, system: f64) -> Snapshot {
        let time = self.clock(now, system);
        let v = self.values(now);
        let ships = self.ships(&v, now);
        let mut found: Vec<(String, String)> = vec![];
        let anchor_distance = self.marks.anchor.zip(v.pos).map(|(a, p)| a.pos.distance(p) * 1852.0);
        if self.marks.mob.is_some() {
            found.push(("mob".into(), "Mann über Bord".into()));
        }
        if self.had_fix && v.pos.is_none() {
            found.push(("gps".into(), "Keine Position vom GPS".into()));
        }
        if let Some(d) = v.depth.filter(|d| *d < self.limits.depth) {
            found.push(("depth".into(), format!("Tiefe {d:.1} m").replace('.', ",")));
        }
        if let (Some(a), Some(d)) = (self.marks.anchor, anchor_distance) {
            if d > a.radius {
                found.push(("anchor".into(), format!("Anker: {d:.0} m entfernt")));
            }
        }
        for s in ships.iter().filter(|s| s.danger) {
            let name = s.name.clone().unwrap_or_else(|| s.mmsi.to_string());
            found.push((format!("ais-{}", s.mmsi), format!("{name}: {:.2} sm in {:.0} min", s.cpa.unwrap_or(0.0), s.tcpa.unwrap_or(0.0)).replace('.', ",")));
        }
        // Vorbei heißt vorbei: Beim nächsten Mal tönt der Alarm wieder
        self.quiet.retain(|id, until| *until > now && found.iter().any(|f| f.0 == *id));
        let alarms = found.into_iter().map(|(id, text)| Alarm { quiet: self.quiet.contains_key(&id), id, text }).collect();
        Snapshot {
            time,
            gps_time: self.offset.is_some(),
            steer: self.steer(&v, time),
            route: self.marks.route.clone(),
            anchor: self.marks.anchor,
            anchor_distance,
            mob: self.marks.mob,
            values: v,
            ships,
            alarms,
            sensors: self.sensors(now),
            simulation: None,
        }
    }
}

/// (Weg auf der Linie, Ablage nach rechts) in sm
fn along(from: Pos, to: Pos, p: Pos) -> (f64, f64) {
    let (n, e) = from.vector(to);
    let (pn, pe) = from.vector(p);
    let length = n.hypot(e);
    if length < 1e-9 {
        return (0.0, 0.0);
    }
    ((pn * n + pe * e) / length, (pe * n - pn * e) / length)
}
