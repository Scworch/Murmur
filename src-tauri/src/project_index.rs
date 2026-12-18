use globset::{Glob, GlobSet, GlobSetBuilder};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::Emitter;

const INDEX_VERSION: u32 = 1;
const MAX_SOURCE_FILES: usize = 20_000;
const MAX_SOURCE_FILE_BYTES: u64 = 512 * 1024;
const MAX_TOTAL_READ_BYTES: u64 = 64 * 1024 * 1024;
const DEFAULT_EXCLUDES: &[&str] = &[
    ".git",
    ".hg",
    ".svn",
    "node_modules",
    ".venv",
    "venv",
    "__pycache__",
    "dist",
    "build",
    "target",
    ".cache",
    ".next",
    ".nuxt",
    "coverage",
    "vendor",
    ".idea",
    ".vscode",
    ".aws",
    ".ssh",
    ".gnupg",
];
const SECRET_NAMES: &[&str] = &[
    ".env",
    ".env.local",
    ".env.development",
    ".env.production",
    "id_rsa",
    "id_ed25519",
    "credentials",
    "secrets",
];
const TEXT_EXTENSIONS: &[&str] = &[
    "rs",
    "ts",
    "tsx",
    "js",
    "jsx",
    "mjs",
    "cjs",
    "py",
    "go",
    "java",
    "kt",
    "kts",
    "cs",
    "cpp",
    "cc",
    "c",
    "h",
    "hpp",
    "html",
    "css",
    "scss",
    "sass",
    "less",
    "json",
    "jsonc",
    "toml",
    "yaml",
    "yml",
    "md",
    "mdx",
    "rst",
    "txt",
    "sql",
    "sh",
    "ps1",
    "bat",
    "cmd",
    "xml",
    "svg",
    "vue",
    "svelte",
    "graphql",
    "proto",
    "tf",
    "dockerfile",
    "makefile",
];

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ProjectTerm {
    pub term: String,
    #[serde(default)]
    pub aliases: Vec<String>,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub manual: bool,
}

struct GitSnapshot {
    changed_files: BTreeSet<String>,
}

fn read_git_snapshot(root: &Path) -> Option<GitSnapshot> {
    let output = Command::new("git")
        .args([
            "-C",
            &root.to_string_lossy(),
            "status",
            "--porcelain=v1",
            "-z",
            "--untracked-files=all",
        ])
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let records: Vec<&[u8]> = output.stdout.split(|byte| *byte == 0).collect();
    let mut changed_files = BTreeSet::new();
    let mut skip_next = false;
    for record in records {
        if record.is_empty() {
            continue;
        }
        if skip_next {
            skip_next = false;
            continue;
        }
        if record.len() < 4 {
            continue;
        }
        let status = &record[..2];
        let path = String::from_utf8_lossy(&record[3..]).replace('\\', "/");
        changed_files.insert(path);
        if status.contains(&b'R') || status.contains(&b'C') {
            skip_next = true;
        }
    }
    Some(GitSnapshot { changed_files })
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectIndexResult {
    pub status: String,
    pub indexed_at: String,
    pub file_count: usize,
    pub changed_files: usize,
    pub removed_files: usize,
    pub terms: Vec<ProjectTerm>,
    pub languages: Vec<String>,
    pub technologies: Vec<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectIndexProgress {
    pub project_id: i64,
    pub stage: String,
    pub completed_files: usize,
    pub total_files: usize,
    pub percent: Option<u8>,
    pub elapsed_seconds: u64,
}

fn is_sensitive_filename(name: &str) -> bool {
    name.starts_with(".env")
        || matches!(name, ".aws" | ".ssh" | ".gnupg")
        || matches!(
            name,
            ".netrc" | ".npmrc" | ".pypirc" | ".dockerconfigjson" | "credentials" | "secrets"
        )
        || [
            "credentials.",
            "secrets.",
            "secret.",
            "token.",
            "private_key.",
        ]
        .iter()
        .any(|prefix| name.starts_with(prefix))
        || [".pem", ".key", ".p12", ".pfx"]
            .iter()
            .any(|suffix| name.ends_with(suffix))
}

#[derive(Default, Deserialize, Serialize)]
struct IndexMetadata {
    version: u32,
    updated_at: String,
    #[serde(default)]
    status: String,
    #[serde(default)]
    files: BTreeMap<String, String>,
    #[serde(default)]
    languages: Vec<String>,
    #[serde(default)]
    technologies: Vec<String>,
    #[serde(default)]
    manual_terms: Vec<ProjectTerm>,
    #[serde(default)]
    suppressed_terms: Vec<String>,
    #[serde(default)]
    file_facts: BTreeMap<String, FileFact>,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
struct FileFact {
    module: String,
    language: Option<String>,
    technologies: Vec<String>,
    symbols: Vec<String>,
    imports: Vec<String>,
    documentation_terms: Vec<String>,
    documentation: bool,
}

#[derive(Default)]
struct Analysis {
    files: Vec<FileEntry>,
    languages: BTreeSet<String>,
    technologies: BTreeSet<String>,
    modules: BTreeMap<String, Vec<String>>,
    symbols: BTreeSet<String>,
    docs: Vec<String>,
    file_facts: BTreeMap<String, FileFact>,
    relations: BTreeMap<String, BTreeSet<String>>,
}

struct FileEntry {
    relative: String,
    bytes: Vec<u8>,
    hash: String,
    extension: String,
}

#[tauri::command]
pub async fn index_project(
    app: tauri::AppHandle,
    project_id: i64,
    repository_path: String,
    excluded_directories: Vec<String>,
    project_description: String,
    full_reindex: bool,
) -> Result<ProjectIndexResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let started_at = Instant::now();
        let progress_app = app.clone();
        let mut last_emit = Instant::now() - Duration::from_secs(1);
        let mut last_stage = String::new();
        let mut report_progress = |stage: &str, completed: usize, total: usize| {
            if stage == last_stage
                && completed > 0
                && last_emit.elapsed() < Duration::from_millis(300)
            {
                return;
            }
            last_stage.clear();
            last_stage.push_str(stage);
            last_emit = Instant::now();
            let percent = match stage {
                "reading" => Some(if total == 0 {
                    65
                } else {
                    (completed * 65 / total).min(65) as u8
                }),
                "analyzing" => Some(if total == 0 {
                    95
                } else {
                    (65 + completed * 30 / total).min(95) as u8
                }),
                "writing" => Some(98),
                "complete" => Some(100),
                _ => None,
            };
            let event = ProjectIndexProgress {
                project_id,
                stage: stage.to_string(),
                completed_files: completed,
                total_files: total,
                percent,
                elapsed_seconds: started_at.elapsed().as_secs(),
            };
            if let Err(error) = progress_app.emit("project-index-progress", event) {
                log::warn!("Could not report project index progress: {error}");
            }
        };
        report_progress("scanning", 0, 0);
        let result = index_project_inner(
            project_id,
            repository_path.clone(),
            excluded_directories,
            project_description,
            full_reindex,
            &mut report_progress,
        );
        if let Err(error) = &result {
            if let Err(status_error) = set_index_status(&repository_path, project_id, "error") {
                return Err(format!(
                    "{error} Could not record index failure state: {status_error}"
                ));
            }
        }
        result
    })
    .await
    .map_err(|error| format!("The project indexing worker failed: {error}"))?
}

