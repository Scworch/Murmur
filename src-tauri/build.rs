fn main() {
    tauri_build::build();

    println!("cargo:rerun-if-changed=build.rs");
    #[cfg(windows)]
    {
        println!("cargo:rustc-link-arg=/DELAYLOAD:cublas64_13.dll");
        println!("cargo:rustc-link-lib=delayimp");
    }
}
