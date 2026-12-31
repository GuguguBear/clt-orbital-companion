/// Origin policy shared by the companion and AI Bridge. A file:// wallpaper
/// presents Origin: null; only local loopback dev pages are otherwise trusted.
pub fn is_trusted(origin: Option<&str>) -> bool {
    let Some(origin) = origin else { return true };
    if origin.is_empty() || origin == "null" || origin.starts_with("file://") {
        return true;
    }
    let Ok(url) = url::Url::parse(origin) else { return false };
    if !matches!(url.scheme(), "http" | "https") {
        return false;
    }
    matches!(url.host_str(), Some("localhost") | Some("127.0.0.1") | Some("::1") | Some("[::1]"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn origin_policy_is_loopback_only() {
        assert!(is_trusted(None));
        assert!(is_trusted(Some("null")));
        assert!(is_trusted(Some("file:///C:/wallpaper/index.html")));
        assert!(is_trusted(Some("http://localhost:5173")));
        assert!(is_trusted(Some("http://127.0.0.1:8080")));
        assert!(is_trusted(Some("http://[::1]:8080")));
        assert!(!is_trusted(Some("https://untrusted.example")));
        assert!(!is_trusted(Some("http://192.168.1.20:8080")));
        assert!(!is_trusted(Some("not a url")));
    }
}

