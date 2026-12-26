//! Daten aus dem Netz: Vorhersage von der Homepage, Seekarten von freenauticalchart.net. Bis alles da
//! und geprüft ist, bleibt die alte Fassung in Gebrauch.
use crate::store::{save, Tiles};
use crate::web::App;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;
use tokio::fs;
use tokio::io::AsyncWriteExt;
use tokio::time::sleep;

pub const HOME: &str = "https://flori0815.github.io/Sailrouting";
const CHARTS: &str = "https://freenauticalchart.net/download";
type Res<T> = Result<T, Box<dyn std::error::Error + Send + Sync>>;

pub fn client() -> reqwest::Client {
    reqwest::Client::builder().connect_timeout(Duration::from_secs(15)).read_timeout(Duration::from_secs(60)).user_agent("obrigado-bord").build().expect("HTTP")
}

/// Ordner `forecast-<Zeit>` mit der neuesten Vorhersage
pub fn newest(data: &Path) -> Option<PathBuf> {
    let list = std::fs::read_dir(data).ok()?.flatten().filter_map(|d| Some((d.file_name().to_str()?.strip_prefix("forecast-")?.parse::<u64>().ok()?, d.path())));
    list.max().map(|m| m.1)
}

pub async fn forecast(http: &reqwest::Client, home: &str, data: &Path) -> Res<Option<PathBuf>> {
    let text = http.get(format!("{home}/forecast/index.json")).send().await?.error_for_status()?.text().await?;
    let index: Value = serde_json::from_str(&text)?;
    let made = index["made"].as_f64().ok_or("Vorhersage ohne Zeit")? as u64;
    let old = newest(data);
    let target = data.join(format!("forecast-{made}"));
    if target.exists() || old.as_ref().is_some_and(|o| *o > target) {
        return Ok(None);
    }
    let side = data.join("forecast.neu");
    let _ = fs::remove_dir_all(&side).await;
    fs::create_dir_all(&side).await?;
    for name in index["grids"].as_object().ok_or("Vorhersage ohne Gitter")?.keys() {
        if !crate::logbook::safe(name) {
            return Err("Ungültiger Name in der Vorhersage".into());
        }
        let file = format!("{name}.bin.gz");
        let body = http.get(format!("{home}/forecast/{file}")).send().await?.error_for_status()?.bytes().await?;
        fs::write(side.join(file), body).await?;
    }
    fs::write(side.join("index.json"), text).await?;
    fs::rename(&side, &target).await?;
    // Die vorletzte bleibt liegen: Vielleicht liest sie gerade jemand
    let mut all: Vec<PathBuf> =
        std::fs::read_dir(data)?.flatten().map(|d| d.path()).filter(|p| p.file_name().is_some_and(|n| n.to_string_lossy().starts_with("forecast-"))).collect();
    all.sort();
    for p in all.iter().rev().skip(2) {
        let _ = fs::remove_dir_all(p).await;
    }
    Ok(Some(target))
}

#[derive(Default, Serialize, Deserialize)]
struct Stamp {
    modified: String,
    /// Unixzeit der letzten Prüfung
    checked: f64,
}

/// Karte laden, falls es eine neuere gibt. Ein abgebrochener Download geht beim nächsten Mal weiter
pub async fn chart(http: &reqwest::Client, base: &str, dir: &Path, name: &str, clock: f64, progress: impl Fn(u64, u64)) -> Res<bool> {
    fs::create_dir_all(dir).await?;
    let url = format!("{base}/{name}.mbtiles");
    let (path, part, stamp) = (dir.join(format!("{name}.mbtiles")), dir.join(format!("{name}.part")), dir.join(format!("{name}.json")));
    let head = http.head(&url).send().await?.error_for_status()?;
    let modified = head.headers().get("last-modified").and_then(|h| h.to_str().ok()).unwrap_or("").to_string();
    let old: Stamp = crate::store::load(&stamp);
    if path.exists() && old.modified == modified {
        save(&stamp, &Stamp { modified, checked: clock })?;
        return Ok(false);
    }
    // Der angefangene Teil passt nur zur selben Ausgabe
    let mark = dir.join(format!("{name}.part.txt"));
    if fs::read_to_string(&mark).await.ok().as_deref() != Some(&modified) {
        let _ = fs::remove_file(&part).await;
        fs::write(&mark, &modified).await?;
    }
    let mut done = fs::metadata(&part).await.map_or(0, |m| m.len());
    let mut request = http.get(&url);
    if done > 0 {
        request = request.header("range", format!("bytes={done}-")).header("if-range", &modified);
    }
    let mut answer = request.send().await?;
    if answer.status() == reqwest::StatusCode::RANGE_NOT_SATISFIABLE {
        let _ = fs::remove_file(&part).await;
        return Err("Teil verworfen, beim nächsten Mal von vorn".into());
    }
    answer = answer.error_for_status()?;
    if answer.status() != reqwest::StatusCode::PARTIAL_CONTENT {
        done = 0;
    }
    let total = done + answer.content_length().unwrap_or(0);
    let mut file = fs::OpenOptions::new().create(true).write(true).append(done > 0).truncate(done == 0).open(&part).await?;
    while let Some(piece) = answer.chunk().await? {
        file.write_all(&piece).await?;
        done += piece.len() as u64;
        progress(done, total);
    }
    file.sync_all().await?;
    if done < total {
        return Err("Download unvollständig".into());
    }
    if let Err(e) = Tiles::open(&part) {
        let _ = fs::remove_file(&part).await;
        return Err(format!("Karte beschädigt: {e}").into());
    }
    fs::rename(&part, &path).await?;
    let _ = fs::remove_file(&mark).await;
    save(&stamp, &Stamp { modified, checked: clock })?;
    Ok(true)
}

