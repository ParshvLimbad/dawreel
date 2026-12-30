fn main() {
    println!("cargo:rerun-if-changed=../dist");
    #[cfg(target_os = "macos")]
    {
        cc::Build::new().file("src/mac.m").flag("-fobjc-arc").flag("-Wall").flag("-Wno-unused-parameter").compile("mac");
        for f in ["AppKit", "AudioToolbox", "AVFoundation", "CoreGraphics", "CoreMedia", "CoreVideo", "Foundation", "ScreenCaptureKit"] { println!("cargo:rustc-link-lib=framework={f}"); }
        println!("cargo:rerun-if-changed=src/mac.m");
        println!("cargo:rerun-if-changed=Info.plist");
        println!("cargo:rerun-if-changed=tauri.macos.conf.json");
    }
    println!("cargo:rerun-if-changed=tauri.conf.json");
    tauri_build::build();
}
