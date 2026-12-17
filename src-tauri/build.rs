use std::{
    env,
    path::{Path, PathBuf},
    process::Command,
    time::{SystemTime, UNIX_EPOCH},
};

fn main() {
    tauri_build::build();

    println!("cargo:rerun-if-changed=build.rs");
    let manifest_dir = PathBuf::from(env::var_os("CARGO_MANIFEST_DIR").unwrap());
    if let Some(git_dir) = git_output(&manifest_dir, &["rev-parse", "--git-dir"]) {
        let git_dir = PathBuf::from(git_dir);
        let git_dir = if git_dir.is_absolute() {
            git_dir
        } else {
            manifest_dir.join(git_dir)
        };
        for input in ["HEAD", "index"] {
            println!("cargo:rerun-if-changed={}", git_dir.join(input).display());
        }
    }

    let build_id = git_output(&manifest_dir, &["rev-parse", "--short=12", "HEAD"])
        .filter(|commit| !commit.is_empty())
        .map(|commit| {
            let dirty = git_output(
                &manifest_dir,
                &["status", "--porcelain", "--untracked-files=no"],
            )
            .is_some_and(|status| !status.is_empty());
            if dirty {
                format!("{commit}-dirty")
            } else {
                commit
            }
        })
        .unwrap_or_else(|| "unversioned".to_string());
    let built_at = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs();

    println!("cargo:rustc-env=MURMUR_BUILD_ID={build_id}");
    println!(
        "cargo:rustc-env=MURMUR_BUILD_PROFILE={}",
        env::var("PROFILE").unwrap_or_else(|_| "unknown".to_string())
    );
    println!("cargo:rustc-env=MURMUR_BUILD_UNIX_SECONDS={built_at}");

    #[cfg(windows)]
    {
        println!("cargo:rustc-link-arg=/DELAYLOAD:cublas64_13.dll");
        println!("cargo:rustc-link-lib=delayimp");
    }
}

fn git_output(manifest_dir: &Path, args: &[&str]) -> Option<String> {
    let output = Command::new("git")
        .args(args)
        .current_dir(manifest_dir)
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    String::from_utf8(output.stdout)
        .ok()
        .map(|value| value.trim().to_string())
}
