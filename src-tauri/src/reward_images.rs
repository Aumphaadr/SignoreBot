//! Export a saved reward image as the three PNG sizes used by Twitch.
use base64::Engine as _;
use color_quant::NeuQuant;
use image::{imageops::FilterType, DynamicImage, ImageReader, RgbaImage};
use std::{
    collections::{hash_map::Entry, HashMap},
    io::Cursor,
    path::{Path, PathBuf},
};

pub const SIZES: [u32; 3] = [28, 56, 112];
const PNG_BYTE_LIMIT: usize = 25_000;

fn decode(data_url: &str) -> Result<DynamicImage, String> {
    let (mime, encoded) = data_url
        .strip_prefix("data:")
        .and_then(|s| s.split_once(";base64,"))
        .ok_or("Некорректная картинка награды")?;
    if !["image/png", "image/jpeg", "image/webp", "image/gif"].contains(&mime)
        || encoded.len() > 1_400_000
    {
        return Err("Неподдерживаемая картинка награды".into());
    }
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(encoded)
        .map_err(|e| e.to_string())?;
    let format = image::guess_format(&bytes).map_err(|e| e.to_string())?;
    if format.to_mime_type() != mime {
        return Err("Формат картинки не совпадает с содержимым".into());
    }
    let mut reader = ImageReader::with_format(Cursor::new(bytes), format);
    let mut limits = image::Limits::default();
    limits.max_image_width = Some(4096);
    limits.max_image_height = Some(4096);
    limits.max_alloc = Some(64 * 1024 * 1024);
    reader.limits(limits);
    reader
        .decode()
        .map_err(|e| format!("Не удалось прочитать картинку: {e}"))
}

fn exact_palette(image: &RgbaImage) -> Option<(Vec<[u8; 4]>, Vec<u8>)> {
    let mut by_color = HashMap::new();
    let mut palette = Vec::new();
    let mut indices = Vec::with_capacity(image.pixels().len());
    for pixel in image.pixels() {
        let index = match by_color.entry(pixel.0) {
            Entry::Occupied(entry) => *entry.get(),
            Entry::Vacant(entry) => {
                let index = u8::try_from(palette.len()).ok()?;
                palette.push(pixel.0);
                *entry.insert(index)
            }
        };
        indices.push(index);
    }
    Some((palette, indices))
}

fn quantized_palette(image: &RgbaImage) -> (Vec<[u8; 4]>, Vec<u8>) {
    // Reserve the last entry for a fully transparent background. Visible pixels
    // share an adaptive RGBA palette, with opaque artwork kept opaque.
    let quantizer = NeuQuant::new(1, 255, image.as_raw());
    let mut palette: Vec<_> = (0..255).map(|i| quantizer.lookup(i).unwrap()).collect();
    palette.push([0; 4]);
    let mut indices = Vec::with_capacity(image.pixels().len());
    for pixel in image.pixels() {
        if pixel[3] == 0 {
            indices.push(255);
        } else {
            let index = quantizer.index_of(&pixel.0);
            if pixel[3] == 255 {
                palette[index][3] = 255;
            }
            indices.push(index as u8);
        }
    }
    (palette, indices)
}

fn encode_png(
    size: u32,
    pixels: &[u8],
    palette: Option<&[[u8; 4]]>,
) -> Result<Vec<u8>, png::EncodingError> {
    let mut bytes = Vec::new();
    let mut encoder = png::Encoder::new(&mut bytes, size, size);
    encoder.set_compression(png::Compression::High);
    if let Some(colors) = palette {
        encoder.set_color(png::ColorType::Indexed);
        encoder.set_filter(png::Filter::NoFilter);
        encoder.set_palette(
            colors
                .iter()
                .flat_map(|&[r, g, b, _]| [r, g, b])
                .collect::<Vec<_>>(),
        );
        encoder.set_trns(colors.iter().map(|color| color[3]).collect::<Vec<_>>());
    } else {
        encoder.set_color(png::ColorType::Rgba);
    }
    let mut writer = encoder.write_header()?;
    writer.write_image_data(pixels)?;
    writer.finish()?;
    Ok(bytes)
}

