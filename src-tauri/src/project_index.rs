use serde::Serialize;
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    path::{Path, PathBuf},
};

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectIndexResult {
    pub project_root: String,
    pub status: String,
    pub scanned_files: usize,
    pub excluded_entries: usize,
    pub languages: Vec<String>,
    pub terms: Vec<String>,
    pub project_summary: String,
    pub architecture_summary: String,
    pub index_updated_at: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalGgufModel {
    pub id: String,
    pub path: String,
    pub name: String,
    pub size_bytes: u64,
    pub quantization: Option<String>,
    pub provider: &'static str,
}

fn default_excluded() -> BTreeSet<String> {
    [
        ".git",
        "node_modules",
        ".venv",
        "venv",
        "dist",
        "build",
        "target",
        ".next",
        ".cache",
        "__pycache__",
        "coverage",
    ]
    .into_iter()
    .map(str::to_string)
    .collect()
}

fn is_secret_or_binary(path: &Path) -> bool {
    let name = path
        .file_name()
        .and_then(|value| value.to_str())
        .unwrap_or("");
    if name == ".env"
        || name.starts_with(".env.")
        || name.ends_with(".pem")
        || name.ends_with(".key")
        || name.ends_with(".pfx")
    {
        return true;
    }
    matches!(
        path.extension()
            .and_then(|value| value.to_str())
            .unwrap_or("")
            .to_ascii_lowercase()
            .as_str(),
        "png"
            | "jpg"
            | "jpeg"
            | "gif"
            | "webp"
            | "ico"
            | "pdf"
            | "exe"
            | "dll"
            | "pdb"
            | "zip"
            | "7z"
            | "tar"
            | "gz"
            | "wasm"
            | "bin"
            | "safetensors"
    )
}

fn language_for_path(path: &Path) -> Option<String> {
    match path.extension()?.to_str()?.to_ascii_lowercase().as_str() {
        "rs" => Some("Rust"),
        "ts" | "tsx" => Some("TypeScript"),
        "js" | "jsx" | "mjs" => Some("JavaScript"),
        "py" => Some("Python"),
        "cs" => Some("C#"),
        "cpp" | "cc" | "cxx" => Some("C++"),
        "c" => Some("C"),
        "go" => Some("Go"),
        "json" => Some("JSON"),
        "md" => Some("Markdown"),
        "css" => Some("CSS"),
        "html" => Some("HTML"),
        "toml" => Some("TOML"),
        "yaml" | "yml" => Some("YAML"),
        _ => None,
    }
    .map(str::to_string)
}

fn extract_terms(content: &str, file_name: &str) -> BTreeSet<String> {
    let mut terms = BTreeSet::new();
    for token in content.split(|ch: char| !(ch.is_ascii_alphanumeric() || ch == '_' || ch == '-')) {
        let token = token.trim_matches(|ch| ch == '_' || ch == '-');
        if token.len() >= 4 && token.len() <= 64 {
            let lower = token.to_ascii_lowercase();
            let common = [
                "return", "value", "values", "error", "errors", "state", "status", "data", "none",
                "some", "true", "false", "string", "number", "const", "class", "public", "private",
                "function", "import", "export", "type", "from", "where", "with", "this", "that",
            ];
            if !common.contains(&lower.as_str()) {
                terms.insert(token.to_string());
            }
        }
    }
    if let Some(name) = Path::new(file_name)
        .file_stem()
        .and_then(|value| value.to_str())
    {
        if name.len() >= 3 {
            terms.insert(name.to_string());
        }
    }
    terms
}

fn walk_project(
    root: &Path,
    relative: &Path,
    excluded: &BTreeSet<String>,
    scanned: &mut Vec<(PathBuf, String, String)>,
    excluded_entries: &mut usize,
    languages: &mut BTreeMap<String, usize>,
    terms: &mut BTreeSet<String>,
) -> Result<(), String> {
    let directory = if relative.as_os_str().is_empty() {
        root.to_path_buf()
    } else {
        root.join(relative)
    };
    let entries = fs::read_dir(&directory)
        .map_err(|error| format!("Could not scan {}: {error}", directory.display()))?;
    for entry in entries.flatten() {
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().to_string();
        if excluded.contains(&name) || is_secret_or_binary(&path) {
            *excluded_entries += 1;
            continue;
        }
        let metadata = match fs::symlink_metadata(&path) {
            Ok(metadata) => metadata,
            Err(_) => {
                *excluded_entries += 1;
                continue;
            }
        };
        if metadata.file_type().is_symlink() {
            *excluded_entries += 1;
            continue;
        }
        if path.is_dir() {
            let next_relative = relative.join(&name);
            walk_project(
                root,
                &next_relative,
                excluded,
                scanned,
                excluded_entries,
                languages,
                terms,
            )?;
        } else if path.is_file() {
            if let Some(language) = language_for_path(&path) {
                *languages.entry(language.clone()).or_insert(0) += 1;
            }
            if let Ok(content) = fs::read_to_string(&path) {
                if content.len() > 512_000 {
                    *excluded_entries += 1;
                    continue;
                }
                let relative_name = path
                    .strip_prefix(root)
                    .unwrap_or(&path)
                    .to_string_lossy()
                    .to_string();
                terms.extend(extract_terms(&content, &relative_name));
                scanned.push((path, relative_name, content));
            } else {
                *excluded_entries += 1;
            }
        }
    }
    Ok(())
}

#[tauri::command]
pub fn scan_project_index(root_path: String) -> Result<ProjectIndexResult, String> {
    let root = PathBuf::from(&root_path);
    if !root.is_dir() {
        return Err(format!("Project directory does not exist: {root_path}"));
    }
    let excluded = default_excluded();
    let mut scanned = Vec::new();
    let mut excluded_entries = 0;
    let mut languages = BTreeMap::new();
    let mut terms = BTreeSet::new();
    walk_project(
        &root,
        Path::new(""),
        &excluded,
        &mut scanned,
        &mut excluded_entries,
        &mut languages,
        &mut terms,
    )?;

    let mut top_level = Vec::new();
    if let Ok(entries) = fs::read_dir(&root) {
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            if !excluded.contains(&name) && !is_secret_or_binary(&entry.path()) {
                top_level.push(name);
            }
        }
    }
    top_level.sort();
    top_level.truncate(30);
    let language_names = languages.keys().cloned().collect::<Vec<_>>();
    let mut selected_terms = terms
        .into_iter()
        .filter(|term| term.len() >= 4)
        .take(250)
        .collect::<Vec<_>>();
    selected_terms.sort_by_key(|term| std::cmp::Reverse(term.len()));
    let updated_at = chrono_lite_now();
    let project_summary = format!(
        "Project root: {}\nTop-level structure: {}\nLanguages detected: {}\nScanned text files: {}",
        root.display(),
        if top_level.is_empty() {
            "none".to_string()
        } else {
            top_level.join(", ")
        },
        if language_names.is_empty() {
            "none".to_string()
        } else {
            language_names.join(", ")
        },
        scanned.len(),
    );
    let architecture_summary = format!(
        "The index is a compact local source summary. It excludes {} entries, binary and secret files, .git, dependencies, caches and build outputs.",
        excluded_entries,
    );

    Ok(ProjectIndexResult {
        project_root: root.display().to_string(),
        status: "completed".to_string(),
        scanned_files: scanned.len(),
        excluded_entries,
        languages: language_names,
        terms: selected_terms,
        project_summary,
        architecture_summary,
        index_updated_at: updated_at,
    })
}

