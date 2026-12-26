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
