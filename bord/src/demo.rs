//! Übungsbetrieb ohne Boot: NMEA-Sätze einer Fahrt aus der Kieler Förde, mit drei AIS-Zielen.
use crate::ais::encode;
use crate::geo::{turn, Pos};
use crate::nmea::sentence;

const PATH: [(f64, f64); 5] = [(54.4205, 10.2010), (54.4600, 10.2450), (54.4720, 10.3200), (54.4550, 10.5000), (54.4205, 10.2010)];

/// Sätze zur Sekunde `t` nach dem Start; `clock` ist Unixzeit
pub fn sentences(t: f64, clock: f64) -> Vec<String> {
    let points: Vec<Pos> = PATH.iter().map(|p| Pos { lat: p.0, lon: p.1 }).collect();
    let wobble = |period: f64| (t / period * std::f64::consts::TAU).sin();
    let sog = 5.8 + 0.4 * wobble(47.0);
    let total: f64 = points.windows(2).map(|p| p[0].distance(p[1])).sum();
    let mut left = (5.8 * t / 3600.0) % total;
    let mut leg = 0;
    while left > points[leg].distance(points[leg + 1]) {
        left -= points[leg].distance(points[leg + 1]);
        leg += 1;
    }
    let cog = points[leg].bearing(points[leg + 1]);
    let pos = points[leg].moved(cog, left);
    let heading = turn(cog + 2.0 * wobble(9.0));
    let (tws, twd) = (13.0 + 2.0 * wobble(61.0), 250.0 + 6.0 * wobble(83.0));
    let twa = (twd - heading).to_radians();
    let (x, y) = (tws * twa.cos() + sog, tws * twa.sin());
    let (awa, aws) = (turn(y.atan2(x).to_degrees()), x.hypot(y));
    let seconds = clock.rem_euclid(86_400.0) as u32;
    let hms = format!("{:02}{:02}{:02}.00", seconds / 3600, seconds / 60 % 60, seconds % 60);
    let (y, m, d) = date(clock);
    let place = |p: Pos| format!("{:02}{:07.4},N,{:03}{:07.4},E", p.lat as u32, p.lat.fract() * 60.0, p.lon as u32, p.lon.fract() * 60.0);
    let mut out: Vec<String> = [
        format!("GPRMC,{hms},A,{},{sog:.1},{cog:.1},{d:02}{m:02}{:02},4.5,E,A", place(pos), y % 100),
        format!("IIHDG,{:.1},,,4.5,E", turn(heading - 4.5)),
        format!("IIVHW,,T,{:.1},M,{:.2},N,,K", turn(heading - 4.5), sog - 0.2),
        format!("IIDPT,{:.1},0.4", 9.0 + 5.0 * wobble(700.0)),
        format!("IIMWV,{awa:.1},R,{aws:.1},N,A"),
        "IIMTW,14.2,C".to_string(),
        format!("IIVLW,{:.1},N,{:.2},N", 1200.0 + 5.8 * t / 3600.0, 5.8 * t / 3600.0),
    ]
    .iter()
    .map(|b| sentence('$', b))
    .collect();
    let ships = [
        (211_000_001, "FAEHRE UEBUNG", 54.50, 10.27, 14.0, 190.0),
        (211_000_002, "SEGLER UEBUNG", 54.44, 10.27, 5.0, 300.0),
        (211_000_003, "ANKERLIEGER", 54.455, 10.29, 0.0, 0.0),
    ];
    for (i, (mmsi, name, lat, lon, sog, cog)) in ships.into_iter().enumerate() {
        if t as usize % 6 == 2 * i {
            // Alle halbe Stunde von vorn
            out.extend(encode(mmsi, Pos { lat, lon }.moved(cog, sog * (t % 1800.0) / 3600.0), sog, cog, name));
        }
    }
    out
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
