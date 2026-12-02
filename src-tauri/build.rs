use std::{env, fs, path::Path};

fn main() {
    let dir = Path::new("overlay/chat");
    println!("cargo:rerun-if-changed={}", dir.display());
    let manifest = fs::read(dir.join("catalog.json")).unwrap();
    let catalog: serde_json::Value = serde_json::from_slice(&manifest).unwrap();
    let mut presets = Vec::new();
    for mut preset in catalog["presets"].as_array().unwrap().iter().cloned() {
        let path = dir.join("presets").join(preset["id"].as_str().unwrap());
        let mut settings = catalog["defaults"].as_object().unwrap().clone();
        settings.extend(preset["settings"].as_object().unwrap().clone());
        let read = |file: &str| fs::read_to_string(path.join(file)).unwrap();
        let optional = |file: &str| {
            if path.join(file).exists() {
                read(file)
            } else {
                String::new()
            }
        };
        preset["settings"] = settings.into();
        preset["code"] = serde_json::json!({
            "frame": optional("frame.html"), "html": read("row.html"),
            "css": read("style.css"), "js": optional("script.js"),
        });
        presets.push(preset);
    }
    fs::write(
        Path::new(&env::var_os("OUT_DIR").unwrap()).join("chat-presets.json"),
        serde_json::to_vec(&presets).unwrap(),
    )
    .unwrap();
    tauri_build::build()
}