fn index_project_inner(
    project_id: i64,
    repository_path: String,
    excluded_directories: Vec<String>,
    project_description: String,
    full_reindex: bool,
    progress: &mut dyn FnMut(&str, usize, usize),
) -> Result<ProjectIndexResult, String> {
    let root = PathBuf::from(repository_path)
        .canonicalize()
        .map_err(|error| format!("Could not open project repository: {error}"))?;
    if !root.is_dir() {
        return Err("The project repository path is not a directory.".to_string());
    }

    let index_dir = project_index_dir(&root, project_id)?;
    fs::create_dir_all(&index_dir)
        .map_err(|error| format!("Could not create the local project index: {error}"))?;
    let metadata_path = index_dir.join("index_metadata.json");
    let mut previous = read_metadata(&metadata_path)?;
    previous.status = "indexing".to_string();
    write_json_atomic(&metadata_path, &previous)?;
    let git_snapshot = read_git_snapshot(&root);
    let analysis = collect_files(
        &root,
        &excluded_directories,
        &previous,
        full_reindex,
        git_snapshot
            .as_ref()
            .map(|snapshot| &snapshot.changed_files),
        progress,
    )?;
    let current_files: BTreeMap<String, String> = analysis
        .files
        .iter()
        .map(|file| (file.relative.clone(), file.hash.clone()))
        .collect();
    let changed_files = current_files
        .iter()
        .filter(|(path, hash)| full_reindex || previous.files.get(*path) != Some(*hash))
        .count();
    let removed_files = previous
        .files
        .keys()
        .filter(|path| !current_files.contains_key(*path))
        .count();
    let indexed_at = chrono_free_timestamp();

    let terms = apply_suppressed_terms(
        build_terms(&analysis, &previous.manual_terms),
        &previous.suppressed_terms,
    );
    progress("writing", 0, 1);
    write_summary_files(
        &index_dir,
        &root,
        &project_description,
        &analysis,
        &terms,
        changed_files,
        removed_files,
    )?;

    previous.version = INDEX_VERSION;
    previous.updated_at = indexed_at.clone();
    previous.status = "ready".to_string();
    previous.files = current_files;
    previous.languages = analysis.languages.iter().cloned().collect();
    previous.technologies = analysis.technologies.iter().cloned().collect();
    previous.manual_terms = terms.iter().filter(|term| term.manual).cloned().collect();
    previous.file_facts = analysis.file_facts.clone();
    write_json_atomic(&metadata_path, &previous)?;
    progress("complete", 1, 1);

    let result = ProjectIndexResult {
        status: "ready".to_string(),
        indexed_at,
        file_count: analysis.files.len(),
        changed_files,
        removed_files,
        terms,
        languages: analysis.languages.into_iter().collect(),
        technologies: analysis.technologies.into_iter().collect(),
    };
    Ok(result)
}

