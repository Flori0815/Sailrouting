use bord::sources::Source;
use bord::update::{bell, Update, RELEASES};
use bord::web::{routes, use_sources, App};
use std::path::PathBuf;
use std::time::Duration;

const HELP: &str = "bord [serve] [--data ORDNER] [--web ORDNER] [--port 80] [--home URL] [--releases URL] [--demo]
bord update [--root /opt/obrigado] [--port 80]
bord knopf [--root /opt/obrigado]    Update aus der Oberfläche erlauben";

#[tokio::main]
async fn main() {
    let mut args = std::env::args().skip(1).peekable();
    let command = args.next_if(|a| !a.starts_with("--")).unwrap_or("serve".into());
    let (mut data, mut web, mut root) = (PathBuf::from("daten"), PathBuf::from("web"), PathBuf::from("/opt/obrigado"));
    let (mut port, mut home, mut demo) = (8080u16, bord::feeds::HOME.to_string(), false);
    let mut releases = RELEASES.to_string();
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
            "--releases" => releases = v,
            "--port" => match v.parse() {
                Ok(p) => port = p,
                Err(_) => return fail(HELP),
            },
            _ => return fail(HELP),
        }
    }
    match command.as_str() {
        "serve" => {
            let app = match App::with_releases(data, web, home, releases) {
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
        "update" | "knopf" => {
            let restart = ["systemctl", "restart", "obrigado"].map(String::from).to_vec();
            let u = Update { root, releases, server: format!("http://127.0.0.1:{port}"), restart, patience: Duration::from_secs(60) };
            let ready = bell();
            if command == "knopf" {
                return match ready {
                    Ok(()) => u.report("Eingerichtet", false, false),
                    Err(e) => fail(&e.to_string()),
                };
            }
            if let Err(e) = ready {
                eprintln!("{e}");
            }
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
