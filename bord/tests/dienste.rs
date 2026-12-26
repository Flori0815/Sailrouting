use axum::Router;
use bord::logbook::{Draft, Logbook};
use bord::sources::Source;
use bord::state::Values;
use bord::store::{Config, Tiles, Track};
use bord::update::Update;
use bord::web::{routes, use_sources, App};
use serde_json::{json, Value};
use std::fs;
use std::path::Path;
use std::process::Command;
use std::time::Duration;
use tower_http::services::ServeDir;

fn draft(text: &str) -> Draft {
    Draft { kind: "ereignis".into(), text: text.into(), template_id: None, fields: None }
}

async fn serve(r: Router) -> String {
    let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let at = format!("http://{}", l.local_addr().unwrap());
    tokio::spawn(async { axum::serve(l, r).await.unwrap() });
    at
}

#[test]
fn logbooks_meet() {
    let dir = tempfile::tempdir().unwrap();
    let remote = dir.path().join("remote.git");
    assert!(Command::new("git").args(["init", "-q", "--bare", "-b", "main"]).arg(&remote).status().unwrap().success());
    let remote = remote.to_str().unwrap();
    let [a, b] = ["a", "b"].map(|n| Logbook::new(&dir.path().join(n)));
    a.sync("").unwrap();
    let one = a.add(draft("Eins"), "manual", 1.8e9, &Values::default()).unwrap();
    a.sync(remote).unwrap();
    b.add(draft("Zwei"), "manual", 1.8e9 + 60.0, &Values::default()).unwrap();
    b.sync(remote).unwrap();
    a.sync(remote).unwrap();
    let day = &one.ts[..10];
    let texts = |l: &Logbook| l.day(day).into_iter().map(|e| e.text).collect::<Vec<_>>();
    assert_eq!(texts(&a), ["Eins", "Zwei"]);
    assert_eq!(texts(&b), ["Eins", "Zwei"]);
    // Dieselbe Datei hier geändert, dort gelöscht: Die Änderung bleibt
    b.change(day, &one.id, None, 0.0).unwrap();
    b.sync(remote).unwrap();
    a.change(day, &one.id, Some("Eins, berichtigt".into()), 0.0).unwrap();
    a.sync(remote).unwrap();
    b.sync(remote).unwrap();
    assert_eq!(texts(&b), ["Eins, berichtigt", "Zwei"]);
    assert!(fs::read_to_string(b.dir.join("LOGBUCH.md")).unwrap().contains("[Ereignis] Eins, berichtigt"));
    assert!(a.change("../x", "y", None, 0.0).is_err());
}

#[test]
fn keeps_unknown_fields() {
    let dir = tempfile::tempdir().unwrap();
    let l = Logbook::new(dir.path());
    // Eintrag, wie ihn der alte Plotter schrieb
    let old = json!({ "id": "139c6c10", "ts": "2026-10-11T16:01:12Z", "type": "segeln", "text": "Segel gesetzt: Genua.", "source": "template", "template_id": "segel", "fields": { "segel": "Genua" }, "created": "2026-10-11T16:01:12Z", "device": "pi-plotter" });
    let path = l.dir.join("entries/2026-10-11/160112_139c6c10.json");
    bord::store::save(&path, &old).unwrap();
    l.change("2026-10-11", "139c6c10", Some("Segel gesetzt: Fock.".into()), 1.8e9).unwrap();
    let new: Value = serde_json::from_slice(&fs::read(path).unwrap()).unwrap();
    assert_eq!((&new["text"], &new["device"], &new["fields"]["segel"]), (&json!("Segel gesetzt: Fock."), &json!("pi-plotter"), &json!("Genua")));
    assert!(new.get("nav").is_none());
}

#[test]
fn config_rejects_commands() {
    let with = |r: &str| Config { logbook: r.into(), ..Default::default() }.check();
    assert!(with("git@github.com:Name/Repo.git").is_ok() && with("").is_ok());
    for bad in ["ext::sh -c id", "--upload-pack=x", "git@github.com:a/b;id", "https://example.com/x"] {
        assert!(with(bad).is_err(), "{bad}");
    }
}

