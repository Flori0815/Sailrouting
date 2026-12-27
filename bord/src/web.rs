//! Schnittstelle fürs Bordnetz: Lage über WebSocket, Karten, Logbuch, Einstellungen, Oberfläche.
use crate::demo::{self, Event, Setup};
use crate::feeds::newest;
use crate::logbook::{Draft, Logbook};
use crate::nmea::Reader;
use crate::program::Program;
use crate::record::Recorder;
use crate::share::Share;
use crate::sources::{self, Source};
use crate::state::{Active, Anchor, Marks, Mob, Simulation, Snapshot, State, Stop};
use crate::store::{load, save, Config, Tiles, Track};
use axum::extract::ws::{Message, WebSocket};
use axum::extract::{DefaultBodyLimit, Path as Url, Query, Request, State as With, WebSocketUpgrade};
use axum::http::{header, HeaderMap, Method, StatusCode};
use axum::middleware::{self, Next};
use axum::response::{Html, IntoResponse, Response};
use axum::routing::{get, post, put};
use axum::{Json, Router};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tokio::sync::{watch, Notify};
use tokio::task::JoinHandle;
use tower_http::services::{ServeDir, ServeFile};

pub fn system_clock() -> f64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0.0, |d| d.as_secs_f64())
}

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    /// Unixzeit des letzten Erfolgs
    pub good: Option<f64>,
    pub error: Option<String>,
    /// Gültige NMEA-Sätze
    pub count: u64,
    /// Geladen und gesamt, Bytes
    pub progress: Option<(u64, u64)>,
}

/// Merkt sich, ob die Fahrt läuft, für Einträge von selbst
#[derive(Default)]
struct Voyage {
    under_way: bool,
    /// Seit wann der andere Zustand anhält
    since: Option<f64>,
    start: f64,
    hourly: f64,
}

/// Laufende Simulation mit eigenem Track und Logbuch
struct Practice {
    setup: Setup,
    over: bool,
    events: Vec<Event>,
    track: Track,
    book: Logbook,
}

pub struct App {
    start: Instant,
    pub data: PathBuf,
    pub web: PathBuf,
    pub home: String,
    pub program: Program,
    state: Mutex<State>,
    reader: Mutex<BTreeMap<String, Reader>>,
    config: Mutex<Config>,
    track: Mutex<Track>,
    voyage: Mutex<Voyage>,
    tiles: Mutex<BTreeMap<String, Tiles>>,
    pub logbook: Logbook,
    pub weather: crate::weather::Weather,
    status: Mutex<BTreeMap<String, Status>>,
    tasks: Mutex<Vec<JoinHandle<()>>>,
    live: watch::Sender<String>,
    pub want_charts: Notify,
    want_sync: Notify,
    pub share: Share,
    recorder: Mutex<Recorder>,
    sharing: Mutex<Option<JoinHandle<()>>>,
    practice: Mutex<Option<Practice>>,
    /// Hält das Umschalten zwischen Instrumenten und Simulation von allem fern, was Lage und Track schreibt.
    /// Immer vor den anderen Sperren nehmen
    turn: Mutex<()>,
}

/// Auch nach einem Absturz einer Anfrage soll der Plotter weiterlaufen
fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

impl App {
    pub fn new(data: PathBuf, web: PathBuf, home: String) -> Result<Arc<Self>, Box<dyn std::error::Error>> {
        Self::with_releases(data, web, home, crate::update::RELEASES.into())
    }

    pub fn with_releases(data: PathBuf, web: PathBuf, home: String, releases: String) -> Result<Arc<Self>, Box<dyn std::error::Error>> {
        std::fs::create_dir_all(&data)?;
        // Bis Dezember 2026 lagen hier Schlüssel für eine Planungshilfe, die es nicht mehr gibt
        let _ = std::fs::remove_file(data.join("ai.json"));
        let config: Config = load(&data.join("config.json"));
        let marks: Marks = load(&data.join("marks.json"));
        let app = Arc::new(Self {
            program: Program::new(&data, &web, releases),
            start: Instant::now(),
            track: Mutex::new(Track::open(&data.join("track.sqlite"))?),
            state: Mutex::new(State::new(config.limits.clone(), marks)),
            logbook: Logbook::new(&data),
            weather: crate::weather::Weather::new(&data, &web),
            config: Mutex::new(config),
            recorder: Mutex::new(Recorder::new(data.join("nmea"))),
            data,
            share: Default::default(),
            sharing: Default::default(),
            practice: Default::default(),
            turn: Default::default(),
            web,
            home,
            reader: Default::default(),
            voyage: Default::default(),
            tiles: Default::default(),
            status: Default::default(),
            tasks: Default::default(),
            live: watch::channel(String::new()).0,
            want_charts: Notify::new(),
            want_sync: Notify::new(),
        });
        app.open_charts();
        Ok(app)
    }

