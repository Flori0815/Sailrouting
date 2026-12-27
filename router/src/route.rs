//! Anfrage bis fertige Route: Suche, Glätten, Törnplan, Vergleich der Abfahrten.
use crate::canal::{Canal, Spot, CANAL, WAIT};
use crate::chart::{Area, Bounds, Chart, NEAR, RESTRICTED, SHALLOW, UNCHARTED};
use crate::forecast::Forecast;
use crate::geo::{polar, vector, Pos};
use crate::polar::Polar;
use crate::search::{search, Settings, Trim, World};
use serde::{Deserialize, Serialize};

/// Hier liegen Wind und Strom vor (tools/forecast.py, BOX)
const WHOLE: Bounds = Bounds { south: 52.6, west: 3.1, north: 57.4, east: 15.4 };
/// Platz um die Punkte: kleinster Rand in sm und Anteil der Strecke
const PADS: [(f64, f64); 3] = [(15.0, 0.4), (45.0, 1.0), (400.0, 1.0)];
/// Teilschritt beim Nachrechnen, sm
fn step(brief: bool) -> f64 {
    if brief {
        1.0
    } else {
        0.5
    }
}
/// So viele Sekunden muss ein weiterer Wegpunkt einbringen
const KNOT: f64 = 20.0;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Request {
    /// Start, Wegpunkte, Ziel
    pub points: Vec<Pos>,
    pub departure: f64,
    #[serde(default)]
    pub settings: Settings,
    /// Sperrflächen
    #[serde(default)]
    pub zones: Vec<Vec<Pos>>,
    /// Genau diese Punkte abfahren statt den schnellsten Weg zu suchen
    #[serde(default)]
    pub fixed: bool,
    /// Der Start liegt auf See, dort ist kein Hafen
    #[serde(default)]
    pub at_sea: bool,
    /// Nur die Eckdaten, für den Vergleich der Abfahrten
    #[serde(default)]
    pub brief: bool,
}

/// Zustand zu Beginn eines Teilschritts
#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct Sample {
    pub pos: Pos,
    pub time: f64,
    /// Beginnt an einem Wegpunkt aus `Plan::path`
    pub knot: bool,
    /// Neuer Kurs, neuer Bug oder anderes Segel
    pub turn: bool,
    pub sail: &'static str,
    /// Wind über Grund, wie ihn die Vorhersage nennt
    pub wind: f64,
    pub wind_from: f64,
    pub gust: f64,
    /// Wind über dem Wasser zum Kurs; + von Steuerbord
    pub twa: f64,
    pub aws: f64,
    pub awa: f64,
    pub heel: f64,
    pub gust_heel: f64,
    pub heading: f64,
    pub stw: f64,
    pub sog: f64,
    pub cog: f64,
    pub drift: f64,
    pub set: f64,
    pub hs: f64,
    pub tp: f64,
    pub wave_from: f64,
    pub flags: u8,
    pub over: bool,
    /// Kurze Schläge, weil der Kurs nicht anliegt
    pub short: bool,
    pub tide_repeated: bool,
    /// Geringste Tiefe unter Kartennull bis zum nächsten Teilschritt, m; `None` ohne Karte und im Kanal
    pub depth: Option<f64>,
}

#[derive(Serialize, Default, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Plan {
    pub departure: f64,
    pub arrival: f64,
    /// Über Grund, sm
    pub distance: f64,
    pub motor_hours: f64,
    pub tacks: usize,
    pub gybes: usize,
    pub max_wind: f64,
    pub max_gust: f64,
    pub max_hs: f64,
    pub max_heel: f64,
    /// Anteil der Zeit hart am Wind (unter 60°)
    pub upwind: f64,
    /// Alle Punkte, an denen sich der Kurs ändert, mit Start und Ziel
    pub path: Vec<Pos>,
    pub samples: Vec<Sample>,
    /// Zeit und Linienstücke je Isochrone
    pub isochrones: Vec<(f64, Vec<[Pos; 2]>)>,
    pub notes: Vec<String>,
}

pub struct Router {
    pub polar: Polar,
    pub chart: Chart,
    pub forecast: Forecast,
    canal: Canal,
    /// Die letzten Gebiete, das neueste vorn: Mit dem Kanal sind es zwei je Törn
    areas: Vec<(String, Area)>,
    /// Letzte Anfragen und welche Stufe aus `PADS` für sie gereicht hat
    reach: Vec<(String, usize)>,
}