fn set_index_status(repository_path: &str, project_id: i64, status: &str) -> Result<(), String> {
    let root = PathBuf::from(repository_path)
        .canonicalize()
        .map_err(|error| format!("Could not open project repository to record status: {error}"))?;
    let index_dir = project_index_dir(&root, project_id)?;
    fs::create_dir_all(&index_dir)
        .map_err(|error| format!("Could not create project index status directory: {error}"))?;
    let metadata_path = index_dir.join("index_metadata.json");
    let mut metadata = read_metadata(&metadata_path)?;
    metadata.status = status.to_string();
    write_json_atomic(&metadata_path, &metadata)
}

#[tauri::command]
pub fn write_project_terms(
    project_id: i64,
    repository_path: String,
    terms: Vec<ProjectTerm>,
) -> Result<(), String> {
    if terms.len() > 2_000 {
        return Err("The project glossary is limited to 2,000 terms.".to_string());
    }
    if terms.iter().any(|term| {
        term.term.len() > 200
            || term.description.len() > 2_000
            || term.aliases.len() > 40
            || term.aliases.iter().any(|alias| alias.len() > 200)
    }) {
        return Err("A glossary term or alias exceeds the allowed size.".to_string());
    }
    let root = PathBuf::from(repository_path)
        .canonicalize()
        .map_err(|error| format!("Could not open project repository: {error}"))?;
    let index_dir = project_index_dir(&root, project_id)?;
    fs::create_dir_all(&index_dir)
        .map_err(|error| format!("Could not create the local project index: {error}"))?;
    let terms_path = index_dir.join("project_terms.json");
    let normalized: Vec<ProjectTerm> = terms
        .into_iter()
        .map(|mut term| {
            term.term = term.term.trim().to_string();
            term.aliases = term
                .aliases
                .into_iter()
                .map(|alias| alias.trim().to_string())
                .filter(|alias| !alias.is_empty())
                .collect();
            term.description = term.description.trim().to_string();
            term.manual = true;
            term
        })
        .filter(|term| !term.term.is_empty())
        .collect();
    let incoming_terms: BTreeSet<String> = normalized
        .iter()
        .map(|term| term.term.to_lowercase())
        .collect();
    let mut metadata = read_metadata(&index_dir.join("index_metadata.json"))?;
    let mut suppressed_terms: BTreeSet<String> =
        metadata.suppressed_terms.iter().cloned().collect();
    let current_terms_path = &terms_path;
    if current_terms_path.exists() {
        let contents = fs::read_to_string(current_terms_path)
            .map_err(|error| format!("Could not read the current project glossary: {error}"))?;
        let current_terms: Vec<ProjectTerm> = serde_json::from_str(&contents)
            .map_err(|error| format!("The current project glossary is invalid: {error}"))?;
        for term in current_terms {
            let key = term.term.to_lowercase();
            if !incoming_terms.contains(&key) {
                suppressed_terms.insert(key);
            }
        }
    }
    for term in &metadata.manual_terms {
        let key = term.term.to_lowercase();
        if !incoming_terms.contains(&key) {
            suppressed_terms.insert(key);
        }
    }
    suppressed_terms.retain(|term| !incoming_terms.contains(term));
    let mut by_term = HashMap::new();
    for term in normalized {
        by_term.insert(term.term.to_lowercase(), term);
    }
    let merged: Vec<ProjectTerm> = by_term.into_values().collect();
    metadata.manual_terms = merged.clone();
    metadata.suppressed_terms = suppressed_terms.into_iter().collect();
    write_json_atomic(&index_dir.join("index_metadata.json"), &metadata)?;
    write_json_atomic(&terms_path, &merged)?;
    Ok(())
}

#[tauri::command]
pub fn read_project_terms(
    repository_path: String,
    project_id: i64,
) -> Result<Vec<ProjectTerm>, String> {
    let root = PathBuf::from(repository_path)
        .canonicalize()
        .map_err(|error| format!("Could not open project repository: {error}"))?;
    let path = project_index_dir(&root, project_id)?.join("project_terms.json");
    if !path.exists() {
        return Ok(Vec::new());
    }
    let contents = fs::read_to_string(path)
        .map_err(|error| format!("Could not read the project glossary: {error}"))?;
    serde_json::from_str(&contents)
        .map_err(|error| format!("The project glossary is invalid: {error}"))
}

