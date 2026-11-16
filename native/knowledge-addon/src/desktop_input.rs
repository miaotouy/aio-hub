// Copyright 2026 miaotouy(Github@miaotouy)
// SPDX-License-Identifier: Apache-2.0
use napi_derive::napi;

#[napi(object)]
pub struct DragInputState {
    pub pressed: bool,
    pub escape: bool,
}

#[napi]
pub fn drag_input_state() -> Option<DragInputState> {
    #[cfg(windows)]
    {
        use windows::Win32::UI::Input::KeyboardAndMouse::{
            GetAsyncKeyState, VK_ESCAPE, VK_LBUTTON,
        };
        Some(DragInputState {
            pressed: unsafe { GetAsyncKeyState(VK_LBUTTON.0 as i32) } < 0,
            escape: unsafe { GetAsyncKeyState(VK_ESCAPE.0 as i32) } < 0,
        })
    }
    #[cfg(not(windows))]
    {
        None
    }
}