/// Teil des Törns: auf See oder im Kanal
enum Part {
    Sea(Vec<Pos>),
    Canal { spots: Vec<Spot>, enter: bool, leave: bool },
}

impl Router {
    pub fn new(polar: Polar, chart: Chart, forecast: Forecast) -> Self {
        Self { polar, chart, forecast, canal: Canal::default(), areas: vec![], reach: vec![] }
    }

    pub fn plan(&mut self, r: &Request) -> Result<Plan, String> {
        if r.points.len() < 2 {
            return Err("Es braucht Start und Ziel".into());
        }
        if !r.points.iter().all(|p| p.lat > WHOLE.south && p.lat < WHOLE.north && p.lon > WHOLE.west && p.lon < WHOLE.east) {
            return Err("Ein Punkt liegt außerhalb des Gebiets (Deutsche Bucht bis Bornholm)".into());
        }
        let mut plan = Plan { departure: r.departure, arrival: r.departure, ..Default::default() };
        for (i, part) in self.parts(&r.points).into_iter().enumerate() {
            match part {
                Part::Sea(points) => {
                    let sea = Request { points, departure: plan.arrival, at_sea: r.at_sea && i == 0, settings: r.settings.clone(), zones: r.zones.clone(), ..*r };
                    plan.append(self.sea(&sea)?);
                }
                Part::Canal { spots, enter, leave } => plan.arrival = self.canal.pass(&spots, enter, leave, plan.arrival, r.settings.motor_speed, &mut plan)?,
            }
        }
        plan.path.dedup_by(|a, b| a.distance(*b) < 1e-6);
        summarise(&mut plan);
        if r.brief {
            plan.samples.clear();
        }
        for i in 0..plan.samples.len() {
            let from = plan.samples[i].pos;
            let to = plan.samples.get(i + 1).map(|s| s.pos).or(plan.path.last().copied()).unwrap_or(from);
            plan.samples[i].depth = (plan.samples[i].flags & CANAL == 0).then(|| self.chart.shallowest(from, to)).flatten();
        }
        Ok(plan)
    }

    /// Zwischen Nord- und Ostsee liegt im Gebiet nur der Kanal
    fn parts(&self, points: &[Pos]) -> Vec<Part> {
        const NEAR_GATE: f64 = 0.05;
        let baltic = |p: Pos| p.lon > 9.4 && p.lat > 53.8;
        let mut out: Vec<Part> = vec![];
        let mut before: Option<Pos> = None;
        let sea = |out: &mut Vec<Part>, p: Pos| match out.last_mut() {
            Some(Part::Sea(l)) => l.push(p),
            _ => out.push(Part::Sea(vec![p])),
        };
        let lock = |east: bool| -> Spot { (self.canal.locks[usize::from(east)].km, self.canal.at(self.canal.locks[usize::from(east)].km)) };
        for &p in points {
            let km = self.canal.find(p);
            if km.is_none() {
                match out.last_mut() {
                    // Aus dem Kanal hinaus
                    Some(Part::Canal { spots, leave, .. }) => {
                        let east = baltic(p);
                        if spots.last().is_none_or(|s| s.0 != lock(east).0) {
                            spots.push(lock(east));
                        }
                        *leave = true;
                        sea(&mut out, self.canal.gate(east));
                    }
                    Some(Part::Sea(_)) if before.is_some_and(|b| baltic(b) != baltic(p)) => {
                        let east = baltic(p);
                        sea(&mut out, self.canal.gate(!east));
                        out.push(Part::Canal { spots: vec![lock(!east), lock(east)], enter: true, leave: true });
                        sea(&mut out, self.canal.gate(east));
                    }
                    _ => {}
                }
                sea(&mut out, p);
            } else if let Some(km) = km {
                match out.last_mut() {
                    Some(Part::Canal { spots, .. }) => {
                        if spots.last().is_some_and(|s| (s.0 - km).abs() < 1e-6) {
                            spots.pop();
                        }
                        spots.push((km, p));
                    }
                    Some(Part::Sea(_)) => {
                        let east = before.is_some_and(baltic);
                        sea(&mut out, self.canal.gate(east));
                        let mut spots = vec![lock(east)];
                        if (spots[0].0 - km).abs() < 1e-6 {
                            spots.pop();
                        }
                        spots.push((km, p));
                        out.push(Part::Canal { spots, enter: true, leave: false });
                    }
                    None => out.push(Part::Canal { spots: vec![(km, p)], enter: false, leave: false }),
                }
            }
            before = Some(p);
        }
        if out.len() > 1 {
            // Ein Punkt gleich vor der Schleuse braucht keinen Weg dorthin
            let gates = [self.canal.gate(false), self.canal.gate(true)];
            for part in &mut out {
                if let Part::Sea(l) = part {
                    l.dedup_by(|a, b| a.distance(*b) < NEAR_GATE && (gates.contains(a) || gates.contains(b)));
                }
            }
            out.retain(|p| !matches!(p, Part::Sea(l) if l.len() < 2));
        }
        out
    }

