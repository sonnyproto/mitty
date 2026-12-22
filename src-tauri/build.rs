use std::{env, path::PathBuf, process::Command};

fn build_macos_player() {
    let output = PathBuf::from(env::var_os("OUT_DIR").unwrap());
    let object = output.join("MittyPlayer.o");
    let (arch, minimum) = match env::var("CARGO_CFG_TARGET_ARCH").unwrap().as_str() {
        "aarch64" => ("arm64", "11.0"),
        "x86_64" => ("x86_64", "10.13"),
        other => panic!("unsupported macOS architecture: {other}"),
    };
    println!("cargo:rerun-if-changed=native/MittyPlayer.m");
    println!("cargo:rerun-if-env-changed=MACOSX_DEPLOYMENT_TARGET");
    let minimum = env::var("MACOSX_DEPLOYMENT_TARGET").unwrap_or_else(|_| minimum.into());
    let compile = Command::new("xcrun")
        .args(["clang", "-arch", arch, "-fobjc-arc", "-Wall", "-O2"])
        .arg(format!("-mmacosx-version-min={minimum}"))
        .args(["-c", "native/MittyPlayer.m", "-o"])
        .arg(&object)
        .status()
        .expect("run the macOS SDK compiler");
    assert!(compile.success(), "could not compile MittyPlayer.m");
    let archive = Command::new("xcrun")
        .args(["ar", "rcs"])
        .arg(output.join("libMittyPlayer.a"))
        .arg(object)
        .status()
        .expect("run the macOS SDK archiver");
    assert!(archive.success(), "could not archive MittyPlayer.o");
    println!("cargo:rustc-link-search=native={}", output.display());
    println!("cargo:rustc-link-lib=static=MittyPlayer");
    for framework in [
        "AVFoundation",
        "CoreMedia",
        "CoreGraphics",
        "QuartzCore",
        "AppKit",
        "Foundation",
        "WebKit",
    ] {
        println!("cargo:rustc-link-lib=framework={framework}");
    }
    println!("cargo:rustc-link-lib=objc");
}

fn main() {
    if env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        build_macos_player();
    }
    // The Tauri library has no C exports on desktop. MinGW would otherwise
    // auto-export every Rust symbol, exceeding the PE ordinal limit in debug.
    if env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows")
        && env::var("CARGO_CFG_TARGET_ENV").as_deref() == Ok("gnu")
    {
        println!("cargo:rustc-cdylib-link-arg=-Wl,--exclude-all-symbols");
    }
    tauri_build::build()
}
