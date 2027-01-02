//! Files on their way to an agent: dragged over a thread, waiting beside the words, and sent with
//! them. Each belongs to the box it will be sent from.
use crate::{Command, State, field, rows, view::viewer};
use serde_json::{Value, json};
use std::path::{Path, PathBuf};

/// The box a file waits in: a thread's, a new tab's, or the goal's.
pub type Place = (String, String);
pub fn goal() -> Place {
    (String::new(), "goal".into())
}
pub fn tab(id: &str) -> Place {
    (String::new(), id.into())
}
pub const MOST_BYTES: u64 = 100 * 1024 * 1024;
const MOST: usize = 50;
/// How many are decoded before anybody asks to see them all.
const EARLY: usize = 12;

#[derive(Clone, Debug)]
pub enum Sent {
    Going,
    /// The daemon has it.
    Here(Value),
    /// Why it can't go.
    No(String),
}
#[derive(Clone, Debug)]
pub struct Attached {
    /// The same from the drag to the message it is sent in.
    pub key: u64,
    pub path: PathBuf,
    pub name: String,
    pub media: &'static str,
    pub bytes: u64,
    pub size: Option<(u32, u32)>,
    pub folder: bool,
    pub state: Sent,
}
/// A drag from another app over one of the boxes.
pub struct Drag {
    pub to: Place,
    pub files: Vec<Attached>,
    /// Where it is, in the points of what it is over.
    pub at: rune::Live<[f32; 2]>,
}
#[derive(Default)]
pub struct Files {
    pub waiting: std::collections::HashMap<Place, Vec<Attached>>,
    pub drag: Option<Drag>,
    /// The drag that just ended here. A drop says it left first, and goes on with its files.
    left: Option<Drag>,
    /// What went out with a message the daemon hasn't answered yet.
    pub out: std::collections::HashMap<Place, Vec<Value>>,
    /// Return was pressed while a file was still going up.
    pub hold: Option<Place>,
    /// Which element a sent file was while it waited, so it is the same one in the message.
    pub flown: std::collections::HashMap<String, u64>,
    /// The last pictures that went up: where each is on this Mac, and in the message.
    own: std::collections::VecDeque<(String, String)>,
    /// The width each box has for its files.
    pub room: std::collections::HashMap<Place, f32>,
    /// The thread in the sidebar a drag is held over, and which time that is.
    pub over: Option<(Place, u64)>,
    next: u64,
}

pub fn media(name: &str) -> &'static str {
    match name
        .rsplit_once('.')
        .map(|p| p.1.to_lowercase())
        .as_deref()
        .unwrap_or("")
    {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "pdf" => "application/pdf",
        "json" => "application/json",
        "txt" | "md" | "log" | "csv" | "ts" | "tsx" | "js" | "jsx" | "mjs" | "rs" | "py" | "go"
        | "rb" | "java" | "kt" | "swift" | "c" | "h" | "cpp" | "css" | "html" | "svg" | "xml"
        | "yaml" | "yml" | "toml" | "sh" | "sql" => "text/plain",
        _ => "application/octet-stream",
    }
}
/// A picture's size from the first bytes of its file.
pub fn dimensions(b: &[u8]) -> Option<(u32, u32)> {
    let be = |i: usize| Some(u32::from(*b.get(i)?) << 8 | u32::from(*b.get(i + 1)?));
    let le = |i: usize| Some(u32::from(*b.get(i + 1)?) << 8 | u32::from(*b.get(i)?));
    let size = if b.starts_with(b"\x89PNG") {
        (be(16)? << 16 | be(18)?, be(20)? << 16 | be(22)?)
    } else if b.starts_with(b"GIF8") {
        (le(6)?, le(8)?)
    } else if b.starts_with(b"RIFF") && b.get(8..12)? == b"WEBP" {
        match b.get(12..16)? {
            b"VP8X" => (
                (le(24)? | u32::from(*b.get(26)?) << 16) + 1,
                (le(27)? | u32::from(*b.get(29)?) << 16) + 1,
            ),
            b"VP8 " => (le(26)? & 0x3fff, le(28)? & 0x3fff),
            _ => return None,
        }
    } else if b.starts_with(&[0xff, 0xd8]) {
        let mut at = 2;
        loop {
            if *b.get(at)? != 0xff {
                return None;
            }
            match *b.get(at + 1)? {
                0xff => at += 1,
                0xc0..=0xc3 | 0xc5..=0xc7 | 0xc9..=0xcb | 0xcd..=0xcf => {
                    break (be(at + 7)?, be(at + 5)?);
                }
                _ => at += 2 + be(at + 2)? as usize,
            }
        }
    } else {
        return None;
    };
    (size.0 > 0 && size.1 > 0).then_some(size)
}
/// What a file is, before it is read.
fn peek(key: u64, path: &Path) -> Attached {
    let name = path
        .file_name()
        .unwrap_or(path.as_os_str())
        .to_string_lossy()
        .into_owned();
    let mut out = Attached {
        key,
        path: path.to_owned(),
        media: media(&name),
        name,
        bytes: 0,
        size: None,
        folder: false,
        state: Sent::Going,
    };
    match std::fs::metadata(path) {
        Ok(m) if m.is_dir() => out.folder = true,
        Ok(m) => {
            out.bytes = m.len();
            if m.len() > MOST_BYTES {
                out.state = Sent::No("Over 100 MB".into())
            } else if out.media.starts_with("image/") {
                use std::io::Read;
                let mut head = Vec::new();
                if let Ok(f) = std::fs::File::open(path) {
                    let _ = f.take(256 * 1024).read_to_end(&mut head);
                }
                out.size = dimensions(&head)
            }
        }
        Err(_) => out.state = Sent::No("Can't be read".into()),
    }
    out
}
/// The words of a goal that is only files.
pub fn words(files: &[Value]) -> String {
    match files {
        [one] => format!("Look at {}", field(one, "name")),
        all => format!("Look at these {} files", all.len()),
    }
}
/// What was said beside the files: nothing, when the words were only standing in for some.
pub fn said<'a>(text: &'a str, files: &[Value]) -> &'a str {
    if !files.is_empty() && text.trim() == words(files) {
        ""
    } else {
        text
    }
}
pub fn content(file: &Value) -> String {
    format!("files/{}/content", crate::seg(field(file, "id")))
}

