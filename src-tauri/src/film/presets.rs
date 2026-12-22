//! Resolve the delivery size before laying out the page. Never crop a wide film to fit.
use std::io::{Error, ErrorKind, Result};

pub const NAMES: &[&str] = &[
    "landscape-4k",
    "landscape-1080",
    "reel",
    "short",
    "reel-4k",
    "square",
    "portrait",
    "hevc",
    "prores",
    "prores-alpha",
    "webm",
    "gif",
    "png",
    "phone-preview",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Codec {
    Avc(u32, u32), // video Mbps and audio kbps
    Phone,
    Hevc,
    ProRes(bool),
    Vp9,
    Gif,
    Png,
}

#[derive(Debug, Clone, Copy)]
pub struct Preset {
    pub(super) codec: Codec,
    pub(super) width: u32,
    pub(super) height: u32,
    pub(super) fps: u32,
}

impl Preset {
    /// Use the film's size for formats without a fixed layout.
    pub fn new(name: &str, size: (u32, u32), fps: u32) -> Result<Self> {
        use Codec::*;
        let invalid = |why| Error::new(ErrorKind::InvalidInput, why);
        if fps == 0 || size.0 == 0 || size.1 == 0 {
            return Err(invalid("Choose a positive frame rate, width and height."));
        }
        let fast = fps == 60;
        let wide = if fast { 68 } else { 45 };
        let (codec, (width, height)) = match name {
            "landscape-4k" => (Avc(wide, 384), (3840, 2160)),
            "landscape-1080" => (Avc(if fast { 12 } else { 8 }, 384), (1920, 1080)),
            "reel" | "short" => (Avc(12, 320), (1080, 1920)),
            "reel-4k" => (Avc(wide, 320), (2160, 3840)),
            "square" => (Avc(12, 320), (1080, 1080)),
            "portrait" => (Avc(12, 320), (1080, 1350)),
            "phone-preview" => (Phone, (1280, 720)),
            "hevc" => (Hevc, size),
            "prores" => (ProRes(false), size),
            "prores-alpha" => (ProRes(true), size),
            "webm" => (Vp9, size),
            "png" => (Png, size),
            "gif" => {
                let w = size.0.min(960);
                let h = (f64::from(size.1) * f64::from(w) / f64::from(size.0)).round() as u32;
                (Gif, (w, h.max(1)))
            }
            _ => return Err(invalid("Unknown film format.")),
        };
        match codec {
            Avc(_, 384) if !matches!(fps, 24 | 30 | 60) => {
                return Err(invalid("Choose 24, 30 or 60 frames per second."))
            }
            Avc(_, 320) if !matches!(fps, 30 | 60) => return Err(invalid("Choose 30 or 60 frames per second.")),
            Hevc if width % 2 != 0 || height % 2 != 0 => return Err(invalid("Use even dimensions for 10-bit HEVC.")),
            _ => {}
        }
        let fps = if codec == Gif { fps.min(30) } else { fps };
        Ok(Self {
            codec,
            width,
            height,
            fps,
        })
    }

    pub fn size(self) -> (u32, u32) {
        (self.width, self.height)
    }
    pub fn fps(self) -> u32 {
        self.fps
    }

    /// Use lossless input for transparent pictures and frame sequences.
    pub fn needs_png(self) -> bool {
        matches!(self.codec, Codec::ProRes(true) | Codec::Vp9 | Codec::Png | Codec::Gif)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn layouts_and_rates() {
        for (name, size) in [
            ("landscape-4k", (3840, 2160)),
            ("landscape-1080", (1920, 1080)),
            ("reel", (1080, 1920)),
            ("short", (1080, 1920)),
            ("reel-4k", (2160, 3840)),
            ("square", (1080, 1080)),
            ("portrait", (1080, 1350)),
            ("phone-preview", (1280, 720)),
        ] {
            for fps in [24, 25, 30, 60] {
                let preset = Preset::new(name, (640, 360), fps);
                let allowed =
                    name == "phone-preview" || matches!(fps, 30 | 60) || (fps == 24 && name.starts_with("landscape"));
                assert_eq!(preset.is_ok(), allowed, "{name} at {fps}");
                if let Ok(p) = preset {
                    assert_eq!((p.size(), p.fps()), (size, fps));
                }
            }
        }
    }

    #[test]
    fn gif_preserves_shape_and_limits_work() {
        let p = Preset::new("gif", (3840, 2160), 60).unwrap();
        assert_eq!((p.size(), p.fps()), ((960, 540), 30));
        assert_eq!(Preset::new("gif", (320, 640), 24).unwrap().size(), (320, 640));
    }

    #[test]
    fn rejects_invalid_input() {
        assert!(Preset::new("other", (640, 360), 30).is_err());
        assert!(Preset::new("hevc", (639, 360), 30).is_err());
        for name in NAMES {
            assert!(Preset::new(name, (640, 360), 0).is_err());
            assert!(Preset::new(name, (0, 360), 30).is_err());
        }
    }
}