    fn sea(&mut self, r: &Request) -> Result<Plan, String> {
        if r.fixed {
            return self.along(r);
        }
        // Vielleicht führt der Weg weiter außen herum. Was gepasst hat, gilt auch für die nächste Abfahrt
        let key = format!("{:?} {:?} {}", r.points, r.zones, r.settings.depth);
        let first = self.reach.iter().find(|k| k.0 == key).map_or(0, |k| k.1);
        for (i, pad) in PADS.into_iter().enumerate().skip(first) {
            let result = self.within(r, around(&r.points, pad));
            if i + 1 == PADS.len() || !matches!(&result, Err(e) if e.starts_with("Kein ")) {
                self.reach.retain(|k| k.0 != key);
                self.reach.insert(0, (key, i));
                self.reach.truncate(2);
                return result;
            }
        }
        unreachable!()
    }

    fn prepare(&mut self, r: &Request, bounds: Bounds) {
        let set = &r.settings;
        let key = format!("{bounds:?} {} {} {:?}", set.depth, set.avoid_restricted, r.zones);
        if let Some(i) = self.areas.iter().position(|a| a.0 == key) {
            self.areas.swap(0, i);
        } else {
            // Erst Platz machen, dann das neue rechnen
            self.areas.truncate(1);
            self.areas.insert(0, (key, Area::new(&self.chart, &self.forecast, bounds, set.depth, set.avoid_restricted, &r.zones)));
        }
    }

    /// Die Linie der Crew: Zeit, Segel und Fahrt je Abschnitt, ohne Suche. Hindernisse stehen als `BLOCKED` an den
    /// Teilschritten
    fn along(&mut self, r: &Request) -> Result<Plan, String> {
        // Beim Schieben eines Punkts soll nicht jedes Mal die Karte neu entstehen
        let b = around(&r.points, (3.0, 0.0));
        const GRID: f64 = 4.0;
        let bounds = Bounds {
            south: ((b.south * GRID).floor() / GRID).max(WHOLE.south),
            west: ((b.west * GRID).floor() / GRID).max(WHOLE.west),
            north: ((b.north * GRID).ceil() / GRID).min(WHOLE.north),
            east: ((b.east * GRID).ceil() / GRID).min(WHOLE.east),
        };
        self.prepare(r, bounds);
        let area = &self.areas[0].1;
        let w = World {
            polar: &self.polar,
            forecast: &self.forecast,
            area,
            settings: &r.settings,
            harbours: [r.points[if r.at_sea { r.points.len() - 1 } else { 0 }], r.points[r.points.len() - 1]],
            tight: vec![],
            guide: vec![],
            fixed: true,
        };
        let mut plan = Plan { departure: r.departure, path: vec![r.points[0]], ..Default::default() };
        // Zwei Punkte aufeinander haben keinen Kurs
        let mut path = r.points.clone();
        path.dedup_by(|a, b| a.distance(*b) < 0.005);
        if path.len() < 2 {
            return Err("Start und Ziel liegen aufeinander".into());
        }
        plan.arrival = self.follow(&w, &path, r.departure, None, step(r.brief), &mut plan)?.0;
        Ok(plan)
    }