#[test]
fn track_distance() {
    let dir = tempfile::tempdir().unwrap();
    let t = Track::open(&dir.path().join("t.sqlite")).unwrap();
    let mut p = bord::geo::Pos { lat: 54.0, lon: 10.0 };
    for i in 0..=360 {
        t.add(i as f64 * 10.0, p, &Values { sog: Some(6.0), ..Default::default() }).unwrap();
        p = p.moved(70.0, 6.0 / 360.0);
    }
    assert!((t.distance(0.0, 1e9).unwrap() - 6.0).abs() < 0.001);
    let few = t.between(0.0, 1e9, 50).unwrap();
    assert!(few.len() <= 52 && few.last().unwrap().time == 3600.0);
}

fn chart(path: &Path) {
    let c = rusqlite::Connection::open(path).unwrap();
    c.execute_batch("create table metadata (name text, value text); create table tiles (zoom_level, tile_column, tile_row, tile_data blob); insert into metadata values ('bounds', '3,53,14,56'), ('minzoom', '8');").unwrap();
    // Reihe 80 von oben ist bei Zoom 8 Reihe 175 von unten
    c.execute("insert into tiles values (8, 135, 175, ?1)", [vec![0x89u8, b'P', b'N', b'G']]).unwrap();
}

#[tokio::test(flavor = "multi_thread")]
async fn chart_download_resumes() {
    let dir = tempfile::tempdir().unwrap();
    let (from, to) = (dir.path().join("server"), dir.path().join("charts"));
    fs::create_dir_all(&from).unwrap();
    chart(&from.join("fnc-de.mbtiles"));
    let whole = fs::read(from.join("fnc-de.mbtiles")).unwrap();
    let base = serve(Router::new().fallback_service(ServeDir::new(&from))).await;
    let http = bord::feeds::client();
    let modified = http.head(format!("{base}/fnc-de.mbtiles")).send().await.unwrap().headers()["last-modified"].to_str().unwrap().to_string();
    fs::create_dir_all(&to).unwrap();
    fs::write(to.join("fnc-de.part"), &whole[..5000]).unwrap();
    fs::write(to.join("fnc-de.part.txt"), modified).unwrap();
    let first = std::sync::Mutex::new(None);
    let load = || {
        bord::feeds::chart(&http, &base, &to, "fnc-de", 5.0, |done, _| {
            first.lock().unwrap().get_or_insert(done);
        })
    };
    assert!(load().await.unwrap());
    assert!(first.lock().unwrap().unwrap() > 5000);
    assert_eq!(fs::read(to.join("fnc-de.mbtiles")).unwrap(), whole);
    assert!(!load().await.unwrap(), "unverändert, also kein zweiter Download");
    let t = Tiles::open(&to.join("fnc-de.mbtiles")).unwrap();
    assert!(t.get(8, 135, 80).unwrap().is_some() && t.get(8, 135, 81).unwrap().is_none() && t.get(99, 0, 0).unwrap().is_none());
}

