//! Routen gegen Fälle mit bekannter Lösung, auf einer erfundenen Karte ohne echte Orte.
use router::chart::{Area, Bounds, Chart, Meta, BLOCKED};
use router::forecast::{self, Forecast, Raster};
use router::geo::{polar, vector, Pos, Vector};
use router::polar::{Limits, Polar, Sea};
use router::route::{Plan, Request, Router};
use router::search::Settings;

const COLS: usize = 1440;
const ROWS: usize = 1200;
/// Karte 7 bis 9 Ost, 54 bis 55 Nord
fn pos(x: f64, y: f64) -> Pos {
    Pos { lat: 54.5, lon: 8.0 }.offset([y, x])
}

/// Wind (kn, woher) und Strom (kn, wohin) je 3 h; `land` in sm ab Kartenmitte
fn router(wind: &[(f64, f64)], current: (f64, f64), land: impl Fn(f64, f64) -> bool) -> Router {
    let kn = 1852.0 / 3600.0;
    let grid =
        |scale: Vec<f64>, hours: Vec<f64>| forecast::Meta { west: 6.0, south: 53.0, dlon: 4.0, dlat: 3.0, cols: 2, rows: 2, start: 0.0, hours, scale, delta: false };
    let hours: Vec<f64> = if wind.len() == 1 { vec![0.0, 120.0] } else { (0..wind.len()).map(|i| 3.0 * i as f64).collect() };
    let vectors: Vec<Vector> = hours.iter().enumerate().map(|(i, _)| wind[i.min(wind.len() - 1)]).map(|(v, from)| vector(v * kn, from + 180.0)).collect();
    // Stufe 0,1 m/s
    let bytes = |k: usize| vectors.iter().flat_map(move |v| [(v[k] / 0.1).round() as i8 as u8; 4]).collect::<Vec<u8>>();
    let mut data = [bytes(1), bytes(0)].concat();
    data.extend(vec![0u8; 4 * hours.len()]);
    let mut f = Forecast::default();
    f.add("wind_near", Raster::new(grid(vec![-0.1, -0.1, 0.1], hours), data).unwrap());
    let c = vector(current.0 * kn, current.1);
    let data = [c[1], c[0]].iter().flat_map(|v| [(v / 0.02).round() as i8 as u8; 8]).collect();
    f.add("current_db", Raster::new(grid(vec![-0.02, -0.02], vec![0.0, 120.0]), data).unwrap());
    let mut data = vec![60u8; COLS * ROWS];
    for r in 0..ROWS {
        for c in 0..COLS {
            let v = pos(0.0, 0.0).to(Pos { lat: 54.0 + (r as f64 + 0.5) / 1200.0, lon: 7.0 + (c as f64 + 0.5) / 720.0 });
            if land(v[1], v[0]) || r < 2 || c < 2 || r > ROWS - 3 || c > COLS - 3 {
                data[r * COLS + c] = 0;
            }
        }
    }
    let meta = Meta { west: 7.0, south: 54.0, per_lon: 720.0, per_lat: 1200.0, cols: COLS, rows: ROWS };
    Router::new(Polar::parse(include_str!("../../data/polar.json")).unwrap(), Chart::new(meta, data).unwrap(), f)
}

fn sail_only() -> Settings {
    Settings { motor_below: 0.0, harbour: 0.0, tack: 0.0, gybe: 0.0, limits: Limits::default(), ..Default::default() }
}

fn go(r: &mut Router, points: &[Pos], settings: Settings) -> Plan {
    r.plan(&Request { points: points.to_vec(), departure: 0.0, settings, zones: vec![], fixed: false, at_sea: false, brief: false }).unwrap()
}

fn along(r: &mut Router, points: &[Pos], settings: Settings) -> Plan {
    r.plan(&Request { points: points.to_vec(), departure: 0.0, settings, zones: vec![], fixed: true, at_sea: false, brief: false }).unwrap()
}

