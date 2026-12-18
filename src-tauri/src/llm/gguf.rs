use super::provider::{LlmModel, LlmProviderKind};
use std::fs;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};

const MAX_SCAN_DEPTH: usize = 6;

pub fn scan_directories(directories: &[String]) -> (Vec<LlmModel>, Vec<String>) {
    let mut models = Vec::new();
    let mut errors = Vec::new();
    let mut seen = std::collections::HashSet::new();

    for directory in directories {
        let root = PathBuf::from(directory);
        if !root.is_dir() {
            errors.push(format!(
                "Model search directory does not exist: {directory}"
            ));
            continue;
        }
        if let Err(error) = scan_directory(&root, 0, &mut seen, &mut models, &mut errors) {
            errors.push(format!(
                "Could not scan model directory {directory}: {error}"
            ));
        }
    }

    (models, errors)
}

fn scan_directory(
    directory: &Path,
    depth: usize,
    seen: &mut std::collections::HashSet<PathBuf>,
    models: &mut Vec<LlmModel>,
    errors: &mut Vec<String>,
) -> Result<(), String> {
    if depth > MAX_SCAN_DEPTH {
        return Ok(());
    }
    let entries =
        fs::read_dir(directory).map_err(|error| format!("directory access failed: {error}"))?;
    for entry in entries {
        let entry = entry.map_err(|error| format!("directory entry could not be read: {error}"))?;
        let file_type = entry
            .file_type()
            .map_err(|error| format!("file type could not be read: {error}"))?;
        let path = entry.path();
        if file_type.is_dir() {
            scan_directory(&path, depth + 1, seen, models, errors)?;
        } else if file_type.is_file()
            && path
                .extension()
                .and_then(|extension| extension.to_str())
                .is_some_and(|extension| extension.eq_ignore_ascii_case("gguf"))
        {
            let canonical = path
                .canonicalize()
                .map_err(|error| format!("model path could not be resolved: {error}"))?;
            if !seen.insert(canonical.clone()) {
                continue;
            }
            let metadata = fs::metadata(&canonical)
                .map_err(|error| format!("model metadata failed: {error}"))?;
            let filename = canonical
                .file_name()
                .and_then(|name| name.to_str())
                .unwrap_or("GGUF model")
                .to_string();
            if !is_gguf_file(&canonical)? {
                continue;
            }
            let (family, parameter_size, quantization, context_length) =
                match read_gguf_metadata(&canonical) {
                    Ok(metadata) => metadata,
                    Err(error) => {
                        errors.push(format!(
                            "Could not read GGUF metadata from {}: {error}",
                            display_path(&canonical)
                        ));
                        (None, None, None, None)
                    }
                };
            let mut model = LlmModel {
                id: canonical.to_string_lossy().into_owned(),
                name: filename.clone(),
                provider: LlmProviderKind::LlamaCpp,
                source: "gguf".to_string(),
                path: Some(display_path(&canonical)),
                size_bytes: Some(metadata.len()),
                format: Some("GGUF".to_string()),
                family,
                parameter_size,
                quantization,
                context_length,
                loaded: false,
                lifecycle_managed: false,
                compatible: true,
                compatibility_detail:
                    "GGUF is compatible with llama.cpp; start the local server to load this model."
                        .to_string(),
                supports_chat: true,
                supports_embeddings: true,
            };
            if model.parameter_size.is_none() {
                model.parameter_size = guess_parameter_size(&filename);
            }

            if model.quantization.is_none() {
                model.quantization = guess_quantization(&filename);
            }
            models.push(model);
        }
    }
    Ok(())
}

fn is_gguf_file(path: &Path) -> Result<bool, String> {
    let mut file =
        fs::File::open(path).map_err(|error| format!("model file could not be opened: {error}"))?;
    let mut magic = [0; 4];
    match file.read_exact(&mut magic) {
        Ok(()) => Ok(&magic == b"GGUF"),
        Err(error) if error.kind() == std::io::ErrorKind::UnexpectedEof => Ok(false),
        Err(error) => Err(format!("model header could not be read: {error}")),
    }
}

