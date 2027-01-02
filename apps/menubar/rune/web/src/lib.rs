//! A web page in a pane of the window: an artifact, opened from the address capcomd's daemon gives it. It stays on that
//! address: a link to anywhere else opens in the browser. The one place in the app that talks to AppKit and WebKit.
#![cfg(target_os = "macos")]
use block2::RcBlock;
use objc2::rc::Retained;
use objc2::runtime::ProtocolObject;
use objc2::{AnyThread, DefinedClass, MainThreadMarker, MainThreadOnly, define_class, msg_send};
use objc2_app_kit::{
    NSBackingStoreType, NSBitmapFormat, NSBitmapImageFileType, NSBitmapImageRep,
    NSColorRenderingIntent, NSColorSpace, NSDeviceRGBColorSpace, NSImage, NSWindow,
    NSWindowStyleMask,
};
use objc2_foundation::{
    NSDate, NSDateFormatter, NSDateFormatterStyle, NSDictionary, NSError, NSFullUserName, NSObject,
    NSObjectProtocol, NSPoint, NSRect, NSSize, NSString,
};
use objc2_web_kit::{
    WKContentWorld, WKScriptMessage, WKScriptMessageHandler, WKUserContentController, WKUserScript,
    WKUserScriptInjectionTime,
};
use raw_window_handle::{
    AppKitWindowHandle, HandleError, HasWindowHandle, RawWindowHandle, WindowHandle,
};
use std::cell::{Cell, RefCell};
use std::ptr::NonNull;
use std::rc::Rc;
use wry::{NewWindowResponse, PageLoadEvent, WebView, WebViewBuilder, WebViewExtMacOS};

/// What happened on the page.
#[derive(Debug, Clone, PartialEq)]
pub enum Said {
    Loaded,
    /// It stopped changing, or the pointer left it.
    Rest,
    /// What the person did on it (`work.js`).
    Did(Did),
    /// A link out of it.
    Out(String),
    /// The whole page as one file.
    File(String),
}

/// A part of the page: where it is, as a selector, and its words.
#[derive(Debug, Clone, PartialEq)]
pub struct Part {
    pub at: String,
    pub words: String,
}
#[derive(Debug, Clone, PartialEq)]
pub enum Did {
    /// Say what should change: of a part or the whole page, and the change it corrects.
    Ask {
        part: Option<Part>,
        want: String,
        after: Option<String>,
    },
    /// The same, not sent yet. Empty: there is nothing any more.
    Draft {
        part: Option<Part>,
        want: String,
        after: Option<String>,
    },
    Answer(String, String),
    Stop(String),
    Again(String),
    /// An answer to what somebody wrote on a shared page, and one not sent yet.
    Reply(String, String),
    Replying(String, String),
    /// Hand what was said to the agent, stop it, be done with it, or take it up again.
    Hand(String),
    Halt(String),
    Close(String),
    Reopen(String),
    /// Answer what the agent asks, or with what the visitor wrote.
    Pick(String, String),
    Use(String),
    /// Answer what somebody wants to do: yes, no, all or always, and all that was on the card when it was pressed.
    Wish(String, String, Vec<String>),
    /// See the page as it was before a conversation changed it, or as it is now.
    Was(String),
    /// The conversation that is open on the page now.
    Talk(Option<String>),
    /// A part was pressed, and what is said about it is written in the thread beside the page.
    Part(Part),
    /// Escape while pointing.
    Left,
}

pub struct Page {
    view: WebView,
    home: Rc<RefCell<String>>,
    /// How far down it is.
    y: Rc<Cell<u32>>,
    /// The window it is drawn in when it is only for a picture. It is never shown.
    _alone: Option<Retained<NSWindow>>,
}

/// `http://127.0.0.1:1234` of an address.
fn origin(url: &str) -> &str {
    let from = url.find("://").map_or(0, |i| i + 3);
    &url[..url[from..]
        .find(['/', '?', '#'])
        .map_or(url.len(), |i| from + i)]
}

const FILE: &str = include_str!("file.js");
/// The conversations on a page are drawn by the same script here and for the people it is shared with.
const WORK: &str = concat!(
    include_str!("../../../../../src/share/worker/talks.js.txt"),
    include_str!("work.js")
);
const REST: &str = include_str!("rest.js");