/// Kürzeste Zeit bei gleichmäßigem Wind und Strom: Im mitbewegten Wasser rückt das Ziel um -c·T,
/// und jede Mischung zweier Kurse ist erlaubt.
fn exact(tws: f64, twd: f64, current: Vector, d: Vector) -> f64 {
    let p = Polar::parse(include_str!("../../data/polar.json")).unwrap();
    let limits = Limits::default();
    let (air_speed, from) = {
        let w = vector(tws, twd);
        polar([w[0] + current[0], w[1] + current[1]])
    };
    let sea = Sea { hs: 0.0, tp: 4.0, from: 0.0 };
    let slice = p.slice(&limits, air_speed, from, sea).in_gust(air_speed, from);
    let v: Vec<Vector> = (0..720).map(|i| 0.5 * i as f64).map(|t| vector(slice.best(t).speed, t)).collect();
    // d = T·(c + a·v1 + (1-a)·v2): kleinstes T über alle Paare
    let mut best = f64::INFINITY;
    for i in 0..v.len() {
        for j in i..v.len() {
            let (a, b) = ([v[i][0] + current[0], v[i][1] + current[1]], [v[j][0] + current[0], v[j][1] + current[1]]);
            let det = a[0] * b[1] - a[1] * b[0];
            let (s, t) = if det.abs() < 1e-6 {
                let k = (a[0] * d[0] + a[1] * d[1]) / (a[0] * a[0] + a[1] * a[1]);
                if (a[0] * k - d[0]).hypot(a[1] * k - d[1]) > 0.05 {
                    continue;
                }
                (k, 0.0)
            } else {
                ((d[0] * b[1] - d[1] * b[0]) / det, (a[0] * d[1] - a[1] * d[0]) / det)
            };
            if s >= -1e-9 && t >= -1e-9 {
                best = best.min(s + t);
            }
        }
    }
    best
}

#[test]
fn steady_wind_and_current() {
    for (wind, current) in [
        ((12.0, 0.0), (0.0, 0.0)),   // halber Wind
        ((12.0, 270.0), (0.0, 0.0)), // Kreuz
        ((14.0, 90.0), (0.0, 0.0)),  // vor dem Wind
        ((12.0, 270.0), (1.5, 0.0)), // Kreuz mit Querstrom
        ((10.0, 200.0), (2.0, 300.0)),
        ((16.0, 300.0), (1.0, 90.0)),
    ] {
        let (a, b) = (pos(15.0, 0.0), pos(-15.0, 0.0));
        let plan = go(&mut router(&[wind], current, |_, _| false), &[a, b], sail_only());
        let best = exact(wind.0, wind.1, vector(current.0, current.1), a.to(b));
        let ratio = plan.arrival / 3600.0 / best;
        println!("{wind:?} {current:?}: {:.2} h, exakt {best:.2} h, {ratio:.4}; {} Wenden, {} Halsen", plan.arrival / 3600.0, plan.tacks, plan.gybes);
        // Raster der Testdaten (0,1 m/s) und 0,5° in `exact` machen bis 0,7 % aus
        assert!((0.993..1.02).contains(&ratio), "{wind:?} {current:?}: {ratio}");
    }
}

/// Um das Ende einer Mauer: konstante Fahrt, also der kürzeste Weg
#[test]
fn round_a_wall() {
    let wall = |x: f64, y: f64| x.abs() < 0.3 && y > -20.0 && y < 6.0;
    let (a, b) = (pos(10.0, 0.0), pos(-10.0, 0.0));
    let set = Settings { motor_below: 50.0, ..sail_only() };
    let plan = go(&mut router(&[(1.0, 0.0)], (0.0, 0.0), wall), &[a, b], set);
    let shortest = 2.0 * 9.7f64.hypot(6.0) + 0.6;
    println!("{:.2} sm statt {shortest:.2}", plan.distance);
    assert!((0.995..1.015).contains(&(plan.distance / shortest)));
    assert!(plan.samples.iter().all(|s| s.sail == "motor"));
}