fn icon_png(square: &RgbaImage) -> Result<Vec<u8>, png::EncodingError> {
    let size = square.width();
    let full_color = encode_png(size, square.as_raw(), None)?;
    if full_color.len() < PNG_BYTE_LIMIT {
        return Ok(full_color);
    }
    if let Some((palette, indices)) = exact_palette(square) {
        return encode_png(size, &indices, Some(&palette));
    }

    // Try small RGB changes first. Even the coarsest step changes a channel
    // by at most 4/255 and preserves the alpha of every antialiased edge.
    for step in [2u16, 4, 8] {
        let mut rounded = square.clone();
        for pixel in rounded.pixels_mut() {
            for value in &mut pixel.0[..3] {
                let nearest = (u16::from(*value) + step / 2) / step * step;
                *value = nearest.min(255) as u8;
            }
        }
        let png = encode_png(size, rounded.as_raw(), None)?;
        if png.len() < PNG_BYTE_LIMIT {
            return Ok(png);
        }
    }
    // One byte per pixel plus the palette fits even for an incompressible 112×112 icon.
    let (palette, indices) = quantized_palette(square);
    encode_png(size, &indices, Some(&palette))
}

fn png_sizes(data_url: &str) -> Result<Vec<(u32, Vec<u8>)>, String> {
    let original = decode(data_url)?;
    SIZES
        .into_iter()
        .map(|size| {
            let resized = original
                .resize(size, size, FilterType::Lanczos3)
                .into_rgba8();
            let mut square = RgbaImage::new(size, size);
            let left = (size - resized.width()) / 2;
            let top = (size - resized.height()) / 2;
            for (x, y, pixel) in resized.enumerate_pixels() {
                if pixel[3] != 0 {
                    square.put_pixel(left + x, top + y, *pixel);
                }
            }
            let png = icon_png(&square).map_err(|e| e.to_string())?;
            if png.len() >= PNG_BYTE_LIMIT {
                return Err(format!("Иконка {size}×{size} не помещается в 25 КБ"));
            }
            Ok((size, png))
        })
        .collect()
}

