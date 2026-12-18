//! Yahoo Finance: daily close history, symbol search and fund profiles (TER and sectors).
//!
//! Requested from Rust (not from the webview) because Yahoo does not accept cross-origin requests.
//! A browser User-Agent is usually enough; if Yahoo answers 401/403/429 the cookie and «crumb» are
//! fetched and the request is repeated. Only HTTPS to the hosts in ALLOWED_HOSTS is ever requested,
//! redirects included.

use crate::error::{AppError, Result};
use reqwest::{redirect, Url};
use serde::Serialize;
use serde_json::Value;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tokio::sync::Mutex;

/// The only hosts this module talks to. `fc.yahoo.com` sets the cookie the crumb needs.
pub const ALLOWED_HOSTS: &[&str] = &["query2.finance.yahoo.com", "fc.yahoo.com"];

/// Largest response body accepted.
pub const MAX_RESPONSE_BYTES: usize = 20 * 1024 * 1024;

const UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36";
const SECS_DAY: i64 = 86_400;
const MAX_REDIRECTS: usize = 5;

pub struct Yahoo {
    client: reqwest::Client,
    crumb: Mutex<Option<String>>,
}

/// HTTPS to a host in ALLOWED_HOSTS.
pub fn is_allowed(u: &Url) -> bool {
    u.scheme() == "https" && ALLOWED_HOSTS.contains(&u.host_str().unwrap_or_default())
}

impl Default for Yahoo {
    fn default() -> Self {
        let policy = redirect::Policy::custom(|a| {
            if a.previous().len() >= MAX_REDIRECTS {
                a.error("too many redirects")
            } else if is_allowed(a.url()) {
                a.follow()
            } else {
                let msg = format!("redirect to a host that is not allowed: {}", a.url());
                a.error(msg)
            }
        });
        let client = reqwest::Client::builder()
            .user_agent(UA)
            .cookie_store(true)
            .timeout(Duration::from_secs(20))
            .redirect(policy)
            .build()
            .expect("HTTP client");
        Yahoo {
            client,
            crumb: Mutex::new(None),
        }
    }
}

/// Daily series: days (since 1970-01-01) and closes, in the line's currency.
#[derive(Serialize, Debug, PartialEq)]
pub struct History {
    pub d: Vec<i64>,
    pub v: Vec<f64>,
    pub currency: String,
}

#[derive(Serialize, Debug, PartialEq)]
pub struct Symbol {
    pub symbol: String,
    pub name: String,
    pub kind: String,
    pub exchange: String,
}

/// What a fund costs and what it holds, from quoteSummary.
#[derive(Serialize, Debug, PartialEq)]
pub struct Profile {
    /// Ongoing charges (TER) as a fraction; None when Yahoo does not publish it.
    pub ter: Option<f64>,
    /// Weight of each sector in the equity part, as Yahoo names them (`technology`…), fractions.
    pub sectors: Vec<(String, f64)>,
    /// Share of the fund in equity (the part the sectors describe); None when not published.
    pub equity: Option<f64>,
}

/// Percent-encodes a ticker for the URL (`EURUSD=X`, `^GSPC`...).
pub fn encode(s: &str) -> String {
    s.bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'.' | b'-' | b'_' => (b as char).to_string(),
            _ => format!("%{b:02X}"),
        })
        .collect()
}

/// /v8/finance/chart response → series. None when there is no data.
pub fn parse_history(json: &Value) -> Option<History> {
    let r = json.pointer("/chart/result/0")?;
    let currency = r
        .pointer("/meta/currency")
        .and_then(Value::as_str)
        .unwrap_or("EUR")
        .to_string();
    let offset = r.pointer("/meta/gmtoffset").and_then(Value::as_i64).unwrap_or(0);
    let ts = r.get("timestamp")?.as_array()?;
    let closes = r.pointer("/indicators/quote/0/close")?.as_array()?;
    let mut d: Vec<i64> = Vec::with_capacity(ts.len());
    let mut v: Vec<f64> = Vec::with_capacity(ts.len());
    for (t, c) in ts.iter().zip(closes) {
        let (Some(t), Some(c)) = (t.as_i64(), c.as_f64()) else {
            continue;
        };
        if !c.is_finite() || c <= 0.0 {
            continue;
        }
        // Day in the exchange's local time: a close at 23:00 UTC in Asia belongs to the next day.
        let day = (t + offset).div_euclid(SECS_DAY);
        match (d.last(), v.last_mut()) {
            // Repeated day: the last value wins.
            (Some(&last), Some(lv)) if last == day => *lv = c,
            _ => {
                d.push(day);
                v.push(c);
            }
        }
    }
    if d.is_empty() {
        return None;
    }
    Some(History { d, v, currency })
}

