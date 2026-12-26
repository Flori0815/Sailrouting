//! Route mit echten Daten auf der Kommandozeile:
//! cargo run --release --example plan -- <vorhersage> <lat,lon> <lat,lon>… [+Stunden]
use flate2::read::GzDecoder;
use router::{chart, forecast, geo::Pos, polar::Polar, route};
use std::{collections::HashMap, fs::File, io::Read, time::Instant};

fn unzip(path: &str) -> Vec<u8> {
    let mut v = vec![];
    GzDecoder::new(File::open(path).expect(path)).read_to_end(&mut v).unwrap();
    v
}

#[derive(serde::Deserialize)]
struct Index {
    grids: HashMap<String, forecast::Meta>,
}

/// Router mit den Daten aus data/ und einer Vorhersage, dazu deren Beginn
pub fn load(folder: &str) -> (route::Router, f64) {
    let data = concat!(env!("CARGO_MANIFEST_DIR"), "/../data");
    let text = |p: String| std::fs::read_to_string(&p).expect(&p);
    let polar = Polar::parse(&text(format!("{data}/polar.json"))).unwrap();
    let chart = chart::Chart::new(serde_json::from_str(&text(format!("{data}/chart.json"))).unwrap(), unzip(&format!("{data}/chart.bin.gz"))).unwrap();
    let index: Index = serde_json::from_str(&text(format!("{folder}/index.json"))).unwrap();
    let start = index.grids["wind_near"].start;
    let mut f = forecast::Forecast::default();
    for (name, meta) in index.grids {
        f.add(&name, forecast::Raster::new(meta, unzip(&format!("{folder}/{name}.bin.gz"))).unwrap());
    }
    (route::Router::new(polar, chart, f), start)
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let (mut router, start) = load(&args[0]);
    let mut hours = 6.0;
    let mut points = vec![];
    for a in &args[1..] {
        if let Some(h) = a.strip_prefix('+') {
            hours = h.parse().unwrap();
        } else {
            let (lat, lon) = a.split_once(',').expect("lat,lon");
            points.push(Pos { lat: lat.parse().unwrap(), lon: lon.parse().unwrap() });
        }
    }
    for brief in [false, true, true] {
        let t = Instant::now();
        let r =
            route::Request { fixed: false, at_sea: false, points: points.clone(), departure: start + 3600.0 * hours, settings: Default::default(), zones: vec![], brief };
        match router.plan(&r) {
            Err(e) => println!("{e} ({:.2} s)", t.elapsed().as_secs_f64()),
            Ok(p) => {
                println!(
                    "{:.1} h, {:.1} sm, Motor {:.1} h, {} Wenden, {} Halsen, Wind {:.0}/{:.0} kn, Welle {:.1} m, {:.0} % am Wind; gerechnet in {:.2} s",
                    (p.arrival - p.departure) / 3600.0,
                    p.distance,
                    p.motor_hours,
                    p.tacks,
                    p.gybes,
                    p.max_wind,
                    p.max_gust,
                    p.max_hs,
                    100.0 * p.upwind,
                    t.elapsed().as_secs_f64()
                );
                p.notes.iter().for_each(|n| println!("  {n}"));
                for s in p.samples.iter().filter(|s| s.turn) {
                    println!(
                        "  +{:5.2} h {:.3} {:.3} {:12} Kurs {:3.0} TWA {:4.0} Wind {:3.0}/{:.0}  {:.1} kn über Grund {:.1}  Strom {:.1} Welle {:.1} Lage {:.0} {}",
                        (s.time - p.departure) / 3600.0,
                        s.pos.lat,
                        s.pos.lon,
                        s.sail,
                        s.heading,
                        s.twa,
                        s.wind_from,
                        s.wind,
                        s.stw,
                        s.sog,
                        s.drift,
                        s.hs,
                        s.heel,
                        s.flags
                    );
                }
            }
        }
    }
}
