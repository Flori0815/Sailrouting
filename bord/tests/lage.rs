use bord::ais::encode;
use bord::demo::{date, iso, Boat, Event, Setup};
use bord::geo::{approach, wrap, Pos};
use bord::nmea::{days, sentence, Key, Message, Reader};
use bord::record::{read, Recorder};
use bord::state::{Active, Anchor, Limits, Marks, State, Stop};

fn near(a: f64, b: f64, tolerance: f64) {
    assert!((a - b).abs() < tolerance, "{a} statt {b}");
}

fn feed(s: &mut State, r: &mut Reader, body: &str, now: f64) {
    s.apply(r.read(&sentence('$', body)).unwrap_or_else(|| panic!("{body}")), now);
}

#[test]
fn known_sentences() {
    let mut r = Reader::default();
    // Beispiel aus gpsd „NMEA Revealed“: 48°07,038′ N, 11°31,000′ O, 23.03.1994
    let Some(Message::Fix(t, v)) = r.read("$GPRMC,123519,A,4807.038,N,01131.000,E,022.4,084.4,230394,003.1,W*6A") else { panic!() };
    near(v[0].1, 48.1173, 1e-6);
    near(v[1].1, 11.516_667, 1e-6);
    assert_eq!(v[4], (Key::Variation, -3.1));
    // Zwei Stellen fürs Jahr: das GPS an Bord meint 20xx
    assert_eq!(iso(t), "2094-03-23T12:35:19Z");
    assert_eq!(r.read("$GPRMC,123519,A,4807.038,N,01131.000,E,022.4,084.4,230394,003.1,W*6B"), None, "falsche Prüfsumme");
    assert_eq!(r.read(&sentence('$', "GPRMC,123519,V,,,,,,,230394,,")), None, "ohne Fix");
    for bad in ["", "$", "!*", "$GPRMC*", "$GPRMC,1,A,é,N,x,E*00", "$ü*7F", "\\s:x*00\\$"] {
        assert_eq!(r.read(bad), None);
    }
    let Some(Message::Values(v)) = r.read(&sentence('$', "IIMWV,320.0,R,10.0,M,A")) else { panic!() };
    near(v[0].1, -40.0, 1e-9);
    near(v[1].1, 19.438, 1e-3);
}

#[test]
fn known_ais() {
    let mut r = Reader::default();
    // Beispiele aus gpsd „AIVDM/AIVDO protocol decoding“ und dessen Prüfdaten
    let Some(Message::Ais(a)) = r.read("!AIVDM,1,1,,B,177KQJ5000G?tO`K>RA1wUbN0TKH,0*5C") else { panic!() };
    assert_eq!((a.mmsi, a.status, a.sog), (477_553_000, Some(5), Some(0.0)));
    let p = a.pos.unwrap();
    near(p.lat, 47.582_833, 1e-5);
    near(p.lon, -122.345_832, 1e-5);
    near(a.cog.unwrap(), 51.0, 1e-9);
    assert_eq!(a.heading, Some(181.0));

    assert_eq!(r.read("!AIVDM,2,1,3,B,55P5TL01VIaAL@7WKO@mBplU@<PDhh000000001S;AJ::4A80?4i@E53,0*3E"), None);
    let Some(Message::Ais(a)) = r.read("!AIVDM,2,2,3,B,1@0000000000000,2*55") else { panic!() };
    assert_eq!((a.mmsi, a.name.as_deref(), a.callsign.as_deref()), (369_190_000, Some("MT.MITCHELL"), Some("WDA9674")));
    assert_eq!((a.length, a.beam), (Some(180), Some(20)));
    near(a.draught.unwrap(), 6.0, 1e-9);

    // Zweiter Teil ohne ersten
    assert_eq!(r.read("!AIVDM,2,2,3,B,1@0000000000000,2*55"), None);
}