/// Our scripts run in a world of their own: the page has none of their values, can't change what they use, and has no
/// line to the app. Only this one has.
fn ours(mtm: MainThreadMarker) -> Retained<WKContentWorld> {
    unsafe { WKContentWorld::worldWithName(&NSString::from_str("capcomd"), mtm) }
}
type Hear = Box<dyn Fn(&str)>;
define_class!(
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[ivars = Hear]
    struct Ear;
    unsafe impl NSObjectProtocol for Ear {}
    unsafe impl WKScriptMessageHandler for Ear {
        #[unsafe(method(userContentController:didReceiveScriptMessage:))]
        fn heard(&self, _: &WKUserContentController, m: &WKScriptMessage) {
            if let Ok(body) = unsafe { m.body() }.downcast::<NSString>() {
                (self.ivars())(&body.to_string())
            }
        }
    }
);

/// Width, height and RGBA.
pub type Raster = (u32, u32, Vec<u8>);

struct Alone(NonNull<std::ffi::c_void>);
impl HasWindowHandle for Alone {
    fn window_handle(&self) -> Result<WindowHandle<'_>, HandleError> {
        // The view outlives the handle: its window holds it.
        Ok(unsafe {
            WindowHandle::borrow_raw(RawWindowHandle::AppKit(AppKitWindowHandle::new(self.0)))
        })
    }
}

impl Page {
    /// Open `url` in a view of the window.
    pub fn open(
        into: &impl HasWindowHandle,
        url: &str,
        said: impl Fn(Said) + 'static,
    ) -> Result<Self, String> {
        let said = Rc::new(said);
        // Where it lives. A new version lives at another address, and only `go` takes it there.
        let home = Rc::new(RefCell::new(origin(url).to_owned()));
        let at = home.clone();
        let y = Rc::new(Cell::new(0));
        let down = y.clone();
        let mtm = MainThreadMarker::new().ok_or("not the main thread")?;
        let (loaded, pointed, out, window) = (said.clone(), said.clone(), said.clone(), said);
        let view = WebViewBuilder::new()
            .with_incognito(true)
            .with_accept_first_mouse(true)
            .with_focused(false)
            .with_devtools(cfg!(debug_assertions))
            .with_on_page_load_handler(move |event, _| {
                if matches!(event, PageLoadEvent::Finished) {
                    loaded(Said::Loaded)
                }
            })
            .with_navigation_handler(move |to| {
                let here = origin(&to) == *home.borrow() || to == "about:blank";
                if !here {
                    out(Said::Out(to))
                }
                here
            })
            .with_new_window_req_handler(move |to, _| {
                window(Said::Out(to));
                NewWindowResponse::Deny
            })
            .build_as_child(into)
            .map_err(|e| e.to_string())?;
        let hear: Hear = Box::new(move |body| {
            if let Some(at) = scrolled(body) {
                down.set(at)
            } else if let Some(s) = heard(body) {
                pointed(s)
            }
        });
        // Before the first page: they are there when it starts.
        unsafe {
            let ear = Ear::alloc(mtm).set_ivars(hear);
            let ear: Retained<Ear> = msg_send![super(ear), init];
            let (world, to) = (
                ours(mtm),
                view.webview().configuration().userContentController(),
            );
            to.addScriptMessageHandler_contentWorld_name(
                ProtocolObject::from_ref(&*ear),
                &world,
                &NSString::from_str("capcomd"),
            );
            for script in [WORK, REST] {
                let script =
                    WKUserScript::initWithSource_injectionTime_forMainFrameOnly_inContentWorld(
                        WKUserScript::alloc(mtm),
                        &NSString::from_str(script),
                        WKUserScriptInjectionTime::AtDocumentStart,
                        true,
                        &world,
                    );
                to.addUserScript(&script)
            }
        }
        view.load_url(url).map_err(|e| e.to_string())?;
        Ok(Self {
            view,
            home: at,
            y,
            _alone: None,
        })
    }
    /// Show another version of it, where the last one was scrolled to.
    pub fn go(&self, url: &str) {
        *self.home.borrow_mut() = origin(url).to_owned();
        let _ = self
            .view
            .load_url(&format!("{url}#capcomd-y={}", self.y.get()));
    }
    pub fn reload(&self) {
        let _ = self.view.reload();
    }
    /// Say on the page who is at work on what, and whether parts of it can be pressed.
    pub fn work(&self, json: &str) {
        self.run(&format!("globalThis.capcomd?.({json})"))
    }
    /// Run something of ours, in our own world.
    fn run(&self, script: &str) {
        let Some(mtm) = MainThreadMarker::new() else {
            return;
        };
        unsafe {
            self.view
                .webview()
                .evaluateJavaScript_inFrame_inContentWorld_completionHandler(
                    &NSString::from_str(script),
                    None,
                    &ours(mtm),
                    None,
                )
        }
    }
    pub fn focus(&self) {
        let _ = self.view.focus();
    }
    /// The keys go to the app's own window again.
    pub fn release(&self) {
        let _ = self.view.focus_parent();
    }
    /// Say what the page is as one file; with its scripts when it needs nothing else to run.
    pub fn file(&self, scripts: bool) {
        self.run(&format!("({FILE})({scripts});0"))
    }
    /// Fade it while it shows what it had last.
    pub fn dim(&self, on: bool) {
        let to = if on { ".5" } else { "" };
        let _ = self.view.evaluate_script(&format!(
            "document.body&&(document.body.style.transition='opacity .2s',document.body.style.opacity='{to}')"
        ));
    }
    /// What it looks like now.
    pub fn picture(&self, done: impl FnOnce(Option<Raster>) + 'static) {
        let done = std::cell::RefCell::new(Some(done));
        let block = RcBlock::new(move |image: *mut NSImage, _: *mut NSError| {
            // WebKit gives a picture or an error, both only for the length of this call.
            let raster = unsafe { image.as_ref() }.and_then(raster);
            if let Some(done) = done.borrow_mut().take() {
                done(raster)
            }
        });
        unsafe {
            self.view
                .webview()
                .takeSnapshotWithConfiguration_completionHandler(None, &block)
        }
    }
    /// The page at `url`, out of sight, for a picture of it.
    pub fn alone(
        url: &str,
        (w, h): (f64, f64),
        said: impl Fn(Said) + 'static,
    ) -> Result<Self, String> {
        let mtm = MainThreadMarker::new().ok_or("not the main thread")?;
        let frame = NSRect::new(NSPoint::new(0., 0.), NSSize::new(w, h));
        // A web view wants a window, or it panics. This one is never ordered in.
        let window = unsafe {
            let w = NSWindow::initWithContentRect_styleMask_backing_defer(
                NSWindow::alloc(mtm),
                frame,
                NSWindowStyleMask::Borderless,
                NSBackingStoreType::Buffered,
                false,
            );
            w.setReleasedWhenClosed(false);
            w
        };
        let view = window.contentView().ok_or("no view")?;
        let into = Alone(NonNull::from(&*view).cast());
        let mut page = Self::open(&into, url, said)?;
        page.view.webview().setFrame(frame);
        page._alone = Some(window);
        Ok(page)
    }
}