/// Kreuz durch eine 1 sm breite Rinne mit Knick, danach ein Hafen hinter einer Mole
#[test]
fn beating_up_a_channel() {
    let land = |x: f64, y: f64| {
        let middle = if x > 0.0 { 0.0 } else { -0.5 * x };
        x.abs() < 6.0 && (y - middle).abs() > 0.5
    };
    let mut r = router(&[(14.0, 270.0)], (0.0, 0.0), land);
    let plan = go(&mut r, &[pos(9.0, 0.0), pos(-9.0, 3.0)], Settings { tack: 40.0, ..sail_only() });
    println!("{:.1} sm, {} Wenden, {:.2} h", plan.distance, plan.tacks, plan.arrival / 3600.0);
    assert!(plan.tacks >= 8);
    let b = Bounds { south: 54.1, west: 7.2, north: 54.9, east: 8.8 };
    let area = Area::new(&r.chart, &r.forecast, b, 2.5, false, &[]);
    for w in plan.samples.windows(2) {
        assert!(area.line(w[0].pos, w[1].pos).is_some(), "über Land bei {:?}", w[0].pos);
    }
    assert!(area.flags(pos(0.0, 2.0)) & BLOCKED != 0);
}

/// Dreht der Wind auf der Kreuz, segelt man zuerst zur kommenden Seite: Nordostgang schlägt Gleichstand
#[test]
fn uses_a_wind_shift() {
    let (a, b) = (pos(0.0, -14.0), pos(0.0, 14.0));
    let shift: Vec<(f64, f64)> = [0.0, 15.0, 30.0, 40.0, 40.0, 40.0, 40.0, 40.0, 40.0].map(|d| (12.0, d)).to_vec();
    let plan = go(&mut router(&shift, (0.0, 0.0), |_, _| false), &[a, b], sail_only());
    let steady = exact(12.0, 0.0, [0.0, 0.0], a.to(b));
    let east = plan.samples.iter().map(|s| a.to(s.pos)[1]).fold(0.0, f64::max);
    println!("{:.2} h, ohne Dreher {steady:.2} h, bis {east:.1} sm östlich", plan.arrival / 3600.0);
    assert!(plan.arrival / 3600.0 < 0.95 * steady && east > 3.0);
}

#[test]
fn avoids_zones_and_reports_errors() {
    let zone = vec![pos(-1.0, -8.0), pos(1.0, -8.0), pos(1.0, 4.0), pos(-1.0, 4.0)];
    let mut r = router(&[(12.0, 0.0)], (0.0, 0.0), |x, y| x < -20.0 && y > 5.0 && !(x > -24.0 && y > 6.0 && y < 9.0));
    let ask =
        |points: Vec<Pos>, departure: f64, zones: Vec<Vec<Pos>>| Request { points, departure, settings: sail_only(), zones, fixed: false, at_sea: false, brief: true };
    let free = r.plan(&ask(vec![pos(8.0, 0.0), pos(-8.0, 0.0)], 0.0, vec![])).unwrap();
    let around = r.plan(&ask(vec![pos(8.0, 0.0), pos(-8.0, 0.0)], 0.0, vec![zone])).unwrap();
    assert!(around.distance > free.distance + 1.0 && around.arrival > free.arrival);
    assert!(r.plan(&ask(vec![pos(8.0, 0.0), pos(-8.0, 0.0)], 1e9, vec![])).unwrap_err().contains("Windvorhersage"));
    let late = r.plan(&ask(vec![pos(8.0, 0.0), pos(-8.0, 0.0)], 119.0 * 3600.0, vec![])).unwrap_err();
    assert!(late.contains("endet"), "{late}");
    // Am Ufer: das nächste Wasser
    let shore = r.plan(&ask(vec![pos(8.0, 0.0), pos(-20.5, 5.5)], 0.0, vec![])).unwrap();
    assert!(shore.notes.iter().any(|n| n.contains("daneben")), "{:?}", shore.notes);
}

/// Später ablegen, nie früher ankommen
#[test]
fn never_overtaken() {
    let wind: Vec<(f64, f64)> = (0..30).map(|i| (12.0 + 5.0 * (i as f64).sin(), 200.0 + 60.0 * (0.7 * i as f64).cos())).collect();
    let mut r = router(&wind, (1.0, 45.0), |_, _| false);
    let mut last = 0.0;
    for h in 0..12 {
        let plan = r
            .plan(&Request {
                points: vec![pos(-15.0, -8.0), pos(15.0, 10.0)],
                departure: 3600.0 * h as f64,
                settings: sail_only(),
                zones: vec![],
                fixed: false,
                at_sea: false,
                brief: true,
            })
            .unwrap();
        assert!(plan.arrival > last - 180.0, "{h} h: {:.0} s früher", last - plan.arrival);
        last = plan.arrival;
    }
}