    pub fn now(&self) -> f64 {
        self.start.elapsed().as_secs_f64()
    }

    pub fn clock(&self) -> f64 {
        // Die Simulation kann der Zeit davonlaufen
        if lock(&self.practice).is_some() {
            return system_clock();
        }
        lock(&self.state).clock(self.now(), system_clock())
    }

    pub fn config(&self) -> Config {
        lock(&self.config).clone()
    }

    pub fn receive(&self, source: &str, line: &str) {
        let Some(line) = crate::nmea::valid(line) else { return };
        let _turn = lock(&self.turn);
        if (source == demo::LABEL) != lock(&self.practice).is_some() {
            return;
        }
        self.share.send(line);
        if source != demo::LABEL && lock(&self.config).record {
            let clock = self.clock();
            lock(&self.recorder).write(line, clock);
        }
        let message = lock(&self.reader).entry(source.into()).or_default().read(line);
        let Some(m) = message else { return };
        let mut state = lock(&self.state);
        state.hear(source, m, self.now());
        let clock = state.clock(self.now(), system_clock());
        drop(state);
        let mut status = lock(&self.status);
        let s = status.entry(source.into()).or_default();
        (s.good, s.error, s.count) = (Some(clock), None, s.count + 1);
    }

    pub fn source_status(&self, source: &str, result: Result<u64, String>) {
        let mut status = lock(&self.status);
        status.entry(source.into()).or_default().error = result.err();
    }

    pub fn feed_status(&self, name: &str, result: Result<(), String>) {
        let clock = self.clock();
        let mut status = lock(&self.status);
        let s = status.entry(name.into()).or_default();
        s.progress = None;
        match result {
            Ok(()) => (s.good, s.error) = (Some(clock), None),
            Err(e) => s.error = Some(e),
        }
    }

    pub fn progress(&self, name: &str, done: u64, total: u64) {
        lock(&self.status).entry(name.into()).or_default().progress = Some((done, total));
    }

    pub fn open_charts(&self) {
        let mut open = BTreeMap::new();
        for f in std::fs::read_dir(self.data.join("charts")).into_iter().flatten().flatten() {
            let path = f.path();
            let Some(name) = path.file_stem().and_then(|n| n.to_str()).filter(|_| path.extension().is_some_and(|e| e == "mbtiles")) else { continue };
            match Tiles::open(&path) {
                Ok(t) => drop(open.insert(name.to_string(), t)),
                Err(e) => eprintln!("Karte {name}: {e}"),
            }
        }
        *lock(&self.tiles) = open;
    }

    fn restart_sources(self: &Arc<Self>) {
        let mut tasks = lock(&self.tasks);
        tasks.drain(..).for_each(|t| t.abort());
        let mut status = lock(&self.status);
        status.retain(|k, _| k == "forecast" || k == "logbook" || k.starts_with("chart "));
        // In der Simulation schweigen die Instrumente
        let practice = lock(&self.practice).as_ref().map(|p| p.setup.replay.clone());
        if let Some(replay) = practice {
            status.insert(demo::LABEL.into(), Status::default());
            tasks.push(match replay.and_then(|name| lock(&self.recorder).path(&name)) {
                Some(path) => tokio::spawn(demo::replay(self.clone(), path)),
                None => tokio::spawn(demo::sail(self.clone())),
            });
            return;
        }
        for s in self.config().sources.into_iter().filter(|s| *s != Source::Demo) {
            status.insert(s.label(), Status::default());
            tasks.push(tokio::spawn(sources::run(self.clone(), s)));
        }
    }

    fn restart_share(self: &Arc<Self>) {
        let port = self.config().share;
        let next = (port > 0).then(|| tokio::spawn(crate::share::run(self.clone(), port)));
        if let Some(old) = std::mem::replace(&mut *lock(&self.sharing), next) {
            old.abort();
        }
    }