/// Vorhersage alle 20 min prüfen
pub async fn keep_forecast(app: Arc<App>) {
    let http = client();
    loop {
        let result = forecast(&http, &app.home, &app.data).await;
        app.feed_status("forecast", result.map(|_| ()).map_err(explain));
        sleep(Duration::from_secs(1200)).await;
    }
}

/// Segeltabellen der ORC für den SailSim, dieselbe Fassung wie in dessen `web/src/worker.ts`. Die Rechte
/// daran sind unklar, darum liegen sie weder im Repo noch im Paket: Der Pi holt sie einmal von der Quelle
const ORC: &str = "https://raw.githubusercontent.com/marinlauber/Python-VPP/9b9fe8f3f63d902a1df207691109e42932d0a9bb/src/python_vpp/dat";
pub const ORC_FILES: [&str; 6] = ["orc/main.dat", "orc/jib.dat", "fcdmult.dat", "kheff.dat", "rrk.dat", "ORCi_Drag_Surfaces.csv"];

/// Holt, was fehlt
pub async fn orc(http: &reqwest::Client, base: &str, dir: &Path) -> Res<()> {
    fs::create_dir_all(dir).await?;
    for file in ORC_FILES {
        let path = dir.join(file.rsplit('/').next().unwrap_or(file));
        if path.exists() {
            continue;
        }
        let body = http.get(format!("{base}/{file}")).send().await?.error_for_status()?.bytes().await?;
        // Erst daneben: Nach einem Stromausfall liegt nie eine halbe Tabelle da
        let side = path.with_extension("neu");
        let mut out = fs::File::create(&side).await?;
        out.write_all(&body).await?;
        out.sync_all().await?;
        fs::rename(&side, &path).await?;
    }
    Ok(())
}

pub async fn keep_orc(app: Arc<App>) {
    let http = client();
    while let Err(e) = orc(&http, ORC, &app.data.join("orc")).await {
        eprintln!("Tabellen für den SailSim: {}", explain(e));
        sleep(Duration::from_secs(600)).await;
    }
}

/// Karten prüfen: nach Plan oder wenn jemand darum bittet
pub async fn keep_charts(app: Arc<App>) {
    let http = client();
    let mut asked = false;
    loop {
        let config = app.config();
        for name in &config.charts {
            let dir = app.data.join("charts");
            let last: Stamp = crate::store::load(&dir.join(format!("{name}.json")));
            let missing = !dir.join(format!("{name}.mbtiles")).exists();
            let due = config.chart_days > 0 && app.clock() - last.checked > f64::from(config.chart_days) * 86_400.0;
            if !(asked || due || missing && config.chart_days > 0) {
                continue;
            }
            let label = format!("chart {name}");
            let result = chart(&http, CHARTS, &dir, name, app.clock(), |done, total| app.progress(&label, done, total)).await;
            if let Ok(true) = result {
                app.open_charts();
            }
            app.feed_status(&label, result.map(drop).map_err(explain));
        }
        asked = tokio::select! {
            _ = app.want_charts.notified() => true,
            _ = sleep(Duration::from_secs(600)) => false,
        };
    }
}

/// Kein Internet ist unterwegs normal und soll auch so heißen
pub fn explain(e: Box<dyn std::error::Error + Send + Sync>) -> String {
    match e.downcast_ref::<reqwest::Error>() {
        Some(r) if r.is_connect() || r.is_timeout() => "Kein Internet".into(),
        _ => e.to_string(),
    }
}
