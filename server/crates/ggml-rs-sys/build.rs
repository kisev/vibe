use std::env;
use std::path::{Path, PathBuf};

fn main() {
    let manifest_dir =
        PathBuf::from(env::var("CARGO_MANIFEST_DIR").unwrap_or_else(|error| panic!("CARGO_MANIFEST_DIR is not set: {error}")));
    let root = manifest_dir
        .parent()
        .and_then(Path::parent)
        .unwrap_or_else(|| panic!("ggml-rs-sys manifest must be inside server/crates"));
    let include_dir = root.join("libs/include");
    let lib_dir = root.join("libs/lib");
    let wrapper = manifest_dir.join("wrapper.h");

    for path in [&wrapper, &include_dir, &lib_dir] {
        println!("cargo:rerun-if-changed={}", path.display());
    }
    if !include_dir.join("ggml.h").exists() {
        panic!("missing native headers; run `task server:fetch-headers`");
    }
    if !lib_dir.exists() {
        panic!("missing native libraries; run `task libs:fetch`");
    }

    let mut bindings = bindgen::Builder::default()
        .header(wrapper.to_string_lossy())
        .clang_arg(format!("-I{}", include_dir.display()))
        .allowlist_function("(ggml|gguf)_.*")
        .allowlist_type("(ggml|gguf)_.*")
        .allowlist_var("(GGML|GGUF)_.*")
        .generate_comments(false)
        .derive_default(true);
    if env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        if let Ok(output) = std::process::Command::new("xcrun").args(["--show-sdk-path"]).output() {
            let sdk = String::from_utf8_lossy(&output.stdout).trim().to_owned();
            if output.status.success() && !sdk.is_empty() {
                bindings = bindings.clang_arg("-isysroot").clang_arg(sdk);
            }
        }
    }
    let bindings = bindings
        .generate()
        .unwrap_or_else(|error| panic!("failed to generate GGML bindings: {error}"));
    let out_dir = env::var("OUT_DIR").unwrap_or_else(|error| panic!("OUT_DIR is not set: {error}"));
    bindings
        .write_to_file(PathBuf::from(out_dir).join("bindings.rs"))
        .unwrap_or_else(|error| panic!("failed to write GGML bindings: {error}"));

    println!("cargo:include={}", include_dir.display());
    println!("cargo:rustc-link-search=native={}", lib_dir.display());
    for lib in ["ggml", "ggml-base"] {
        println!("cargo:rustc-link-lib=static={lib}");
    }
    // x86_64 carries two CPU backends, AVX2 and baseline, chosen at startup (see cpu_variant.rs).
    if x86_variants() {
        for lib in ["ggml-cpu-hsw", "ggml-cpu-x64"] {
            println!("cargo:rustc-link-lib=static={lib}");
        }
    } else {
        println!("cargo:rustc-link-lib=static=ggml-cpu");
    }
    link_platform();
}

fn x86_variants() -> bool {
    env::var("CARGO_CFG_TARGET_ARCH").as_deref() == Ok("x86_64")
        && matches!(
            env::var("CARGO_CFG_TARGET_OS").as_deref(),
            Ok("linux") | Ok("windows") | Ok("macos")
        )
}

fn link_platform() {
    match env::var("CARGO_CFG_TARGET_OS").as_deref() {
        Ok("macos") => {
            for lib in ["ggml-metal", "ggml-blas"] {
                println!("cargo:rustc-link-lib=static={lib}");
            }
            for framework in ["Accelerate", "Metal", "Foundation", "MetalKit", "CoreGraphics"] {
                println!("cargo:rustc-link-lib=framework={framework}");
            }
            println!("cargo:rustc-link-lib=c++");
        }
        // The Vulkan loader is opened at runtime (libs/patches/0003), so nothing links
        // against it: a machine without one starts vibe-server and runs on the CPU.
        Ok("linux") => {
            println!("cargo:rustc-link-lib=static=ggml-vulkan");
            for lib in ["stdc++", "m", "pthread", "gomp", "dl"] {
                println!("cargo:rustc-link-lib={lib}");
            }
        }
        Ok("windows") => {
            println!("cargo:rustc-link-lib=static=ggml-vulkan");
            // ggml-cpu reads CPU information through the registry on Windows.
            println!("cargo:rustc-link-lib=advapi32");
            if env::var("CARGO_CFG_TARGET_ENV").as_deref() == Ok("gnu") {
                for lib in ["stdc++", "gomp", "winpthread"] {
                    println!("cargo:rustc-link-lib=static={lib}");
                }
                println!("cargo:rustc-link-lib=m");
            }
        }
        other => panic!("unsupported target OS: {other:?}"),
    }
}