    /// Simulation starten oder ihre Vorgaben ändern
    pub fn simulate(self: &Arc<Self>, setup: Setup) -> Result<(), String> {
        setup.check()?;
        if setup.replay.as_ref().is_some_and(|name| lock(&self.recorder).path(name).is_none()) {
            return Err("Diese Aufzeichnung gibt es nicht".into());
        }
        if let Some(p) = lock(&self.practice).as_mut() {
            if p.setup.replay == setup.replay && !p.over {
                p.setup = setup;
                return Ok(());
            }
        }
        let _turn = lock(&self.turn);
        let running = lock(&self.practice).is_some();
        let s = self.snapshot();
        // Auf See muss der Plotter das echte Boot zeigen
        if !running && (s.values.sog.is_some_and(|v| v > 1.0) || s.anchor.is_some() || s.mob.is_some()) {
            return Err("Die Simulation geht nur im Hafen: Das Boot fährt, oder Ankerwache oder MOB sind an".into());
        }
        let folder = self.data.join("simulation");
        let _ = std::fs::remove_dir_all(&folder);
        std::fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
        let track = Track::open(Path::new(":memory:")).map_err(|e| e.to_string())?;
        // Die Aufzeichnung fährt ihren eigenen Weg
        let route = s.route.filter(|_| setup.replay.is_none()).map(|r| Active {
            leg: 0,
            from: None,
            done: false,
            stops: r.stops.into_iter().map(|s| Stop { real: None, ..s }).collect(),
            ..r
        });
        lock(&self.recorder).close();
        *lock(&self.practice) = Some(Practice { setup, over: false, events: vec![], track, book: Logbook::new(&folder) });
        self.begin(Marks { route, ..Default::default() });
        Ok(())
    }

    /// Zurück zu den Instrumenten
    pub fn stop_simulation(self: &Arc<Self>) {
        let _turn = lock(&self.turn);
        if lock(&self.practice).take().is_none() {
            return;
        }
        let mut config = lock(&self.config);
        if config.sources.contains(&Source::Demo) {
            config.sources.retain(|s| *s != Source::Demo);
            if let Err(e) = save(&self.data.join("config.json"), &*config) {
                eprintln!("config.json: {e}");
            }
        }
        drop(config);
        self.begin(load(&self.data.join("marks.json")));
        let _ = std::fs::remove_dir_all(self.data.join("simulation"));
    }

    /// Frische Lage, damit sich Simulation und Wirklichkeit nicht mischen
    fn begin(self: &Arc<Self>, marks: Marks) {
        lock(&self.tasks).drain(..).for_each(|t| t.abort());
        *lock(&self.state) = State::new(self.config().limits, marks);
        lock(&self.reader).clear();
        *lock(&self.voyage) = Voyage::default();
        self.restart_sources();
    }

    /// Vorgaben und was seit dem letzten Mal ausgelöst wurde. `None`: keine Simulation mehr
    pub fn practice(&self) -> Option<(Setup, Vec<Event>)> {
        lock(&self.practice).as_mut().map(|p| (p.setup.clone(), std::mem::take(&mut p.events)))
    }

    pub fn clear_practice_track(&self) {
        if let (Some(p), Ok(t)) = (lock(&self.practice).as_mut(), Track::open(Path::new(":memory:"))) {
            p.track = t;
        }
    }

    pub fn practice_over(&self) {
        if let Some(p) = lock(&self.practice).as_mut() {
            p.over = true;
        }
    }

    fn cause(&self, e: Event) -> Result<(), String> {
        let moving = self.snapshot().values.sog.is_some_and(|v| v > 1.0);
        let mut practice = lock(&self.practice);
        let p = practice.as_mut().filter(|p| p.setup.replay.is_none()).ok_or("Das geht nur in der Simulation")?;
        if e == Event::Collision && !moving {
            return Err("Dafür muss das Boot fahren".into());
        }
        p.events.push(e);
        Ok(())
    }

    /// Logbuch, in das gerade geschrieben wird
    fn book(&self) -> Logbook {
        lock(&self.practice).as_ref().map_or_else(|| self.logbook.clone(), |p| p.book.clone())
    }

    fn with_track<T>(&self, use_it: impl FnOnce(&Track) -> T) -> T {
        match lock(&self.practice).as_ref() {
            Some(p) => use_it(&p.track),
            None => use_it(&lock(&self.track)),
        }
    }

    fn mark(&self, change: impl FnOnce(&mut State)) {
        let mut state = lock(&self.state);
        change(&mut state);
        let marks = state.marks.clone();
        drop(state);
        if lock(&self.practice).is_some() {
            return;
        }
        if let Err(e) = save(&self.data.join("marks.json"), &marks) {
            eprintln!("marks.json: {e}");
        }
    }

    pub fn snapshot(&self) -> Snapshot {
        let mut s = lock(&self.state).snapshot(self.now(), system_clock());
        s.simulation = lock(&self.practice).as_ref().map(|p| Simulation { setup: p.setup.clone(), over: p.over });
        s
    }

