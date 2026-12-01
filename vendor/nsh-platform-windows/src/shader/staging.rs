//! One outstanding GPU copy per live backdrop. Drawing never waits for it.
use windows::{
    Win32::{
        Foundation::E_POINTER,
        Graphics::{
            Direct2D::{Common::D2D1_ALPHA_MODE_IGNORE, ID2D1Bitmap1},
            Direct3D11::{
                D3D11_BOX, D3D11_CPU_ACCESS_READ, D3D11_MAP_FLAG_DO_NOT_WAIT, D3D11_MAP_READ,
                D3D11_MAPPED_SUBRESOURCE, D3D11_TEXTURE2D_DESC, D3D11_USAGE_STAGING, ID3D11Device,
                ID3D11DeviceContext, ID3D11Texture2D,
            },
            Dxgi::{Common::DXGI_SAMPLE_DESC, DXGI_ERROR_WAS_STILL_DRAWING, IDXGISurface2},
        },
    },
    core::{Interface, Result},
};

use crate::render::Pixels;

#[derive(Default)]
pub(super) struct Staging {
    texture: Option<(D3D11_TEXTURE2D_DESC, ID3D11Texture2D)>,
    copy: Option<Copy>,
    pub(super) dirty: bool,
    pub(super) unavailable: bool,
}

struct Copy {
    context: ID3D11DeviceContext,
    size: (u32, u32),
    offset: (usize, usize),
    opaque: bool,
}

impl Staging {
    pub(super) fn pending(&self) -> bool {
        self.copy.is_some()
    }

    pub(super) fn submit(
        &mut self,
        device: &ID3D11Device,
        target: &ID2D1Bitmap1,
        rect: D3D11_BOX,
        size: (u32, u32),
        offset: (usize, usize),
    ) -> Result<()> {
        // SAFETY: the caller flushed Direct2D while this target was current.
        // GetResource supplies the actual swap-chain texture and subresource.
        unsafe {
            let surface = target.GetSurface()?.cast::<IDXGISurface2>()?;
            let mut index = 0;
            let source: ID3D11Texture2D = surface.GetResource(&mut index)?;
            let format = target.GetPixelFormat();
            let desc = D3D11_TEXTURE2D_DESC {
                Width: rect.right - rect.left,
                Height: rect.bottom - rect.top,
                Format: format.format,
                MipLevels: 1,
                ArraySize: 1,
                SampleDesc: DXGI_SAMPLE_DESC {
                    Count: 1,
                    Quality: 0,
                },
                Usage: D3D11_USAGE_STAGING,
                CPUAccessFlags: D3D11_CPU_ACCESS_READ.0 as u32,
                ..Default::default()
            };
            if !self.texture.as_ref().is_some_and(|(old, _)| *old == desc) {
                let mut texture = None;
                device.CreateTexture2D(&desc, None, Some(&mut texture))?;
                self.texture = Some((desc, texture.ok_or(E_POINTER)?));
            }
            let context = device.GetImmediateContext()?;
            let texture = &self.texture.as_ref().unwrap().1;
            context.CopySubresourceRegion(texture, 0, 0, 0, 0, &source, index, Some(&rect));
            self.copy = Some(Copy {
                context,
                size,
                offset,
                opaque: format.alphaMode == D2D1_ALPHA_MODE_IGNORE,
            });
        }
        Ok(())
    }

    pub(super) fn collect(&mut self, picture: &mut Pixels) -> Result<bool> {
        let (Some(copy), Some((desc, texture))) = (&self.copy, &self.texture) else {
            return Ok(false);
        };
        let mut mapped = D3D11_MAPPED_SUBRESOURCE::default();
        // SAFETY: the staging texture and its immediate context belong to the same
        // generation. Only mapped rows are touched, up to their unpadded width.
        unsafe {
            if let Err(error) = copy.context.Map(
                texture,
                0,
                D3D11_MAP_READ,
                D3D11_MAP_FLAG_DO_NOT_WAIT.0 as u32,
                Some(&mut mapped),
            ) {
                if error.code() == DXGI_ERROR_WAS_STILL_DRAWING {
                    return Ok(false);
                }
                return Err(error);
            }
            (picture.width, picture.height) = copy.size;
            let stride = picture.width as usize * 4;
            let row_bytes = desc.Width as usize * 4;
            picture.data.resize(stride * picture.height as usize, 0);
            if (desc.Width, desc.Height) != copy.size {
                picture.data.fill(0);
            }
            for y in 0..desc.Height as usize {
                let at = (copy.offset.1 + y) * stride + copy.offset.0 * 4;
                let row = &mut picture.data[at..at + row_bytes];
                let src = mapped.pData.cast::<u8>().add(y * mapped.RowPitch as usize);
                row.copy_from_slice(std::slice::from_raw_parts(src, row_bytes));
                if copy.opaque {
                    for alpha in row.iter_mut().skip(3).step_by(4) {
                        *alpha = 255;
                    }
                }
            }
            copy.context.Unmap(texture, 0);
        }
        self.copy = None;
        Ok(true)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{Duration, Instant};
    use windows::Win32::Graphics::{
        Direct2D::{
            Common::{D2D_SIZE_U, D2D1_ALPHA_MODE_PREMULTIPLIED, D2D1_PIXEL_FORMAT},
            D2D1_BITMAP_PROPERTIES1,
        },
        Dxgi::Common::DXGI_FORMAT_B8G8R8A8_UNORM,
    };

    #[test]
    fn live_backdrop_collects_cropped_pixels_and_reuses_the_texture() {
        let gfx = crate::gfx::get().expect("Direct3D or WARP");
        let mut staging = Staging::default();
        let mut result = Pixels::default();
        let bounds = D3D11_BOX {
            right: 1,
            bottom: 1,
            back: 1,
            ..Default::default()
        };
        for (alpha_mode, expected_alpha) in [
            (D2D1_ALPHA_MODE_IGNORE, 255),
            (D2D1_ALPHA_MODE_PREMULTIPLIED, 160),
        ] {
            let props = D2D1_BITMAP_PROPERTIES1 {
                pixelFormat: D2D1_PIXEL_FORMAT {
                    format: DXGI_FORMAT_B8G8R8A8_UNORM,
                    alphaMode: alpha_mode,
                },
                dpiX: 96.0,
                dpiY: 96.0,
                ..Default::default()
            };
            let input = [12u8, 45, 89, 160];
            // SAFETY: one complete BGRA pixel is supplied until creation returns.
            let bitmap = unsafe {
                gfx.dc.CreateBitmap(
                    D2D_SIZE_U {
                        width: 1,
                        height: 1,
                    },
                    Some(input.as_ptr().cast()),
                    4,
                    &props,
                )
            }
            .unwrap();
            staging
                .submit(&gfx.d3d, &bitmap, bounds, (2, 2), (1, 1))
                .unwrap();
            // Present normally submits the copy. This test has no live window.
            unsafe { gfx.d3d.GetImmediateContext().unwrap().Flush() };
            let deadline = Instant::now() + Duration::from_secs(3);
            while !staging.collect(&mut result).unwrap() {
                assert!(Instant::now() < deadline, "staging copy did not complete");
                std::thread::yield_now();
            }
            assert_eq!(&result.data[..12], &[0; 12]);
            assert_eq!(&result.data[12..], &[12, 45, 89, expected_alpha]);
            assert!(!staging.pending());
        }
    }
}
