//! Wetterseiten anderer: Der Pi ruft eine Seite auf, wenn jemand sie öffnet, und hebt sie als Bild auf.
//! So ist sie auf jedem Gerät im Bordnetz auch ohne Internet da. Den Aufruf macht das Chromium des Pi.
//!
//! Seiten mit `live` ruft der Pi nie selbst auf: Windy verbietet das in seinen Nutzungsbedingungen, erlaubt
//! aber Bildschirmfotos. Für sie legt die Crew eigene Bilder ab.
use crate::store::write;
use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicI64, Ordering::Relaxed};
use std::sync::Mutex;
use std::time::Duration;
use tokio::time::{sleep, timeout};
use tokio_tungstenite::tungstenite::Message;

type Res<T> = Result<T, Box<dyn std::error::Error + Send + Sync>>;

/// Breite der Seite in Bildpunkten: am Handy noch lesbar, am Pi füllt sie die Höhe
const WIDTH: u32 = 820;
const SHARP: f64 = 1.5;
/// WebP endet bei 16383 Bildpunkten
const TALLEST: f64 = 10_000.0;
const PATIENCE: Duration = Duration::from_secs(75);
pub const LARGEST: usize = 20 << 20;

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Page {
    pub id: String,
    pub name: String,
    pub url: String,
    #[serde(default)]
    pub by: String,
    /// Nur im Browser ansehen, nie selbst abrufen
    #[serde(default)]
    pub live: bool,
    /// Vom Anbieter zum Einbetten gedacht
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub embed: Option<String>,
}

#[derive(Serialize)]
pub struct Shown {
    #[serde(flatten)]
    page: Page,
    /// Selbst hinzugefügt
    own: bool,
    /// Wann das Bild entstand, Unixzeit
    time: Option<f64>,
    error: Option<String>,
}

pub struct Weather {
    dir: PathBuf,
    shipped: PathBuf,
    errors: Mutex<BTreeMap<String, String>>,
    /// Ein Browser zur Zeit, sonst wird der Speicher knapp
    turn: tokio::sync::Mutex<()>,
}

/// Anbieter, die automatische Abrufe untersagen oder bei denen das offen ist
fn only_live(host: &str) -> bool {
    ["windy.com", "windfinder.com"].iter().any(|h| host == *h || host.ends_with(&format!(".{h}")))
}

/// Nur öffentliche Seiten: Der Pi soll nichts aus dem Bordnetz oder von seiner Karte abbilden
fn host(url: &str) -> Option<String> {
    let u = reqwest::Url::parse(url).ok().filter(|u| u.scheme() == "https" && u.port().is_none() && u.username().is_empty())?;
    let name = u.domain()?.to_lowercase();
    (name.contains('.') && !name.ends_with(".local") && !name.ends_with(".localhost")).then_some(name)
}

fn kind(b: &[u8]) -> Option<&'static str> {
    match b {
        [0x89, b'P', b'N', b'G', ..] => Some("image/png"),
        [0xff, 0xd8, 0xff, ..] => Some("image/jpeg"),
        [b'R', b'I', b'F', b'F', _, _, _, _, b'W', b'E', b'B', b'P', ..] => Some("image/webp"),
        _ => None,
    }
}

impl Weather {
    pub fn new(data: &Path, web: &Path) -> Self {
        Self { dir: data.join("weather"), shipped: web.join("wetterseiten.json"), errors: Mutex::default(), turn: Default::default() }
    }

    fn own(&self) -> Vec<Page> {
        crate::store::load(&self.dir.join("eigene.json"))
    }

    fn pages(&self) -> Vec<(Page, bool)> {
        let shipped: Vec<Page> = std::fs::read(&self.shipped).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
        shipped.into_iter().map(|p| (p, false)).chain(self.own().into_iter().map(|p| (p, true))).collect()
    }

    fn find(&self, id: &str) -> Res<Page> {
        // Nur bekannte Namen werden zu Dateinamen
        self.pages().into_iter().map(|p| p.0).find(|p| p.id == id).ok_or_else(|| "Diese Seite gibt es nicht".into())
    }

