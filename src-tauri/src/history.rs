//! Shiller's monthly data for the FIRE simulation, downloaded on request from the FIRE tab.
//!
//! One fixed URL (HISTORY_URL in src/lib/history.ts, a test checks they match): the frontend
//! cannot choose what is fetched. HTTPS only, no redirects, a size limit and a timeout; the text
//! is parsed and checked in TypeScript before anything uses it.

use crate::error::{AppError, Result};
use reqwest::{redirect, Url};
use std::time::Duration;

pub const HISTORY_URL: &str = "https://raw.githubusercontent.com/datasets/s-and-p-500/main/data/data.csv";
pub const HISTORY_HOST: &str = "raw.githubusercontent.com";
/// The file is about 125 kB.
pub const MAX_HISTORY_BYTES: usize = 5 * 1024 * 1024;

/// HTTPS to HISTORY_HOST.
pub fn is_allowed(u: &Url) -> bool {
    u.scheme() == "https" && u.host_str() == Some(HISTORY_HOST)
}

#[tauri::command]
pub async fn history_csv() -> Result<String> {
    let url = Url::parse(HISTORY_URL).map_err(|e| AppError::Http(e.to_string()))?;
    if !is_allowed(&url) {
        return Err(AppError::NotAllowed(HISTORY_URL.into()));
    }
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(20))
        .redirect(redirect::Policy::none())
        .build()?;
    let mut r = client
        .get(url)
        .send()
        .await
        .map_err(|e| AppError::Offline(e.to_string()))?;
    if !r.status().is_success() {
        return Err(AppError::Http(format!("GitHub answered {}", r.status().as_u16())));
    }
    let mut body = Vec::new();
    while let Some(chunk) = r.chunk().await? {
        body.extend_from_slice(&chunk);
        if body.len() > MAX_HISTORY_BYTES {
            return Err(AppError::Http("Historical data too large".into()));
        }
    }
    String::from_utf8(body).map_err(|_| AppError::Http("Historical data is not text".into()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_fixed_https_url() {
        assert!(is_allowed(&Url::parse(HISTORY_URL).unwrap()));
        let u = |s: &str| Url::parse(s).unwrap();
        assert!(!is_allowed(&u("http://raw.githubusercontent.com/x")));
        assert!(!is_allowed(&u(
            "https://raw.githubusercontent.com.evil.example/x"
        )));
        assert!(!is_allowed(&u("https://example.com/data.csv")));
    }
}