    /// Alle 0,5 s: Lage verteilen, Route weiterschalten, Track und Logbuch führen
    fn tick(&self, last: &mut Option<(f64, crate::geo::Pos)>) {
        let _turn = lock(&self.turn);
        let done = |a: &Self| lock(&a.state).marks.route.as_ref().is_some_and(|r| r.done);
        let before = done(self);
        // Eigene Anweisung, sonst hielte das `if` die Sperre
        let changed = lock(&self.state).advance(self.now(), system_clock());
        if changed {
            self.mark(|_| ());
        }
        let s = self.snapshot();
        if !before && done(self) {
            self.conclude(&s);
        }
        self.live.send_replace(serde_json::to_string(&s).unwrap_or_default());
        if let Some(p) = s.values.pos {
            // Alle 10 s oder 20 m, im Hafen nur, wenn sich etwas tut
            let moved = last.map_or(f64::MAX, |l| l.1.distance(p) * 1852.0);
            let pause = last.map_or(f64::MAX, |l| (s.time - l.0).abs());
            if moved > 20.0 || pause > 10.0 && s.values.sog.is_some_and(|v| v > 0.5) {
                if let Err(e) = self.with_track(|t| t.add(s.time, p, &s.values)) {
                    eprintln!("Track: {e}");
                }
                *last = Some((s.time, p));
            }
        }
        if lock(&self.config).auto_log {
            self.voyage(&s);
        }
    }

    fn voyage(&self, s: &Snapshot) {
        let Some(sog) = s.values.sog.filter(|_| s.values.pos.is_some()) else { return };
        let mut v = lock(&self.voyage);
        // Setzungen: 2 min über 1,5 kn heißt unterwegs, 10 min unter 0,5 kn heißt angekommen
        let (other, wait) = if v.under_way { (sog < 0.5, 600.0) } else { (sog > 1.5, 120.0) };
        if !other {
            v.since = None;
        } else if s.time - *v.since.get_or_insert(s.time) > wait {
            let since = v.since.take().unwrap_or(s.time);
            v.under_way = !v.under_way;
            let text = if v.under_way {
                (v.start, v.hourly) = (since, s.time);
                "Unterwegs.".to_string()
            } else {
                let miles = self.with_track(|t| t.distance(v.start, s.time)).unwrap_or(0.0);
                let minutes = ((since - v.start) / 60.0) as i64;
                format!("Angekommen nach {miles:.1} sm in {} h {:02} min.", minutes / 60, minutes % 60).replace('.', ",").replace("min,", "min.")
            };
            self.write_auto(&text, "ereignis", s);
        }
        if v.under_way && s.time - v.hourly >= 3600.0 {
            v.hourly = s.time;
            let part = |name: &str, v: Option<f64>, unit: &str, digits: usize| v.map(|v| format!("{name} {v:.digits$}{unit}").replace('.', ","));
            let wind = s.values.twd.zip(s.values.tws).map(|(d, w)| format!("Wind {d:.0}° {w:.0} kn"));
            let list = [
                part("Kurs", s.values.cog, "°", 0),
                part("Fahrt", s.values.sog, " kn", 1),
                wind,
                part("Tiefe", s.values.depth, " m", 1),
                part("Log", s.values.log, " sm", 1),
            ];
            self.write_auto(&format!("{}.", list.into_iter().flatten().collect::<Vec<_>>().join(", ")), "segeln", s);
        }
    }

    /// Heute und gestern, wenn mehr als 0,3 sm gefahren (wie im bisherigen Logbuch)
    fn export_tracks(&self) {
        let today = (self.clock() / 86_400.0).floor() * 86_400.0;
        for start in [today - 86_400.0, today] {
            let track = lock(&self.track);
            let end = start + 86_400.0;
            if track.distance(start, end).unwrap_or(0.0) < 0.3 {
                continue;
            }
            let points = track.between(start, end, 1500).unwrap_or_default();
            drop(track);
            if let Err(e) = self.logbook.put_track(&crate::demo::iso(start)[..10], &points) {
                eprintln!("Track: {e}");
            }
        }
    }

    /// Geplant gegen gefahren ins Logbuch
    fn conclude(&self, s: &Snapshot) {
        let text = s.route.as_ref().and_then(Active::summary);
        if let Some(text) = text.filter(|_| lock(&self.config).auto_log) {
            self.write_auto(&text, "ereignis", s);
        }
    }

    fn write_auto(&self, text: &str, kind: &str, s: &Snapshot) {
        let draft = Draft { kind: kind.into(), text: text.into(), template_id: None, fields: None };
        match self.book().add(draft, "auto", s.time, &s.values) {
            Ok(_) => self.want_sync.notify_one(),
            Err(e) => eprintln!("Logbuch: {e}"),
        }
    }