fn read_gguf_metadata(
    path: &Path,
) -> Result<(Option<String>, Option<String>, Option<String>, Option<u64>), String> {
    let mut file = fs::File::open(path).map_err(|error| error.to_string())?;
    let mut magic = [0; 4];
    file.read_exact(&mut magic)
        .map_err(|error| error.to_string())?;
    if &magic != b"GGUF" {
        return Err("not a GGUF file".to_string());
    }
    let version = read_u32(&mut file)?;
    if !(2..=3).contains(&version) {
        return Err(format!("unsupported GGUF version {version}"));
    }
    let _tensor_count = read_u64(&mut file)?;
    let metadata_count = read_u64(&mut file)?;
    if metadata_count > 100_000 {
        return Err("GGUF metadata count is unreasonably large".to_string());
    }

    let mut architecture = None;
    let mut parameter_size = None;
    let mut quantization = None;
    let mut context_length = None;
    for _ in 0..metadata_count {
        let key = read_string(&mut file)?;
        let value_type = read_u32(&mut file)?;
        if key == "general.architecture" && value_type == 8 {
            architecture = Some(read_string(&mut file)?);
        } else if key == "general.parameter_count" && value_type == 10 {
            parameter_size = Some(format_parameter_size(read_u64(&mut file)?));
        } else if key == "general.file_type" && value_type == 4 {
            quantization = Some(quantization_name(read_u32(&mut file)?));
        } else if key.ends_with(".context_length") && value_type == 4 {
            context_length = Some(read_u32(&mut file)? as u64);
        } else {
            skip_value(&mut file, value_type, 0)?;
        }
    }
    Ok((architecture, parameter_size, quantization, context_length))
}

fn read_u32(reader: &mut impl Read) -> Result<u32, String> {
    let mut bytes = [0; 4];
    reader
        .read_exact(&mut bytes)
        .map_err(|error| error.to_string())?;
    Ok(u32::from_le_bytes(bytes))
}

fn read_u64(reader: &mut impl Read) -> Result<u64, String> {
    let mut bytes = [0; 8];
    reader
        .read_exact(&mut bytes)
        .map_err(|error| error.to_string())?;
    Ok(u64::from_le_bytes(bytes))
}

fn read_string(reader: &mut impl Read) -> Result<String, String> {
    let length = read_u64(reader)?;
    if length > 16 * 1024 * 1024 {
        return Err("GGUF metadata string is unreasonably large".to_string());
    }
    let mut bytes = vec![0; length as usize];
    reader
        .read_exact(&mut bytes)
        .map_err(|error| error.to_string())?;
    String::from_utf8(bytes).map_err(|error| format!("invalid GGUF metadata string: {error}"))
}

fn skip_value(
    reader: &mut (impl Read + Seek),
    value_type: u32,
    depth: usize,
) -> Result<(), String> {
    if depth > 4 {
        return Err("GGUF metadata array nesting is too deep".to_string());
    }
    let fixed = match value_type {
        0 | 1 | 7 => 1,
        2 | 3 => 2,
        4 | 5 | 6 => 4,
        10 | 11 | 12 => 8,
        8 => {
            let length = read_u64(reader)?;
            if length > i64::MAX as u64 {
                return Err("GGUF metadata string length is invalid".to_string());
            }
            reader
                .seek(SeekFrom::Current(length as i64))
                .map_err(|error| error.to_string())?;
            return Ok(());
        }
        9 => {
            let element_type = read_u32(reader)?;
            let count = read_u64(reader)?;
            if count > 10_000_000 {
                return Err("GGUF metadata array is unreasonably large".to_string());
            }
            for _ in 0..count {
                skip_value(reader, element_type, depth + 1)?;
            }
            return Ok(());
        }
        _ => return Err(format!("unsupported GGUF metadata value type {value_type}")),
    };
    reader
        .seek(SeekFrom::Current(fixed))
        .map_err(|error| error.to_string())?;
    Ok(())
}

