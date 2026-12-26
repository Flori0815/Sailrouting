//! Anschluss für Claude und Gemini. Der Schlüssel liegt nur hier auf dem Pi; der Browser spricht über
//! diesen Umweg mit dem Anbieter und bekommt den Schlüssel nie zu sehen. Erlaubt sind nur die zwei
//! Aufrufe, die die Oberfläche braucht: Modelle auflisten und eine Antwort holen.
use crate::store::{load, save_secret};
use crate::web::{Answer, Fail, Shared};
use axum::body::Bytes;
use axum::extract::{Path as Url, RawQuery, State as With};
use axum::http::{HeaderMap, Method, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, PoisonError};
use std::time::Duration;

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Choice {
    provider: String,
    /// Je Anbieter
    models: BTreeMap<String, String>,
    keys: BTreeMap<String, String>,
}

pub struct Helper {
    file: PathBuf,
    choice: Mutex<Choice>,
    http: reqwest::Client,
    /// Für Prüfungen: ein nachgestellter Anbieter statt der echten
    pub instead: Option<String>,
}

impl Helper {
    pub fn open(data: &Path) -> Self {
        let file = data.join("ai.json");
        // Eine gründliche Antwort dauert auch einmal Minuten
        let http =
            reqwest::Client::builder().connect_timeout(Duration::from_secs(15)).timeout(Duration::from_secs(600)).user_agent("obrigado-bord").build().expect("HTTP");
        Self { choice: Mutex::new(load(&file)), file, http, instead: std::env::var("BORD_AI").ok() }
    }

    fn choice(&self) -> Choice {
        self.choice.lock().unwrap_or_else(PoisonError::into_inner).clone()
    }
}

/// Adresse, Kopfzeile für den Schlüssel und was darin davor steht; bei Claude wie im SDK der Seite
fn provider(name: &str) -> Option<(&'static str, &'static str, &'static str)> {
    match name {
        "claude" => Some(("https://api.anthropic.com", "authorization", "Bearer ")),
        "gemini" => Some(("https://generativelanguage.googleapis.com", "x-goog-api-key", "")),
        _ => None,
    }
}

fn allowed(name: &str, method: &Method, path: &str) -> bool {
    match (name, method == Method::POST) {
        ("claude", false) => path == "v1/models",
        ("claude", true) => path == "v1/messages",
        ("gemini", false) => path == "v1beta/models",
        ("gemini", true) => path.strip_prefix("v1beta/models/").and_then(|p| p.strip_suffix(":generateContent")).is_some_and(|m| m.split('.').all(crate::logbook::safe)),
        _ => false,
    }
}

/// Was eingestellt ist, ohne die Schlüssel
pub async fn show(With(app): Shared) -> Json<serde_json::Value> {
    let c = app.helper.choice();
    let has: BTreeMap<_, _> = ["claude", "gemini"].map(|n| (n, c.keys.contains_key(n))).into();
    Json(serde_json::json!({ "provider": c.provider, "models": c.models, "has": has }))
}

#[derive(Deserialize)]
pub struct Change {
    provider: String,
    model: Option<String>,
    /// Leer: löschen; fehlt: so lassen
    key: Option<String>,
}

pub async fn set(With(app): Shared, Json(c): Json<Change>) -> Answer<()> {
    if provider(&c.provider).is_none() {
        return Err("Diesen Anbieter gibt es nicht".into());
    }
    let mut now = app.helper.choice.lock().unwrap_or_else(PoisonError::into_inner);
    let mut next = now.clone();
    if let Some(k) = c.key.map(|k| k.trim().to_string()) {
        if k.len() > 500 || !k.bytes().all(|b| b.is_ascii_graphic()) {
            return Err("Der Schlüssel enthält unerlaubte Zeichen".into());
        }
        if k.is_empty() {
            next.keys.remove(&c.provider);
        } else {
            next.keys.insert(c.provider.clone(), k);
        }
    }
    if let Some(m) = c.model {
        next.models.insert(c.provider.clone(), m);
    }
    next.provider = c.provider;
    save_secret(&app.helper.file, &next)?;
    *now = next;
    Ok(())
}

pub async fn relay(
    With(app): Shared,
    method: Method,
    Url((name, path)): Url<(String, String)>,
    RawQuery(query): RawQuery,
    headers: HeaderMap,
    body: Bytes,
) -> Answer<Response> {
    let (home, header, before) = provider(&name).filter(|_| allowed(&name, &method, &path)).ok_or(Fail(StatusCode::NOT_FOUND, "Gibt es nicht".into()))?;
    let key = app.helper.choice().keys.get(&name).cloned().ok_or(Fail(StatusCode::UNAUTHORIZED, "Kein Schlüssel hinterlegt".into()))?;
    let home = app.helper.instead.as_deref().unwrap_or(home);
    let query = query.map_or(String::new(), |q| format!("?{q}"));
    let mut request = app.helper.http.request(method, format!("{home}/{path}{query}")).header(header, format!("{before}{key}")).body(body);
    for n in ["content-type", "anthropic-version", "anthropic-beta"] {
        if let Some(v) = headers.get(n) {
            request = request.header(n, v);
        }
    }
    let gone = |e: reqwest::Error| Fail(StatusCode::BAD_GATEWAY, if e.is_connect() { "Kein Internet".into() } else { "Der Anbieter antwortet nicht".into() });
    let answer = request.send().await.map_err(gone)?;
    let status = answer.status();
    let kept: Vec<_> = ["content-type", "retry-after", "request-id"].into_iter().filter_map(|n| Some((n, answer.headers().get(n)?.clone()))).collect();
    let mut out = (status, answer.bytes().await.map_err(gone)?).into_response();
    for (n, v) in kept {
        out.headers_mut().insert(n, v);
    }
    Ok(out)
}