fn project_index_dir(root: &Path, project_id: i64) -> Result<PathBuf, String> {
    if project_id < 1 {
        return Err("Invalid project identifier for the local index.".to_string());
    }
    Ok(root
        .join(".murmur")
        .join("projects")
        .join(project_id.to_string())
        .join("index"))
}

fn collect_files(
    root: &Path,
    user_excludes: &[String],
    previous: &IndexMetadata,
    full_reindex: bool,
    git_changed_files: Option<&BTreeSet<String>>,
    progress: &mut dyn FnMut(&str, usize, usize),
) -> Result<Analysis, String> {
    let mut analysis = Analysis::default();
    let mut total_bytes = 0_u64;
    let mut candidate_paths = Vec::new();
    let root_for_filter = root.to_path_buf();
    let excludes_for_filter = build_exclusion_patterns(user_excludes)?;
    let walker = ignore::WalkBuilder::new(root)
        .hidden(false)
        .git_ignore(true)
        .git_global(true)
        .git_exclude(true)
        .parents(true)
        .max_depth(Some(32))
        .filter_entry(move |entry| {
            if entry.depth() == 0 {
                return true;
            }
            let path = entry.path();
            let relative = path
                .strip_prefix(&root_for_filter)
                .unwrap_or(path)
                .to_string_lossy()
                .replace('\\', "/");
            let name = path
                .file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .to_lowercase();
            !is_excluded_name(&name) && !excludes_for_filter.is_match(&relative)
        })
        .build();
    let mut scanned_paths = 0;
    let mut last_scan_report = Instant::now();
    for entry in walker {
        let entry = entry.map_err(|error| format!("Could not walk project repository: {error}"))?;
        scanned_paths += 1;
        if last_scan_report.elapsed() >= Duration::from_millis(300) {
            progress("scanning", scanned_paths, 0);
            last_scan_report = Instant::now();
        }
        if !entry
            .file_type()
            .is_some_and(|file_type| file_type.is_file())
        {
            continue;
        }
        let path = entry.into_path();
        let name = path
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .to_lowercase();
        if is_sensitive_filename(&name)
            || SECRET_NAMES
                .iter()
                .any(|secret| name == *secret || name.starts_with(&format!("{secret}.")))
            || !is_allowed_text_file(&path)
        {
            continue;
        }
        candidate_paths.push(path);
        if candidate_paths.len() >= MAX_SOURCE_FILES {
            break;
        }
    }
    let total_files = candidate_paths.len();
    progress("reading", 0, total_files);
    for (index, path) in candidate_paths.into_iter().enumerate() {
        let relative = path.strip_prefix(root).map_err(|error| error.to_string())?;
        let relative_text = relative.to_string_lossy().replace('\\', "/");
        let metadata = fs::metadata(&path)
            .map_err(|error| format!("Could not inspect {}: {error}", path.display()))?;
        if metadata.len() > MAX_SOURCE_FILE_BYTES
            || total_bytes.saturating_add(metadata.len()) > MAX_TOTAL_READ_BYTES
            || analysis.files.len() >= MAX_SOURCE_FILES
        {
            progress("reading", index + 1, total_files);
            continue;
        }
        let bytes = fs::read(&path)
            .map_err(|error| format!("Could not read {}: {error}", path.display()))?;
        if bytes.contains(&0) || std::str::from_utf8(&bytes).is_err() {
            progress("reading", index + 1, total_files);
            continue;
        }
        total_bytes += bytes.len() as u64;
        let hash = format!("{:x}", Sha256::digest(&bytes));
        let extension = path
            .extension()
            .and_then(|extension| extension.to_str())
            .unwrap_or_default()
            .to_lowercase();
        analysis.files.push(FileEntry {
            relative: relative_text,
            bytes,
            hash,
            extension,
        });
        progress("reading", index + 1, total_files);
    }
    progress("analyzing", 0, analysis.files.len());
    analyze_project(
        &mut analysis,
        previous,
        full_reindex,
        git_changed_files,
        progress,
    );
    Ok(analysis)
}

fn is_excluded_name(name: &str) -> bool {
    DEFAULT_EXCLUDES.contains(&name)
        || name.ends_with(".cache")
        || name.ends_with(".egg-info")
        || name == ".murmur"
}

fn build_exclusion_patterns(patterns: &[String]) -> Result<GlobSet, String> {
    let mut builder = GlobSetBuilder::new();
    for pattern in patterns {
        let normalized = pattern.trim().trim_matches('/').replace('\\', "/");
        if normalized.is_empty() {
            continue;
        }
        builder.add(
            Glob::new(&normalized).map_err(|error| {
                format!("Invalid project exclusion pattern {normalized}: {error}")
            })?,
        );
    }
    builder
        .build()
        .map_err(|error| format!("Could not compile project exclusion patterns: {error}"))
}

fn is_allowed_text_file(path: &Path) -> bool {
    let name = path
        .file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .to_lowercase();
    let extension = path
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or_default()
        .to_lowercase();
    TEXT_EXTENSIONS.contains(&extension.as_str())
        || matches!(
            name.as_str(),
            "dockerfile" | "makefile" | "cargo.lock" | "package-lock.json"
        )
}

