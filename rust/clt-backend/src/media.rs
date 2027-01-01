use tokio::sync::mpsc;

const ACTIONS: [(&str, u8); 6] = [
    ("prev", 0xB1),
    ("next", 0xB0),
    ("playpause", 0xB3),
    ("volup", 0xAF),
    ("voldown", 0xAE),
    ("mute", 0xAD),
];

#[derive(Clone)]
pub struct MediaController {
    tx: mpsc::Sender<String>,
}

impl MediaController {
    pub fn new(dry_run: bool) -> Self {
        let (tx, mut rx) = mpsc::channel::<String>(8);
        let dry = dry_run;
        tokio::spawn(async move {
            while let Some(action) = rx.recv().await {
                if dry {
                    tokio::time::sleep(std::time::Duration::from_millis(20)).await;
                    continue;
                }
                if let Err(err) = tokio::task::spawn_blocking(move || inject(&action)).await {
                    tracing::warn!(?err, "media key task failed");
                }
            }
        });
        Self { tx }
    }

    pub fn dispatch(&self, action: &str) -> bool {
        if !ACTIONS.iter().any(|(name, _)| *name == action) {
            return false;
        }
        self.tx.try_send(action.to_owned()).is_ok()
    }
}

pub(crate) fn inject(action: &str) {
    let Some((_, key)) = ACTIONS.iter().find(|(name, _)| *name == action) else { return };
    #[cfg(windows)]
    unsafe {
        use windows::Win32::UI::Input::KeyboardAndMouse::{keybd_event, KEYEVENTF_KEYUP};
        keybd_event(*key, 0, Default::default(), 0);
        std::thread::sleep(std::time::Duration::from_millis(15));
        keybd_event(*key, 0, KEYEVENTF_KEYUP, 0);
    }
    #[cfg(not(windows))]
    {
        let _ = key;
    }
}
