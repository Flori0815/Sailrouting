//! AIS-Meldungen 1–3, 5, 18, 19, 21, 24 nach ITU-R M.1371, Feldlagen wie in gpsd „AIVDM/AIVDO
//! protocol decoding“.
use crate::geo::Pos;
use std::collections::HashMap;

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Report {
    pub mmsi: u32,
    /// Vom eigenen Gerät (VDO)
    pub own: bool,
    pub pos: Option<Pos>,
    pub sog: Option<f64>,
    pub cog: Option<f64>,
    pub heading: Option<f64>,
    pub status: Option<u8>,
    pub name: Option<String>,
    pub callsign: Option<String>,
    pub kind: Option<u8>,
    pub destination: Option<String>,
    pub draught: Option<f64>,
    pub length: Option<u32>,
    pub beam: Option<u32>,
    pub class_b: bool,
    /// Seezeichen mit AIS
    pub mark: bool,
}

#[derive(Default)]
pub struct Ais {
    parts: HashMap<String, Vec<String>>,
}

struct Bits(Vec<u8>);

impl Bits {
    fn new(payload: &str, fill: usize) -> Option<Self> {
        let mut bits = Vec::with_capacity(6 * payload.len());
        for c in payload.bytes() {
            let v = match c {
                48..=87 => c - 48,
                96..=119 => c - 56,
                _ => return None,
            };
            bits.extend((0..6).rev().map(|i| v >> i & 1));
        }
        bits.truncate(bits.len().saturating_sub(fill));
        Some(Bits(bits))
    }

    fn uint(&self, at: usize, n: usize) -> Option<u32> {
        Some(self.0.get(at..at + n)?.iter().fold(0, |a, b| a << 1 | *b as u32))
    }

    fn int(&self, at: usize, n: usize) -> Option<i32> {
        Some(((self.uint(at, n)? << (32 - n)) as i32) >> (32 - n))
    }

    fn text(&self, at: usize, chars: usize) -> Option<String> {
        let mut s = String::new();
        for i in 0..chars {
            let v = self.uint(at + 6 * i, 6)? as u8;
            let c = if v < 32 { v + 64 } else { v } as char;
            if c == '@' {
                break;
            }
            s.push(c);
        }
        let s = s.trim().to_string();
        (!s.is_empty()).then_some(s)
    }

    fn place(&self, at: usize) -> Option<Pos> {
        let p = Pos { lon: self.int(at, 28)? as f64 / 600_000.0, lat: self.int(at + 28, 27)? as f64 / 600_000.0 };
        p.valid().then_some(p)
    }

    /// Fahrt, Ort, Kurs, Bug: gleiche Folge in allen Positionsmeldungen
    fn motion(&self, r: &mut Report, speed: usize) {
        r.sog = self.uint(speed, 10).filter(|v| *v < 1023).map(|v| v as f64 / 10.0);
        r.pos = self.place(speed + 11);
        r.cog = self.uint(speed + 66, 12).filter(|v| *v < 3600).map(|v| v as f64 / 10.0);
        r.heading = self.uint(speed + 78, 9).filter(|v| *v < 360).map(|v| v as f64);
    }

    fn size(&self, r: &mut Report, at: usize) {
        let sum = |a: usize, n: usize| Some(self.uint(at + a, n)? + self.uint(at + a + n, n)?).filter(|v| *v > 0);
        r.length = sum(0, 9);
        r.beam = sum(18, 6);
    }
}

impl Ais {
    pub fn read(&mut self, f: &[&str]) -> Option<Report> {
        let own = f[0].ends_with("VDO");
        if !own && !f[0].ends_with("VDM") {
            return None;
        }
        let total: usize = f.get(1)?.parse().ok()?;
        let part: usize = f.get(2)?.parse().ok()?;
        let payload = *f.get(5)?;
        let fill: usize = f.get(6)?.parse().ok()?;
        if total <= 1 {
            return decode(payload, fill, own);
        }
        if total > 9 || part == 0 || part > total {
            return None;
        }
        let key = format!("{total}/{}/{}", f[3], f[4]);
        if part == 1 {
            // Verlorene Anfänge sollen sich nicht sammeln
            if self.parts.len() > 50 {
                self.parts.clear();
            }
            self.parts.insert(key, vec![payload.into()]);
            return None;
        }
        let list = self.parts.get_mut(&key).filter(|l| l.len() == part - 1)?;
        list.push(payload.into());
        if part < total {
            return None;
        }
        decode(&self.parts.remove(&key)?.concat(), fill, own)
    }
}