    fn picture(&self, id: &str) -> PathBuf {
        self.dir.join(format!("{id}.bild"))
    }

    fn show(&self, page: Page, own: bool) -> Shown {
        let time =
            std::fs::metadata(self.picture(&page.id)).and_then(|m| m.modified()).ok().and_then(|t| Some(t.duration_since(std::time::UNIX_EPOCH).ok()?.as_secs_f64()));
        let error = self.errors.lock().unwrap_or_else(|e| e.into_inner()).get(&page.id).cloned();
        Shown { page, own, time, error }
    }

    pub fn list(&self) -> Vec<Shown> {
        self.pages().into_iter().map(|(p, own)| self.show(p, own)).collect()
    }

    pub fn add(&self, id: &str, name: &str, url: &str) -> Res<()> {
        let (name, url) = (name.trim(), url.trim());
        let host = host(url).ok_or("Die Adresse beginnt mit https:// und gehört zu einer öffentlichen Seite")?;
        if !crate::logbook::safe(id) || name.is_empty() || name.chars().count() > 80 || url.len() > 1000 {
            return Err("Name oder Adresse passen nicht".into());
        }
        let mut own = self.own();
        if self.pages().iter().any(|(p, _)| p.id == id) {
            return Err("Diese Seite gibt es schon".into());
        }
        if own.len() >= 30 {
            return Err("Mehr als 30 eigene Seiten gehen nicht".into());
        }
        own.push(Page { id: id.into(), name: name.into(), url: url.into(), live: only_live(&host), by: host, embed: None });
        Ok(crate::store::save(&self.dir.join("eigene.json"), &own)?)
    }

    pub fn drop(&self, id: &str) -> Res<()> {
        let mut own = self.own();
        let before = own.len();
        own.retain(|p| p.id != id);
        if own.len() == before {
            return Err("Diese Seite lässt sich nicht löschen".into());
        }
        crate::store::save(&self.dir.join("eigene.json"), &own)?;
        let _ = std::fs::remove_file(self.picture(id));
        Ok(())
    }

    pub fn image(&self, id: &str) -> Res<(&'static str, Vec<u8>)> {
        let b = std::fs::read(self.picture(&self.find(id)?.id)).map_err(|_| "Noch kein Bild")?;
        Ok((kind(&b).ok_or("Bild beschädigt")?, b))
    }

    /// Eigenes Bildschirmfoto ablegen
    pub fn put(&self, id: &str, body: &[u8]) -> Res<()> {
        let page = self.find(id)?;
        kind(body).ok_or("Das ist kein Bild im Format PNG, JPEG oder WebP")?;
        write(&self.picture(&page.id), body)?;
        self.errors.lock().unwrap_or_else(|e| e.into_inner()).remove(id);
        Ok(())
    }

    /// Seite aufrufen und aufheben. Geht es schief, bleibt das alte Bild
    pub async fn fetch(&self, id: &str) -> Res<()> {
        let page = self.find(id)?;
        if page.live {
            return Err(format!("{} lässt sich nur live ansehen. Ein Bildschirmfoto könnt ihr ablegen.", page.name).into());
        }
        let _turn = self.turn.lock().await;
        let result = match timeout(PATIENCE, shoot(&page.url)).await {
            Ok(r) => r,
            Err(_) => Err("Die Seite antwortet zu langsam".into()),
        };
        let result = result.and_then(|b| self.put(id, &b));
        if let Err(e) = &result {
            self.errors.lock().unwrap_or_else(|e| e.into_inner()).insert(id.into(), e.to_string());
        }
        result
    }
}

fn browser() -> Res<PathBuf> {
    if let Some(b) = std::env::var_os("BORD_BROWSER") {
        return Ok(b.into());
    }
    let path = std::env::var_os("PATH").unwrap_or_default();
    let found = std::env::split_paths(&path).flat_map(|d| ["chromium", "chromium-browser"].map(|n| d.join(n))).find(|p| p.is_file());
    found.ok_or_else(|| "Auf dem Pi fehlt Chromium: sudo apt install chromium".into())
}

