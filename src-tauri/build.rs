// Copies the page next to the crate so Tauri can embed it.
use std::{fs, path::Path};

fn main() {
    let web = Path::new("web");
    let _ = fs::remove_dir_all(web);
    let bundles = web.join("node_modules/mediabunny/dist/bundles");
    fs::create_dir_all(&bundles).unwrap();
    fs::create_dir_all(web.join("src/fonts")).unwrap();
    let lib = "../node_modules/mediabunny/dist/bundles/mediabunny.min.mjs";
    fs::copy(lib, bundles.join("mediabunny.min.mjs")).expect("run `npm install` in the repo first");
    fs::copy("../node_modules/mediabunny/LICENSE", web.join("node_modules/mediabunny/LICENSE")).unwrap();
    for name in ["app.js", "draw.js", "visuals.js", "parts.js", "sound.js", "follow.js", "selftest.js", "index.html", "style.css", "overlay.html", "overlay.js", "update.js", "icons.js", "dropdown.js", "snap.js", "stage.js"] {
        fs::copy(format!("../src/{name}"), web.join("src").join(name)).unwrap();
    }
    for font in ["dm-sans-latin.woff2", "dm-sans-latin-ext.woff2"] {
        fs::copy(format!("../src/fonts/{font}"), web.join("src/fonts").join(font)).unwrap();
    }
    println!("cargo:rerun-if-changed=../src");
    println!("cargo:rerun-if-changed=tauri.conf.json");
    tauri_build::build();
}
