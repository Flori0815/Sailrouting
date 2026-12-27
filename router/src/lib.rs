//! Wetterrouting für die Obrigado.
//!
//! Winkel in Grad, Geschwindigkeiten in kn, Strecken in sm, Zeiten in s seit 1970 (UTC).
//! Wind und Wellen: woher. Strom und Kurse: wohin.
pub mod canal;
pub mod chart;
pub mod forecast;
pub mod geo;
pub mod polar;
pub mod route;
pub mod search;
#[cfg(target_arch = "wasm32")]
mod wasm;