fn analyze_project(
    analysis: &mut Analysis,
    previous: &IndexMetadata,
    full_reindex: bool,
    git_changed_files: Option<&BTreeSet<String>>,
    progress: &mut dyn FnMut(&str, usize, usize),
) {
    let total_files = analysis.files.len();
    for (index, file) in analysis.files.iter().enumerate() {
        let fact = if !full_reindex
            && !git_changed_files.is_some_and(|changed| changed.contains(&file.relative))
            && previous.files.get(&file.relative) == Some(&file.hash)
        {
            previous.file_facts.get(&file.relative).cloned()
        } else {
            None
        }
        .unwrap_or_else(|| analyze_file(file));
        if let Some(language) = &fact.language {
            analysis.languages.insert(language.clone());
        }
        if fact.documentation {
            analysis.docs.push(file.relative.clone());
        }
        let module = fact.module.clone();
        analysis
            .modules
            .entry(module.clone())
            .or_default()
            .push(file.relative.clone());
        for symbol in &fact.symbols {
            analysis.symbols.insert(symbol.clone());
        }
        for technology in &fact.technologies {
            analysis.technologies.insert(technology.clone());
        }
        analysis
            .file_facts
            .insert(file.relative.clone(), fact.clone());
        analysis.relations.entry(module.clone()).or_default();
        progress("analyzing", index + 1, total_files);
    }
    let modules: Vec<String> = analysis.modules.keys().cloned().collect();
    for (module, fact) in &analysis.file_facts {
        for import in &fact.imports {
            for candidate in &modules {
                if candidate != module
                    && (import.contains(candidate) || import.ends_with(candidate))
                {
                    analysis
                        .relations
                        .entry(fact.module.clone())
                        .or_default()
                        .insert(candidate.clone());
                }
            }
        }
    }
}

fn analyze_file(file: &FileEntry) -> FileFact {
    let content = String::from_utf8_lossy(&file.bytes);
    let mut symbols = BTreeSet::new();
    let mut imports = BTreeSet::new();
    let mut documentation_terms = BTreeSet::new();
    for line in content.lines() {
        let trimmed = line.trim();
        if is_documentation(&file.relative) {
            if let Some(heading) = trimmed.strip_prefix('#') {
                let heading = heading.trim().trim_matches('`');
                if (3..=100).contains(&heading.len()) {
                    documentation_terms.insert(heading.to_string());
                }
            }
            let mut in_code = false;
            let mut code_term = String::new();
            for character in trimmed.chars() {
                if character == '`' {
                    if in_code && (2..=80).contains(&code_term.len()) {
                        documentation_terms.insert(code_term.clone());
                    }
                    in_code = !in_code;
                    code_term.clear();
                } else if in_code {
                    code_term.push(character);
                }
            }
            for token in trimmed.split(|character: char| !character.is_alphanumeric()) {
                if (2..=12).contains(&token.len())
                    && token.chars().any(char::is_alphabetic)
                    && token
                        .chars()
                        .all(|character| !character.is_alphabetic() || character.is_uppercase())
                {
                    documentation_terms.insert(token.to_string());
                }
            }
        }
        let declaration = if file.extension == "rs" {
            trimmed
                .strip_prefix("pub async fn ")
                .or_else(|| trimmed.strip_prefix("pub fn "))
                .or_else(|| trimmed.strip_prefix("async fn "))
                .or_else(|| trimmed.strip_prefix("fn "))
                .or_else(|| trimmed.strip_prefix("pub struct "))
                .or_else(|| trimmed.strip_prefix("pub enum "))
                .or_else(|| trimmed.strip_prefix("pub trait "))
                .or_else(|| trimmed.strip_prefix("struct "))
                .or_else(|| trimmed.strip_prefix("enum "))
                .or_else(|| trimmed.strip_prefix("trait "))
        } else if matches!(file.extension.as_str(), "ts" | "tsx" | "js" | "jsx") {
            trimmed
                .strip_prefix("export async function ")
                .or_else(|| trimmed.strip_prefix("export function "))
                .or_else(|| trimmed.strip_prefix("export class "))
                .or_else(|| trimmed.strip_prefix("export interface "))
                .or_else(|| trimmed.strip_prefix("export type "))
                .or_else(|| trimmed.strip_prefix("export const "))
                .or_else(|| trimmed.strip_prefix("async function "))
                .or_else(|| trimmed.strip_prefix("function "))
                .or_else(|| trimmed.strip_prefix("class "))
                .or_else(|| trimmed.strip_prefix("interface "))
                .or_else(|| trimmed.strip_prefix("type "))
                .or_else(|| trimmed.strip_prefix("const "))
                .or_else(|| trimmed.strip_prefix("let "))
        } else {
            trimmed
                .strip_prefix("async def ")
                .or_else(|| trimmed.strip_prefix("def "))
                .or_else(|| trimmed.strip_prefix("class "))
                .or_else(|| trimmed.strip_prefix("func "))
        };
        let declaration = declaration.map(|rest| {
            if file.extension == "go" && rest.starts_with('(') {
                rest.split_once(')')
                    .map(|(_, signature)| signature.trim())
                    .unwrap_or(rest)
            } else {
                rest
            }
        });
        if let Some(name) = declaration
            .and_then(|rest| {
                rest.split(|character: char| !character.is_alphanumeric() && character != '_')
                    .next()
            })
            .filter(|name| {
                name.len() > 1
                    && name.len() < 80
                    && name
                        .chars()
                        .next()
                        .is_some_and(|character| character.is_alphabetic() || character == '_')
            })
        {
            symbols.insert(name.to_string());
        }
        let import = trimmed
            .strip_prefix("use ")
            .or_else(|| trimmed.strip_prefix("import "))
            .or_else(|| trimmed.strip_prefix("from "))
            .or_else(|| trimmed.strip_prefix("mod "));
        if let Some(import) = import {
            let import =
                import
                    .split(';')
                    .next()
                    .unwrap_or(import)
                    .trim_matches(|character: char| {
                        character == '"'
                            || character == '\''
                            || character == '{'
                            || character == '}'
                    });
            if import.len() > 1 && import.len() < 160 {
                imports.insert(import.to_string());
            }
        }
    }
    let content_lowercase = content.to_lowercase();
    let mut technologies: BTreeSet<String> = [
        "React",
        "TypeScript",
        "Rust",
        "Tauri",
        "SQLite",
        "Vite",
        "Cargo",
        "Node.js",
        "Python",
        "FastAPI",
        "Django",
        "Vue",
        "Svelte",
        "Next.js",
        "PostgreSQL",
        "Docker",
        "Kubernetes",
        "Tailwind CSS",
    ]
    .into_iter()
    .filter(|technology| content_lowercase.contains(&technology.to_lowercase()))
    .map(str::to_string)
    .collect();
    if matches!(file.extension.as_str(), "vue") {
        technologies.insert("Vue".to_string());
    }
    if matches!(file.extension.as_str(), "svelte") {
        technologies.insert("Svelte".to_string());
    }
    FileFact {
        module: module_name(&file.relative),
        language: language_for(&file.extension).map(str::to_string),
        technologies: technologies.into_iter().collect(),
        symbols: symbols.into_iter().collect(),
        imports: imports.into_iter().collect(),
        documentation_terms: documentation_terms.into_iter().take(100).collect(),
        documentation: is_documentation(&file.relative),
    }
}