#[test]
fn own_encoding_round_trip() {
    let mut r = Reader::default();
    let there = Pos { lat: 54.4567, lon: -10.1234 };
    let [place, name] = encode(211_000_009, there, 6.3, 271.4, "Obrigado");
    let Some(Message::Ais(a)) = r.read(&place) else { panic!() };
    assert!(a.pos.unwrap().distance(there) < 0.001 && a.class_b);
    assert_eq!((a.sog, a.cog), (Some(6.3), Some(271.4)));
    let Some(Message::Ais(a)) = r.read(&name) else { panic!() };
    assert_eq!(a.name.as_deref(), Some("OBRIGADO"));
}

#[test]
fn calendar() {
    assert_eq!((days(1970, 1, 1), days(2000, 3, 1), days(2026, 12, 26)), (0, 11_017, 20_813));
    for d in (-800..40_000).step_by(17) {
        let (y, m, day) = date(d as f64 * 86_400.0);
        assert_eq!(days(y, m, day), d);
    }
}

#[test]
fn wind_and_heading() {
    let (mut s, mut r) = (State::default(), Reader::default());
    feed(&mut s, &mut r, "IIHDG,90.0,1.0,W,4.0,E", 0.0);
    // Halber wahrer Wind 8 kn bei 6 kn Fahrt: scheinbar 10 kn aus atan(8/6)
    feed(&mut s, &mut r, "IIMWV,53.13,R,10.0,N,A", 0.0);
    feed(&mut s, &mut r, "IIVHW,,T,,M,6.0,N,,K", 0.0);
    feed(&mut s, &mut r, "IIDPT,4.0,-1.5", 0.0);
    let v = s.values(1.0);
    near(v.heading.unwrap(), 93.0, 1e-9);
    near(v.tws.unwrap(), 8.0, 1e-3);
    near(v.twa.unwrap(), 90.0, 0.01);
    near(v.twd.unwrap(), 183.0, 0.01);
    assert_eq!((v.depth, v.depth_from), (Some(2.5), "keel"));
    let v = s.values(20.0);
    assert!(v.depth.is_none() && v.tws.is_none(), "Alte Werte dürfen nicht stehen bleiben");
}

#[test]
fn closest_approach() {
    let a = Pos { lat: 54.0, lon: 10.0 };
    // Gegenkurs, 6 sm voraus und 0,5 sm versetzt, zusammen 12 kn
    let b = a.moved(0.0, 6.0).moved(90.0, 0.5);
    let (cpa, tcpa) = approach(a, 6.0, 0.0, b, 6.0, 180.0);
    near(cpa, 0.5, 0.01);
    near(tcpa, 30.0, 0.1);
    let (cpa, tcpa) = approach(a, 6.0, 180.0, b, 6.0, 0.0);
    near(cpa, a.distance(b), 1e-9);
    assert_eq!(tcpa, 0.0);
}

fn fix(p: Pos, sog: f64, cog: f64) -> Message {
    Message::Values(vec![(Key::Lat, p.lat), (Key::Lon, p.lon), (Key::Sog, sog), (Key::Cog, cog)])
}

#[test]
fn follows_a_route() {
    let a = Pos { lat: 54.5, lon: 10.5 };
    let b = a.moved(90.0, 5.0);
    let c = b.moved(0.0, 3.0);
    let route = Active { name: "Test".into(), points: vec![a, b, c], leg: 1, from: Some(a), ..Default::default() };
    let mut s = State::new(Limits::default(), Marks { route: Some(route), ..Default::default() });
    s.apply(fix(a.moved(90.0, 2.0).moved(180.0, 0.2), 6.0, 90.0), 0.0);
    let steer = s.snapshot(0.0, 1000.0).steer.unwrap();
    near(steer.xte, 0.2, 0.01);
    near(steer.rest, 6.0, 0.02);
    near(steer.arrival.unwrap(), 1000.0 + 3600.0, 15.0);
    assert!(!s.advance(0.0, 0.0));
    // Etwas neben dem Wegpunkt vorbei
    s.apply(fix(b.moved(90.0, 0.02).moved(180.0, 0.3), 6.0, 90.0), 1.0);
    assert!(s.advance(1.0, 1.0));
    let steer = s.snapshot(1.0, 0.0).steer.unwrap();
    assert_eq!(steer.leg, 2);
    near(wrap(steer.bearing), 0.0, 1.0);
    s.apply(fix(c, 6.0, 0.0), 2.0);
    assert!(s.advance(2.0, 2.0), "Am Ziel endet die Route");
    assert!(!s.advance(3.0, 3.0), "Am Ziel gibt es keinen nächsten Punkt");
}