    pub fn spawn(self: &Arc<Self>) {
        if self.config().sources.contains(&Source::Demo) {
            if let Err(e) = self.simulate(Setup::default()) {
                eprintln!("Simulation: {e}");
            }
        } else {
            self.restart_sources();
        }
        self.restart_share();
        let app = self.clone();
        tokio::spawn(async move {
            let mut last = None;
            let mut beat = tokio::time::interval(Duration::from_millis(500));
            beat.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
            loop {
                beat.tick().await;
                app.tick(&mut last);
            }
        });
        tokio::spawn(crate::feeds::keep_forecast(self.clone()));
        tokio::spawn(crate::feeds::keep_charts(self.clone()));
        if self.web.join("sailsim").exists() {
            tokio::spawn(crate::feeds::keep_orc(self.clone()));
        }
        let app = self.clone();
        tokio::spawn(async move {
            loop {
                app.export_tracks();
                let (book, remote) = (app.logbook.clone(), app.config().logbook);
                let result = tokio::task::spawn_blocking(move || book.sync(&remote)).await.unwrap_or_else(|e| Err(e.to_string()));
                app.feed_status("logbook", result);
                tokio::select! {
                    // Mehrere Einträge kurz hintereinander gehen zusammen hinaus
                    _ = app.want_sync.notified() => tokio::time::sleep(Duration::from_secs(10)).await,
                    _ = tokio::time::sleep(Duration::from_secs(600)) => (),
                }
            }
        });
    }
}

pub type Shared = With<Arc<App>>;
pub struct Fail(pub StatusCode, pub String);
pub type Answer<T> = Result<T, Fail>;

impl<E: std::fmt::Display> From<E> for Fail {
    fn from(e: E) -> Self {
        Fail(StatusCode::BAD_REQUEST, e.to_string())
    }
}

impl IntoResponse for Fail {
    fn into_response(self) -> Response {
        (self.0, Json(json!({ "error": self.1 }))).into_response()
    }
}

/// Fremde Seiten im Browser eines Bordgeräts dürfen den Plotter nicht bedienen
async fn same_origin(request: Request, next: Next) -> Response {
    let h = request.headers();
    let text = |n: header::HeaderName| h.get(n).and_then(|v| v.to_str().ok());
    let foreign = text(header::ORIGIN).is_some_and(|o| o.split_once("://").map(|p| p.1) != text(header::HOST));
    if foreign && (request.method() != Method::GET || h.contains_key(header::UPGRADE)) {
        return Fail(StatusCode::FORBIDDEN, "Nur von der eigenen Seite".into()).into_response();
    }
    next.run(request).await
}

pub fn routes(app: Arc<App>) -> Router {
    let files = ServeDir::new(&app.web).fallback(ServeFile::new(app.web.join("index.html")));
    // Eigene Ordner: Was hier fehlt, ist ein Fehler und nicht die Startseite
    let (sim, orc) = (ServeDir::new(app.web.join("sailsim")), ServeDir::new(app.data.join("orc")));
    Router::new()
        .nest_service("/sailsim", sim)
        .nest_service("/sailsim/orc", orc)
        .route("/api/live", get(live))
        .route("/api/state", get(|With(a): Shared| async move { Json(a.snapshot()) }))
        .route("/api/system", get(system))
        .route("/api/config", get(|With(a): Shared| async move { Json(a.config()) }).put(set_config))
        .route("/api/discover", post(|| async { Json(sources::discover().await) }))
        .route("/api/charts", post(|With(a): Shared| async move { a.want_charts.notify_one() }))
        .route("/api/update", get(|With(a): Shared| async move { Json(a.program.show()) }))
        .route("/api/update/check", post(|With(a): Shared| async move { a.program.check().await.map_err(|e| Fail(StatusCode::BAD_GATEWAY, crate::feeds::explain(e))) }))
        .route("/api/update/install", post(|With(a): Shared| async move { Ok::<_, Fail>(a.program.install()?) }))
        .route(
            "/api/simulation",
            put(|With(a): Shared, Json(s): Json<Setup>| async move { Ok::<_, Fail>(a.simulate(s)?) }).delete(|With(a): Shared| async move { a.stop_simulation() }),
        )
        .route("/api/simulation/{event}", post(|With(a): Shared, Url(e): Url<Event>| async move { Ok::<_, Fail>(a.cause(e)?) }))
        .route("/api/recordings", get(recordings))
        .route("/api/recordings/{name}", get(recording))
        .route("/api/key", get(public_key))
        .route("/schluessel", get(key_page))
        .route("/api/route", put(set_route).delete(end_route))
        .route("/api/route/next", post(next_point))
        .route("/api/route/stops", put(set_stops))
        .route("/api/mob", post(mob).delete(|With(a): Shared| async move { a.mark(|s| s.marks.mob = None) }))
        .route("/api/anchor", put(anchor).delete(|With(a): Shared| async move { a.mark(|s| s.marks.anchor = None) }))
        .route("/api/quiet/{id}", post(|With(a): Shared, Url(id): Url<String>| async move { lock(&a.state).quiet(&id, a.now()) }))
        .route("/api/track", get(track))
        .route("/api/log", get(|With(a): Shared| async move { Json(a.book().days()) }).post(add_log))
        .route("/api/log/{day}", get(|With(a): Shared, Url(day): Url<String>| async move { Json(a.book().day(&day)) }))
        .route("/api/log/{day}/{id}", put(edit_log).delete(drop_log))
        .route("/api/templates", get(|With(a): Shared| async move { Json(a.logbook.templates()) }))
        .route("/api/routes", get(|With(a): Shared| async move { Json(a.logbook.saved("routes")) }))
        .route("/api/routes/{id}", put(|a, id, v| put_saved("routes", a, id, v)).delete(|a, id| drop_saved("routes", a, id)))
        .route("/api/places", get(|With(a): Shared| async move { Json(a.logbook.saved("places")) }))
        .route("/api/places/{id}", put(|a, id, v| put_saved("places", a, id, v)).delete(|a, id| drop_saved("places", a, id)))
        .route("/api/weather", get(|With(a): Shared| async move { Json(serde_json::to_value(a.weather.list()).unwrap_or_default()) }))
        .route("/api/weather/{id}", post(fetch_page).put(add_page).delete(|With(a): Shared, Url(id): Url<String>| async move { Ok::<_, Fail>(a.weather.drop(&id)?) }))
        .route(
            "/api/weather/{id}/image",
            get(page_image)
                .put(|With(a): Shared, Url(id): Url<String>, body: axum::body::Bytes| async move { Ok::<_, Fail>(a.weather.put(&id, &body)?) })
                .layer(DefaultBodyLimit::max(crate::weather::LARGEST)),
        )
        .route("/charts/{name}/{z}/{x}/{y}", get(tile))
        .route("/forecast/{file}", get(forecast))
        .fallback_service(files)
        .layer(middleware::from_fn(same_origin))
        .with_state(app)
}