fn raster(image: &NSImage) -> Option<Raster> {
    let tiff = image.TIFFRepresentation()?;
    let rep = NSBitmapImageRep::initWithData(NSBitmapImageRep::alloc(), &tiff)?;
    let rep = rep.bitmapImageRepByConvertingToColorSpace_renderingIntent(
        &NSColorSpace::sRGBColorSpace(),
        NSColorRenderingIntent::Default,
    )?;
    let (w, h) = (rep.pixelsWide() as usize, rep.pixelsHigh() as usize);
    let (each, row) = (rep.samplesPerPixel() as usize, rep.bytesPerRow() as usize);
    let odd = NSBitmapFormat::AlphaFirst | NSBitmapFormat::FloatingPointSamples;
    if rep.isPlanar()
        || rep.bitsPerSample() != 8
        || rep.bitsPerPixel() as usize != each * 8
        || !matches!(each, 3 | 4)
        || rep.bitmapFormat().intersects(odd)
        || w * h == 0
        || rep.bitmapData().is_null()
    {
        return None;
    }
    // The rep holds `row` bytes for each of its `h` rows, and lives until the end of this function.
    let from = unsafe { std::slice::from_raw_parts(rep.bitmapData(), row * h) };
    let mut to = Vec::with_capacity(w * h * 4);
    for line in from.chunks_exact(row) {
        for p in line[..w * each].chunks_exact(each) {
            to.extend_from_slice(&[p[0], p[1], p[2], 255])
        }
    }
    Some((w as u32, h as u32, to))
}