/// /v1/finance/search response → symbols.
pub fn parse_search(json: &Value) -> Vec<Symbol> {
    let text = |q: &Value, k: &str| q.get(k).and_then(Value::as_str).unwrap_or("").to_string();
    json.get("quotes")
        .and_then(Value::as_array)
        .map(|qs| {
            qs.iter()
                .filter(|q| q.get("symbol").and_then(Value::as_str).is_some())
                .map(|q| Symbol {
                    symbol: text(q, "symbol"),
                    name: {
                        let l = text(q, "longname");
                        if l.is_empty() {
                            text(q, "shortname")
                        } else {
                            l
                        }
                    },
                    kind: text(q, "quoteType"),
                    exchange: text(q, "exchDisp"),
                })
                .collect()
        })
        .unwrap_or_default()
}

/// A number of quoteSummary, which comes as `{ "raw": 0.0018, "fmt": "0.18%" }`.
fn raw(v: Option<&Value>) -> Option<f64> {
    v.and_then(|x| x.get("raw"))
        .and_then(Value::as_f64)
        .filter(|x| x.is_finite())
}

/// /v10/finance/quoteSummary response (modules fundProfile, topHoldings, defaultKeyStatistics) →
/// profile. None when it holds neither a TER nor sectors.
pub fn parse_profile(json: &Value) -> Option<Profile> {
    let r = json.pointer("/quoteSummary/result/0")?;
    let ter = raw(r.pointer("/fundProfile/feesExpensesInvestment/annualReportExpenseRatio"))
        .or_else(|| raw(r.pointer("/defaultKeyStatistics/annualReportExpenseRatio")))
        .filter(|t| *t > 0.0 && *t < 0.1); // 0 is how Yahoo often says it does not know
    let sectors: Vec<(String, f64)> = r
        .pointer("/topHoldings/sectorWeightings")
        .and_then(Value::as_array)
        .map(|list| {
            list.iter()
                .filter_map(Value::as_object)
                .flat_map(|o| o.iter())
                .filter_map(|(k, v)| raw(Some(v)).filter(|w| *w > 0.0).map(|w| (k.clone(), w)))
                .collect()
        })
        .unwrap_or_default();
    let equity = raw(r.pointer("/topHoldings/stockPosition")).filter(|e| (0.0..=1.5).contains(e));
    (ter.is_some() || !sectors.is_empty()).then_some(Profile { ter, sectors, equity })
}

pub fn profile_url(ticker: &str) -> String {
    format!(
        "https://query2.finance.yahoo.com/v10/finance/quoteSummary/{}?modules=fundProfile,topHoldings,defaultKeyStatistics",
        encode(ticker)
    )
}

pub fn history_url(ticker: &str, from: i64, now: i64) -> String {
    format!(
        "https://query2.finance.yahoo.com/v8/finance/chart/{}?period1={}&period2={}&interval=1d&includePrePost=false",
        encode(ticker),
        from.max(0) * SECS_DAY,
        now + SECS_DAY
    )
}

pub fn search_url(q: &str) -> String {
    format!(
        "https://query2.finance.yahoo.com/v1/finance/search?q={}&quotesCount=8&newsCount=0&listsCount=0",
        encode(q)
    )
}

impl Yahoo {
    async fn new_crumb(&self) -> Option<String> {
        // fc.yahoo.com sets the cookie (even when it answers 404); with it the crumb is requested.
        let _ = self.client.get("https://fc.yahoo.com").send().await;
        let r = self
            .client
            .get("https://query2.finance.yahoo.com/v1/test/getcrumb")
            .send()
            .await
            .ok()?;
        let t = r.text().await.ok()?;
        (!t.is_empty() && !t.contains('<')).then_some(t)
    }

    /// GET with a crumb retry. Ok(None) when Yahoo says it does not exist.
    async fn get(&self, url: &str) -> Result<Option<Value>> {
        for attempt in 0..2 {
            let mut u = url.to_string();
            if let Some(c) = self.crumb.lock().await.as_ref() {
                u.push_str(&format!("&crumb={}", encode(c)));
            }
            let parsed = Url::parse(&u).map_err(|e| AppError::Http(format!("Invalid URL {u}: {e}")))?;
            if !is_allowed(&parsed) {
                return Err(AppError::NotAllowed(u));
            }
            let mut r = self
                .client
                .get(parsed)
                .send()
                .await
                .map_err(|e| AppError::Offline(e.to_string()))?;
            let status = r.status().as_u16();
            if matches!(status, 401 | 403 | 429) && attempt == 0 {
                *self.crumb.lock().await = self.new_crumb().await;
                continue;
            }
            if matches!(status, 400 | 404 | 422) {
                return Ok(None);
            }
            if !r.status().is_success() {
                return Err(AppError::Http(format!("Yahoo answered {status}")));
            }
            let mut body = Vec::new();
            while let Some(chunk) = r.chunk().await? {
                body.extend_from_slice(&chunk);
                if body.len() > MAX_RESPONSE_BYTES {
                    return Err(AppError::Http("Yahoo response too large".into()));
                }
            }
            return serde_json::from_slice(&body)
                .map(Some)
                .map_err(|e| AppError::Http(format!("Unreadable Yahoo response: {e}")));
        }
        Err(AppError::RateLimited)
    }
}

fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

/// Daily closes from day `from` (days since 1970) to today.
#[tauri::command]
pub async fn yahoo_history(
    state: tauri::State<'_, Yahoo>,
    ticker: String,
    from: i64,
) -> Result<Option<History>> {
    let url = history_url(&ticker, from, now());
    Ok(state.get(&url).await?.as_ref().and_then(parse_history))
}