    fn within(&mut self, r: &Request, bounds: Bounds) -> Result<Plan, String> {
        let set = &r.settings;
        self.prepare(r, bounds);
        let area = &self.areas[0].1;
        let mut plan = Plan { departure: r.departure, ..Default::default() };
        let mut points = vec![];
        for (i, p) in r.points.iter().enumerate() {
            let q = area.launch(*p, 2.0).ok_or_else(|| {
                format!(
                    "Um Punkt {} gibt es kein Fahrwasser mit {} m Kartentiefe. In Tidenhäfen hilft eine kleinere Mindesttiefe, dann auf das Hochwasser achten",
                    i + 1,
                    format!("{:.1}", set.depth).replace('.', ",")
                )
            })?;
            if p.distance(q) > 0.1 {
                plan.notes.push(format!("Punkt {} liegt zu flach oder an Land; gerechnet ab {:.1} sm daneben", i + 1, p.distance(q)));
            }
            points.push(q);
        }
        plan.path = vec![points[0]];
        let total: f64 = points.windows(2).map(|p| p[0].distance(p[1])).sum();
        // Zweierpotenz mal 0,1 sm, damit die Stufen der Suche aufgehen
        let fine = if total > 60.0 {
            1.6
        } else if total > 25.0 {
            0.8
        } else {
            0.4
        };
        let coarse = if r.brief { 2.0 * fine } else { fine };
        let (mut time, mut trim) = (r.departure, None);
        let mut reached = vec![];
        for (i, pair) in points.windows(2).enumerate() {
            let far = Pos { lat: 0.0, lon: 0.0 };
            // Nur Start und Ziel sind Häfen, Wegpunkte nicht
            let harbours = [if i == 0 && !r.at_sea { pair[0] } else { far }, if i + 2 == points.len() { pair[1] } else { far }];
            let dist = area.distances(pair[1]);
            let guide = area.guide(pair[0], pair[1], &dist).ok_or("Kein Seeweg mit genug Tiefe zwischen den Punkten")?;
            let w = World { polar: &self.polar, forecast: &self.forecast, area, settings: set, harbours, tight: area.tight(&guide), guide, fixed: false };
            let found = search(&w, pair[0], pair[1], time, &dist, coarse)?;
            let path = smooth(&w, found.path, time, trim, coarse, r.brief);
            (time, trim) = self.follow(&w, &path, time, trim, step(r.brief), &mut plan)?;
            reached.extend(found.reached);
        }
        plan.arrival = time;
        if !r.brief {
            plan.isochrones = isochrones(&reached, r.departure, time, 1.25 * coarse);
        }
        Ok(plan)
    }

    /// Fährt die Punkte ab und schreibt den Törnplan
    fn follow(&self, w: &World, path: &[Pos], mut time: f64, mut trim: Option<Trim>, step: f64, plan: &mut Plan) -> Result<(f64, Option<Trim>), String> {
        for pair in path.windows(2) {
            let mut fresh = true;
            let mut last = trim;
            let end = w.leg(pair[0], pair[1], (time, 0.0), trim, step, |pos, time, l, s, flags| {
                let v = s.performance;
                let (sin, cos) = (s.twa * crate::geo::RAD).sin_cos();
                let (aws, awa) = polar([l.tws * cos + v.speed, l.tws * sin]);
                let (wind, to) = polar(l.weather.wind);
                let (drift, set) = polar(l.weather.current);
                if let Some(t) = last.filter(|t| t.side * s.trim.side < 0) {
                    let _ = t;
                    if s.twa.abs() < 90.0 {
                        plan.tacks += 1
                    } else {
                        plan.gybes += 1
                    }
                }
                plan.samples.push(Sample {
                    pos,
                    time,
                    knot: fresh,
                    turn: fresh || last != Some(s.trim),
                    sail: "",
                    wind,
                    wind_from: (to + 180.0) % 360.0,
                    gust: l.weather.gust,
                    twa: s.twa,
                    aws,
                    awa: crate::geo::wrap(awa),
                    heel: v.heel,
                    gust_heel: v.gust_heel,
                    heading: (s.track + s.twa.signum() * v.leeway).rem_euclid(360.0),
                    stw: v.speed,
                    sog: s.sog,
                    cog: s.cog,
                    drift,
                    set,
                    hs: l.sea.hs,
                    tp: l.sea.tp,
                    wave_from: l.sea.from,
                    flags,
                    over: v.over,
                    short: s.short,
                    tide_repeated: l.weather.tide_repeated,
                    depth: None,
                });
                let i = plan.samples.len() - 1;
                plan.samples[i].sail = name(self.polar.sail(s.trim.sail).0);
                fresh = false;
                last = Some(s.trim);
            });
            let (t, _, last) = end.ok_or_else(|| {
                if time > self.forecast.end() - 2.0 * 3600.0 {
                    "Die Vorhersage endet vor der Ankunft"
                } else {
                    "Der Strom ist auf einem Teilstück stärker als die Fahrt"
                }
            })?;
            plan.distance += pair[0].distance(pair[1]);
            plan.path.push(pair[1]);
            (time, trim) = (t, last);
        }
        Ok((time, trim))
    }
}