/// Verdeckendes weg: Hinweise und Leisten, die über dem Inhalt schweben. Dann die Höhe messen
const TIDY: &str = "(() => {
  for (const e of document.querySelectorAll('body *')) if (['fixed', 'sticky'].includes(getComputedStyle(e).position)) e.style.setProperty('display', 'none', 'important');
  for (const e of [document.documentElement, document.body]) e.style.setProperty('overflow', 'visible', 'important');
  scrollTo(0, 0);
  return Math.max(document.documentElement.scrollHeight, document.body.scrollHeight);
})()";

/// Ganze Seite als WebP
async fn shoot(url: &str) -> Res<Vec<u8>> {
    let home = tempfile::tempdir()?;
    // Der Sandkasten des Browsers bleibt an: Er zeigt fremde Seiten
    let mut child = tokio::process::Command::new(browser()?)
        .args(["--headless", "--remote-debugging-port=0", "--no-first-run", "--disable-gpu", "--disable-extensions", "--hide-scrollbars", "--mute-audio", "--lang=de-DE"])
        .arg(format!("--user-data-dir={}", home.path().display()))
        .arg(format!("--window-size={WIDTH},1200"))
        .arg("about:blank")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()?;
    let result = drive(&mut child, home.path(), url).await;
    let _ = child.kill().await;
    result
}

async fn drive(child: &mut tokio::process::Child, home: &Path, url: &str) -> Res<Vec<u8>> {
    let mut port = String::new();
    for _ in 0..200 {
        port = std::fs::read_to_string(home.join("DevToolsActivePort")).ok().and_then(|t| Some(t.lines().next()?.to_string())).unwrap_or_default();
        if !port.is_empty() {
            break;
        }
        if child.try_wait()?.is_some() {
            return Err("Chromium startet auf dem Pi nicht".into());
        }
        sleep(Duration::from_millis(100)).await;
    }
    let http = reqwest::Client::builder().no_proxy().build()?;
    let list: Value = serde_json::from_slice(&http.get(format!("http://127.0.0.1:{port}/json/list")).send().await?.bytes().await?)?;
    let tab = list.as_array().and_then(|l| l.iter().find(|t| t["type"] == "page")).and_then(|t| t["webSocketDebuggerUrl"].as_str()).ok_or("Chromium antwortet nicht")?;
    let (mut socket, _) = tokio_tungstenite::connect_async_with_config(
        tab,
        Some(tokio_tungstenite::tungstenite::protocol::WebSocketConfig::default().max_message_size(None).max_frame_size(None)),
        false,
    )
    .await?;

    let mut last = 0;
    // Antwort auf einen Befehl; was dazwischen gemeldet wird, geht an `seen`
    macro_rules! call {
        ($method:expr, $params:expr, $seen:expr) => {{
            last += 1;
            socket.send(Message::text(json!({ "id": last, "method": $method, "params": $params }).to_string())).await?;
            loop {
                let Message::Text(t) = socket.next().await.ok_or("Chromium ist abgestürzt")?? else { continue };
                let v: Value = serde_json::from_str(&t)?;
                if v["id"] == last {
                    if let Some(e) = v["error"]["message"].as_str() {
                        return Err(e.into());
                    }
                    break v["result"].clone();
                }
                $seen(&v);
            }
        }};
    }
    let status = AtomicI64::new(0);
    let watch = |v: &Value| match v["method"].as_str() {
        Some("Network.responseReceived") if v["params"]["type"] == "Document" && status.load(Relaxed) == 0 => {
            status.store(v["params"]["response"]["status"].as_i64().unwrap_or(0), Relaxed)
        }
        _ => (),
    };
    call!("Page.enable", json!({}), watch);
    call!("Network.enable", json!({}), watch);
    call!("Emulation.setDeviceMetricsOverride", json!({ "width": WIDTH, "height": 1200, "deviceScaleFactor": SHARP, "mobile": false }), watch);
    let went = call!("Page.navigate", json!({ "url": url }), watch);
    if let Some(e) = went["errorText"].as_str() {
        let offline = ["INTERNET_DISCONNECTED", "NAME_NOT_RESOLVED", "ADDRESS_UNREACHABLE", "CONNECTION", "NETWORK_CHANGED", "TIMED_OUT"].iter().any(|k| e.contains(k));
        return Err(if offline { "Kein Internet".into() } else { format!("Die Seite lässt sich nicht öffnen ({e})") }.into());
    }
    // Manche Seiten laden endlos nach: Nach einer Weile gilt, was da ist
    let begin = tokio::time::Instant::now();
    let mut calm = 0;
    while calm < 6 && begin.elapsed() < Duration::from_secs(35) {
        sleep(Duration::from_millis(400)).await;
        let ready = call!("Runtime.evaluate", json!({ "expression": "document.readyState", "returnByValue": true }), watch);
        calm = if ready["result"]["value"] == "complete" { calm + 1 } else { 0 };
    }
    if status.load(Relaxed) >= 400 {
        return Err(format!("Die Seite meldet einen Fehler ({})", status.load(Relaxed)).into());
    }
    let tall = call!("Runtime.evaluate", json!({ "expression": TIDY, "returnByValue": true }), watch);
    let height = tall["result"]["value"].as_f64().unwrap_or(1200.0).clamp(200.0, TALLEST);
    let shot = call!(
        "Page.captureScreenshot",
        json!({ "format": "webp", "quality": 80, "captureBeyondViewport": true, "clip": { "x": 0, "y": 0, "width": WIDTH, "height": height, "scale": 1 } }),
        watch
    );
    unbase64(shot["data"].as_str().ok_or("Chromium liefert kein Bild")?).ok_or_else(|| "Bild unlesbar".into())
}

