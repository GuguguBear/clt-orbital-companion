//! Explicit, user-triggered GitHub release check (`clt-backend --check-update`).
//!
//! This is the only code path that contacts GitHub. It runs only for the
//! dedicated CLI flag and never during normal startup or telemetry.

use std::time::Duration;

use serde_json::Value;

use crate::version::APP_VERSION;

pub const RELEASES_URL: &str = "https://github.com/GuguguBear/clt-orbital-companion/releases/latest";
const API_URL: &str = "https://api.github.com/repos/GuguguBear/clt-orbital-companion/releases/latest";

fn version_parts(value: &str) -> Option<Vec<u64>> {
    let trimmed = value.trim().trim_start_matches(['v', 'V']);
    let mut parts = Vec::new();
    for part in trimmed.split('.') {
        let digits: String = part.chars().take_while(|c| c.is_ascii_digit()).collect();
        if digits.is_empty() {
            return None;
        }
        parts.push(digits.parse().ok()?);
    }
    if parts.is_empty() {
        return None;
    }
    while parts.len() < 3 {
        parts.push(0);
    }
    Some(parts)
}

pub fn is_newer(candidate: &str, current: &str) -> bool {
    let Some(candidate) = version_parts(candidate) else {
        return false;
    };
    let Some(current) = version_parts(current) else {
        return false;
    };
    let length = candidate.len().max(current.len());
    for index in 0..length {
        let left = candidate.get(index).copied().unwrap_or(0);
        let right = current.get(index).copied().unwrap_or(0);
        if left != right {
            return left > right;
        }
    }
    false
}

pub struct ReleaseInfo {
    pub version: String,
    pub url: String,
    pub published_at: String,
    pub notes: String,
}

pub fn parse_release(value: &Value) -> Result<ReleaseInfo, String> {
    let version = value
        .get("tag_name")
        .and_then(Value::as_str)
        .map(|tag| tag.trim().trim_start_matches(['v', 'V']).to_owned())
        .filter(|tag| !tag.is_empty())
        .ok_or_else(|| "GitHub release response has no tag_name".to_owned())?;
    let url = value
        .get("html_url")
        .and_then(Value::as_str)
        .unwrap_or(RELEASES_URL)
        .to_owned();
    let published_at = value
        .get("published_at")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_owned();
    let notes: String = value
        .get("body")
        .and_then(Value::as_str)
        .unwrap_or("")
        .chars()
        .take(800)
        .collect();
    Ok(ReleaseInfo {
        version,
        url,
        published_at,
        notes,
    })
}

pub async fn check_for_update() -> Result<Option<ReleaseInfo>, String> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(12))
        .user_agent(format!("clt-backend/{APP_VERSION}"))
        .build()
        .map_err(|error| format!("could not build the update-check HTTP client: {error}"))?;
    let response = client
        .get(API_URL)
        .header("accept", "application/vnd.github+json")
        .send()
        .await
        .map_err(|error| format!("GitHub release check failed: {error}"))?;
    if response.status().as_u16() == 404 {
        return Ok(None);
    }
    if !response.status().is_success() {
        return Err(format!("GitHub release check returned HTTP {}", response.status().as_u16()));
    }
    let value: Value = response
        .json()
        .await
        .map_err(|error| format!("GitHub release response was not valid JSON: {error}"))?;
    parse_release(&value).map(Some)
}

/// Print the result for `clt-backend --check-update`. Returns an error only
/// for a transport/API failure; "no published release" and "already current"
/// are successful, informative results.
pub async fn print_check() -> anyhow::Result<()> {
    println!("clt-backend {APP_VERSION}");
    match check_for_update().await {
        Ok(Some(release)) => {
            if is_newer(&release.version, APP_VERSION) {
                println!("Update available: v{} (current v{APP_VERSION})", release.version);
            } else {
                println!("No newer release found (latest published v{}).", release.version);
            }
            if !release.published_at.is_empty() {
                println!("Published: {}", release.published_at);
            }
            println!("Release page: {}", release.url);
            if !release.notes.trim().is_empty() {
                println!("\n{}", release.notes.trim());
            }
            Ok(())
        }
        Ok(None) => {
            println!("No published GitHub release was found for GuguguBear/clt-orbital-companion.");
            println!("Release page: {RELEASES_URL}");
            Ok(())
        }
        Err(error) => Err(anyhow::anyhow!(error)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn semver_comparison_handles_prefixes_and_missing_segments() {
        assert!(is_newer("v3.0.0", "2.6.0"));
        assert!(is_newer("3.0", "2.9.9"));
        assert!(!is_newer("2.6.0", "2.6.0"));
        assert!(!is_newer("2.5.9", "2.6.0"));
        assert!(!is_newer("not-a-version", "2.6.0"));
    }

    #[test]
    fn release_payload_is_trimmed_and_bounded() {
        let payload = serde_json::json!({
            "tag_name": "v3.0.0",
            "html_url": "https://example.invalid/release",
            "published_at": "2027-01-01T00:00:00Z",
            "body": "x".repeat(1200)
        });
        let release = parse_release(&payload).unwrap();
        assert_eq!(release.version, "3.0.0");
        assert_eq!(release.url, "https://example.invalid/release");
        assert_eq!(release.notes.chars().count(), 800);
        assert!(parse_release(&serde_json::json!({})).is_err());
    }
}