#[tokio::test(flavor = "multi_thread")]
async fn server_with_demo() {
    let dir = tempfile::tempdir().unwrap();
    let web = dir.path().join("web");
    fs::create_dir_all(web.join("forecast")).unwrap();
    fs::write(web.join("index.html"), "<h1>Plotter</h1>").unwrap();
    fs::write(web.join("forecast/index.json"), r#"{"made":1000,"grids":{}}"#).unwrap();
    // Homepage mit neuerer Vorhersage
    let home = dir.path().join("home");
    fs::create_dir_all(home.join("forecast")).unwrap();
    fs::write(home.join("forecast/index.json"), r#"{"made":2000,"grids":{"wind_near":{}}}"#).unwrap();
    fs::write(home.join("forecast/wind_near.bin.gz"), "neu").unwrap();
    let home = serve(Router::new().fallback_service(ServeDir::new(home))).await;
    let data = dir.path().join("data");
    fs::create_dir_all(data.join("charts")).unwrap();
    chart(&data.join("charts/fnc-de.mbtiles"));
    // Als hätte jemand die Karten gerade geprüft: Der Test soll nichts aus dem Netz laden
    fs::write(data.join("config.json"), r#"{"chartDays":0}"#).unwrap();
    let app = App::new(data, web, home).unwrap();
    use_sources(&app, vec![Source::Demo]);
    app.spawn();
    let at = serve(routes(app)).await;
    let http = bord::feeds::client();
    let get = async |p: &str| http.get(format!("{at}{p}")).send().await.unwrap().text().await.unwrap();
    tokio::time::sleep(Duration::from_millis(3500)).await;

    let s: Value = serde_json::from_str(&get("/api/state").await).unwrap();
    assert!((s["values"]["pos"]["lat"].as_f64().unwrap() - 54.42).abs() < 0.01, "{s}");
    assert!(!s["ships"].as_array().unwrap().is_empty());
    let sys: Value = serde_json::from_str(&get("/api/system").await).unwrap();
    assert_eq!((&sys["forecast"], &sys["charts"]["fnc-de"]["minzoom"]), (&json!({ "made": 2000.0, "shipped": false }), &json!("8")), "{sys}");
    assert_eq!(s["sensors"]["apparent"]["from"], "Übungsbetrieb");
    assert_eq!(get("/forecast/wind_near.bin.gz").await, "neu");
    assert_eq!(http.get(format!("{at}/charts/fnc-de/8/135/80.png")).send().await.unwrap().status(), 200);
    assert_eq!(http.get(format!("{at}/charts/fnc-de/8/135/81.png")).send().await.unwrap().status(), 204);
    assert!(get("/").await.contains("Plotter"));

    let send = async |m: &str, p: &str, body: Value, origin: Option<&str>| {
        let mut r = http.request(m.parse().unwrap(), format!("{at}{p}")).header("content-type", "application/json").body(body.to_string());
        if let Some(o) = origin {
            r = r.header("origin", o);
        }
        r.send().await.unwrap().status().as_u16()
    };
    assert_eq!(send("POST", "/api/log", json!({ "type": "motor", "text": "Motor an." }), Some(&at)).await, 200);
    assert_eq!(send("POST", "/api/log", json!({ "type": "motor", "text": "Fremd" }), Some("https://example.com")).await, 403);
    let days: Value = serde_json::from_str(&get("/api/log").await).unwrap();
    let list: Value = serde_json::from_str(&get(&format!("/api/log/{}", days[0].as_str().unwrap())).await).unwrap();
    assert_eq!(list.as_array().unwrap().len(), 1);
    assert!(list[0]["nav"]["lat"].as_f64().unwrap() > 54.0);
    assert_eq!(send("PUT", "/api/route", json!({ "name": "Test", "points": [{ "lat": 54.5, "lon": 10.3 }] }), None).await, 200);
    assert_eq!(send("PUT", "/api/route", json!({ "name": "Test", "points": [] }), None).await, 400);
    assert_eq!(send("PUT", "/api/anchor", json!({ "radius": 40 }), None).await, 200);
    let s: Value = serde_json::from_str(&get("/api/state").await).unwrap();
    assert!(s["steer"]["distance"].as_f64().unwrap() > 1.0 && s["anchorDistance"].as_f64().unwrap() < 40.0);
}

#[tokio::test(flavor = "multi_thread")]
async fn sailsim_without_internet() {
    let dir = tempfile::tempdir().unwrap();
    let source = dir.path().join("quelle");
    fs::create_dir_all(source.join("orc")).unwrap();
    // Die letzte Tabelle fehlt noch: als wäre die Verbindung abgerissen
    let (last, first) = bord::feeds::ORC_FILES.split_last().unwrap();
    first.iter().for_each(|f| fs::write(source.join(f), format!("Tabelle {f}")).unwrap());
    let base = serve(Router::new().fallback_service(ServeDir::new(&source))).await;
    let (data, web) = (dir.path().join("data"), dir.path().join("web"));
    fs::create_dir_all(web.join("sailsim")).unwrap();
    fs::create_dir_all(data.join("orc")).unwrap();
    fs::write(web.join("index.html"), "Plotter").unwrap();
    fs::write(web.join("sailsim/index.html"), "SailSim").unwrap();
    // Schon da: wird nicht noch einmal geholt
    fs::write(data.join("orc/main.dat"), "von früher").unwrap();
    let http = bord::feeds::client();
    assert!(bord::feeds::orc(&http, &base, &data.join("orc")).await.is_err());
    fs::write(source.join(last), "zuletzt").unwrap();
    bord::feeds::orc(&http, &base, &data.join("orc")).await.unwrap();

    let at = serve(routes(App::new(data, web, String::new()).unwrap())).await;
    let get = async |p: &str| {
        let r = http.get(format!("{at}{p}")).send().await.unwrap();
        (r.status().as_u16(), r.text().await.unwrap())
    };
    assert_eq!(get("/sailsim/").await, (200, "SailSim".into()));
    assert_eq!(get("/sailsim/orc/main.dat").await, (200, "von früher".into()));
    assert_eq!(get("/sailsim/orc/jib.dat").await, (200, "Tabelle orc/jib.dat".into()));
    assert_eq!(get("/sailsim/orc/ORCi_Drag_Surfaces.csv").await, (200, "zuletzt".into()));
    // Fehlendes darf nicht als Startseite ankommen, sonst liest der SailSim sie als Tabelle
    assert_eq!((get("/sailsim/orc/fehlt.dat").await.0, get("/sailsim/fehlt.js").await.0), (404, 404));
}

#[tokio::test(flavor = "multi_thread")]
async fn program_and_changelog() {
    let dir = tempfile::tempdir().unwrap();
    let (root, data, releases) = (dir.path().join("opt"), dir.path().join("data"), dir.path().join("releases"));
    let entry = |v: &str| json!({ "version": v, "changes": [format!("Neu in {v}")] });
    let ship = |v: &str, log: Value| {
        let web = root.join("versions").join(v).join("web");
        fs::create_dir_all(&web).unwrap();
        fs::write(web.join("../VERSION"), format!("{v}\n")).unwrap();
        fs::write(web.join("changelog.json"), log.to_string()).unwrap();
        let _ = fs::remove_file(root.join("current"));
        std::os::unix::fs::symlink(format!("versions/{v}"), root.join("current")).unwrap();
    };
    fs::create_dir_all(&releases).unwrap();
    let files = serve(Router::new().fallback_service(ServeDir::new(&releases))).await;
    let http = bord::feeds::client();
    let start = async || {
        let app = App::with_releases(data.clone(), root.join("current/web"), String::new(), files.clone()).unwrap();
        serve(routes(app)).await
    };
    let show = async |at: &str| serde_json::from_str::<Value>(&http.get(format!("{at}/api/update")).send().await.unwrap().text().await.unwrap()).unwrap();
    let post = async |at: &str, p: &str| http.post(format!("{at}/api/update/{p}")).send().await.unwrap().status().as_u16();

    ship("2026.01.02-0800", json!([entry("2026.01.02-0800"), entry("2026.01.01-0800")]));
    let at = start().await;
    let s = show(&at).await;
    // Vor der ersten Fassung hier war nichts installiert, also zählt nur sie selbst
    assert_eq!(s["installed"].as_array().unwrap().len(), 1);
    assert_eq!(s["installed"][0]["changes"], json!(["Neu in 2026.01.02-0800"]));
    assert_eq!((&s["latest"], &s["ready"]), (&Value::Null, &json!(false)));
    // Ohne Updatedienst kein Wunsch, ohne Release keine Auskunft
    assert_eq!((post(&at, "install").await, post(&at, "check").await), (400, 502));

    let log = json!([entry("2026.01.05-0800"), entry("2026.01.04-0800"), entry("2026.01.03-0800"), entry("2026.01.02-0800")]);
    fs::write(releases.join("version.json"), r#"{"version":"2026.01.04-0800"}"#).unwrap();
    fs::write(releases.join("changelog.json"), log.to_string()).unwrap();
    assert_eq!(post(&at, "check").await, 200);
    assert_eq!(show(&at).await["latest"], json!({ "version": "2026.01.04-0800", "changes": ["Neu in 2026.01.04-0800", "Neu in 2026.01.03-0800"] }));

    fs::write(root.join("update.json"), r#"{"time":1,"text":"Eingerichtet","running":false,"failed":false}"#).unwrap();
    assert_eq!(post(&at, "install").await, 200);
    assert!(data.join("update-wunsch").exists());
    let s = show(&at).await;
    assert_eq!((&s["waiting"], &s["silent"]), (&json!(true), &json!(false)));

    // Übersprungene Fassungen gehören zur nächsten installierten; ein Neustart allein zählt nicht
    ship("2026.01.04-0800", log.clone());
    start().await;
    let s = show(&start().await).await;
    assert_eq!(s["installed"].as_array().unwrap().len(), 2);
    assert_eq!(s["installed"][0]["changes"], json!(["Neu in 2026.01.04-0800", "Neu in 2026.01.03-0800"]));
    ship("2026.01.02-0800", log);
    assert_eq!(show(&start().await).await["installed"][0]["back"], true);
}

#[tokio::test(flavor = "multi_thread")]
async fn update_falls_back() {
    let dir = tempfile::tempdir().unwrap();
    let (root, releases) = (dir.path().join("opt"), dir.path().join("releases"));
    fs::create_dir_all(root.join("versions/v1/web")).unwrap();
    fs::write(root.join("versions/v1/VERSION"), "v1").unwrap();
    std::os::unix::fs::symlink("versions/v1", root.join("current")).unwrap();
    fs::create_dir_all(&releases).unwrap();
    let publish = |version: &str, sum: Option<&str>| {
        use sha2::Digest;
        let mut t = tar::Builder::new(flate2::write::GzEncoder::new(vec![], flate2::Compression::fast()));
        let mut h = tar::Header::new_gnu();
        h.set_size(2);
        h.set_mode(0o755);
        t.append_data(&mut h, "bord", &b"ok"[..]).unwrap();
        let body = t.into_inner().unwrap().finish().unwrap();
        let real: String = sha2::Sha256::digest(&body).iter().map(|b| format!("{b:02x}")).collect();
        fs::write(releases.join("bord.tar.gz"), body).unwrap();
        fs::write(releases.join("version.json"), json!({ "version": version, "file": "bord.tar.gz", "sha256": sum.unwrap_or(&real) }).to_string()).unwrap();
    };
    // Der „Server“ meldet die Fassung, auf die current zeigt; v3 kommt nie hoch
    let link = root.join("current/VERSION");
    let sog = std::sync::Arc::new(std::sync::Mutex::new(0.0));
    let speed = sog.clone();
    let system = move || {
        let v = fs::read_to_string(&link).unwrap_or_default();
        async move { axum::Json(json!({ "version": if v == "v3" { "" } else { &v } })) }
    };
    let state = move || async move { axum::Json(json!({ "values": { "sog": *speed.lock().unwrap() } })) };
    let server = serve(Router::new().route("/api/system", axum::routing::get(system)).route("/api/state", axum::routing::get(state))).await;
    let files = serve(Router::new().fallback_service(ServeDir::new(&releases))).await;
    let u = Update { root: root.clone(), releases: files, server, restart: vec!["true".into()], patience: Duration::from_secs(3) };
    let now = || fs::read_link(root.join("current")).unwrap().file_name().unwrap().to_str().unwrap().to_string();

    publish("v2", Some("00"));
    assert!(u.run().await.unwrap_err().to_string().contains("Prüfsumme"));
    publish("v2", None);
    *sog.lock().unwrap() = 5.0;
    assert!(u.run().await.unwrap().contains("im Hafen"));
    // Schon geladen, aber noch nicht in Gebrauch
    assert!(root.join("versions/v2/bord").exists());
    assert_eq!(now(), "v1");
    let report = || serde_json::from_slice::<Value>(&fs::read(root.join("update.json")).unwrap()).unwrap();
    assert!(report()["text"].as_str().unwrap().contains("im Hafen") && report()["running"] == false);
    *sog.lock().unwrap() = 0.0;
    assert_eq!(u.run().await.unwrap(), "v2 läuft");
    assert_eq!(now(), "v2");
    assert!(root.join("current/bord").exists());
    publish("v3", None);
    assert!(u.run().await.unwrap_err().to_string().contains("zurück auf v2"));
    assert!(report()["failed"] == true, "{}", report());
    assert_eq!(now(), "v2");
    assert!(u.run().await.unwrap().contains("übersprungen"));
}
