//! 读系统剪贴板。终端只会把文字粘贴给程序，图片要自己去取。

use std::io::Cursor;
use std::path::PathBuf;

use image::imageops::FilterType;
use image::{DynamicImage, ImageFormat, RgbaImage};

/// 长边超过这个像素数就缩小：截屏常常很大，模型也用不到那么细。
const MAX_EDGE: u32 = 2576;

pub enum Content {
    /// 编码好的 PNG。
    Image(Vec<u8>),
    /// 在文件管理器里复制的文件。
    Files(Vec<PathBuf>),
    Text(String),
}

/// 会阻塞，放在阻塞线程里调用。
pub fn read() -> Result<Content, String> {
    let mut clipboard = arboard::Clipboard::new().map_err(|e| format!("打不开剪贴板：{e}"))?;
    // 复制文件时，剪贴板里往往还有文件图标和文件名，所以先看文件。
    if let Ok(files) = clipboard.get().file_list()
        && !files.is_empty()
    {
        return Ok(Content::Files(files));
    }
    if let Ok(image) = clipboard.get_image() {
        return png(image.width, image.height, image.bytes.into_owned()).map(Content::Image);
    }
    match clipboard.get_text() {
        Ok(text) if !text.is_empty() => Ok(Content::Text(text)),
        _ => Err("剪贴板里没有图片或文字".into()),
    }
}

fn png(width: usize, height: usize, rgba: Vec<u8>) -> Result<Vec<u8>, String> {
    let image = u32::try_from(width)
        .ok()
        .zip(u32::try_from(height).ok())
        .and_then(|(width, height)| RgbaImage::from_raw(width, height, rgba))
        .ok_or("剪贴板里的图片读不出来")?;
    let mut image = DynamicImage::ImageRgba8(image);
    if image.width().max(image.height()) > MAX_EDGE {
        image = image.resize(MAX_EDGE, MAX_EDGE, FilterType::Triangle);
    }
    let mut out = Cursor::new(Vec::new());
    image.write_to(&mut out, ImageFormat::Png).map_err(|e| format!("剪贴板里的图片转换失败：{e}"))?;
    Ok(out.into_inner())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encodes_and_shrinks_images() {
        let small = image::load_from_memory(&png(3, 2, vec![200; 24]).unwrap()).unwrap();
        assert_eq!((small.width(), small.height()), (3, 2));
        let large = image::load_from_memory(&png(5152, 100, vec![200; 5152 * 100 * 4]).unwrap()).unwrap();
        assert_eq!((large.width(), large.height()), (2576, 50));
        assert!(png(3, 2, vec![0; 5]).is_err());
    }
}