fn unbase64(text: &str) -> Option<Vec<u8>> {
    let mut out = Vec::with_capacity(text.len() / 4 * 3);
    let (mut bits, mut n) = (0u32, 0);
    for c in text.bytes().filter(|c| *c != b'=') {
        let v = match c {
            b'A'..=b'Z' => c - b'A',
            b'a'..=b'z' => c - b'a' + 26,
            b'0'..=b'9' => c - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            _ => return None,
        };
        (bits, n) = (bits << 6 | u32::from(v), n + 6);
        if n >= 8 {
            n -= 8;
            out.push((bits >> n) as u8);
        }
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_public_pages() {
        for good in ["https://www.dwd.de/a?b=c", "https://dmi.dk"] {
            assert!(host(good).is_some(), "{good}");
        }
        for bad in [
            "http://www.dwd.de",
            "file:///etc/passwd",
            "https://192.168.1.1/",
            "https://[::1]/",
            "https://localhost/",
            "https://obrigado.local/",
            "https://dwd.de:8443/",
            "https://a:b@dwd.de/",
            "dwd.de",
        ] {
            assert!(host(bad).is_none(), "{bad}");
        }
        assert!(only_live("www.windy.com") && only_live("windy.com") && !only_live("notwindy.com"));
    }

    #[test]
    fn decodes() {
        assert_eq!(unbase64("SGFsbG8=").unwrap(), b"Hallo");
        assert_eq!(unbase64("+/8A").unwrap(), [0xfb, 0xff, 0]);
        assert!(unbase64("a*").is_none());
    }

    #[test]
    fn keeps_own_pages_and_pictures() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("wetterseiten.json"), r#"[{"id":"windy","name":"Windy","url":"https://www.windy.com","live":true}]"#).unwrap();
        let w = Weather::new(dir.path(), dir.path());
        w.add("ab12", "Hafen", "https://hafen.example/wetter").unwrap();
        assert!(w.add("ab12", "Noch einmal", "https://hafen.example/").is_err());
        assert!(w.add("../x", "Pfad", "https://hafen.example/").is_err());
        assert!(w.put("windy", b"<html>").is_err());
        assert!(w.put("fremd", b"\x89PNG....").is_err());
        w.put("windy", b"\x89PNG....").unwrap();
        assert_eq!(w.image("windy").unwrap().0, "image/png");
        let list = w.list();
        assert_eq!((list.len(), list[0].time.is_some(), list[1].time, list[1].own), (2, true, None, true));
        assert!(w.drop("windy").is_err());
        w.drop("ab12").unwrap();
        assert_eq!(w.list().len(), 1);
    }
}
