//! Gleiche Ergebnisse wie `polars/polar.js` in SailSim; Referenz: 1500 zufällige Lagen mit Strom und Wellen.
use router::geo::{polar, vector};
use router::polar::{period_in_water, Limits, Polar, Sea};

#[test]
fn like_javascript() {
    let p = Polar::parse(include_str!("../../data/polar.json")).unwrap();
    let cases: Vec<(f64, f64, f64, f64, f64, f64, f64, f64, f64, f64, f64, f64, String, bool)> = serde_json::from_str(include_str!("data/polar_js.json")).unwrap();
    for c in &cases {
        let (tws, twd, drift, set, hs, tp, from, track, wave_drag) = (c.0, c.1, c.2, c.3, c.4, c.5, c.6, c.7, c.8);
        let (w, s) = (vector(tws, twd), vector(drift, set));
        let (tws, twd) = polar([w[0] + s[0], w[1] + s[1]]);
        let along = drift * ((from + 180.0 - set).to_radians()).cos();
        let limits = Limits { wave_drag, close: 0.0, ..Default::default() };
        let r = p.slice(&limits, tws, twd, Sea { hs, tp: period_in_water(tp, along), from }).best(track);
        assert!((r.speed - c.9).abs() < 2e-3 && (r.leeway - c.11).abs() < 2e-3, "{track} {tws} {twd} {r:?}, soll {} {} {}", c.9, c.10, c.12);
        if tws <= 35.0 && r.speed > 0.0 {
            assert!((r.heel - c.10).abs() < 2e-3 && p.sail(r.sail).0 == c.12 && r.over == c.13, "{track} {tws} {twd} {r:?}, soll {} {} {}", c.9, c.10, c.12);
        }
    }
}