#[test]
fn schedule() {
    let a = Pos { lat: 54.4, lon: 10.2 };
    let (b, c) = (a.moved(90.0, 5.0), a.moved(90.0, 10.0));
    let stop = |pos, due| Stop { pos, due: Some(due), sail: None, real: None };
    let stops = vec![stop(a, 1000.0), stop(b, 4000.0), stop(c, 7000.0)];
    let route = Active { name: "Törn".into(), points: vec![a, b, c], stops, ..Default::default() };
    let mut s = State::new(Limits::default(), Marks { route: Some(route), ..Default::default() });
    let get = |s: &State| s.marks.route.clone().unwrap();
    // Am Steg: Die Zeit des Ablegens wandert mit, bis das Boot fährt
    s.apply(fix(a, 0.1, 0.0), 0.0);
    assert!(s.advance(0.0, 900.0));
    s.apply(fix(a, 0.1, 0.0), 1.0);
    assert!(!s.advance(1.0, 901.0));
    s.apply(fix(a, 0.1, 0.0), 2.0);
    assert!(s.advance(2.0, 1600.0));
    assert_eq!((get(&s).leg, get(&s).stop(), get(&s).stops[0].real), (1, Some(1), Some(1600.0)));
    assert_eq!(get(&s).summary(), None, "Noch nichts gefahren");
    s.apply(fix(b, 6.0, 90.0), 3.0);
    assert!(s.advance(3.0, 4300.0));
    assert_eq!(get(&s).summary().unwrap(), "Törn: Route beendet nach 1 von 2 Abschnitten, abgelegt 10 min später als geplant.");
    // Unterwegs ein Punkt dazu: Der alte Plan gilt weiter, am neuen Punkt gibt es keine geplante Zeit
    let (own, d) = (b.moved(90.0, 1.0), b.moved(60.0, 2.0));
    let mut next = Active { name: "Törn".into(), points: vec![own, d, c], leg: 1, ..Default::default() };
    next.follow(&get(&s));
    assert_eq!(next.stops.iter().map(|s| s.due).collect::<Vec<_>>(), [Some(1000.0), Some(4000.0), None, Some(7000.0)]);
    assert_eq!((next.stop(), next.stops[1].real), (Some(2), Some(4300.0)));
    s.marks.route = Some(next);
    s.apply(fix(d, 6.0, 90.0), 4.0);
    assert!(s.advance(4.0, 5000.0));
    // Der Steg liegt etwas neben dem Zielpunkt
    s.apply(fix(c.moved(0.0, 0.08), 2.0, 90.0), 5.0);
    assert!(s.advance(5.0, 7600.0));
    assert!(get(&s).done);
    assert_eq!(get(&s).summary().unwrap(), "Törn: am Ziel 10 min später als geplant, abgelegt 10 min später als geplant. Unterwegs 1 h 40, geplant 1 h 40.");
}

