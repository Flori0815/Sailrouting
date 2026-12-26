//! NMEA 0183: Sätze prüfen und in Werte übersetzen. Feldfolge nach dem NMEA-0183-Merkblatt und
//! gpsd „NMEA Revealed“.
use crate::ais::{Ais, Report};

/// Messwerte. Geschwindigkeiten in kn, Winkel in Grad, Tiefen in m.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Key {
    Lat,
    Lon,
    Sog,
    Cog,
    /// Bug gegen Karten-Nord
    Heading,
    /// Bug am Kompass
    Compass,
    Variation,
    Stw,
    /// Unter dem Geber
    Depth,
    /// Geber bis Wasserlinie (positiv) oder bis Kiel (negativ)
    DepthOffset,
    Awa,
    Aws,
    WaterTemp,
    Log,
    Trip,
    Rudder,
    Sats,
}
use Key::*;

#[derive(Clone, Debug, PartialEq)]
pub enum Message {
    Values(Vec<(Key, f64)>),
    /// Unixzeit vom GPS, dazu Werte aus demselben Satz
    Fix(f64, Vec<(Key, f64)>),
    Ais(Report),
}

pub fn checksum(body: &str) -> u8 {
    body.bytes().fold(0, |a, b| a ^ b)
}

pub fn sentence(start: char, body: &str) -> String {
    format!("{start}{body}*{:02X}\r\n", checksum(body))
}

/// Der Satz ohne Vorspann und Zeilenende, wenn seine Prüfsumme stimmt
pub fn valid(line: &str) -> Option<&str> {
    // Manche Gateways stellen einen Block \…\ davor, und darin steht nie $ oder !
    let line = &line[line.find(['$', '!'])?..];
    let (body, sum) = line.get(1..)?.split_once('*')?;
    let end = body.len() + 4;
    (u8::from_str_radix(sum.get(..2)?, 16).ok()? == checksum(body)).then(|| &line[..end])
}

/// Tage seit 1970 (Hinnant, days_from_civil)
pub fn days(y: i64, m: i64, d: i64) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let doy = (153 * (m + if m > 2 { -3 } else { 9 }) + 2) / 5 + d - 1;
    era * 146_097 + yoe * 365 + yoe / 4 - yoe / 100 + doy - 719_468
}

fn time(hms: &str, dmy: &str) -> Option<f64> {
    let part = |s: &str, i: usize| s.get(i..i + 2)?.parse::<i64>().ok();
    let day = days(2000 + part(dmy, 4)?, part(dmy, 2)?, part(dmy, 0)?);
    let secs: f64 = hms.get(4..)?.parse().ok()?;
    Some((day * 86_400 + part(hms, 0)? * 3600 + part(hms, 2)? * 60) as f64 + secs)
}

fn angle(value: &str, side: &str) -> Option<f64> {
    let dot = value.find('.').unwrap_or(value.len());
    let split = dot.checked_sub(2)?;
    let degrees: f64 = if split == 0 { 0.0 } else { value.get(..split)?.parse().ok()? };
    let minutes: f64 = value.get(split..)?.parse().ok()?;
    let v = degrees + minutes / 60.0;
    match side {
        "N" | "E" => Some(v),
        "S" | "W" => Some(-v),
        _ => None,
    }
}

#[derive(Default)]
pub struct Reader {
    ais: Ais,
}

impl Reader {
    /// Eine Zeile lesen. Ohne gültige Prüfsumme zählt sie nicht.
    pub fn read(&mut self, line: &str) -> Option<Message> {
        let line = valid(line)?;
        let body = &line[1..line.len() - 3];
        let f: Vec<&str> = body.split(',').collect();
        let get = |i: usize| f.get(i).copied().unwrap_or("");
        let num = |i: usize| get(i).parse::<f64>().ok().filter(|v| v.is_finite());
        if line.starts_with('!') {
            return self.ais.read(&f).map(Message::Ais);
        }
        let head = get(0);
        // Hersteller-Sätze ($P…) haben eigene Regeln
        if head.len() != 5 || head.starts_with('P') {
            return None;
        }
        let mut v: Vec<(Key, f64)> = vec![];
        let mut put = |k: Key, x: Option<f64>| v.extend(x.map(|x| (k, x)));
        let place = |i: usize| Some((angle(get(i), get(i + 1))?, angle(get(i + 2), get(i + 3))?));
        let mut fix = None;
        match head.get(2..)? {
            "RMC" => {
                if get(2) != "A" {
                    return None;
                }
                let (lat, lon) = place(3)?;
                put(Lat, Some(lat));
                put(Lon, Some(lon));
                put(Sog, num(7));
                put(Cog, num(8));
                put(Variation, num(10).map(|x| if get(11) == "W" { -x } else { x }));
                fix = time(get(1), get(9));
            }
            "GGA" => {
                if num(6)? < 1.0 {
                    return None;
                }
                let (lat, lon) = place(2)?;
                put(Lat, Some(lat));
                put(Lon, Some(lon));
                put(Sats, num(7));
            }
            "GLL" => {
                if get(6) != "A" {
                    return None;
                }
                let (lat, lon) = place(1)?;
                put(Lat, Some(lat));
                put(Lon, Some(lon));
            }
            "VTG" => {
                put(Cog, num(1));
                put(Sog, num(5));
            }
            "HDT" => put(Heading, num(1)),
            "HDM" => put(Compass, num(1)),
            "HDG" => {
                let deviation = num(2).map_or(0.0, |x| if get(3) == "W" { -x } else { x });
                put(Compass, num(1).map(|x| crate::geo::turn(x + deviation)));
                put(Variation, num(4).map(|x| if get(5) == "W" { -x } else { x }));
            }
            "VHW" => {
                put(Heading, num(1));
                put(Compass, num(3));
                put(Stw, num(5));
            }
            "DPT" => {
                put(Depth, num(1));
                put(DepthOffset, num(2));
            }
            "DBT" => put(Depth, num(3)),
            "MWV" => {
                // Wahren Wind rechnet der Server selbst, damit er immer zu Fahrt und Kurs passt
                if get(2) != "R" || get(5) == "V" {
                    return None;
                }
                let unit = match get(4) {
                    "N" => 1.0,
                    "M" => 3600.0 / 1852.0,
                    "K" => 1.0 / 1.852,
                    _ => return None,
                };
                put(Awa, num(1).map(crate::geo::wrap));
                put(Aws, num(3).map(|x| x * unit));
            }
            "VWR" => {
                put(Awa, num(1).map(|x| if get(2) == "L" { -x } else { x }));
                put(Aws, num(3));
            }
            "MTW" => put(WaterTemp, num(1)),
            "VLW" => {
                put(Log, num(1));
                put(Trip, num(3));
            }
            "RSA" => {
                if get(2) == "A" {
                    put(Rudder, num(1));
                }
            }
            _ => return None,
        }
        match fix {
            Some(t) => Some(Message::Fix(t, v)),
            None if v.is_empty() => None,
            None => Some(Message::Values(v)),
        }
    }
}
