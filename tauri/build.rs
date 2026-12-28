// The page is shared with the Electron version: copy it next to the crate so Tauri can embed it.
use std::{fs, path::Path};

fn main() {
    let web = Path::new("web");
    let _ = fs::remove_dir_all(web);
    let bundles = web.join("node_modules/mediabunny/dist/bundles");
    fs::create_dir_all(&bundles).unwrap();
    fs::create_dir_all(web.join("src")).unwrap();
    let lib = "../node_modules/mediabunny/dist/bundles/mediabunny.min.mjs";
    fs::copy(lib, bundles.join("mediabunny.min.mjs")).expect("run `npm install` in the repo first");
    for name in ["app.js", "draw.js", "sound.js", "follow.js", "selftest.js", "index.html", "style.css", "overlay.html", "overlay.js"] {
        fs::copy(format!("../src/{name}"), web.join("src").join(name)).unwrap();
    }
    println!("cargo:rerun-if-changed=../src");
    println!("cargo:rerun-if-changed=tauri.conf.json");
    tauri_build::build();
}
