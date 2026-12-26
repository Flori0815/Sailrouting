//! Kurze Strecken auf der Kugel, 1 sm = 1 Breitenminute.
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct Pos {
    pub lat: f64,
    pub lon: f64,
}

pub fn turn(a: f64) -> f64 {
    a.rem_euclid(360.0)
}

/// Unterschied zweier Winkel, -180 bis 180
pub fn wrap(a: f64) -> f64 {
    (a + 180.0).rem_euclid(360.0) - 180.0
}

impl Pos {
    pub fn valid(&self) -> bool {
        self.lat.is_finite() && self.lon.is_finite() && self.lat.abs() <= 90.0 && self.lon.abs() <= 180.0
    }

    /// (Nord, Ost) in sm bis `to`
    pub fn vector(&self, to: Pos) -> (f64, f64) {
        let mid = ((self.lat + to.lat) / 2.0).to_radians();
        ((to.lat - self.lat) * 60.0, wrap(to.lon - self.lon) * 60.0 * mid.cos())
    }

    pub fn distance(&self, to: Pos) -> f64 {
        let (n, e) = self.vector(to);
        n.hypot(e)
    }

    pub fn bearing(&self, to: Pos) -> f64 {
        let (n, e) = self.vector(to);
        turn(e.atan2(n).to_degrees())
    }

    pub fn moved(&self, course: f64, distance: f64) -> Pos {
        let (s, c) = course.to_radians().sin_cos();
        let lat = self.lat + distance * c / 60.0;
        let mid = ((self.lat + lat) / 2.0).to_radians();
        Pos { lat, lon: self.lon + distance * s / 60.0 / mid.cos() }
    }
}

/// Nächste Annäherung zweier Schiffe: (Abstand in sm, Zeit in min). Fahrt in kn, Kurs über Grund.
/// Zeit 0, wenn sie sich schon entfernen.
pub fn approach(a: Pos, a_sog: f64, a_cog: f64, b: Pos, b_sog: f64, b_cog: f64) -> (f64, f64) {
    let (n, e) = a.vector(b);
    let v = |sog: f64, cog: f64| (sog * cog.to_radians().cos(), sog * cog.to_radians().sin());
    let (va, vb) = (v(a_sog, a_cog), v(b_sog, b_cog));
    let (vn, ve) = (vb.0 - va.0, vb.1 - va.1);
    let square = vn * vn + ve * ve;
    let hours = if square < 1e-6 { 0.0 } else { (-(n * vn + e * ve) / square).max(0.0) };
    ((n + vn * hours).hypot(e + ve * hours), hours * 60.0)
}
