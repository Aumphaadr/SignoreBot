use std::{env, fs, path::Path};

fn main() {
    // В оверлей встраиваем только те пиктограммы, которые есть в палитре рулетки.
    let roulette = Path::new("overlay/roulette");
    println!("cargo:rerun-if-changed={}", roulette.display());
    let symbols: serde_json::Value = serde_json::from_slice(&fs::read(roulette.join("symbols.json")).unwrap()).unwrap();
    let mut icons = serde_json::Map::new();
    for name in symbols.as_object().unwrap().keys() {
        let file = format!("../src/assets/icons/klaarheid/{name}.svg");
        println!("cargo:rerun-if-changed={file}");
        icons.insert(name.clone(), fs::read_to_string(file).unwrap().into());
    }
    let args = serde_json::json!([fs::read_to_string(roulette.join("style.css")).unwrap(), icons]);
    fs::write(Path::new(&env::var_os("OUT_DIR").unwrap()).join("roulette.json"), args.to_string()).unwrap();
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
