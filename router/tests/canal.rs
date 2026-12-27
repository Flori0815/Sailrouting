//! Nord-Ostsee-Kanal: Linie, Tagfahrzeit, Schleusen und Liegeplätze
use router::canal::{Canal, CANAL, WAIT};
use router::geo::Pos;
use router::route::Plan;

/// 1.7.2026, 00:00 MEZ
const JULY: f64 = 1_782_860_400.0;
/// 27.12.2026, 00:00 MEZ
const DECEMBER: f64 = 1_798_326_000.0;
const H: f64 = 3600.0;

fn pass(c: &Canal, from: f64, to: f64, locks: (bool, bool), t: f64, motor: f64) -> (Plan, f64) {
    let mut p = Plan::default();
    let end = c.pass(&[(from, c.at(from)), (to, c.at(to))], locks.0, locks.1, t, motor, &mut p).unwrap();
    p.arrival = end;
    (p, end)
}

#[test]
fn line_and_kilometres() {
    let c = Canal::default();
    // Rendsburger Hochbrücke: km 62,7 laut Karte zwischen den Marken 62 und 63
    let km = c.find(Pos { lat: 54.2936, lon: 9.6827 }).unwrap();
    assert!((km - 62.7).abs() < 0.2, "{km}");
    // Vor den Schleusen, in der Elbe und in der Förde ist kein Kanal
    for p in [c.gate(false), c.gate(true), Pos { lat: 53.878, lon: 8.715 }, Pos { lat: 54.425, lon: 10.182 }] {
        assert_eq!(c.find(p), None, "{p:?}");
    }
    for km in [1.5, 1.8, 40.0, 66.0, 97.5, 98.0] {
        assert!((c.find(c.at(km)).unwrap() - km).abs() < 1e-6, "{km}");
    }
    // Zwischen zwei Marken liegt ein Kilometer
    for km in 2..97 {
        let d = c.at(f64::from(km)).distance(c.at(f64::from(km + 1))) * 1.852;
        assert!((0.97..1.03).contains(&d), "km {km}: {d}");
    }
}

#[test]
fn daylight() {
    let c = Canal::default();
    // Dezember 07:30 bis 17:00 MEZ, Juli 02:30 bis 22:00 MEZ, also 03:30 bis 23:00 Sommerzeit
    assert_eq!(c.daylight(DECEMBER + 12.0 * H), (DECEMBER + 7.5 * H, DECEMBER + 17.0 * H));
    assert_eq!(c.daylight(JULY + 12.0 * H), (JULY + 2.5 * H, JULY + 22.0 * H));
    // Nach Ablauf gilt der nächste Tag, auch über den Jahreswechsel
    assert_eq!(c.daylight(DECEMBER + 18.0 * H), (DECEMBER + 31.5 * H, DECEMBER + 41.0 * H));
    assert_eq!(c.daylight(DECEMBER + 5.0 * 24.0 * H + 1.0 * H), (DECEMBER + 127.5 * H, DECEMBER + 137.0 * H));
}

#[test]
fn summer_in_one_day() {
    let c = Canal::default();
    let start = JULY + 6.0 * H;
    let (p, end) = pass(&c, 1.5, 98.0, (true, true), start, 5.5);
    // 96,5 km mit 5,5 kn und zweimal 45 min
    assert!((end - start - 1.5 * H - 96.5 / (5.5 * 1.852) * H).abs() < 1.0);
    assert!((p.distance - 96.5 / 1.852).abs() < 1e-6);
    assert!(p.samples.iter().all(|s| s.flags & CANAL != 0 && s.sail == "motor" && s.wind == 0.0));
    assert_eq!(p.samples.iter().filter(|s| s.flags & WAIT != 0).count(), 2);
    assert!(p.samples.windows(2).all(|s| s[1].time > s[0].time));
    // Schneller als 12 km/h darf niemand fahren
    let (p, end) = pass(&c, 1.5, 98.0, (true, true), start, 8.0);
    assert!((end - start - 1.5 * H - 96.5 / 12.0 * H).abs() < 1.0);
    assert!(p.samples.iter().all(|s| s.sog < 6.49));
}

#[test]
fn winter_needs_a_night() {
    let c = Canal::default();
    // 9,5 h Tagfahrzeit, davon 0,75 h Schleuse: Mit 10,19 km/h reicht es für 89 km
    for (from, to, berth) in [(1.5, 98.0, "Flemhuder See"), (98.0, 1.5, "Weiche Dückerswisch")] {
        // Vor der Schleuse um 6 Uhr: warten bis 07:30
        let (p, end) = pass(&c, from, to, (true, true), DECEMBER + 6.0 * H, 5.5);
        assert_eq!((p.samples[0].time, p.samples[1].time), (DECEMBER + 6.0 * H, DECEMBER + 7.5 * H));
        assert!(p.notes[0].contains(&format!("über Nacht: {berth}")), "{:?}", p.notes);
        assert!(end > DECEMBER + 31.5 * H && end < DECEMBER + 41.0 * H);
        // Gefahren wird nur in der Tagfahrzeit
        for w in p.samples.windows(2).filter(|w| w[0].sog > 0.0) {
            let day = c.daylight(w[0].time);
            assert!(w[0].time >= day.0 - 1.0 && w[1].time <= day.1 + 1.0, "{} {}", w[0].time, w[1].time);
        }
    }
    // Nachmittags vor Brunsbüttel: Der erste Liegeplatz ist gleich hinter der Schleuse
    let (p, _) = pass(&c, 1.5, 98.0, (true, true), DECEMBER + 15.5 * H, 5.5);
    assert!(p.notes[0].contains("über Nacht: Brunsbüttel, Kanal"), "{:?}", p.notes);
}

#[test]
fn under_way_in_the_canal() {
    let c = Canal::default();
    // Von km 40 aus gibt es keine Schleuse am Anfang, angefragte Punkte kommen genau so zurück
    let odd = Pos { lat: 54.2901, lon: 9.6582 };
    let spots = [(40.0, c.at(40.0)), (c.find(odd).unwrap(), odd), (98.0, c.at(98.0))];
    let mut p = Plan::default();
    c.pass(&spots, false, true, JULY + 8.0 * H, 5.5, &mut p).unwrap();
    assert_eq!(p.samples[0].time, JULY + 8.0 * H);
    assert!(p.samples[0].sog > 5.0);
    let knots: Vec<Pos> = p.samples.iter().filter(|s| s.knot).map(|s| s.pos).collect();
    assert_eq!(knots, [c.at(40.0), odd, c.at(98.0)]);
    // Schon 200 m weiter als der nächste Punkt: ein kleines Stück zurück, kein Fehler
    let mut p = Plan::default();
    c.pass(&[(41.2, c.at(41.2)), (41.0, c.at(41.0)), (60.0, c.at(60.0))], false, false, JULY + 8.0 * H, 5.5, &mut p).unwrap();
    assert!((p.distance - 19.2 / 1.852).abs() < 1e-6);
}
