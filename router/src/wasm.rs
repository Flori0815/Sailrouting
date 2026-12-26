//! Schnittstelle zum Browser: Daten hineingeben, Anfrage und Antwort als JSON.
use crate::{
    chart, forecast,
    polar::{Limits, Polar},
    route,
};
use wasm_bindgen::prelude::*;

#[wasm_bindgen]
pub struct Router {
    inner: route::Router,
}

fn parse<T: serde::de::DeserializeOwned>(json: &str) -> Result<T, String> {
    serde_json::from_str(json).map_err(|e| e.to_string())
}

#[wasm_bindgen]
impl Router {
    #[wasm_bindgen(constructor)]
    pub fn new(polar: &str, chart_meta: &str, chart_data: Vec<u8>) -> Result<Router, String> {
        let chart = chart::Chart::new(parse(chart_meta)?, chart_data)?;
        Ok(Router { inner: route::Router::new(Polar::parse(polar)?, chart, Default::default()) })
    }

    pub fn add(&mut self, name: &str, meta: &str, data: Vec<u8>) -> Result<(), String> {
        self.inner.forecast.add(name, forecast::Raster::new(parse(meta)?, data)?);
        Ok(())
    }

    /// Wetter auf einem Gitter für die Pfeile auf der Karte, je Ort neun Werte: Wind nach Nord und Ost,
    /// Böen, Strom nach Nord und Ost, Hs, Tp, Wellen woher, Wasser (1) oder Land (0). Ohne Vorhersage NaN.
    pub fn field(&self, places: &[f64], time: f64) -> Vec<f32> {
        let f = &self.inner.forecast;
        places
            .chunks_exact(2)
            .flat_map(|p| {
                let p = crate::geo::Pos { lat: p[0], lon: p[1] };
                let wet = if f.wet(p) == Some(false) { 0.0 } else { 1.0 };
                f.at(p, time).map_or([f32::NAN; 9], |w| [w.wind[0], w.wind[1], w.gust, w.current[0], w.current[1], w.hs, w.tp, w.wave_from, wet].map(|v| v as f32))
            })
            .collect()
    }

    /// Schnellstes Segel bei diesem Wind: Fahrt, Krängung und Segel als JSON.
    /// Wind- und Wellenrichtung vom Bug aus, `gust`: stärkste Böe in kn
    #[allow(clippy::too_many_arguments)]
    pub fn target(&self, tws: f64, gust: f64, twa: f64, hs: f64, tp: f64, waves: f64, limits: &str) -> Result<String, String> {
        // Hier zählt die Höhe, die das Boot wirklich läuft
        let limits = Limits { close: 0.0, ..parse(limits)? };
        let sea = crate::polar::Sea { hs, tp, from: waves };
        let polar = &self.inner.polar;
        let p = polar.slice(&limits, tws, twa, sea).in_gust(gust.max(tws), twa).best(0.0);
        let sail = if p.speed > 0.0 { polar.sail(p.sail).0 } else { "" };
        Ok(serde_json::json!({ "speed": p.speed, "heel": p.heel, "sail": sail }).to_string())
    }

    pub fn plan(&mut self, request: &str) -> Result<String, String> {
        serde_json::to_string(&self.inner.plan(&parse(request)?)?).map_err(|e| e.to_string())
    }
}
