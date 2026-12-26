//! Schnittstelle zum Browser: Daten hineingeben, Anfrage und Antwort als JSON.
use crate::{chart, forecast, polar::Polar, route};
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

    pub fn plan(&mut self, request: &str) -> Result<String, String> {
        serde_json::to_string(&self.inner.plan(&parse(request)?)?).map_err(|e| e.to_string())
    }
}