/// Each export gets its own folder so an earlier icon set is never overwritten.
pub fn export(data_url: &str, parent: &Path) -> Result<PathBuf, String> {
    if !parent.is_dir() {
        return Err("Выберите существующую папку для иконок".into());
    }
    let images = png_sizes(data_url)?;
    let folder = loop {
        let id = uuid::Uuid::new_v4().simple().to_string();
        let folder = parent.join(format!("reward-icons-{}", &id[..8]));
        match std::fs::create_dir(&folder) {
            Ok(()) => break folder,
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e.to_string()),
        }
    };
    for (size, png) in images {
        if let Err(e) = std::fs::write(folder.join(format!("reward-icon-{size}x{size}.png")), png) {
            let _ = std::fs::remove_dir_all(&folder);
            return Err(e.to_string());
        }
    }
    Ok(folder)
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{ImageFormat, Rgba};
    use rand::{rngs::StdRng, Rng, SeedableRng};
    fn data_url(image: RgbaImage) -> String {
        let mut png = Cursor::new(Vec::new());
        DynamicImage::ImageRgba8(image)
            .write_to(&mut png, ImageFormat::Png)
            .unwrap();
        format!(
            "data:image/png;base64,{}",
            base64::engine::general_purpose::STANDARD.encode(png.into_inner())
        )
    }
    #[test]
    fn exports_three_real_png_files_with_exact_dimensions_and_transparency() {
        let mut image = RgbaImage::new(112, 112);
        for y in 28..84 {
            for x in 28..84 {
                image.put_pixel(x, y, Rgba([30, 180, 90, 255]));
            }
        }
        let parent = tempfile::tempdir().unwrap();
        let folder = export(&data_url(image), parent.path()).unwrap();
        assert_eq!(std::fs::read_dir(&folder).unwrap().count(), 3);
        for size in SIZES {
            let bytes =
                std::fs::read(folder.join(format!("reward-icon-{size}x{size}.png"))).unwrap();
            assert_eq!(image::guess_format(&bytes).unwrap(), ImageFormat::Png);
            let decoded = image::load_from_memory(&bytes).unwrap().to_rgba8();
            assert_eq!(decoded.dimensions(), (size, size));
            assert_eq!(decoded.get_pixel(0, 0)[3], 0);
            assert_eq!(
                decoded.get_pixel(size / 2, size / 2),
                &Rgba([30, 180, 90, 255])
            );
        }
    }
    #[test]
    fn non_square_artwork_is_fitted_without_stretching() {
        let url = data_url(RgbaImage::from_pixel(56, 112, Rgba([255, 40, 50, 255])));
        for (size, png) in png_sizes(&url).unwrap() {
            let image = image::load_from_memory(&png).unwrap().to_rgba8();
            assert_eq!(image.dimensions(), (size, size));
            assert_eq!(image.get_pixel(0, size / 2)[3], 0);
            assert_eq!(
                image.get_pixel(size / 2, size / 2),
                &Rgba([255, 40, 50, 255])
            );
        }
    }

    #[test]
    fn detailed_reward_stays_under_25_kb_at_all_three_sizes() {
        let mut rng = StdRng::seed_from_u64(42);
        let image = RgbaImage::from_fn(112, 112, |x, y| {
            let [r, g, b] = rng.gen::<[u8; 3]>();
            let alpha = match x {
                0..=7 => 0,
                8..=39 => (40 + y) as u8,
                _ => 255,
            };
            Rgba([r, g, b, alpha])
        });
        let parent = tempfile::tempdir().unwrap();
        let folder = export(&data_url(image), parent.path()).unwrap();
        for size in SIZES {
            let png = std::fs::read(folder.join(format!("reward-icon-{size}x{size}.png"))).unwrap();
            assert!(png.len() < 25_000, "{size}×{size}: {} bytes", png.len());
            let icon = image::load_from_memory_with_format(&png, ImageFormat::Png)
                .unwrap()
                .to_rgba8();
            assert_eq!(icon.dimensions(), (size, size));
            assert_eq!(icon.get_pixel(0, size / 2)[3], 0);
            assert!((1..255).contains(&icon.get_pixel(size / 4, size / 2)[3]));
            assert_eq!(icon.get_pixel(size - 1, size / 2)[3], 255);
        }
    }

    #[test]
    fn a_detailed_256_color_icon_retains_every_rgba_value() {
        let mut rng = StdRng::seed_from_u64(7);
        let colors: Vec<_> = (0..=255)
            .map(|i| {
                if i == 0 {
                    Rgba([0; 4])
                } else {
                    Rgba([rng.gen(), rng.gen(), rng.gen(), i])
                }
            })
            .collect();
        let original = RgbaImage::from_fn(112, 112, |_, _| colors[rng.gen_range(0..256)]);
        let parent = tempfile::tempdir().unwrap();
        let folder = export(&data_url(original.clone()), parent.path()).unwrap();
        let png = std::fs::read(folder.join("reward-icon-112x112.png")).unwrap();
        assert!(png.len() < 25_000);
        assert_eq!(
            image::load_from_memory_with_format(&png, ImageFormat::Png)
                .unwrap()
                .to_rgba8(),
            original
        );
    }

    #[test]
    fn slight_color_rounding_preserves_the_alpha_of_detailed_gradients() {
        let mut rng = StdRng::seed_from_u64(8);
        let mut noise = || rng.gen_range(0..16u8);
        let original = RgbaImage::from_fn(112, 112, |x, y| {
            Rgba([
                x as u8 + noise(),
                y as u8 + noise(),
                (x + y) as u8 / 2 + noise(),
                (32 + y) as u8,
            ])
        });
        assert!(encode_png(112, original.as_raw(), None).unwrap().len() >= PNG_BYTE_LIMIT);
        let png = icon_png(&original).unwrap();
        assert!(png.len() < PNG_BYTE_LIMIT);
        let decoded = image::load_from_memory_with_format(&png, ImageFormat::Png)
            .unwrap()
            .to_rgba8();
        for (src, dst) in original.pixels().zip(decoded.pixels()) {
            assert_eq!(src[3], dst[3]);
            assert!((0..3).all(|i| src[i].abs_diff(dst[i]) <= 4));
        }
    }

    #[test]
    fn repeated_exports_preserve_existing_files() {
        let parent = tempfile::tempdir().unwrap();
        let url = data_url(RgbaImage::from_pixel(112, 112, Rgba([255, 255, 255, 255])));
        let first = export(&url, parent.path()).unwrap();
        let file = first.join("reward-icon-28x28.png");
        let before = std::fs::read(&file).unwrap();
        let second = export(&url, parent.path()).unwrap();
        assert_ne!(first, second);
        assert_eq!(std::fs::read(file).unwrap(), before);
    }
    #[test]
    fn invalid_data_leaves_no_partial_export() {
        let parent = tempfile::tempdir().unwrap();
        for url in [
            "https://example.test/a.png",
            "data:text/html;base64,aGVsbG8=",
            "data:image/png;base64,aGVsbG8=",
            "data:image/png;base64,@@@@",
        ] {
            assert!(export(url, parent.path()).is_err());
        }
        assert_eq!(std::fs::read_dir(parent.path()).unwrap().count(), 0);
    }
}
