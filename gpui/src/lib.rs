mod api;
mod models;
#[cfg(not(target_arch = "wasm32"))]
mod sidecar;
mod view;

use gpui_kit::{prelude::*, *};
use view::Dashboard;

#[cfg(not(target_arch = "wasm32"))]
pub fn desktop(origin: String) -> Result<(), String> {
    let origin = api::validate_origin(&origin)?;
    application().with_assets(assets::Assets).run(move |cx| {
        init(cx);
        open_window(WindowOptions::default(), cx, |window, cx| cx.new(|cx| Dashboard::new(origin, window, cx))).expect("Open CodeDeck window");
        cx.activate(true);
    });
    Ok(())
}

#[cfg(not(target_arch = "wasm32"))]
pub fn managed_desktop(script: std::path::PathBuf, root: std::path::PathBuf) -> Result<(), String> {
    let (_server, origin) = sidecar::Sidecar::start(script, root)?;
    desktop(origin)
}

#[cfg(target_arch = "wasm32")]
mod browser {
    use super::*;
    use std::{borrow::Cow,cell::RefCell,rc::Rc,sync::Arc};
    use wasm_bindgen::prelude::*;
    use gpui_kit::web::{CanvasFontFallback, WebBackendPreference, WebPlatform};
    use gpui_kit::component::theme::Theme;
    thread_local! { static APP: RefCell<Option<ApplicationHandle>> = const { RefCell::new(None) }; }

    #[wasm_bindgen]
    pub fn run(origin: String, system_font: Vec<u8>, ui_font: Vec<u8>, mono_font: Vec<u8>) -> Result<(),JsValue> {
        console_error_panic_hook::set_once();
        if APP.with(|app| app.borrow().is_some()) { return Err(JsValue::from_str("CodeDeck already initialized")); }
        gpui_kit::platform::web_init();
        let platform = Rc::new(WebPlatform::new_with_backend_and_font_fallback(false,WebBackendPreference::Auto,CanvasFontFallback::EmojiAndCjk));
        let http = Arc::new(platform.fetch_http_client());
        let app = Application::with_platform(platform).with_http_client(http).with_assets(assets::Assets::new(&origin));
        let launch = move |cx: &mut App| {
            init(cx);
            cx.text_system().add_fonts(vec![Cow::Owned(system_font),Cow::Owned(ui_font),Cow::Owned(mono_font)]).expect("Register CodeDeck browser fonts");
            Theme::update(cx, |theme| {theme.font_family="Inter Variable".into();theme.mono_font_family="JetBrains Mono".into();});
            open_window(WindowOptions::default(),cx,|window,cx| cx.new(|cx| Dashboard::new(origin,window,cx))).expect("Open browser window");
        };
        APP.with(|cell| *cell.borrow_mut() = Some(app.run_embedded(launch)));
        Ok(())
    }
}
