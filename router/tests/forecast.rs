use router::forecast::{Forecast, Meta, Raster, PEAK};
use router::geo::Pos;

fn meta(cols: usize, rows: usize, hours: Vec<f64>, scale: Vec<f64>, delta: bool) -> Meta {
    Meta { west: 8.0, south: 54.0, dlon: 0.1, dlat: 0.1, cols, rows, start: 0.0, hours, scale, delta }
}

/// JONSWAP, γ = 3,3 (Hasselmann et al. 1973): S ~ f^-5 exp(-1,25 f^-4) γ^r mit fp = 1; Tm-1,0 = m-1/m0
#[test]
fn peak_period() {
    let (mut m0, mut m1) = (0.0, 0.0);
    let df = 1e-4;
    for i in 1000..200_000 {
        let f = i as f64 * df;
        let sigma = if f <= 1.0 { 0.07 } else { 0.09 };
        let r = (-(f - 1.0f64).powi(2) / (2.0 * sigma * sigma)).exp();
        let s = f.powi(-5) * (-1.25 * f.powi(-4)).exp() * 3.3f64.powf(r);
        m0 += s * df;
        m1 += s / f * df;
    }
    assert!((m0 / m1 - PEAK).abs() < 0.002, "{}", m0 / m1);
}

#[test]
fn current_between_cells_and_hours() {
    // Ost: Stunde 0 = 10 Stufen, Stunde 1 = 20 (als Differenz abgelegt); Nord 0; eine Zelle Land
    let mut data = vec![10u8; 9];
    data.extend([10u8; 9]);
    data.extend([0u8; 18]);
    data[8] = 0x80;
    data[17] = 0;
    let mut f = Forecast::default();
    f.add("current_db", Raster::new(meta(3, 3, vec![0.0, 1.0], vec![-0.1, -0.1], true), data).unwrap());
    f.add("wind_near", Raster::new(meta(3, 3, vec![0.0, 200.0], vec![-1.0, -1.0, 1.0], false), vec![5; 54]).unwrap());
    let kn = 3600.0 / 1852.0;
    let at = |lat, lon, t| f.at(Pos { lat, lon }, t).unwrap();
    let w = at(54.05, 8.05, 1800.0);
    assert!((w.current[1] - 1.5 * kn).abs() < 1e-9 && w.current[0] == 0.0, "{w:?}");
    assert!((w.wind[0] - 5.0 * kn).abs() < 1e-9 && w.gust >= 5.0 * kn);
    // Die Landzelle zählt nicht mit
    assert!((at(54.18, 8.15, 0.0).current[1] - kn).abs() < 1e-9);
    assert_eq!(f.wet(Pos { lat: 54.19, lon: 8.19 }), Some(false));
    assert_eq!(f.wet(Pos { lat: 54.01, lon: 8.01 }), Some(true));
    // Zwei Tiden später gilt derselbe Strom, mit Vermerk
    let late = at(54.05, 8.05, 1800.0 + 2.0 * 24.8412 * 3600.0);
    assert!(late.tide_repeated && (late.current[1] - 1.5 * kn).abs() < 1e-6);
    assert!(f.at(Pos { lat: 54.05, lon: 8.05 }, 201.0 * 3600.0).is_none());
}

/// Überall derselbe Strom nach Ost, in Stufen von 0,1 m/s
fn flow(west: f64, south: f64, step: f64, n: usize, hours: f64, east: u8) -> Raster {
    let m = Meta { west, south, dlon: step, dlat: step, cols: n, rows: n, start: 0.0, hours: vec![0.0, hours], scale: vec![-0.1, -0.1], delta: false };
    Raster::new(m, [vec![east; 2 * n * n], vec![0; 2 * n * n]].concat()).unwrap()
}

#[test]
fn finest_model_wins_and_blends_at_its_edge() {
    let kn = 3600.0 / 1852.0;
    // Grob 0,1°, 1 m/s; darin fein 0,01° von 54,3 bis 54,7, 2 m/s. Die Reihenfolge beim Laden ist egal
    for detail_first in [true, false] {
        let mut f = Forecast::default();
        f.add("wind_near", Raster::new(meta(11, 11, vec![0.0, 200.0], vec![-1.0, -1.0, 1.0], false), vec![5; 726]).unwrap());
        let (coarse, fine) = (|| flow(8.0, 54.0, 0.1, 11, 72.0, 10), || flow(8.3, 54.3, 0.01, 41, 48.0, 20));
        if detail_first {
            f.add("current_neu", fine());
            f.add("current_db", coarse());
        } else {
            f.add("current_db", coarse());
            f.add("current_neu", fine());
        }
        let east = |lat: f64, lon: f64, h: f64| f.at(Pos { lat, lon }, h * 3600.0).unwrap().current[1] / kn;
        assert!((east(54.5, 8.5, 1.0) - 2.0).abs() < 1e-9);
        assert!((east(54.1, 8.5, 1.0) - 1.0).abs() < 1e-9);
        // An der Naht kein Sprung, dazwischen gleichmäßig
        assert!((east(54.3001, 8.5, 1.0) - 1.0).abs() < 0.01);
        assert!((east(54.35, 8.5, 1.0) - 1.5).abs() < 1e-6);
        // Nach dem Ende des feinen gilt seine Tide weiter, nicht das grobe
        assert!((east(54.5, 8.5, 60.0) - 2.0).abs() < 1e-9);
        assert!(f.at(Pos { lat: 54.5, lon: 8.5 }, 60.0 * 3600.0).unwrap().tide_repeated);
    }
}

#[test]
fn land_in_the_fine_model_stays_land() {
    let mut data = vec![20u8; 4 * 9];
    for t in 0..4 {
        data[t * 9 + 4] = 0x80;
    }
    let m = Meta { west: 8.45, south: 54.45, dlon: 0.01, dlat: 0.01, cols: 3, rows: 3, start: 0.0, hours: vec![0.0, 48.0], scale: vec![-0.1, -0.1], delta: false };
    let mut f = Forecast::default();
    f.add("current_db", flow(8.0, 54.0, 0.1, 11, 72.0, 10));
    f.add("current_fein", Raster::new(m, data).unwrap());
    assert_eq!(f.wet(Pos { lat: 54.46, lon: 8.46 }), Some(false));
    assert_eq!(f.wet(Pos { lat: 54.45, lon: 8.45 }), Some(true));
    assert_eq!(f.wet(Pos { lat: 54.2, lon: 8.2 }), Some(true));
}

/// Wellen: beide Raster haben dieselben Maschen, das nahe reicht nur kürzer
#[test]
fn shorter_model_first_when_equal() {
    let mut f = Forecast::default();
    let sea = |hours: f64, h: u8| Raster::new(meta(2, 2, vec![0.0, hours], vec![0.1, 0.1, 1.5], false), [vec![h; 8], vec![40; 16]].concat()).unwrap();
    f.add("waves_far", sea(120.0, 30));
    f.add("waves_near", sea(78.0, 10));
    f.add("wind_far", Raster::new(meta(2, 2, vec![0.0, 200.0], vec![-1.0, -1.0, 1.0], false), vec![5; 24]).unwrap());
    let hs = |h: f64| f.at(Pos { lat: 54.05, lon: 8.05 }, h * 3600.0).unwrap().hs;
    assert!((hs(10.0) - 1.0).abs() < 1e-9 && (hs(100.0) - 3.0).abs() < 1e-9);
}