/// Half as wide and half as high: a card needs no more, and there can be hundreds.
pub fn halve((w, h, from): Raster) -> Raster {
    let (to_w, to_h) = (w / 2, h / 2);
    if to_w < 400 || to_h == 0 {
        return (w, h, from);
    }
    let mut to = Vec::with_capacity((to_w * to_h * 4) as usize);
    let at = |x: u32, y: u32, c: usize| from[((y * w + x) * 4) as usize + c] as u32;
    for y in 0..to_h {
        for x in 0..to_w {
            for c in 0..4 {
                let sum = at(2 * x, 2 * y, c)
                    + at(2 * x + 1, 2 * y, c)
                    + at(2 * x, 2 * y + 1, c)
                    + at(2 * x + 1, 2 * y + 1, c);
                to.push((sum / 4) as u8)
            }
        }
    }
    (to_w, to_h, to)
}
/// Keep a picture as a PNG. One that can't be kept is taken again.
pub fn save(path: &std::path::Path, (w, h, rgba): &Raster) -> Option<()> {
    let rep = unsafe {
        NSBitmapImageRep::initWithBitmapDataPlanes_pixelsWide_pixelsHigh_bitsPerSample_samplesPerPixel_hasAlpha_isPlanar_colorSpaceName_bytesPerRow_bitsPerPixel(
            NSBitmapImageRep::alloc(),
            std::ptr::null_mut(),
            *w as isize,
            *h as isize,
            8,
            4,
            true,
            false,
            NSDeviceRGBColorSpace,
            *w as isize * 4,
            32,
        )
    }?;
    if rep.bitmapData().is_null() || rgba.len() != (*w * *h * 4) as usize {
        return None;
    }
    // It was just made with this many bytes, all its own.
    unsafe { std::ptr::copy_nonoverlapping(rgba.as_ptr(), rep.bitmapData(), rgba.len()) };
    let rep = rep.bitmapImageRepByRetaggingWithColorSpace(&NSColorSpace::sRGBColorSpace())?;
    let png = unsafe {
        rep.representationUsingType_properties(NSBitmapImageFileType::PNG, &NSDictionary::new())
    }?;
    std::fs::create_dir_all(path.parent()?).ok()?;
    std::fs::write(path, png.to_vec()).ok()
}
pub fn load(path: &std::path::Path) -> Option<Raster> {
    let file = NSString::from_str(path.to_str()?);
    raster(&*NSImage::initWithContentsOfFile(NSImage::alloc(), &file)?)
}
/// What the person calls themselves on this Mac.
pub fn me() -> String {
    NSFullUserName().to_string()
}
/// The year it is on the person's Mac.
pub fn year(ms: i64) -> String {
    let form = NSDateFormatter::new();
    form.setDateFormat(Some(&NSString::from_str("yyyy")));
    form.stringFromDate(&NSDate::dateWithTimeIntervalSince1970(ms as f64 / 1000.))
        .to_string()
}

/// A moment as the person's Mac writes it: the time today, the day too before that.
pub fn when(ms: i64) -> String {
    let say = |ms: i64, day, time| {
        let at = NSDate::dateWithTimeIntervalSince1970(ms as f64 / 1000.);
        NSDateFormatter::localizedStringFromDate_dateStyle_timeStyle(&at, day, time).to_string()
    };
    let (none, short) = (
        NSDateFormatterStyle::NoStyle,
        NSDateFormatterStyle::ShortStyle,
    );
    let now = NSDate::now().timeIntervalSince1970() * 1000.;
    let today = say(ms, short, none) == say(now as i64, short, none);
    let day = if today {
        none
    } else {
        NSDateFormatterStyle::MediumStyle
    };
    say(ms, day, short)
}

/// Words from a page, for a message: one line of them, and not many.
fn one_line(s: &str) -> String {
    let s: String = s
        .split(|c: char| c.is_whitespace() || c.is_control())
        .filter(|w| !w.is_empty())
        .collect::<Vec<_>>()
        .join(" ");
    s.chars().take(300).collect()
}