/// Eine Lücke von 0,1 sm mitten auf der Strecke: Sie muss gefunden werden, auch gegen den Wind
#[test]
fn finds_a_gap() {
    let wall = |x: f64, y: f64| x.abs() < 0.2 && !(y > 3.0 && y < 3.12);
    for from in [0.0, 270.0] {
        let plan = go(&mut router(&[(12.0, from)], (0.0, 0.0), wall), &[pos(15.0, 0.0), pos(-15.0, 0.0)], Settings { harbour: 0.5, ..sail_only() });
        println!("Wind {from}: {:.1} sm, {:.2} h, Motor {:.2} h", plan.distance, plan.arrival / 3600.0, plan.motor_hours);
        assert!(plan.motor_hours < 0.5);
    }
}

/// Kurze Schläge als gerade Linie gegenan sind nur ein Notbehelf, auch bei Wind über der Wohlfühlgrenze
#[test]
fn beats_in_strong_wind() {
    for tws in [12.0, 20.0, 24.0] {
        let mut r = router(&[(tws, 0.0)], (0.0, 0.0), |_, _| false);
        let p = go(&mut r, &[pos(0.0, -8.0), pos(0.0, 8.0)], Settings { max_wind: 18.0, ..sail_only() });
        let short = p.samples.iter().filter(|s| s.short).count();
        assert!(short * 20 <= p.samples.len(), "{tws} kn: {short} von {} Stücken gerade gegenan", p.samples.len());
        assert!(p.tacks >= 1 && p.distance > 16.0 / 42f64.to_radians().cos() - 0.3, "{tws} kn: {} Wenden, {:.1} sm", p.tacks, p.distance);
    }
}

/// Wer am Vorschlag nichts ändert, bekommt dieselbe Fahrt, und ein Punkt mitten auf der Linie kostet nichts
#[test]
fn own_line_matches_the_search() {
    let wall = |x: f64, y: f64| x.abs() < 0.3 && y > -20.0 && y < 6.0;
    for wind in [(12.0, 0.0), (14.0, 270.0), (18.0, 90.0)] {
        for set in [sail_only(), Settings::default()] {
            let mut r = router(&[wind, (wind.0 + 4.0, wind.1 + 40.0), wind], (1.0, 60.0), wall);
            let found = go(&mut r, &[pos(10.0, 0.0), pos(-10.0, 0.0)], set.clone());
            let same = along(&mut r, &found.path, set.clone());
            assert_eq!((same.arrival, same.distance, same.samples.len(), &same.path), (found.arrival, found.distance, found.samples.len(), &found.path));
            assert_eq!(found.samples.iter().filter(|s| s.knot).count(), found.path.len() - 1);
            let mut more = found.path.clone();
            more.insert(1, more[0].lerp(more[1], 0.4));
            let more = along(&mut r, &more, set.clone());
            let off = more.arrival - found.arrival;
            assert!(off.abs() < 90.0, "{wind:?}: {off:.0} s");
        }
    }
}

/// Ein Punkt neben der Linie: genau dort entlang, etwas länger, und davor bleibt alles, wie es war
#[test]
fn dodges_by_a_waypoint() {
    let mut r = router(&[(12.0, 0.0)], (0.0, 0.0), |_, _| false);
    let line = [pos(10.0, 0.0), pos(4.0, 0.0), pos(-10.0, 0.0)];
    let before = along(&mut r, &line, sail_only());
    let dodge = pos(-2.0, 1.0);
    let after = along(&mut r, &[line[0], line[1], dodge, line[2]], sail_only());
    let knots = |p: &Plan| p.samples.iter().filter(|s| s.knot).map(|s| (s.pos, s.time)).collect::<Vec<_>>();
    assert_eq!(knots(&after)[..2], knots(&before)[..2]);
    assert_eq!(knots(&after)[2].0, dodge);
    let extra = 37f64.sqrt() + 65f64.sqrt() - 14.0;
    assert!((after.distance - before.distance - extra).abs() < 0.03, "{}", after.distance - before.distance);
    assert!(after.arrival > before.arrival);
}