/// Die Kennungen stammen aus der Polare und sind feststehend
fn name(id: &str) -> &'static str {
    const ALL: [&str; 9] = ["voll", "reff1", "reff1_fock80", "reff2_fock80", "reff2_fock60", "reff2_fock40", "code0", "fock", "motor"];
    ALL.iter().find(|a| **a == id).copied().unwrap_or("motor")
}

/// Rechengebiet: um alle Punkte herum, mit Platz zum Ausweichen
fn around(points: &[Pos], pad: (f64, f64)) -> Bounds {
    let mut b = Bounds { south: 90.0, west: 180.0, north: -90.0, east: -180.0 };
    for p in points {
        b = Bounds { south: b.south.min(p.lat), west: b.west.min(p.lon), north: b.north.max(p.lat), east: b.east.max(p.lon) };
    }
    let size = (60.0 * (b.north - b.south)).max(35.0 * (b.east - b.west));
    let pad = (pad.1 * size).max(pad.0) / 60.0;
    Bounds {
        south: (b.south - pad).max(WHOLE.south),
        west: (b.west - 1.7 * pad).max(WHOLE.west),
        north: (b.north + pad).min(WHOLE.north),
        east: (b.east + 1.7 * pad).min(WHOLE.east),
    }
}

/// Zeit, Kosten und Segel an einem Punkt
type Reached = (f64, f64, Option<Trim>);

/// Nimmt überflüssige Punkte heraus und schiebt die übrigen, solange es die Kosten senkt
fn smooth(w: &World, mut path: Vec<Pos>, departure: f64, trim: Option<Trim>, size: f64, brief: bool) -> Vec<Pos> {
    let quiet = |_: Pos, _: f64, _: &crate::search::Local, _: &crate::search::Step, _: u8| ();
    let leg = |a, b, s: Reached| w.leg(a, b, (s.0, s.1), s.2, step(brief), quiet);
    let mut reach = size;
    for _ in 0..if brief { 1 } else { 3 } {
        // Beste Auswahl der vorhandenen Punkte
        let mut best: Vec<Option<(Reached, usize)>> = vec![None; path.len()];
        best[0] = Some(((departure, 0.0, trim), 0));
        for i in 0..path.len() - 1 {
            let Some((state, _)) = best[i] else { continue };
            for gap in [1, 2, 3, 5, 8, 13, 21, 34, 55, 89] {
                let j = i + gap;
                if j >= path.len() {
                    break;
                }
                if let Some(end) = leg(path[i], path[j], state) {
                    let end = (end.0, end.1 + KNOT, end.2);
                    if best[j].is_none_or(|b| end.1 < b.0 .1) {
                        best[j] = Some((end, i));
                    }
                }
            }
        }
        if best[path.len() - 1].is_none() {
            return path;
        }
        let mut keep = vec![path.len() - 1];
        while keep[keep.len() - 1] != 0 {
            keep.push(best[keep[keep.len() - 1]].expect("erreicht").1);
        }
        path = keep.iter().rev().map(|i| path[*i]).collect();
        // Punkte verschieben; gemessen wird am übernächsten
        for scale in [1.0, 0.4, 0.15] {
            let mut state = (departure, 0.0, trim);
            for i in 1..path.len() - 1 {
                let through = |q: Pos| leg(path[i - 1], q, state).and_then(|m| leg(q, path[i + 1], m)).map_or(f64::INFINITY, |e| e.1);
                let (mut at, mut cost) = (path[i], through(path[i]));
                for k in 0..8 {
                    let q = path[i].offset(vector(scale * reach, 45.0 * k as f64));
                    let c = through(q);
                    if c < cost {
                        (at, cost) = (q, c);
                    }
                }
                path[i] = at;
                match leg(path[i - 1], at, state) {
                    Some(s) => state = s,
                    None => return path,
                }
            }
        }
        reach *= 0.6;
    }
    path
}

