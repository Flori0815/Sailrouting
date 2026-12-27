//! Rechnen in kleinen Schritten auf der Kugel: 1 Breitengrad = 60 sm, Länge mit cos der Breite.
//! Bei Schritten bis 5 sm liegt der Fehler unter 0,1 %.
pub const RAD: f64 = std::f64::consts::PI / 180.0;

#[derive(Clone, Copy, Debug, Default, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct Pos {
    pub lat: f64,
    pub lon: f64,
}

/// Nord- und Ostanteil
pub type Vector = [f64; 2];

pub fn vector(length: f64, angle: f64) -> Vector {
    let (s, c) = (angle * RAD).sin_cos();
    [length * c, length * s]
}

/// Betrag und Richtung 0 bis 360°
pub fn polar(v: Vector) -> (f64, f64) {
    (v[0].hypot(v[1]), (v[1].atan2(v[0]) / RAD).rem_euclid(360.0))
}

/// Winkel auf -180 bis 180°
pub fn wrap(a: f64) -> f64 {
    (a + 180.0).rem_euclid(360.0) - 180.0
}

impl Pos {
    pub fn offset(self, v: Vector) -> Pos {
        let mid = self.lat + v[0] / 120.0;
        Pos { lat: self.lat + v[0] / 60.0, lon: self.lon + v[1] / (60.0 * (mid * RAD).cos()) }
    }
    /// Versatz nach `to` in sm
    pub fn to(self, to: Pos) -> Vector {
        let mid = 0.5 * (self.lat + to.lat);
        [(to.lat - self.lat) * 60.0, (to.lon - self.lon) * 60.0 * (mid * RAD).cos()]
    }
    pub fn distance(self, to: Pos) -> f64 {
        let v = self.to(to);
        v[0].hypot(v[1])
    }
    pub fn lerp(self, to: Pos, f: f64) -> Pos {
        Pos { lat: self.lat + f * (to.lat - self.lat), lon: self.lon + f * (to.lon - self.lon) }
    }
}