fn language_for(extension: &str) -> Option<&'static str> {
    match extension {
        "rs" => Some("Rust"),
        "ts" | "tsx" => Some("TypeScript"),
        "js" | "jsx" | "mjs" | "cjs" => Some("JavaScript"),
        "py" => Some("Python"),
        "go" => Some("Go"),
        "java" | "kt" | "kts" => Some("JVM"),
        "cs" => Some("C#"),
        "cpp" | "cc" | "c" | "h" | "hpp" => Some("C/C++"),
        "html" | "css" | "scss" | "sass" | "less" => Some("Web"),
        "vue" => Some("Vue"),
        "svelte" => Some("Svelte"),
        _ => None,
    }
}

fn is_documentation(path: &str) -> bool {
    let path_lower = path.to_lowercase();
    path_lower.ends_with(".md")
        || path_lower.ends_with(".mdx")
        || path_lower.ends_with(".rst")
        || path_lower.starts_with("docs/")
}

fn module_name(path: &str) -> String {
    let path = Path::new(path);
    path.parent()
        .and_then(Path::file_name)
        .and_then(|name| name.to_str())
        .map(str::to_string)
        .or_else(|| {
            path.file_stem()
                .and_then(|name| name.to_str())
                .map(str::to_string)
        })
        .unwrap_or_else(|| "root".to_string())
}

fn build_terms(analysis: &Analysis, manual_terms: &[ProjectTerm]) -> Vec<ProjectTerm> {
    let mut terms: BTreeMap<String, ProjectTerm> = BTreeMap::new();
    for symbol in &analysis.symbols {
        terms.insert(
            symbol.to_lowercase(),
            ProjectTerm {
                term: symbol.clone(),
                aliases: Vec::new(),
                description: "Code symbol".to_string(),
                manual: false,
            },
        );
    }
    for fact in analysis.file_facts.values() {
        for term in &fact.documentation_terms {
            terms
                .entry(term.to_lowercase())
                .or_insert_with(|| ProjectTerm {
                    term: term.clone(),
                    aliases: Vec::new(),
                    description: "Documentation term".to_string(),
                    manual: false,
                });
        }
    }
    for module in analysis
        .modules
        .keys()
        .filter(|module| module.len() > 2 && *module != "src")
    {
        terms
            .entry(module.to_lowercase())
            .or_insert_with(|| ProjectTerm {
                term: module.clone(),
                aliases: Vec::new(),
                description: "Repository module".to_string(),
                manual: false,
            });
    }
    for term in manual_terms {
        terms.insert(term.term.to_lowercase(), term.clone());
    }
    terms.into_values().take(500).collect()
}

