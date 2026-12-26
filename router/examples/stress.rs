//! Alle Hafenpaare zu vielen Zeiten: Was scheitert, was dauert zu lange?
//! cargo run --release --example stress -- <vorhersage> <häfen: "Name lat lon" je Zeile> <teil> <teile> <Stunden,…>
#[path = "plan.rs"]
#[allow(dead_code)]
mod plan;
use router::{geo::Pos, route};
use std::time::Instant;

fn main() {
    let a: Vec<String> = std::env::args().skip(1).collect();
    let (mut router, start) = plan::load(&a[0]);
    let list = std::fs::read_to_string(&a[1]).unwrap();
    let places: Vec<(String, Pos)> = list
        .lines()
        .map(|l| {
            let v: Vec<&str> = l.rsplitn(3, ' ').collect();
            (v[2].into(), Pos { lat: v[1].parse().unwrap(), lon: v[0].parse().unwrap() })
        })
        .collect();
    let (part, parts): (usize, usize) = (a[2].parse().unwrap(), a[3].parse().unwrap());
    let begin = Instant::now();
    let (mut n, mut times) = (0, vec![]);
    let mut i = part;
    while begin.elapsed().as_secs() < 50 {
        // Teilerfremde Sprünge: Paare und Zeiten kommen bunt gemischt
        let (p, q) = (i * 7 % places.len(), (i * 7 + 1 + i * 5 % (places.len() - 1)) % places.len());
        if (places[p].1.lon > 9.4) != (places[q].1.lon > 9.4) {
            i += parts;
            continue;
        }
        let hour = i * 11 % 60;
        let brief = i % 3 != 0;
        i += parts;
        let t = Instant::now();
        let r = route::Request {
            fixed: false,
            at_sea: false,
            points: vec![places[p].1, places[q].1],
            departure: start + 3600.0 * hour as f64,
            settings: Default::default(),
            zones: vec![],
            brief,
        };
        let result = router.plan(&r);
        let s = t.elapsed().as_secs_f64();
        n += 1;
        times.push(s);
        let short = result.as_ref().map_or(0, |p| p.samples.iter().filter(|s| s.short).count());
        if result.is_err() || s > 6.0 || short > 3 {
            let text = result.map_or_else(|e| e, |p| format!("{:.1} sm, {:.1} h", p.distance, (p.arrival - p.departure) / 3600.0));
            println!("{} -> {} +{hour} {}: {text}; {s:.1} s, kurze Schläge {short}", places[p].0, places[q].0, if brief { "kurz" } else { "voll" });
        }
    }
    times.sort_by(f64::total_cmp);
    println!("{n} Routen, Mitte {:.2} s, 90 % unter {:.2} s, höchstens {:.2} s", times[n / 2], times[n * 9 / 10], times[n - 1]);
}
