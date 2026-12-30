// Only load known multilingual weights. A project cannot select a model or a URL.
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
    time::Duration,
};

const BASE: (&str, u64, &str) = (
    "ggml-base.bin",
    147951465,
    "60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe",
);
const MEDIUM: (&str, u64, &str) = (
    "ggml-medium.bin",
    1533763059,
    "6c14d5adee5f86394037b4e4e8b59f1673b6cee10e3cf0b11bbdbee79c156208",
);
const URL: &str = "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.bin";

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn directory() -> Result<PathBuf, String> {
    Ok(dirs::data_local_dir()
        .ok_or("Cannot find the user data folder")?
        .join("com.sonnyproto.mitty/models"))
}

fn verified(path: &Path, size: u64, expected: &str) -> bool {
    if !path
        .symlink_metadata()
        .is_ok_and(|meta| meta.is_file() && meta.len() == size)
    {
        return false;
    }
    let Ok(mut file) = fs::File::open(path) else {
        return false;
    };
    let mut hash = Sha256::new();
    let mut buffer = vec![0; 128 * 1024];
    loop {
        match file.read(&mut buffer) {
            Ok(0) => return hex(&hash.finalize()) == expected,
            Ok(n) => hash.update(&buffer[..n]),
            Err(_) => return false,
        }
    }
}

fn installed(dir: &Path) -> Option<PathBuf> {
    let mut folders = vec![dir.to_owned()];
    if let Some(home) = dirs::home_dir() {
        folders.push(home.join(".cache/whisper"));
        folders.push(home.join(".cache/hyperframes/whisper/models"));
    }
    for (name, size, hash) in [BASE, MEDIUM] {
        for folder in &folders {
            let file = folder.join(name);
            if verified(&file, size, hash) {
                return Some(file);
            }
        }
    }
    None
}

pub(super) async fn resolve(download: bool) -> Result<Option<PathBuf>, String> {
    let dir = directory()?;
    let search = dir.clone();
    if let Some(path) = tokio::task::spawn_blocking(move || installed(&search))
        .await
        .map_err(|e| e.to_string())?
    {
        return Ok(Some(path));
    }
    if !download {
        return Ok(None);
    }
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let mut file = tempfile::NamedTempFile::new_in(&dir).map_err(|e| e.to_string())?;
    let mut response = reqwest::Client::builder()
        .https_only(true)
        .timeout(Duration::from_secs(600))
        .build()
        .map_err(|e| e.to_string())?
        .get(URL)
        .send()
        .await
        .and_then(|res| res.error_for_status())
        .map_err(|e| format!("Whisper model download failed: {}", e.without_url()))?;
    let mut hash = Sha256::new();
    let mut size = 0;
    while let Some(bytes) = response
        .chunk()
        .await
        .map_err(|e| e.without_url().to_string())?
    {
        size += bytes.len() as u64;
        if size > BASE.1 {
            return Err("Unexpected Whisper model size".into());
        }
        hash.update(&bytes);
        file.write_all(&bytes).map_err(|e| e.to_string())?;
    }
    if size != BASE.1 || hex(&hash.finalize()) != BASE.2 {
        return Err("Whisper model did not pass verification. Retry the download.".into());
    }
    let destination = dir.join(BASE.0);
    file.persist(&destination).map_err(|e| e.to_string())?;
    Ok(Some(destination))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rejects_corrupt_files_including_matching_sizes() {
        let file = tempfile::NamedTempFile::new().unwrap();
        fs::write(file.path(), "abc").unwrap();
        let digest = hex(&Sha256::digest(b"abc"));
        assert!(verified(file.path(), 3, &digest));
        assert!(!verified(file.path(), 2, &digest));
        fs::write(file.path(), "abd").unwrap();
        assert!(!verified(file.path(), 3, &digest));
    }
}