fn apply_suppressed_terms(
    terms: Vec<ProjectTerm>,
    suppressed_terms: &[String],
) -> Vec<ProjectTerm> {
    terms
        .into_iter()
        .filter(|term| {
            !suppressed_terms
                .iter()
                .any(|suppressed| suppressed.eq_ignore_ascii_case(&term.term))
        })
        .collect()
}

fn write_summary_files(
    index_dir: &Path,
    root: &Path,
    project_description: &str,
    analysis: &Analysis,
    terms: &[ProjectTerm],
    changed_files: usize,
    removed_files: usize,
) -> Result<(), String> {
    let mut summary = String::from("# Project summary\n\n");
    summary.push_str(&format!("- Repository: `{}`\n", root.display()));
    summary.push_str(&format!("- Files indexed: {}\n", analysis.files.len()));
    summary.push_str(&format!(
        "- Languages: {}\n",
        analysis
            .languages
            .iter()
            .cloned()
            .collect::<Vec<_>>()
            .join(", ")
    ));
    summary.push_str(&format!(
        "- Technologies: {}\n\n",
        analysis
            .technologies
            .iter()
            .cloned()
            .collect::<Vec<_>>()
            .join(", ")
    ));
    if !project_description.trim().is_empty() {
        summary.push_str(&format!(
            "{}\n\n",
            project_description
                .trim()
                .chars()
                .take(2_000)
                .collect::<String>()
        ));
    }
    summary.push_str("## Main areas\n");
    for (module, files) in analysis.modules.iter().take(40) {
        summary.push_str(&format!("- `{module}` ({} files)\n", files.len()));
    }
    summary.push_str("\n## Important symbols\n");
    for symbol in analysis.symbols.iter().take(100) {
        summary.push_str(&format!("- `{symbol}`\n"));
    }
    summary.push_str(&format!(
        "\nThis repository contains {} source/documentation files across {} detected languages, organized into {} main areas.\n",
        analysis.files.len(),
        analysis.languages.len(),
        analysis.modules.len()
    ));
    write_atomic(&index_dir.join("project_summary.md"), summary.as_bytes())?;

    let mut architecture = String::from("# Architecture summary\n\n");
    architecture.push_str("This summary is derived from repository structure, source declarations, manifests, and documentation; it does not contain copies of source files.\n\n");
    architecture.push_str("## Areas and files\n");
    for (module, files) in analysis.modules.iter().take(80) {
        architecture.push_str(&format!("\n### `{module}`\n"));
        for file in files.iter().take(12) {
            architecture.push_str(&format!("- `{file}`\n"));
        }
        if let Some(related) = analysis
            .relations
            .get(module)
            .filter(|related| !related.is_empty())
        {
            architecture.push_str(&format!(
                "- Connects to: {}\n",
                related
                    .iter()
                    .map(|name| format!("`{name}`"))
                    .collect::<Vec<_>>()
                    .join(", ")
            ));
        }
    }
    architecture.push_str("\n## Documentation files\n");
    for doc in analysis.docs.iter().take(80) {
        architecture.push_str(&format!("- `{doc}`\n"));
    }
    architecture.push_str(&format!(
        "\n## Index update\n- Changed files: {changed_files}\n- Removed files: {removed_files}\n"
    ));
    write_atomic(
        &index_dir.join("architecture_summary.md"),
        architecture.as_bytes(),
    )?;
    write_json_atomic(&index_dir.join("project_terms.json"), terms)?;
    Ok(())
}

fn read_metadata(path: &Path) -> Result<IndexMetadata, String> {
    if !path.exists() {
        return Ok(IndexMetadata::default());
    }
    let contents = fs::read_to_string(path)
        .map_err(|error| format!("Could not read index metadata: {error}"))?;
    serde_json::from_str(&contents)
        .map_err(|error| format!("Project index metadata is invalid: {error}"))
}

fn write_json_atomic<T: Serialize + ?Sized>(path: &Path, value: &T) -> Result<(), String> {
    let bytes = serde_json::to_vec_pretty(value)
        .map_err(|error| format!("Could not encode project index: {error}"))?;
    write_atomic(path, &bytes)
}

fn write_atomic(path: &Path, contents: &[u8]) -> Result<(), String> {
    let temporary = path.with_extension("tmp");
    fs::write(&temporary, contents)
        .map_err(|error| format!("Could not write {}: {error}", temporary.display()))?;
    fs::rename(&temporary, path)
        .map_err(|error| format!("Could not replace {}: {error}", path.display()))
}

