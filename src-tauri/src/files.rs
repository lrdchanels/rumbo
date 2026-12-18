//! Files the user chooses. Dialogs open here, in Rust, so the webview never passes a path and
//! cannot read or write anything the user did not pick.

use crate::error::{AppError, Result};
use serde::Deserialize;
use std::io::{Read, Write};
use tauri::ipc::Response;
use tauri::AppHandle;
use tauri_plugin_dialog::{DialogExt, FilePath};
use tauri_plugin_fs::{FsExt, OpenOptions};

/// Largest file the app reads into memory.
pub const MAX_FILE_BYTES: u64 = 100 * 1024 * 1024;

/// A file-type filter for the dialog: `{ name: "CSV", extensions: ["csv"] }`.
#[derive(Deserialize, Debug, Clone)]
pub struct Filter {
    pub name: String,
    pub extensions: Vec<String>,
}

fn exts(f: &Filter) -> Vec<&str> {
    f.extensions.iter().map(String::as_str).collect()
}

fn io_error(action: &'static str, f: &FilePath, source: std::io::Error) -> AppError {
    AppError::Io {
        action,
        path: f.to_string(),
        source,
    }
}

/// Reads everything from `r`, failing with NotAllowed when it is larger than `max`. Reading (not
/// asking the size first) also works for Android content URIs, which have no metadata.
pub fn read_limited(mut r: impl Read, max: u64, what: &str) -> Result<Vec<u8>> {
    let mut bytes = Vec::new();
    r.by_ref()
        .take(max + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| AppError::Tauri(format!("Cannot read {what}: {e}")))?;
    if bytes.len() as u64 > max {
        return Err(AppError::NotAllowed(format!(
            "{what} is too large (max {max} bytes)"
        )));
    }
    Ok(bytes)
}

/// Reads a file the user picked: a path on desktop, a content:// URI on Android.
fn read_picked(app: &AppHandle, f: &FilePath) -> Result<Vec<u8>> {
    let mut opts = OpenOptions::new();
    opts.read(true);
    let file = app
        .fs()
        .open(f.clone(), opts)
        .map_err(|e| io_error("Cannot read", f, e))?;
    read_limited(file, MAX_FILE_BYTES, &f.to_string())
}