fn chrono_lite_now() -> String {
    use std::time::{SystemTime, UNIX_EPOCH};
    let seconds = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs();
    format!("{seconds}")
}

#[tauri::command]
pub fn scan_gguf_models(directories: Vec<String>) -> Vec<LocalGgufModel> {
    let mut roots = directories;
    roots.push(
        std::env::var_os("USERPROFILE")
            .map(PathBuf::from)
            .unwrap_or_default()
            .join(".cache")
            .join("llama.cpp")
            .to_string_lossy()
            .to_string(),
    );
    let mut found = BTreeMap::new();
    for root in roots {
        if root.is_empty() {
            continue;
        }
        let root = PathBuf::from(root);
        scan_gguf_directory(&root, &mut found);
    }
    found.into_values().collect()
}

fn scan_gguf_directory(root: &Path, found: &mut BTreeMap<String, LocalGgufModel>) {
    if !root.is_dir() {
        return;
    }
    let Ok(entries) = fs::read_dir(root) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            scan_gguf_directory(&path, found);
        } else if path
            .extension()
            .and_then(|value| value.to_str())
            .is_some_and(|value| value.eq_ignore_ascii_case("gguf"))
        {
            let Ok(metadata) = fs::metadata(&path) else {
                continue;
            };
            let name = path
                .file_stem()
                .and_then(|value| value.to_str())
                .unwrap_or("GGUF model")
                .to_string();
            let quantization = extract_quantization(&name);
            let canonical = path
                .canonicalize()
                .unwrap_or(path.clone())
                .to_string_lossy()
                .to_string();
            found.entry(canonical.clone()).or_insert(LocalGgufModel {
                id: canonical.clone(),
                path: canonical,
                name,
                size_bytes: metadata.len(),
                quantization,
                provider: "llama.cpp",
            });
        }
    }
}

fn extract_quantization(name: &str) -> Option<String> {
    let upper = name.to_ascii_uppercase();
    for marker in [
        "Q2_", "Q3_", "Q4_", "Q5_", "Q6_", "Q8_", "IQ1_", "IQ2_", "IQ3_", "IQ4_", "F16", "F32",
    ] {
        if upper.contains(marker) {
            return upper
                .find(marker)
                .map(|_| marker.trim_end_matches('_').to_string());
        }
    }
    None
}
