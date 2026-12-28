//! One D3D11 device per session, shared by its output players. The system
//! decodes directly into a composition surface. No per-frame CPU copies.
//! See Microsoft's MediaEngineDCompWin32Sample. The manager is private to
//! this session so its recovery never resets a foreground preview's device.
use anyhow::{Context, Result, ensure};
use windows::{
    Win32::{
        Foundation::{CloseHandle, HANDLE, HWND},
        Graphics::{
            Direct3D::D3D_DRIVER_TYPE_HARDWARE,
            Direct3D11::{
                D3D11_CREATE_DEVICE_BGRA_SUPPORT, D3D11_CREATE_DEVICE_VIDEO_SUPPORT,
                D3D11_SDK_VERSION, D3D11CreateDevice, ID3D11Device, ID3D11Multithread,
            },
            DirectComposition::{
                DCompositionCreateDevice, IDCompositionDevice, IDCompositionTarget,
            },
            Dxgi::IDXGIDevice,
        },
        Media::MediaFoundation::{
            IMFDXGIDeviceManager, IMFMediaEngineEx, MFCreateDXGIDeviceManager,
        },
    },
    core::Interface,
};

pub(super) struct Device {
    pub manager: IMFDXGIDeviceManager,
    gpu: ID3D11Device,
    scene: IDCompositionDevice,
}

impl Device {
    pub fn create() -> Result<Self> {
        // SAFETY: all COM objects are created in the playback apartment.
        // Media Foundation uses the video device on its own decoder threads.
        unsafe {
            let mut device = None;
            D3D11CreateDevice(
                None,
                D3D_DRIVER_TYPE_HARDWARE,
                None,
                D3D11_CREATE_DEVICE_BGRA_SUPPORT | D3D11_CREATE_DEVICE_VIDEO_SUPPORT,
                None,
                D3D11_SDK_VERSION,
                Some(&mut device),
                None,
                None,
            )?;
            let gpu = device.context("motion.gpu")?;
            let _ = gpu
                .cast::<ID3D11Multithread>()?
                .SetMultithreadProtected(true);
            let mut token = 0;
            let mut manager = None;
            MFCreateDXGIDeviceManager(&mut token, &mut manager)?;
            let manager = manager.context("motion.manager")?;
            manager.ResetDevice(&gpu, token)?;
            let scene = DCompositionCreateDevice(&gpu.cast::<IDXGIDevice>()?)?;
            Ok(Self {
                manager,
                gpu,
                scene,
            })
        }
    }
    pub fn validate(&self) -> Result<()> {
        // SAFETY: Called from the owning thread between frames.
        unsafe {
            self.gpu.GetDeviceRemovedReason()?;
            ensure!(
                self.scene.CheckDeviceState()?.as_bool(),
                "motion.deviceLost"
            );
        }
        Ok(())
    }
    pub fn attach(&self, hwnd: HWND, engine: &IMFMediaEngineEx) -> Result<Output> {
        // SAFETY: GetVideoSwapchainHandle gives the caller a new handle.
        // The target retains its tree. Drop the tree before closing the
        // handle, including failures during initialization.
        unsafe {
            let handle = Handle(engine.GetVideoSwapchainHandle()?);
            ensure!(!handle.0.is_invalid(), "motion.videoHandle");
            let surface = self.scene.CreateSurfaceFromHandle(handle.0)?;
            let visual = self.scene.CreateVisual()?;
            visual.SetContent(&surface)?;
            let target = self.scene.CreateTargetForHwnd(hwnd, true)?;
            target.SetRoot(&visual)?;
            self.scene.Commit()?;
            Ok(Output {
                _target: target,
                _handle: handle,
            })
        }
    }
}

struct Handle(HANDLE);
impl Drop for Handle {
    fn drop(&mut self) {
        if !self.0.is_invalid() {
            // SAFETY: sole owner of this handle on the Media Engine thread.
            unsafe {
                let _ = CloseHandle(self.0);
            }
        }
    }
}
pub(super) struct Output {
    _target: IDCompositionTarget,
    _handle: Handle,
}
