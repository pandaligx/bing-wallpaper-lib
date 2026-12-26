use crate::{diagnostics, paths};
use anyhow::{Context, Result};
use chrono::{DateTime, Utc};
use fs2::FileExt;
use reqwest::{Client, Response, StatusCode, Url, header::RETRY_AFTER};
use std::{fs, io::ErrorKind, path::Path};

#[derive(Debug)]
pub struct Limited(pub i64);
impl std::fmt::Display for Limited {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("GitCode 请求限流，稍后自动重试")
    }
}
impl std::error::Error for Limited {}

pub fn timestamp(path: &Path) -> Result<i64> {
    match fs::read_to_string(path) {
        Ok(value) => Ok(value.trim().parse().unwrap_or_default()),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(0),
        Err(e) => Err(e.into()),
    }
}

fn retry_at(value: Option<&str>, now: i64, previous: i64) -> i64 {
    let seconds = value.and_then(|v| v.parse::<u32>().ok()).map(i64::from);
    let date = value.and_then(|v| DateTime::parse_from_rfc2822(v).ok());
    seconds
        .map(|s| now.saturating_add(s))
        .or_else(|| date.map(|d| d.timestamp()))
        .unwrap_or_else(|| {
            // Repeated anonymous throttling gets the archive's four-hour cadence.
            now + if previous > 0 && now.saturating_sub(previous) < 86_400 {
                14_400
            } else {
                1800
            }
        })
        .max(now + 60)
}

pub async fn get(client: &Client, url: Url) -> Result<Response> {
    if url.host_str() != Some("api.gitcode.com") {
        return Ok(client.get(url).send().await?.error_for_status()?);
    }
    let path = paths::cache_file()?.with_file_name("gitcode-api-retry-at");
    get_api(client, url, &path, diagnostics::record).await
}

async fn get_api(
    client: &Client,
    url: Url,
    path: &Path,
    report: impl FnOnce(&str),
) -> Result<Response> {
    // The archive and release checks share this anonymous API quota.
    static API: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    let _guard = API.lock().await;
    let now = Utc::now().timestamp();
    let until = timestamp(path)?;
    if until > now {
        return Err(Limited(until).into());
    }
    let response = client.get(url).send().await?;
    if response.status() != StatusCode::TOO_MANY_REQUESTS {
        return Ok(response.error_for_status()?);
    }
    let now = Utc::now().timestamp();
    let next = retry_at(
        response
            .headers()
            .get(RETRY_AFTER)
            .and_then(|v| v.to_str().ok()),
        now,
        until,
    );
    let file = fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(path.with_extension("lock"))
        .context("打开 GitCode 限流记录")?;
    file.lock_exclusive()?;
    let existing = timestamp(path)?;
    let next = next.max(existing);
    paths::write_atomic(path, next.to_string().as_bytes())?;
    if existing <= now {
        report(&format!(
            "GitCode HTTP 429，保留本地归档，{} 后可重试",
            DateTime::from_timestamp(next, 0)
                .unwrap_or_default()
                .with_timezone(&chrono::Local)
                .to_rfc3339_opts(chrono::SecondsFormat::Secs, false)
        ));
    }
    Err(Limited(next).into())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn a_429_survives_a_new_client_and_permits_fetching_after_expiry() {
        use std::io::{Read, Write};
        let directory = tempfile::tempdir().unwrap();
        let retry = directory.path().join("retry-at");
        let server = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = Url::parse(&format!("http://{}/archive", server.local_addr().unwrap())).unwrap();
        let serve = std::thread::spawn(move || {
            for status in ["429 Too Many Requests\r\nRetry-After: 120", "200 OK"] {
                let mut socket = server.accept().unwrap().0;
                let mut request = [0; 1024];
                assert!(socket.read(&mut request).unwrap() > 0);
                write!(
                    socket,
                    "HTTP/1.1 {status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n"
                )
                .unwrap();
            }
        });
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            let mut reports = Vec::new();
            for _ in 0..3 {
                assert!(
                    get_api(&Client::new(), url.clone(), &retry, |message| reports
                        .push(message.to_owned()))
                    .await
                    .unwrap_err()
                    .is::<Limited>()
                );
            }
            assert_eq!(reports.len(), 1);
            assert!(timestamp(&retry).unwrap() >= Utc::now().timestamp() + 118);
            fs::write(&retry, "0").unwrap();
            assert!(
                get_api(&Client::new(), url, &retry, |_| panic!(
                    "Successful response logged as limited"
                ))
                .await
                .unwrap()
                .status()
                .is_success()
            );
        });
        serve.join().unwrap();
    }
    #[test]
    fn honors_seconds_dates_and_missing_retry_after() {
        let now = 1_800_000_000;
        assert_eq!(retry_at(Some("7200"), now, now - 60), now + 7200);
        let header = DateTime::from_timestamp(now + 3600, 0)
            .unwrap()
            .to_rfc2822();
        assert_eq!(retry_at(Some(&header), now, 0), now + 3600);
        assert_eq!(retry_at(Some("0"), now, 0), now + 60);
        assert_eq!(retry_at(None, now, 0), now + 1800);
        assert_eq!(retry_at(None, now, now - 60), now + 14_400);
        assert_eq!(retry_at(None, now, now - 86_401), now + 1800);
    }
}