async fn live(With(app): Shared, up: WebSocketUpgrade) -> Response {
    up.on_upgrade(|socket| push(app, socket))
}

async fn push(app: Arc<App>, mut socket: WebSocket) {
    let mut news = app.live.subscribe();
    loop {
        tokio::select! {
            changed = news.changed() => {
                let text = news.borrow_and_update().clone();
                if changed.is_err() || socket.send(Message::Text(text.into())).await.is_err() {
                    return;
                }
            }
            got = socket.recv() => if !matches!(got, Some(Ok(_))) { return },
        }
    }
}

async fn system(With(app): Shared) -> Json<Value> {
    let charts: BTreeMap<String, Value> = lock(&app.tiles).iter().map(|(n, t)| (n.clone(), t.info().map_or(Value::Null, Value::Object))).collect();
    let (dir, shipped) = forecast_folder(&app);
    Json(
        json!({ "version": app.program.version, "clock": app.clock(), "status": *lock(&app.status), "charts": charts, "forecast": { "made": made(&dir), "shipped": shipped }, "synced": !app.config().logbook.is_empty(), "address": own_address(), "share": { "port": app.config().share, "clients": app.share.clients(), "error": app.share.error() } }),
    )
}

async fn set_config(With(app): Shared, Json(c): Json<Config>) -> Answer<()> {
    c.check()?;
    save(&app.data.join("config.json"), &c)?;
    lock(&app.state).limits = c.limits.clone();
    let old = std::mem::replace(&mut *lock(&app.config), c.clone());
    if old.sources != c.sources && lock(&app.practice).is_none() {
        app.restart_sources();
    }
    if old.share != c.share {
        app.restart_share();
    }
    if !c.record {
        lock(&app.recorder).close();
    }
    if old.logbook != c.logbook {
        app.want_sync.notify_one();
    }
    Ok(())
}

async fn public_key(With(app): Shared) -> Answer<String> {
    let book = app.logbook.clone();
    Ok(tokio::task::spawn_blocking(move || book.public_key()).await??)
}

/// Fürs Handy: Schlüssel kopieren und bei GitHub eintragen
async fn key_page(app: Shared) -> Answer<Html<String>> {
    // `Config::check` lässt nur harmlose Zeichen durch
    let repo = app.0.config().logbook;
    let go = match repo.strip_prefix("git@github.com:") {
        Some(r) => format!(
            "<a class=\"go\" href=\"https://github.com/{}/settings/keys/new\" target=\"_blank\" rel=\"noopener\">Bei GitHub eintragen</a>",
            r.trim_end_matches(".git")
        ),
        None => "Bei GitHub das private Repo öffnen, dann „Settings“, „Deploy keys“, „Add deploy key“".into(),
    };
    Ok(Html(include_str!("schluessel.html").replace("{key}", &public_key(app).await?).replace("{go}", &go)))
}

