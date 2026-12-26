use bord::sources::Source;
use bord::update::{Update, RELEASES};
use bord::web::{routes, use_sources, App};
use std::path::PathBuf;
use std::time::Duration;

const HELP: &str = "bord [serve] [--data ORDNER] [--web ORDNER] [--port 80] [--home URL] [--demo]
bord update [--root /opt/obrigado] [--port 80]";

#[tokio::main]
async fn main() {
    let mut args = std::env::args().skip(1).peekable();
    let command = args.next_if(|a| !a.starts_with("--")).unwrap_or("serve".into());
    let (mut data, mut web, mut root) = (PathBuf::from("daten"), PathBuf::from("web"), PathBuf::from("/opt/obrigado"));
    let (mut port, mut home, mut demo) = (8080u16, bord::feeds::HOME.to_string(), false);
    while let Some(a) = args.next() {
        if a == "--demo" {
            demo = true;
            continue;
        }
        let Some(v) = args.next() else { return fail(HELP) };
        match a.as_str() {
            "--data" => data = v.into(),
            "--web" => web = v.into(),
            "--root" => root = v.into(),
            "--home" => home = v,
            "--port" => match v.parse() {
                Ok(p) => port = p,
                Err(_) => return fail(HELP),
            },
            _ => return fail(HELP),
        }
    }
    match command.as_str() {
        "serve" => {
            let app = match App::new(data, web, home) {
                Ok(a) => a,
                Err(e) => return fail(&e.to_string()),
            };
            if demo {
                use_sources(&app, vec![Source::Demo]);
            }
            app.spawn();
            let listener = match tokio::net::TcpListener::bind(("0.0.0.0", port)).await {
                Ok(l) => l,
                Err(e) => return fail(&format!("Port {port}: {e}")),
            };
            println!("http://localhost:{port}/");
            if let Err(e) = axum::serve(listener, routes(app)).await {
                fail(&e.to_string());
            }
        }
        "update" => {
            let restart = ["systemctl", "restart", "obrigado"].map(String::from).to_vec();
            let u = Update { root, releases: RELEASES.into(), server: format!("http://127.0.0.1:{port}"), restart, patience: Duration::from_secs(60) };
            match u.run().await {
                Ok(t) => println!("{t}"),
                Err(e) => fail(&e.to_string()),
            }
        }
        _ => fail(HELP),
    }
}

fn fail(text: &str) {
    eprintln!("{text}");
    std::process::exit(1);
}