fn chrono_free_timestamp() -> String {
    let seconds = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs();
    format!("{seconds}")
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn excludes_secrets_binaries_and_common_generated_directories() {
        assert!(is_excluded_name("node_modules"));
        assert!(is_excluded_name(".git"));
        assert!(!is_allowed_text_file(Path::new(".env")));
        assert!(is_sensitive_filename(".env.test"));
        assert!(is_sensitive_filename("credentials.json"));
        assert!(!is_allowed_text_file(Path::new("image.png")));
        assert!(is_allowed_text_file(Path::new("src/main.rs")));
    }

    #[test]
    fn project_excludes_match_directories_and_globs() {
        let excludes =
            build_exclusion_patterns(&["generated/**".to_string(), "**/*.lock".to_string()])
                .unwrap();
        assert!(excludes.is_match("generated/cache/file.rs"));
        assert!(excludes.is_match("Cargo.lock"));
        assert!(!excludes.is_match("src/main.rs"));
    }

    #[test]
    fn repository_index_respects_gitignore_and_user_exclusions() {
        let root =
            std::env::temp_dir().join(format!("murmur-project-index-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(root.join("generated")).unwrap();
        let git_init = Command::new("git")
            .args(["init", "-q"])
            .current_dir(&root)
            .status()
            .unwrap();
        assert!(git_init.success());
        fs::write(root.join(".gitignore"), "*.rs\n!important.rs\n").unwrap();
        fs::write(root.join("main.rs"), "pub fn visible() {}").unwrap();
        fs::write(root.join("hidden.rs"), "pub fn hidden() {}").unwrap();
        fs::write(root.join("important.rs"), "pub fn included() {}").unwrap();
        fs::write(root.join("README.md"), "# Visible documentation").unwrap();
        fs::write(root.join("generated\\excluded.rs"), "pub fn hidden() {}").unwrap();

        let mut no_progress = |_: &str, _: usize, _: usize| {};
        let analysis = collect_files(
            &root,
            &["generated".to_string()],
            &IndexMetadata::default(),
            true,
            None,
            &mut no_progress,
        )
        .unwrap();
        let paths: BTreeSet<String> = analysis
            .files
            .into_iter()
            .map(|file| file.relative)
            .collect();
        assert!(paths.contains("README.md"));
        assert!(paths.contains("important.rs"));
        assert!(!paths.contains("hidden.rs"));
        assert!(!paths.contains("generated/excluded.rs"));

        let repository = root.to_string_lossy().into_owned();
        let first = index_project_inner(
            1,
            repository.clone(),
            vec!["generated".to_string()],
            "Example repository description.".to_string(),
            true,
            &mut no_progress,
        )
        .unwrap();
        assert_eq!(first.file_count, 2);
        assert_eq!(first.changed_files, 2);
        index_project_inner(
            2,
            repository.clone(),
            vec!["generated".to_string()],
            String::new(),
            true,
            &mut no_progress,
        )
        .unwrap();
        assert!(
            root.join(".murmur/projects/1/index/project_summary.md")
                .is_file()
        );
        assert!(
            root.join(".murmur/projects/2/index/project_summary.md")
                .is_file()
        );

        fs::write(root.join("important.rs"), "pub fn changed_term() {}").unwrap();
        fs::remove_file(root.join("README.md")).unwrap();
        let update = index_project_inner(
            1,
            repository,
            vec!["generated".to_string()],
            "Example repository description.".to_string(),
            false,
            &mut no_progress,
        )
        .unwrap();
        assert_eq!(update.changed_files, 1);
        assert_eq!(update.removed_files, 1);
        let metadata =
            fs::read_to_string(root.join(".murmur/projects/1/index/index_metadata.json")).unwrap();
        assert!(!metadata.contains("pub fn changed_term"));

        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn generated_terms_can_be_overridden_by_manual_terms() {
        let mut analysis = Analysis::default();
        analysis.symbols.insert("AudioEngine".to_string());
        let terms = build_terms(
            &analysis,
            &[ProjectTerm {
                term: "AudioEngine".to_string(),
                aliases: vec!["аудио энжин".to_string()],
                description: "Manual ASR hint".to_string(),
                manual: true,
            }],
        );
        assert_eq!(terms.len(), 1);
        assert!(terms[0].manual);
        assert_eq!(terms[0].aliases, vec!["аудио энжин"]);
    }

    #[test]
    fn suppressed_terms_stay_hidden_after_reindexing() {
        let terms = vec![
            ProjectTerm {
                term: "Visible".to_string(),
                aliases: Vec::new(),
                description: String::new(),
                manual: false,
            },
            ProjectTerm {
                term: "RemovedSymbol".to_string(),
                aliases: Vec::new(),
                description: String::new(),
                manual: false,
            },
        ];

        let visible = apply_suppressed_terms(terms, &["removedsymbol".to_string()]);

        assert_eq!(visible.len(), 1);
        assert_eq!(visible[0].term, "Visible");
    }
}
