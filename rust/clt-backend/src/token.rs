use std::fs;
use std::io;
use std::path::Path;

use sha2::{Digest, Sha256};
use subtle::ConstantTimeEq;

/// Read a shared token file, returning None when it does not exist.
pub fn read(path: &Path) -> io::Result<Option<String>> {
    match fs::read_to_string(path) {
        Ok(text) => Ok(Some(text.trim().to_owned()).filter(|value| !value.is_empty())),
        Err(err) if err.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(err) => Err(err),
    }
}

/// Read an existing token or create the same 48-hex-character format used by
/// the previous Node launcher. The token is never printed by this module.
pub fn read_or_create(path: &Path) -> io::Result<String> {
    if let Some(existing) = read(path)? {
        return Ok(existing);
    }
    let mut bytes = [0u8; 24];
    getrandom::fill(&mut bytes).map_err(|err| io::Error::other(err.to_string()))?;
    let token = hex::encode(bytes);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|err| io::Error::new(err.kind(), format!("create token directory {}: {err}", parent.display())))?;
    }
    fs::write(path, format!("{token}\n"))
        .map_err(|err| io::Error::new(err.kind(), format!("create token file {}: {err}", path.display())))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(path, fs::Permissions::from_mode(0o600));
    }
    Ok(token)
}

/// Constant-time comparison over SHA-256 digests, matching the previous
/// server's authentication semantics without leaking token length.
pub fn constant_time_eq(provided: &str, expected: &str) -> bool {
    if expected.is_empty() {
        return true;
    }
    let a = Sha256::digest(provided.as_bytes());
    let b = Sha256::digest(expected.as_bytes());
    a.ct_eq(&b).into()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn token_round_trip_and_compare() {
        // Keep test scratch space under Cargo's target directory. Some managed
        // Windows test environments allow workspace writes but deny creation of
        // nested directories directly under the shared user TEMP folder.
        let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("target")
            .join(format!("test-token-{}", uuid::Uuid::new_v4()));
        let path = dir.join(".token");
        let token = read_or_create(&path)
            .unwrap_or_else(|err| panic!("failed to create token at {}: {err}", path.display()));
        assert_eq!(token.len(), 48);
        assert_eq!(read(&path).unwrap().as_deref(), Some(token.as_str()));
        assert_eq!(read_or_create(&path).unwrap(), token);
        assert!(constant_time_eq(&token, &token));
        assert!(!constant_time_eq("wrong", &token));
        assert!(constant_time_eq("anything", ""));
        let _ = fs::remove_dir_all(dir);
    }
}