/// Adresse des Pi im Bordnetz. `connect` schickt bei UDP nichts ab, es wählt nur den Weg
fn own_address() -> Option<std::net::IpAddr> {
    let s = std::net::UdpSocket::bind("0.0.0.0:0").ok()?;
    s.connect("192.0.2.1:9").ok()?;
    s.local_addr().ok().map(|a| a.ip()).filter(|ip| !ip.is_unspecified())
}

#[derive(Deserialize)]
struct Start {
    #[serde(flatten)]
    route: Active,
    /// Rest der laufenden Route, unterwegs geändert
    #[serde(default)]
    change: bool,
}

async fn set_route(With(app): Shared, Json(Start { route: mut r, change }): Json<Start>) -> Answer<()> {
    if r.points.is_empty() || r.points.len() > 2000 || !r.points.iter().all(|p| p.valid()) {
        return Err("Die Route braucht gültige Punkte".into());
    }
    r.leg = r.leg.min(r.points.len() - 1);
    if !r.stops.is_empty() && r.stops.len() != r.points.len() {
        return Err("Der Fahrplan passt nicht zur Route".into());
    }
    app.mark(|s| {
        if let Some(old) = s.marks.route.as_ref().filter(|_| change) {
            r.follow(old);
        }
        s.marks.route = Some(r);
    });
    Ok(())
}

async fn end_route(With(app): Shared) {
    let s = app.snapshot();
    if s.route.as_ref().is_some_and(|r| !r.done) {
        app.conclude(&s);
    }
    app.mark(|s| s.marks.route = None);
}

/// Ab hier neu vergleichen: Zeiten und Segel für den Rest der Route
async fn set_stops(With(app): Shared, Json(list): Json<Vec<Stop>>) -> Answer<()> {
    let mut fits = false;
    app.mark(|s| {
        let Some(r) = s.marks.route.as_mut() else { return };
        let Some(at) = r.stop().filter(|at| r.stops.len() - at == list.len()) else { return };
        fits = true;
        for (old, new) in r.stops[at..].iter_mut().zip(list) {
            (old.due, old.sail) = (new.due, new.sail);
        }
    });
    if fits {
        Ok(())
    } else {
        Err("Die Route ist inzwischen eine andere".into())
    }
}

async fn next_point(With(app): Shared) {
    let Snapshot { time: clock, values, .. } = app.snapshot();
    let pos = values.pos;
    app.mark(|s| {
        if let Some(r) = s.marks.route.as_mut().filter(|r| r.leg + 1 < r.points.len()) {
            if let Some(i) = r.stop() {
                r.stops[i].real = Some(clock);
            }
            (r.leg, r.from) = (r.leg + 1, pos);
        }
    });
}

async fn mob(With(app): Shared) -> Answer<()> {
    let s = app.snapshot();
    let pos = s.values.pos.ok_or("Keine Position")?;
    app.mark(|m| m.marks.mob = Some(Mob { pos, time: s.time }));
    app.write_auto("Mann über Bord.", "ereignis", &s);
    Ok(())
}

#[derive(Deserialize)]
struct Drop {
    radius: f64,
    pos: Option<crate::geo::Pos>,
}

async fn anchor(With(app): Shared, Json(d): Json<Drop>) -> Answer<()> {
    let pos = d.pos.or(app.snapshot().values.pos).filter(|p| p.valid()).ok_or("Keine Position")?;
    if !(5.0..=1000.0).contains(&d.radius) {
        return Err("Der Radius liegt zwischen 5 und 1000 m".into());
    }
    app.mark(|s| s.marks.anchor = Some(Anchor { pos, radius: d.radius }));
    Ok(())
}

#[derive(Deserialize)]
struct Span {
    from: Option<f64>,
    to: Option<f64>,
}

async fn track(With(app): Shared, Query(s): Query<Span>) -> Answer<Json<Value>> {
    let to = s.to.unwrap_or(f64::MAX);
    let from = s.from.unwrap_or_else(|| app.clock() - 86_400.0);
    Ok(Json(app.with_track(|t| -> rusqlite::Result<Value> { Ok(json!({ "points": t.between(from, to, 3000)?, "distance": t.distance(from, to)? })) })?))
}

async fn recordings(With(app): Shared) -> Json<Value> {
    let mut r = lock(&app.recorder);
    r.flush();
    Json(json!({ "list": r.list(), "error": r.error }))
}

async fn recording(With(app): Shared, Url(name): Url<String>) -> Answer<Response> {
    let path = lock(&app.recorder).path(&name).ok_or(Fail(StatusCode::NOT_FOUND, "Gibt es nicht".into()))?;
    let body = tokio::fs::read(path).await?;
    Ok(([(header::CONTENT_TYPE, "application/gzip".to_string()), (header::CONTENT_DISPOSITION, format!("attachment; filename=\"{name}\""))], body).into_response())
}