/// Über ein Hindernis wird gewarnt statt verweigert, und gegenan gibt es kurze Schläge
#[test]
fn own_line_reports_trouble() {
    let mut r = router(&[(12.0, 270.0)], (0.0, 0.0), |x, y| x.abs() < 0.3 && y.abs() < 6.0);
    let plan = along(&mut r, &[pos(-10.0, 0.0), pos(10.0, 0.0)], sail_only());
    let hit: Vec<f64> = plan.samples.iter().filter(|s| s.flags & BLOCKED != 0).map(|s| pos(0.0, 0.0).to(s.pos)[1]).collect();
    assert!(!hit.is_empty() && hit.iter().all(|x| x.abs() < 1.0), "{hit:?}");
    let around = along(&mut r, &[pos(-10.0, 0.0), pos(0.0, 7.0), pos(10.0, 0.0)], sail_only());
    assert!(around.samples.iter().all(|s| s.flags & BLOCKED == 0 && !s.short));
    let back = along(&mut r, &[pos(10.0, 8.0), pos(-10.0, 8.0)], sail_only());
    assert!(back.samples.iter().all(|s| s.short) && back.notes.iter().any(|n| n.contains("kurzen Schlägen")));
    // Sperrflächen gelten als Hindernis
    let zone = vec![vec![pos(4.0, 7.0), pos(6.0, 7.0), pos(6.0, 9.0), pos(4.0, 9.0)]];
    let shut = r
        .plan(&Request { points: vec![pos(10.0, 8.0), pos(-10.0, 8.0)], departure: 0.0, settings: sail_only(), zones: zone, fixed: true, at_sea: false, brief: false })
        .unwrap();
    assert!(shut.samples.iter().any(|s| s.flags & BLOCKED != 0));
    let twice = Request { points: vec![pos(1.0, 8.0); 2], departure: 0.0, settings: sail_only(), zones: vec![], fixed: true, at_sea: false, brief: false };
    assert!(r.plan(&twice).unwrap_err().contains("aufeinander"));
}

/// Unterwegs liegt am Start kein Hafen: gesegelt wird sofort
#[test]
fn starts_at_sea() {
    let mut r = router(&[(12.0, 0.0)], (0.0, 0.0), |_, _| false);
    let set = Settings { harbour: 1.0, motor_speed: 8.0, ..sail_only() };
    let mut first = |at_sea| {
        let ask = Request { points: vec![pos(10.0, 0.0), pos(-10.0, 0.0)], departure: 0.0, settings: set.clone(), zones: vec![], fixed: true, at_sea, brief: false };
        r.plan(&ask).unwrap().samples[0].sail
    };
    assert_eq!(first(false), "motor");
    assert_ne!(first(true), "motor");
}

#[test]
fn names_the_least_depth_of_every_step() {
    // Quer über den Weg eine Barre: Schlüssel 7 heißt 3 m, sonst 60, also 29,5 m
    let mut data = vec![60u8; COLS * ROWS];
    let bar = |lon: f64| ((lon - 7.0) * 720.0) as usize;
    let x = bar(pos(6.0, 0.0).lon);
    (0..ROWS).for_each(|r| data[r * COLS + x] = 7);
    // Westlich davon ein Stück ohne Karte
    let (a, b) = (bar(pos(-6.0, 0.0).lon), bar(pos(-4.0, 0.0).lon));
    (0..ROWS).for_each(|r| data[r * COLS + a..r * COLS + b].fill(127));
    let meta = Meta { west: 7.0, south: 54.0, per_lon: 720.0, per_lat: 1200.0, cols: COLS, rows: ROWS };
    let chart = Chart::new(meta, data).unwrap();
    assert_eq!(chart.shallowest(pos(-3.0, 0.0), pos(5.0, 0.0)), Some(29.5));
    assert_eq!(chart.shallowest(pos(5.0, 0.0), pos(7.0, 0.0)), Some(3.0));
    assert_eq!(chart.shallowest(pos(-5.5, 0.0), pos(-4.5, 0.0)), None);
    let mut r = router(&[(12.0, 0.0)], (0.0, 0.0), |_, _| false);
    r.chart = chart;
    let p = go(&mut r, &[pos(-3.0, 0.0), pos(12.0, 0.0)], sail_only());
    assert_eq!(p.samples.iter().filter(|s| s.depth == Some(3.0)).count(), 1);
    assert!(p.samples.iter().all(|s| s.depth == Some(3.0) || s.depth == Some(29.5)));
}