#[test]
fn alarms() {
    let here = Pos { lat: 54.5, lon: 10.5 };
    let marks = Marks { anchor: Some(Anchor { pos: here, radius: 30.0 }), ..Default::default() };
    let (mut s, mut r) = (State::new(Limits::default(), marks), Reader::default());
    let ids = |s: &mut State, now: f64| s.snapshot(now, 0.0).alarms.iter().map(|a| (a.id.clone(), a.quiet)).collect::<Vec<_>>();
    s.apply(fix(here, 0.1, 0.0), 0.0);
    assert!(ids(&mut s, 0.0).is_empty());
    s.apply(fix(here.moved(45.0, 40.0 / 1852.0), 6.0, 0.0), 1.0);
    s.apply(Message::Values(vec![(Key::Depth, 2.0)]), 1.0);
    // Entgegenkommer auf gleicher Linie, 1 sm voraus
    for line in encode(211_000_009, here.moved(0.0, 1.0), 6.0, 180.0, "GEGNER") {
        s.apply(r.read(&line).unwrap(), 1.0);
    }
    let list = |quiet| vec![("depth".to_string(), false), ("anchor".into(), quiet), ("ais-211000009".into(), false)];
    assert_eq!(ids(&mut s, 1.0), list(false));
    s.quiet("anchor", 1.0);
    assert_eq!(ids(&mut s, 2.0), list(true));
    // GPS weg: nach 10 s Alarm, und die Ziele verschwinden erst nach 10 min
    let snap = s.snapshot(100.0, 0.0);
    assert_eq!(snap.alarms[0].id, "gps");
    assert_eq!((snap.ships.len(), snap.ships[0].name.as_deref()), (1, Some("GEGNER")));
    assert!(s.snapshot(700.0, 0.0).ships.is_empty());
}

#[test]
fn simulation_is_readable() {
    let (mut s, mut r, mut boat, setup) = (State::default(), Reader::default(), Boat::new(Boat::home(), 1.8e9), Setup::default());
    for t in 0..30 {
        let to = boat.round();
        for line in boat.step(&setup, Some((to, false))) {
            assert!(!line.contains("RMC") || line.contains(",E,S*"), "als Simulation gekennzeichnet: {line}");
            s.apply(r.read(&line).unwrap_or_else(|| panic!("{line}")), t as f64);
        }
    }
    let snap = s.snapshot(29.5, 0.0);
    near(snap.time, 1.8e9 + 30.5, 1.1);
    assert_eq!((snap.ships.len(), snap.alarms.len()), (3, 0));
    near(snap.values.tws.unwrap(), 13.0, 2.5);
    near(wrap(snap.values.twd.unwrap() - 250.0), 0.0, 8.0);
}

/// Das ausgedachte Boot fährt eine Route mit scharfem Knick bis zum Ende, auch südlich und westlich von null
#[test]
fn simulation_follows_the_route() {
    for (lat, lon) in [(54.5, 10.3), (-0.0001, -0.0001)] {
        for rate in [1, 5, 20] {
            let at = |n: f64, e: f64| Pos { lat, lon }.moved(0.0, n).moved(90.0, e);
            let points = vec![at(0.0, 0.0), at(0.5, 0.0), at(0.1, 0.1), at(0.1, 0.6)];
            let setup = Setup { rate, speed: 12.0, ..Default::default() };
            let (mut s, mut r, mut boat) = (State::default(), Reader::default(), Boat::new(points[0], 1.8e9));
            s.marks.route = Some(Active { name: "Zickzack".into(), points: points.clone(), ..Default::default() });
            let mut off = 0f64;
            for t in 0..1200 / rate {
                let leg = s.marks.route.as_ref().unwrap().leg;
                for line in boat.step(&setup, Some((points[leg], leg == 3))) {
                    s.apply(r.read(&line).unwrap(), t as f64);
                }
                s.advance(t as f64, t as f64);
                off = off.max(s.snapshot(t as f64, 0.0).steer.unwrap().xte.abs());
            }
            let now = f64::from(1200 / rate - 1);
            assert_eq!(s.marks.route.as_ref().unwrap().leg, 3);
            near(boat.pos.distance(points[3]), 0.0, 0.03);
            near(s.values(now).pos.unwrap().distance(boat.pos), 0.0, 0.001);
            assert_eq!(s.values(now).sog, Some(0.0));
            assert!(off < 0.15, "{off} sm neben der Linie");
        }
    }
}