async fn add_log(With(app): Shared, Json(d): Json<Draft>) -> Answer<Json<Value>> {
    if d.text.trim().is_empty() || d.text.len() > 5000 {
        return Err("Der Eintrag ist leer oder zu lang".into());
    }
    let s = app.snapshot();
    let source = if d.template_id.is_some() { "template" } else { "manual" };
    let e = app.book().add(d, source, s.time, &s.values)?;
    app.want_sync.notify_one();
    Ok(Json(serde_json::to_value(e)?))
}

#[derive(Deserialize)]
struct Text {
    text: String,
}

async fn edit_log(With(app): Shared, Url((day, id)): Url<(String, String)>, Json(t): Json<Text>) -> Answer<()> {
    app.book().change(&day, &id, Some(t.text), app.clock())?;
    app.want_sync.notify_one();
    Ok(())
}

async fn drop_log(With(app): Shared, Url((day, id)): Url<(String, String)>) -> Answer<()> {
    app.book().change(&day, &id, None, app.clock())?;
    app.want_sync.notify_one();
    Ok(())
}

async fn put_saved(kind: &'static str, With(app): Shared, Url(id): Url<String>, Json(v): Json<Value>) -> Answer<()> {
    app.logbook.put_saved(kind, &id, Some(&v))?;
    app.want_sync.notify_one();
    Ok(())
}

async fn drop_saved(kind: &'static str, With(app): Shared, Url(id): Url<String>) -> Answer<()> {
    app.logbook.put_saved(kind, &id, None)?;
    app.want_sync.notify_one();
    Ok(())
}

async fn fetch_page(With(app): Shared, Url(id): Url<String>) -> Answer<()> {
    // Eigene Aufgabe: Wer die Seite schließt, soll sie später trotzdem vorfinden
    tokio::spawn(async move { app.weather.fetch(&id).await }).await?.map_err(|e| Fail(StatusCode::BAD_GATEWAY, e.to_string()))
}

#[derive(Deserialize)]
struct NewPage {
    name: String,
    url: String,
}

async fn add_page(With(app): Shared, Url(id): Url<String>, Json(p): Json<NewPage>) -> Answer<()> {
    Ok(app.weather.add(&id, &p.name, &p.url)?)
}

async fn page_image(With(app): Shared, Url(id): Url<String>) -> Answer<Response> {
    let (kind, body) = app.weather.image(&id).map_err(|e| Fail(StatusCode::NOT_FOUND, e.to_string()))?;
    Ok(([(header::CONTENT_TYPE, kind), (header::CACHE_CONTROL, "no-cache"), (header::X_CONTENT_TYPE_OPTIONS, "nosniff")], body).into_response())
}

async fn tile(With(app): Shared, Url((name, z, x, y)): Url<(String, u32, u32, String)>) -> Answer<Response> {
    let y: u32 = y.split('.').next().unwrap_or("").parse()?;
    let found = lock(&app.tiles).get(&name).map(|t| t.get(z, x, y)).transpose()?.flatten();
    Ok(match found {
        Some(b) => {
            let kind = if b.starts_with(b"RIFF") { "image/webp" } else { "image/png" };
            ([(header::CONTENT_TYPE, kind), (header::CACHE_CONTROL, "max-age=86400")], b).into_response()
        }
        None => StatusCode::NO_CONTENT.into_response(),
    })
}

fn made(dir: &Path) -> f64 {
    std::fs::read(dir.join("index.json")).ok().and_then(|b| serde_json::from_slice::<Value>(&b).ok()?["made"].as_f64()).unwrap_or(0.0)
}

/// Neueste geladene Vorhersage, sonst die mit dem Programm ausgelieferte (dann `true`)
fn forecast_folder(app: &App) -> (PathBuf, bool) {
    let shipped = app.web.join("forecast");
    newest(&app.data).filter(|d| made(d) >= made(&shipped)).map_or((shipped, true), |d| (d, false))
}

async fn forecast(With(app): Shared, Url(file): Url<String>, _h: HeaderMap) -> Answer<Response> {
    if !file.split('.').all(crate::logbook::safe) {
        return Err(Fail(StatusCode::NOT_FOUND, "Gibt es nicht".into()));
    }
    let (dir, _) = forecast_folder(&app);
    let body = tokio::fs::read(dir.join(&file)).await.map_err(|_| Fail(StatusCode::NOT_FOUND, "Gibt es nicht".into()))?;
    let kind = if file.ends_with(".json") { "application/json" } else { "application/octet-stream" };
    Ok(([(header::CONTENT_TYPE, kind), (header::CACHE_CONTROL, "no-cache")], body).into_response())
}

/// Für Prüfungen: Quellen setzen, ohne sie zu speichern
pub fn use_sources(app: &Arc<App>, list: Vec<Source>) {
    lock(&app.config).sources = list;
}