/// A page as a file. Opened from there nothing else guards it: it may reach nothing, and run only what it came with.
fn whole(html: &str, scripts: bool) -> String {
    let run = if scripts {
        " script-src 'unsafe-inline';"
    } else {
        ""
    };
    format!(
        "<!doctype html>\n<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; media-src data:; base-uri 'none'; form-action 'none';{run}\">\n{html}"
    )
}
fn scrolled(body: &str) -> Option<u32> {
    let mut parts = body.split('\u{1f}');
    (parts.next() == Some("do") && parts.next() == Some("at"))
        .then(|| parts.nth(1)?.parse().ok())?
}
/// What our scripts say of the page, and of what the person does on it.
fn heard(body: &str) -> Option<Said> {
    if body == "rest" {
        return Some(Said::Rest);
    }
    let (what, rest) = body.split_once('\u{1f}')?;
    match what {
        "file" => {
            let (scripts, html) = rest.split_once('\u{1f}')?;
            Some(Said::File(whole(html, scripts == "1")))
        }
        "do" => did(rest).map(Said::Did),
        _ => None,
    }
}
fn did(rest: &str) -> Option<Did> {
    let parts: Vec<&str> = rest.splitn(5, '\u{1f}').collect();
    let [kind, id, text, at, words] = parts[..] else {
        return None;
    };
    let after = (!id.is_empty()).then(|| id.to_owned());
    // A part that can't be said isn't the whole page.
    if at.len() > 1000 {
        return None;
    }
    let part = (!at.is_empty()).then(|| Part {
        at: at.split(char::is_control).collect(),
        words: one_line(words),
    });
    let want = text.to_owned();
    Some(match kind {
        "ask" if !want.trim().is_empty() => Did::Ask { part, want, after },
        "part" => Did::Part(part?),
        "draft" => Did::Draft { part, want, after },
        "answer" => Did::Answer(after?, want),
        "stop" => Did::Stop(after?),
        "again" => Did::Again(after?),
        "reply" if !want.trim().is_empty() => Did::Reply(after?, want),
        "replying" => Did::Replying(after?, want),
        "hand" => Did::Hand(after?),
        "halt" => Did::Halt(after?),
        "close" => Did::Close(after?),
        "reopen" => Did::Reopen(after?),
        "pick" if !want.trim().is_empty() => Did::Pick(after?, want),
        "use" => Did::Use(after?),
        "wish" => {
            let mut all = want.split(' ').map(str::to_owned);
            let how = all.next()?;
            if !matches!(&*how, "yes" | "no" | "all" | "always") {
                return None;
            }
            Did::Wish(after?, how, all.collect())
        }
        "was" => Did::Was(after?),
        "talk" => Did::Talk(after),
        "left" => Did::Left,
        _ => return None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn origins() {
        assert_eq!(origin("http://127.0.0.1:80/?k=1"), "http://127.0.0.1:80");
        assert_eq!(origin("http://127.0.0.1:80"), "http://127.0.0.1:80");
        assert_eq!(
            origin("http://127.0.0.1:80.evil.com/x"),
            "http://127.0.0.1:80.evil.com"
        );
        assert_eq!(origin("mailto:a@b.c"), "mailto:a@b.c");
    }
    #[test]
    fn what_is_heard() {
        let did = |rest: &str| heard(&format!("do\u{1f}{rest}"));
        assert_eq!(
            did("left\u{1f}\u{1f}\u{1f}\u{1f}"),
            Some(Said::Did(Did::Left))
        );
        assert_eq!(
            did("ask\u{1f}chg-1\u{1f}Make it one bar\u{1f}body > p\u{1f}Orbit\u{7}\n rollout"),
            Some(Said::Did(Did::Ask {
                part: Some(Part {
                    at: "body > p".into(),
                    words: "Orbit rollout".into()
                }),
                want: "Make it one bar".into(),
                after: Some("chg-1".into())
            }))
        );
        assert_eq!(did("ask\u{1f}\u{1f} \u{1f}\u{1f}"), None);
        assert_eq!(
            did("reply\u{1f}tlk-1\u{1f}This year?\u{1f}\u{1f}"),
            Some(Said::Did(Did::Reply("tlk-1".into(), "This year?".into())))
        );
        assert_eq!(
            did("hand\u{1f}tlk-1\u{1f}\u{1f}\u{1f}"),
            Some(Said::Did(Did::Hand("tlk-1".into())))
        );
        assert_eq!(did("hand\u{1f}\u{1f}\u{1f}\u{1f}"), None);
        assert_eq!(
            did("pick\u{1f}tlk-1\u{1f}A softer green\u{1f}\u{1f}"),
            Some(Said::Did(Did::Pick(
                "tlk-1".into(),
                "A softer green".into()
            )))
        );
        assert_eq!(
            did("talk\u{1f}\u{1f}\u{1f}\u{1f}"),
            Some(Said::Did(Did::Talk(None)))
        );
        let far = "div > ".repeat(200);
        assert_eq!(
            did(&format!("ask\u{1f}\u{1f}Red\u{1f}{far}p\u{1f}Hi")),
            None
        );
        assert_eq!(scrolled("do\u{1f}at\u{1f}\u{1f}240\u{1f}\u{1f}"), Some(240));
        assert_eq!(heard("{\"cmd\":1}"), None);
        let Some(Said::File(file)) = heard("file\u{1f}\u{1f}<html lang=\"en\">") else {
            panic!()
        };
        assert!(
            file.starts_with("<!doctype html>\n<meta http-equiv") && !file.contains("script-src")
        );
    }
}