fn format_parameter_size(count: u64) -> String {
    let billions = count as f64 / 1_000_000_000.0;
    format!("{billions:.1}B")
}

fn quantization_name(file_type: u32) -> String {
    match file_type {
        0 => "F32".to_string(),
        1 => "F16".to_string(),
        2 => "Q4_0".to_string(),
        3 => "Q4_1".to_string(),
        7 => "Q8_0".to_string(),
        8 => "Q5_0".to_string(),
        9 => "Q5_1".to_string(),
        10 => "Q2_K".to_string(),
        11 => "Q3_K_S".to_string(),
        12 => "Q3_K_M".to_string(),
        13 => "Q3_K_L".to_string(),
        14 => "Q4_K_S".to_string(),
        15 => "Q4_K_M".to_string(),
        16 => "Q5_K_S".to_string(),
        17 => "Q5_K_M".to_string(),
        18 => "Q6_K".to_string(),
        _ => format!("GGUF file type {file_type}"),
    }
}

fn guess_parameter_size(filename: &str) -> Option<String> {
    let lowercase = filename.to_ascii_lowercase();
    let bytes = lowercase.as_bytes();
    for index in 0..bytes.len() {
        if bytes[index].is_ascii_digit() {
            let mut end = index;
            while end < bytes.len() && (bytes[end].is_ascii_digit() || bytes[end] == b'.') {
                end += 1;
            }
            if end < bytes.len() && bytes[end] == b'b' {
                return Some(format!("{}B", &lowercase[index..end]));
            }
        }
    }
    None
}

fn guess_quantization(filename: &str) -> Option<String> {
    let uppercase = filename.to_ascii_uppercase();
    for quant in [
        "IQ1_S", "IQ2_XS", "IQ2_S", "IQ3_XXS", "IQ3_S", "Q2_K", "Q3_K_S", "Q3_K_M", "Q3_K_L",
        "Q4_K_S", "Q4_K_M", "Q5_K_S", "Q5_K_M", "Q6_K", "Q8_0", "F16", "F32",
    ] {
        if uppercase.contains(quant) {
            return Some(quant.to_string());
        }
    }
    None
}

fn display_path(path: &Path) -> String {
    let value = path.to_string_lossy();
    if let Some(unc_path) = value.strip_prefix(r"\\?\UNC\") {
        return format!(r"\\{unc_path}");
    }
    value.strip_prefix(r"\\?\").unwrap_or(&value).to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn gguf_header_validation_rejects_non_gguf_and_accepts_magic() {
        let directory =
            std::env::temp_dir().join(format!("murmur-gguf-header-test-{}", std::process::id()));
        fs::create_dir_all(&directory).expect("temporary test directory");
        let path = directory.join("header.gguf");
        fs::write(&path, b"GGUF\x03\0\0\0").expect("write GGUF header");
        assert!(is_gguf_file(&path).expect("read valid header"));
        fs::write(&path, b"NOTA").expect("write invalid header");
        assert!(!is_gguf_file(&path).expect("read invalid header"));
        fs::remove_dir_all(&directory).expect("remove temporary test directory");
    }

    #[test]
    fn catalog_metadata_can_be_inferred_from_common_quantized_filenames() {
        assert_eq!(
            guess_parameter_size("Qwen3-8B-Q4_K_M.gguf").as_deref(),
            Some("8B")
        );
        assert_eq!(
            guess_quantization("Qwen3-8B-Q4_K_M.gguf").as_deref(),
            Some("Q4_K_M")
        );
        assert_eq!(guess_parameter_size("unknown.gguf"), None);
    }

    #[test]
    fn display_path_removes_windows_extended_prefixes() {
        assert_eq!(
            display_path(Path::new(r"\\?\E:\AI\models\model.gguf")),
            r"E:\AI\models\model.gguf"
        );
        assert_eq!(
            display_path(Path::new(r"\\?\UNC\server\share\model.gguf")),
            r"\\server\share\model.gguf"
        );
    }
}