impl State {
    pub fn waiting(&self, to: &Place) -> &[Attached] {
        self.files.waiting.get(to).map_or(&[], Vec::as_slice)
    }
    /// The drag over this box, if there is one.
    pub fn dragged(&self, to: &Place) -> Option<&Drag> {
        self.files.drag.as_ref().filter(|d| d.to == *to)
    }
    /// Whether there is something to send.
    pub fn sendable(&self, to: &Place, text: &str) -> bool {
        !text.trim().is_empty()
            || self
                .waiting(to)
                .iter()
                .any(|f| !matches!(f.state, Sent::No(_)))
    }
    fn peek(&mut self, paths: &[PathBuf]) -> Vec<Attached> {
        let files: Vec<_> = paths
            .iter()
            .take(MOST)
            .map(|p| {
                self.files.next += 1;
                peek(self.files.next, p)
            })
            .collect();
        for f in files
            .iter()
            .filter(|f| f.media.starts_with("image/") && !matches!(f.state, Sent::No(_)))
            .take(EARLY)
        {
            self.want_picture(f.path.to_string_lossy().into_owned())
        }
        files
    }
    pub fn drag_over(&mut self, to: Place, paths: &[PathBuf], at: [f32; 2]) {
        let files = self.peek(paths);
        self.files.drag = Some(Drag {
            to,
            files,
            at: rune::Live::new(at),
        })
    }
    pub fn drag_out(&mut self, to: &Place) {
        if self.dragged(to).is_some() {
            self.files.left = self.files.drag.take()
        }
    }
    /// Files join a box: the ones the drag already showed there, or new ones.
    pub fn attach(&mut self, to: Place, paths: &[PathBuf]) {
        // A folder on a new project's box is the project.
        if let [one] = paths
            && to == goal()
            && self.page == crate::Page::Home
            && self.prefs.repo.is_empty()
            && one.is_dir()
        {
            self.files.drag = None;
            self.files.left = None;
            self.held = None;
            self.add_folder(&one.to_string_lossy());
            return;
        }
        let ended = self.files.drag.take().or(self.files.left.take());
        let shown = ended
            .filter(|d| d.to == to && d.files.iter().map(|f| &f.path).eq(paths.iter().take(MOST)));
        let files = match shown {
            Some(d) => d.files,
            None => self.peek(paths),
        };
        let room = MOST.saturating_sub(self.waiting(&to).len());
        if paths.len() > room {
            self.error = format!("A message can include up to {MOST} files.")
        }
        for f in files.into_iter().take(room) {
            if !matches!(f.state, Sent::No(_)) {
                self.send(Command::Attach(f.key, f.path.clone(), f.folder))
            }
            self.files.waiting.entry(to.clone()).or_default().push(f)
        }
    }
    /// A picture from the clipboard is a file like any other.
    pub fn attach_png(&mut self, to: Place, png: &[u8]) {
        self.files.next += 1;
        let dir = std::env::temp_dir().join(format!(
            "capcomd-pasted-{}-{}",
            std::process::id(),
            self.files.next
        ));
        let path = dir.join("Pasted image.png");
        match std::fs::create_dir_all(&dir).and_then(|()| std::fs::write(&path, png)) {
            Ok(()) => self.attach(to, &[path]),
            Err(e) => self.error = format!("Couldn't paste the picture: {e}"),
        }
    }
    pub fn detach(&mut self, to: &Place, key: u64) {
        if let Some(all) = self.files.waiting.get_mut(to) {
            all.retain(|f| f.key != key)
        }
        self.release()
    }
    pub fn attached(&mut self, key: u64, result: Result<Value, String>) {
        let Some(f) = self
            .files
            .waiting
            .values_mut()
            .flatten()
            .find(|f| f.key == key)
        else {
            return;
        };
        match result {
            Ok(v) => {
                // The picture is here already: the message shows it without reading it again.
                let own = f.path.to_string_lossy().into_owned();
                if let Some(p) = self.pictures.get(&own).cloned() {
                    self.pictures.insert(content(&v), p);
                    self.files.own.push_back((own, content(&v)));
                    if self.files.own.len() > MOST {
                        self.files.own.pop_front();
                    }
                }
                self.files.flown.insert(field(&v, "id").into(), key);
                f.state = Sent::Here(v)
            }
            Err(m) => f.state = Sent::No(m),
        }
        self.release()
    }
    /// Send what was waiting for its files.
    fn release(&mut self) {
        let Some(to) = self.files.hold.clone() else {
            return;
        };
        if self
            .waiting(&to)
            .iter()
            .any(|f| matches!(f.state, Sent::Going))
        {
            return;
        }
        self.files.hold = None;
        if to == goal() {
            if self.page == crate::Page::Member {
                self.start_member()
            } else {
                self.start()
            }
        } else if to.0.is_empty() {
            self.start_tab(&to.1)
        } else {
            self.message(&to.1)
        }
    }
    /// The files that go with what is being sent; none while one is still on its way up, and then it
    /// is sent as soon as that is done.
    pub fn outgoing(&mut self, to: &Place) -> Option<Vec<Value>> {
        let all = self.waiting(to);
        if all.iter().any(|f| matches!(f.state, Sent::Going)) {
            self.files.hold = Some(to.clone());
            return None;
        }
        let out: Vec<Value> = all
            .iter()
            .filter_map(|f| match &f.state {
                Sent::Here(v) => Some(v.clone()),
                _ => None,
            })
            .collect();
        self.files.out.insert(to.clone(), out.clone());
        Some(out)
    }
    /// The daemon has the message: its files leave the box.
    pub fn went(&mut self, to: &Place) -> Vec<Value> {
        let out = self.files.out.remove(to).unwrap_or_default();
        if !out.is_empty()
            && let Some(all) = self.files.waiting.get_mut(to)
        {
            // One that couldn't go was said so; it doesn't stay for the next message.
            all.retain(|f| match &f.state {
                Sent::Here(v) => !out.iter().any(|o| o["id"] == v["id"]),
                Sent::Going => true,
                Sent::No(_) => false,
            })
        }
        out
    }
    /// A file can be up before its own picture is read: the message gets it then too.
    pub fn own_picture(&mut self, path: &str) {
        let Some(p) = self.pictures.get(path).filter(|p| p.is_ready()).cloned() else {
            return;
        };
        for (_, sent) in self.files.own.iter().filter(|(own, _)| own == path) {
            self.pictures.insert(sent.clone(), p.clone());
        }
    }
    /// Opening a thread lets go of pictures, but not of the ones just sent to it.
    pub fn forget_pictures(&mut self) {
        let own = &self.files.own;
        self.pictures.retain(|k, p| {
            p.is_ready()
                && (k.starts_with("artifact/") || own.iter().any(|(a, b)| a == k || b == k))
        });
    }
    pub fn want_picture(&mut self, path: String) {
        if !self.pictures.contains_key(&path) {
            self.pictures.insert(path.clone(), viewer::Picture::Loading);
            self.send(Command::Preview(path, false))
        }
    }
    /// Read the pictures sent in the threads on screen, the latest first.
    pub fn load_sent(&mut self) {
        let goals = self
            .runs
            .iter()
            .filter(|r| self.visible(field(r, "id")))
            .flat_map(|r| rows(&r["files"]));
        let wanted: Vec<String> = self
            .messages
            .iter()
            .rev()
            .flat_map(|m| rows(&m["files"]).iter().take(8))
            .chain(goals.take(8))
            .filter(|f| field(f, "mediaType").starts_with("image/"))
            .map(content)
            .take(4 * EARLY)
            .collect();
        for path in wanted {
            self.want_picture(path)
        }
    }
    /// A drag rests on a thread in the sidebar: held there, it opens.
    pub fn hold_over(&mut self, to: Option<Place>) {
        self.files.next += 1;
        let stamp = self.files.next;
        self.files.over = to.map(|to| (to, stamp));
        if self.files.over.is_some() {
            self.send(Command::Hold(stamp))
        }
    }
    pub fn held_over(&mut self, stamp: u64) {
        if let Some((to, _)) = self.files.over.take_if(|o| o.1 == stamp) {
            self.attend(&to.0, &to.1)
        }
    }
    /// The box of the thread in front.
    pub fn front(&self) -> Place {
        let id = self.focus().to_owned();
        if self.panes.tabs.contains_key(&id) {
            tab(&id)
        } else {
            (self.run_of(&id).to_owned(), id)
        }
    }
}
pub fn ids(files: &[Value]) -> Value {
    json!(files.iter().map(|f| field(f, "id")).collect::<Vec<_>>())
}
