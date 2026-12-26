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

/// Das Segel muss auch die Böe aushalten. Lagen aus der Zeitsimulation in SailSim: Mit dem Segel für den mittleren
/// Wind lief das Boot dort aus dem Ruder (75°, 14/21 kn und 100°, 18/26 kn)
#[test]
fn sail_for_the_gust() {
    let p = Polar::parse(include_str!("../../data/polar.json")).unwrap();
    let limits = Limits { without: vec!["code0".into()], ..Default::default() };
    let sea = Sea { hs: 0.0, tp: 4.0, from: 0.0 };
    for (twa, tws, gust, plain, safe) in [(75.0, 14.0, 21.0, "voll", "reff2_fock80"), (100.0, 18.0, 26.0, "voll", "reff2_fock80"), (125.0, 10.0, 16.0, "voll", "voll")] {
        let mean = p.slice(&limits, tws, twa, sea).best(0.0);
        let g = p.slice(&limits, tws, twa, sea).in_gust(gust, twa).best(0.0);
        assert_eq!((p.sail(mean.sail).0, p.sail(g.sail).0), (plain, safe), "{twa}° {tws}/{gust} kn");
        assert!(!g.over && g.strain <= limits.heel && g.speed <= mean.speed);
    }
    // Ohne Böe über dem Wind ändert sich am Wind nichts; mehr Böe heißt nie mehr Tuch
    for twa in (45..=180).step_by(15).map(f64::from) {
        for tws in [6.0, 12.0, 18.0, 24.0] {
            let speeds: Vec<f64> =
                [0.0, 4.0, 8.0].map(|d| p.slice(&limits, tws, twa, sea).in_gust(tws + d, twa).best(0.0)).iter().filter(|g| !g.over).map(|g| g.speed).collect();
            assert!(speeds.windows(2).all(|v| v[1] <= v[0] + 1e-9), "{twa}° {tws} kn: {speeds:?}");
            if twa <= 90.0 {
                assert_eq!(p.slice(&limits, tws, twa, sea).in_gust(tws, twa).best(0.0).sail, p.slice(&limits, tws, twa, sea).best(0.0).sail);
            }
        }
    }
    // Stärker als die Polare reicht: nie als passend ausgeben
    assert!(p.slice(&limits, 28.0, 150.0, sea).in_gust(40.0, 150.0).best(0.0).over);
}