/// Decodes %XX escapes (invalid ones are kept as they are).
pub fn percent_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        let hex = |c: u8| (c as char).to_digit(16);
        if b[i] == b'%' && i + 2 < b.len() {
            if let (Some(h), Some(l)) = (hex(b[i + 1]), hex(b[i + 2])) {
                out.push((h * 16 + l) as u8);
                i += 3;
                continue;
            }
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// File name of a picked file. A content:// URI usually ends in an encoded document id such as
/// `primary%3ADownload%2Fextracto.xls`: its last part after `/` or `:` once decoded.
pub fn file_name(f: &FilePath) -> String {
    match f {
        FilePath::Path(p) => p
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default(),
        FilePath::Url(u) => {
            let last = u.path().rsplit('/').next().unwrap_or_default();
            let decoded = percent_decode(last);
            decoded.rsplit(['/', ':']).next().unwrap_or_default().to_string()
        }
    }
}

/// Picked files → one binary buffer, decoded by src/lib/pack.ts:
/// u32 count, then per file: u32 name length, UTF-8 name, u32 data length, data (all little endian).
/// Raw bytes avoid serialising contents as a JSON array of numbers (~4× larger and slow to parse).
pub fn pack(files: &[(String, Vec<u8>)]) -> Vec<u8> {
    let size = 4 + files.iter().map(|(n, b)| 8 + n.len() + b.len()).sum::<usize>();
    let mut out = Vec::with_capacity(size);
    out.extend_from_slice(&(files.len() as u32).to_le_bytes());
    for (name, bytes) in files {
        out.extend_from_slice(&(name.len() as u32).to_le_bytes());
        out.extend_from_slice(name.as_bytes());
        out.extend_from_slice(&(bytes.len() as u32).to_le_bytes());
        out.extend_from_slice(bytes);
    }
    out
}

/// Dialog to choose one or more files → their names and contents, packed (empty if cancelled).
#[tauri::command]
pub async fn pick_files(
    app: AppHandle,
    title: Option<String>,
    filters: Vec<Filter>,
    multiple: bool,
) -> Result<Response> {
    let mut d = app.dialog().file();
    if let Some(t) = title {
        d = d.set_title(t);
    }
    for f in &filters {
        d = d.add_filter(&f.name, &exts(f));
    }
    let picked = if multiple {
        d.blocking_pick_files().unwrap_or_default()
    } else {
        d.blocking_pick_file().into_iter().collect()
    };
    let files = picked
        .iter()
        .map(|f| Ok((file_name(f), read_picked(&app, f)?)))
        .collect::<Result<Vec<_>>>()?;
    Ok(Response::new(pack(&files)))
}

/// Dialog to open a text file → its contents, or None if cancelled.
#[tauri::command]
pub async fn open_text(app: AppHandle, filter: Filter) -> Result<Option<String>> {
    let Some(f) = app
        .dialog()
        .file()
        .add_filter(&filter.name, &exts(&filter))
        .blocking_pick_file()
    else {
        return Ok(None);
    };
    let bytes = read_picked(&app, &f)?;
    String::from_utf8(bytes)
        .map(Some)
        .map_err(|e| AppError::Tauri(format!("{f} is not UTF-8 text: {e}")))
}

/// Save dialog and write of `bytes` → the chosen path, or None if cancelled.
fn save_chosen(app: &AppHandle, file_name: String, filter: &Filter, bytes: &[u8]) -> Result<Option<String>> {
    let Some(f) = app
        .dialog()
        .file()
        .set_file_name(file_name)
        .add_filter(&filter.name, &exts(filter))
        .blocking_save_file()
    else {
        return Ok(None);
    };
    let mut opts = OpenOptions::new();
    opts.write(true).create(true).truncate(true);
    let mut file = app
        .fs()
        .open(f.clone(), opts)
        .map_err(|e| io_error("Cannot write", &f, e))?;
    file.write_all(bytes)
        .and_then(|()| file.sync_all())
        .map_err(|e| io_error("Cannot write", &f, e))?;
    Ok(Some(f.to_string()))
}

/// Save dialog and write of a text → the chosen path, or None if cancelled.
#[tauri::command]
pub async fn save_as(
    app: AppHandle,
    file_name: String,
    contents: String,
    filter: Filter,
) -> Result<Option<String>> {
    save_chosen(&app, file_name, &filter, contents.as_bytes())
}

/// File name and filter of a `save_bytes` call, from its headers: `x-file-name` (percent-encoded),
/// `x-filter-name` and `x-filter-ext` (extensions separated by commas).
pub fn save_headers(header: impl Fn(&str) -> Option<String>) -> Result<(String, Filter)> {
    let get = |k: &str| header(k).ok_or_else(|| AppError::NotAllowed(format!("missing header {k}")));
    let name = percent_decode(&get("x-file-name")?);
    let filter = Filter {
        name: percent_decode(&get("x-filter-name")?),
        extensions: get("x-filter-ext")?
            .split(',')
            .map(str::trim)
            .filter(|e| !e.is_empty())
            .map(String::from)
            .collect(),
    };
    if name.is_empty() || filter.extensions.is_empty() {
        return Err(AppError::NotAllowed("empty file name or filter".into()));
    }
    Ok((name, filter))
}

/// Save dialog and write of the raw request body (a PDF…), so bytes do not cross the IPC as a JSON
/// array of numbers. The name and filter travel in headers (`save_headers`).
#[tauri::command]
pub async fn save_bytes(app: AppHandle, request: tauri::ipc::Request<'_>) -> Result<Option<String>> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err(AppError::NotAllowed("save_bytes expects a raw body".into()));
    };
    let headers = request.headers();
    let (name, filter) = save_headers(|k| headers.get(k).and_then(|v| v.to_str().ok()).map(String::from))?;
    save_chosen(&app, name, &filter, bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn packs_names_and_contents() {
        assert_eq!(pack(&[]), vec![0, 0, 0, 0]);
        let out = pack(&[("añ.csv".into(), vec![1, 2]), ("b".into(), vec![])]);
        let mut want = vec![2, 0, 0, 0, 7, 0, 0, 0];
        want.extend_from_slice("añ.csv".as_bytes());
        want.extend_from_slice(&[2, 0, 0, 0, 1, 2, 1, 0, 0, 0, b'b', 0, 0, 0, 0]);
        assert_eq!(out, want);
    }

    #[test]
    fn reads_save_headers() {
        let h = |k: &str| {
            match k {
                "x-file-name" => Some("Rumbo-resumen-2026%20(a%C3%B1o).pdf"),
                "x-filter-name" => Some("PDF"),
                "x-filter-ext" => Some("pdf, "),
                _ => None,
            }
            .map(String::from)
        };
        let (name, filter) = save_headers(h).unwrap();
        assert_eq!(name, "Rumbo-resumen-2026 (año).pdf");
        assert_eq!(filter.name, "PDF");
        assert_eq!(filter.extensions, vec!["pdf"]);
        assert!(save_headers(|_| None).is_err());
        assert!(save_headers(|k| (k != "x-filter-ext").then(|| "x".to_string())).is_err());
        assert!(save_headers(|k| Some(if k == "x-filter-ext" { "" } else { "x" }.to_string())).is_err());
    }

    #[test]
    fn refuses_files_over_the_limit() {
        assert_eq!(read_limited(&[7u8; 10][..], 10, "x").unwrap().len(), 10);
        assert!(matches!(
            read_limited(&[0u8; 10][..], 9, "x"),
            Err(AppError::NotAllowed(_))
        ));
    }

    #[test]
    fn names_paths_and_content_uris() {
        let path = FilePath::Path(std::path::PathBuf::from("dir").join("extracto.xls"));
        assert_eq!(file_name(&path), "extracto.xls");
        let uri = |s: &str| FilePath::Url(s.parse().unwrap());
        assert_eq!(
            file_name(&uri("content://com.android.externalstorage.documents/document/primary%3ADownload%2Fextracto%20(1).xls")),
            "extracto (1).xls"
        );
        assert_eq!(
            file_name(&uri(
                "content://com.android.providers.downloads.documents/document/msf%3A1000"
            )),
            "1000"
        );
        assert_eq!(percent_decode("a%2Fb%zz%4"), "a/b%zz%4");
        assert_eq!(percent_decode("a%C3%B1"), "añ");
    }
}