/// Linien gleicher Zeit aus den erreichten Orten, auf einem Raster der Weite `cell` (sm)
fn isochrones(reached: &[(Pos, f64)], departure: f64, arrival: f64, cell: f64) -> Vec<(f64, Vec<[Pos; 2]>)> {
    let Some(first) = reached.first() else { return vec![] };
    let dy = cell / 60.0;
    let dx = dy / (first.0.lat * crate::geo::RAD).cos();
    let mut b = [f64::MAX, f64::MAX, f64::MIN, f64::MIN];
    for (p, _) in reached {
        b = [b[0].min(p.lat), b[1].min(p.lon), b[2].max(p.lat), b[3].max(p.lon)];
    }
    let (rows, cols) = (((b[2] - b[0]) / dy) as usize + 2, ((b[3] - b[1]) / dx) as usize + 2);
    let mut early = vec![f64::INFINITY; rows * cols];
    for (p, t) in reached {
        let i = ((p.lat - b[0]) / dy + 0.5) as usize * cols + ((p.lon - b[1]) / dx + 0.5) as usize;
        early[i] = early[i].min(*t);
    }
    let hours = (arrival - departure) / 3600.0;
    let every = [0.5, 1.0, 2.0, 3.0, 6.0, 12.0].into_iter().find(|e| hours / e <= 14.0).unwrap_or(24.0);
    let corner = |r: usize, c: usize| Pos { lat: b[0] + r as f64 * dy, lon: b[1] + c as f64 * dx };
    (1..=(hours / every) as usize)
        .map(|n| {
            let level = departure + n as f64 * every * 3600.0;
            let mut lines = vec![];
            for r in 0..rows - 1 {
                for c in 0..cols - 1 {
                    // Zwei Dreiecke je Masche, das spart die Sattelfälle
                    for t in [[(r, c), (r, c + 1), (r + 1, c)], [(r, c + 1), (r + 1, c + 1), (r + 1, c)]] {
                        let v = t.map(|(r, c)| early[r * cols + c]);
                        if v.iter().any(|v| v.is_infinite()) {
                            continue;
                        }
                        let cuts: Vec<Pos> = (0..3)
                            .filter_map(|i| {
                                let j = (i + 1) % 3;
                                ((v[i] < level) != (v[j] < level)).then(|| corner(t[i].0, t[i].1).lerp(corner(t[j].0, t[j].1), (level - v[i]) / (v[j] - v[i])))
                            })
                            .collect();
                        if let [a, b] = cuts[..] {
                            lines.push([a, b]);
                        }
                    }
                }
            }
            (level, lines)
        })
        .collect()
}

impl Plan {
    fn append(&mut self, p: Plan) {
        self.arrival = p.arrival;
        self.distance += p.distance;
        self.tacks += p.tacks;
        self.gybes += p.gybes;
        self.path.extend(p.path);
        self.samples.extend(p.samples);
        self.isochrones.extend(p.isochrones);
        self.notes.extend(p.notes);
    }
}

fn summarise(plan: &mut Plan) {
    let s = &plan.samples;
    let lasts = |i: usize| s.get(i + 1).map_or(plan.arrival, |n| n.time) - s[i].time;
    let share = |f: &dyn Fn(&Sample) -> bool| (0..s.len()).filter(|i| f(&s[*i])).map(lasts).sum::<f64>().max(0.0) / 3600.0;
    let max = |f: &dyn Fn(&Sample) -> f64| s.iter().map(f).fold(0.0, f64::max);
    let hours = (plan.arrival - plan.departure) / 3600.0;
    let motor = share(&|s| s.sail == "motor" && s.flags & WAIT == 0);
    let upwind = share(&|s| s.sail != "motor" && s.twa.abs() < 60.0) / hours.max(1e-6);
    let mut notes = vec![];
    for (hours, text) in [
        (share(&|s| s.flags & UNCHARTED != 0), "ohne Tiefenangaben (keine deutsche Karte): Tiefe selbst prüfen"),
        (share(&|s| s.flags & RESTRICTED != 0), "in Gebieten mit Befahrensregeln: Schutzzeiten prüfen"),
        (share(&|s| s.flags & NEAR != 0), "näher als 0,1 sm an Land oder Flach"),
        (share(&|s| s.flags & SHALLOW != 0), "über Flächen mit weniger als 1 m unter dem Kiel bei Kartennull: Wasserstand prüfen"),
        (share(&|s| s.short), "mit kurzen Schlägen gegenan; auf der Karte als gerade Linie, die Wenden sind nicht eingerechnet"),
        (share(&|s| s.over), "mit zu viel Wind für jedes Segel: In Böen liegt das Boot über eurer Grenze"),
        (share(&|s| s.tide_repeated), "nach dem Ende der Stromvorhersage: Tide von davor wiederholt"),
    ] {
        if hours > 0.05 {
            notes.push(format!("{} h {text}", format!("{hours:.1}").replace('.', ",")));
        }
    }
    (plan.max_wind, plan.max_gust, plan.max_hs, plan.max_heel) = (max(&|s| s.wind), max(&|s| s.gust), max(&|s| s.hs), max(&|s| s.gust_heel));
    (plan.motor_hours, plan.upwind) = (motor, upwind);
    plan.notes.extend(notes);
}