#[test]
fn simulation_raises_alarms() {
    let run = |e: Event| {
        let (mut s, mut r, mut boat, setup) = (State::default(), Reader::default(), Boat::new(Boat::home(), 1.8e9), Setup::default());
        let mut heard = vec![];
        let mut strong = 0f64;
        for t in 0..100 {
            if t == 10 {
                boat.cause(e);
            }
            let to = boat.round();
            for line in boat.step(&setup, Some((to, false))) {
                s.apply(r.read(&line).unwrap(), t as f64);
            }
            let snap = s.snapshot(t as f64, 0.0);
            strong = strong.max(snap.values.tws.unwrap());
            heard.extend(snap.alarms.into_iter().map(|a| a.id));
        }
        heard.dedup();
        (heard, strong)
    };
    assert_eq!(run(Event::Shallow).0, ["depth"]);
    assert_eq!(run(Event::Gps).0, ["gps"]);
    assert_eq!(run(Event::Collision).0, ["ais-211000009"]);
    let (heard, strong) = run(Event::Gust);
    assert!(heard.is_empty());
    near(strong, 19.5, 0.5);
}

#[test]
fn recordings() {
    let dir = tempfile::tempdir().unwrap();
    let file = |r: &Recorder| r.list().into_iter().map(|r| r.name).collect::<Vec<_>>();
    let line = |i: u32| sentence('$', &format!("IIDPT,{i}.0,0.4")).trim().to_string();
    let mut r = Recorder::new(dir.path().join("nmea"));
    for i in 0..100 {
        r.write(&line(i), 1.8e9 + f64::from(i));
    }
    // Strom weg nach dem letzten Sichern: Was gesichert war, bleibt lesbar
    let name = &file(&r)[0];
    assert_eq!(name, "20270115T080000Z.nmea.gz");
    let torn: Vec<_> = read(&r.path(name).unwrap()).unwrap().collect();
    assert_eq!((torn.len(), &torn[90]), (91, &(1.8e9 + 90.0, line(90))));
    r.close();
    assert_eq!(read(&r.path(name).unwrap()).unwrap().count(), 100);
    // Neue Datei nach 6 h, und wenn das GPS die Uhr zurückstellt
    r.write(&line(1), 1.8e9 + 21_600.0);
    r.write(&line(1), 1.8e9);
    assert_eq!(file(&r), ["20270115T140000Z.nmea.gz", "20270115T080000Z_2.nmea.gz", "20270115T080000Z.nmea.gz"]);
    r.close();
    for bad in ["../config.json", "..", "", ".nmea.gz", "x/../20270115T080000Z.nmea.gz"] {
        assert!(r.path(bad).is_none(), "{bad}");
    }
    // Kein Platz: Das Älteste weicht
    let mut r = Recorder::with_space(dir.path().join("nmea"), 1);
    r.write(&line(1), 1.9e9);
    assert_eq!((file(&r).len(), r.error), (1, None));
}

#[test]
fn values_know_their_source() {
    let mut s = State::default();
    s.hear("Gateway", Message::Values(vec![(Key::Awa, 30.0), (Key::Aws, 12.0)]), 1.0);
    s.hear("Rundruf", Message::Values(vec![(Key::Depth, 7.0)]), 3.0);
    s.hear("Gateway", Message::Values(vec![(Key::Aws, 12.5)]), 3.5);
    let snap = s.snapshot(21.0, 0.0);
    // Der Wert ist veraltet und weg, sein Alter steht noch da
    assert!(snap.values.depth.is_none());
    let seen: Vec<_> = snap.sensors.iter().map(|(n, s)| (*n, s.from.as_str(), s.age)).collect();
    assert_eq!(seen, [("apparent", "Gateway", 20.0), ("depth", "Rundruf", 18.0)]);
}