#[tauri::command]
pub async fn yahoo_search(state: tauri::State<'_, Yahoo>, q: String) -> Result<Vec<Symbol>> {
    Ok(state
        .get(&search_url(&q))
        .await?
        .as_ref()
        .map(parse_search)
        .unwrap_or_default())
}

/// TER and sectors of a fund or ETF.
#[tauri::command]
pub async fn yahoo_profile(state: tauri::State<'_, Yahoo>, ticker: String) -> Result<Option<Profile>> {
    Ok(state
        .get(&profile_url(&ticker))
        .await?
        .as_ref()
        .and_then(parse_profile))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn parses_history_with_gaps_and_repeats() {
        let j = json!({"chart": {"result": [{
            "meta": {"currency": "USD", "gmtoffset": 3600},
            "timestamp": [1735718400, 1735804800, 1735804900, 1735891200],
            "indicators": {"quote": [{"close": [10.5, null, 11.0, 12.0]}]}
        }]}});
        let h = parse_history(&j).unwrap();
        assert_eq!(h.currency, "USD");
        assert_eq!(h.d, vec![20089, 20090, 20091]);
        assert_eq!(h.v, vec![10.5, 11.0, 12.0]);
    }

    #[test]
    fn empty_history_is_none() {
        let j = json!({"chart": {"result": [{"meta": {}, "indicators": {"quote": [{}]}}]}});
        assert!(parse_history(&j).is_none());
        assert!(parse_history(&json!({"chart": {"result": null, "error": {"code": "Not Found"}}})).is_none());
    }

    #[test]
    fn parses_search() {
        let j = json!({"quotes": [
            {"symbol": "0P00000WLG.F", "longname": "Vanguard Global Stock", "quoteType": "MUTUALFUND", "exchDisp": "Frankfurt"},
            {"shortname": "no symbol"}
        ]});
        let s = parse_search(&j);
        assert_eq!(s.len(), 1);
        assert_eq!(s[0].symbol, "0P00000WLG.F");
        assert_eq!(s[0].name, "Vanguard Global Stock");
    }

    #[test]
    fn parses_profile() {
        let j = json!({"quoteSummary": {"result": [{
            "fundProfile": {"feesExpensesInvestment": {"annualReportExpenseRatio": {"raw": 0.0018, "fmt": "0.18%"}}},
            "topHoldings": {"stockPosition": {"raw": 0.98}, "sectorWeightings": [
                {"technology": {"raw": 0.32, "fmt": "32%"}},
                {"realestate": {"raw": 0.0, "fmt": "0%"}},
                {"healthcare": {"raw": 0.09}}
            ]}
        }]}});
        let p = parse_profile(&j).unwrap();
        assert_eq!(p.ter, Some(0.0018));
        assert_eq!(
            p.sectors,
            vec![("technology".into(), 0.32), ("healthcare".into(), 0.09)]
        );
        assert_eq!(p.equity, Some(0.98));
        // The TER of an ETF can come in the key statistics; an absurd one is ignored.
        let etf = json!({"quoteSummary": {"result": [{"defaultKeyStatistics": {"annualReportExpenseRatio": {"raw": 0.0012}}}]}});
        assert_eq!(parse_profile(&etf).unwrap().ter, Some(0.0012));
        // A TER of 0 is Yahoo not knowing it.
        let zero = json!({"quoteSummary": {"result": [{"defaultKeyStatistics": {"annualReportExpenseRatio": {"raw": 0.0}}}]}});
        assert!(parse_profile(&zero).is_none());
        let bad = json!({"quoteSummary": {"result": [{"fundProfile": {"feesExpensesInvestment": {"annualReportExpenseRatio": {"raw": 1.8}}}}]}});
        assert!(parse_profile(&bad).is_none());
        assert!(parse_profile(&json!({"quoteSummary": {"result": null}})).is_none());
    }

    #[test]
    fn encodes_tickers() {
        assert_eq!(encode("EURUSD=X"), "EURUSD%3DX");
        assert_eq!(encode("^GSPC"), "%5EGSPC");
        assert_eq!(encode("0P00000WLG.F"), "0P00000WLG.F");
        assert_eq!(encode("a/../b?x"), "a%2F..%2Fb%3Fx");
    }

    #[test]
    fn urls_stay_on_allowed_hosts() {
        let u = |s: &str| Url::parse(s).unwrap();
        assert!(is_allowed(&u(&history_url("EURUSD=X", 20000, 1_735_000_000))));
        assert!(is_allowed(&u(&search_url("IE00B03HD191"))));
        assert!(is_allowed(&u(&profile_url("0P00000WLG.F"))));
        assert!(history_url("x", -5, 0).contains("period1=0&"));
        assert!(!is_allowed(&u("http://query2.finance.yahoo.com/")));
        assert!(!is_allowed(&u("https://evil.example/")));
        assert!(!is_allowed(&u("https://query2.finance.yahoo.com.evil.example/")));
    }
}