fn decode(payload: &str, fill: usize, own: bool) -> Option<Report> {
    let b = Bits::new(payload, fill)?;
    let mut r = Report { mmsi: b.uint(8, 30)?, own, ..Default::default() };
    match b.uint(0, 6)? {
        1..=3 => {
            r.status = b.uint(38, 4).map(|v| v as u8);
            b.motion(&mut r, 50);
        }
        5 => {
            r.callsign = b.text(70, 7);
            r.name = b.text(112, 20);
            r.kind = b.uint(232, 8).map(|v| v as u8);
            b.size(&mut r, 240);
            r.draught = b.uint(294, 8).filter(|v| *v > 0).map(|v| v as f64 / 10.0);
            r.destination = b.text(302, 20);
        }
        18 => {
            r.class_b = true;
            b.motion(&mut r, 46);
        }
        19 => {
            r.class_b = true;
            b.motion(&mut r, 46);
            r.name = b.text(143, 20);
            r.kind = b.uint(263, 8).map(|v| v as u8);
            b.size(&mut r, 271);
        }
        21 => {
            r.mark = true;
            r.name = b.text(43, 20);
            r.pos = b.place(164);
        }
        24 => {
            r.class_b = true;
            if b.uint(38, 2)? == 0 {
                r.name = b.text(40, 20);
            } else {
                r.kind = b.uint(40, 8).map(|v| v as u8);
                r.callsign = b.text(90, 7);
                b.size(&mut r, 132);
            }
        }
        _ => return None,
    }
    Some(r)
}

/// Positionsmeldung Klasse B und Name, für Übungsbetrieb und Prüfungen
pub fn encode(mmsi: u32, pos: Pos, sog: f64, cog: f64, name: &str) -> [String; 2] {
    let mut bits: Vec<u8> = vec![];
    let mut put = |v: u32, n: usize| bits.extend((0..n).rev().map(|i| (v >> i & 1) as u8));
    let mask = |v: f64, n: u32| (v.round() as i32 as u32) & ((1u32 << n) - 1);
    put(18, 6);
    put(0, 2);
    put(mmsi, 30);
    put(0, 8);
    put((sog * 10.0).round() as u32, 10);
    put(0, 1);
    put(mask(pos.lon * 600_000.0, 28), 28);
    put(mask(pos.lat * 600_000.0, 27), 27);
    put((cog * 10.0).round() as u32 % 3600, 12);
    put(cog.round() as u32 % 360, 9);
    put(0, 30);
    put(0, 5);
    let place = pack(&bits);
    bits.clear();
    let mut put = |v: u32, n: usize| bits.extend((0..n).rev().map(|i| (v >> i & 1) as u8));
    put(24, 6);
    put(0, 2);
    put(mmsi, 30);
    put(0, 2);
    let mut chars = name.bytes().map(|c| u32::from(c.to_ascii_uppercase()) & 63);
    for _ in 0..20 {
        put(chars.next().unwrap_or(0), 6);
    }
    put(0, 8);
    [place, pack(&bits)]
}

fn pack(bits: &[u8]) -> String {
    let fill = (6 - bits.len() % 6) % 6;
    let text: String = bits
        .chunks(6)
        .map(|c| {
            let v = c.iter().fold(0, |a, b| a << 1 | b) << (6 - c.len());
            (if v < 40 { v + 48 } else { v + 56 }) as char
        })
        .collect();
    crate::nmea::sentence('!', &format!("AIVDM,1,1,,B,{text},{fill}"))
}
