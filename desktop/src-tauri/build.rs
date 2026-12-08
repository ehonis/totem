use std::{env, path::PathBuf, process::Command};

fn main() {
    build_runner();
    tauri_build::build()
}

/// The runner ("Run AI on this computer", src/runner.rs) is TypeScript in the
/// repository (runner/totem-runner.ts). The app ships it as plain JavaScript:
/// runner/build.ts strips the types into OUT_DIR, where include_str! reads it.
/// Needs Node 22.18 or later on the build machine (set NODE to pick one).
fn build_runner() {
    let root = PathBuf::from(env::var("CARGO_MANIFEST_DIR").unwrap()).join("..").join("..");
    let runner = root.join("runner");
    // Everything the build step reads: the runner, the build script and what it imports.
    for file in [runner.join("totem-runner.ts"), runner.join("build.ts"), root.join("scripts").join("is-entry.ts")] {
        println!("cargo:rerun-if-changed={}", file.display());
    }
    println!("cargo:rerun-if-env-changed=NODE");
    let out = PathBuf::from(env::var("OUT_DIR").unwrap()).join("totem-runner.mjs");
    let node = env::var("NODE").unwrap_or_else(|_| "node".into());
    let status = Command::new(&node)
        .arg(runner.join("build.ts"))
        .arg(&out)
        .status()
        .unwrap_or_else(|e| panic!("could not run `{node}` to build the runner (Node 22.18 or later is needed): {e}"));
    assert!(status.success(), "runner/build.ts failed ({status})");
}
