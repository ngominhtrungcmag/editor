use serde::{Deserialize, Serialize};
use std::{
    fs::{self, File},
    io::{self, Read},
    path::PathBuf,
    sync::Mutex,
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use subtle::ConstantTimeEq;
use url::Url;
use uuid::Uuid;

const ENABLED: bool = false; // Enable only with the deployed Tauri redirect and PKCE initiation.
const CALLBACK: &str = "orbital-tauri2://auth/callback";
const HOSTED_CALLBACK: &str = "https://app.diffusion.studio/auth/tauri2-callback.html";
const STATE_LIFETIME: Duration = Duration::from_secs(600);

#[derive(Deserialize, Serialize)]
struct Attempt {
    state: String,
    expires: u64,
}

pub struct Callback {
    enabled: bool,
    attempt_file: PathBuf,
    pending: Mutex<Option<(Url, u64)>>,
}

impl Callback {
    pub fn new(data: PathBuf) -> Self {
        Self {
            enabled: ENABLED,
            attempt_file: data.join("tauri-oauth-attempt.json"),
            pending: Mutex::new(None),
        }
    }

    pub fn begin(&self) -> io::Result<Url> {
        if !self.enabled {
            return Err(io::Error::other("Tauri sign-in is unavailable."));
        }
        let mut pending = self.pending.lock().unwrap();
        let parent = self.attempt_file.parent().unwrap();
        fs::create_dir_all(parent)?;
        let mut file = tempfile::NamedTempFile::new_in(parent)?;
        let state = Uuid::new_v4().simple().to_string();
        serde_json::to_writer(
            &mut file,
            &Attempt {
                state: state.clone(),
                expires: now() + STATE_LIFETIME.as_secs(),
            },
        )?;
        file.as_file().sync_all()?;
        file.persist(&self.attempt_file)?;
        *pending = None;
        let mut redirect = Url::parse(HOSTED_CALLBACK).expect("valid hosted callback");
        redirect.query_pairs_mut().append_pair("state", &state);
        Ok(redirect)
    }

    pub fn receive(&self, link: &str) -> bool {
        self.enabled && self.accept(link).unwrap_or(false)
    }

    fn accept(&self, link: &str) -> io::Result<bool> {
        let Some((url, state)) = parse(link) else {
            return Ok(false);
        };
        let mut pending = self.pending.lock().unwrap();
        let attempt: Attempt = serde_json::from_reader(File::open(&self.attempt_file)?.take(512))?;
        if attempt.expires <= now() || attempt.expires > now() + STATE_LIFETIME.as_secs() {
            fs::remove_file(&self.attempt_file)?;
            return Ok(false);
        }
        if !bool::from(attempt.state.as_bytes().ct_eq(state.as_bytes())) {
            return Ok(false);
        }
        fs::remove_file(&self.attempt_file)?;
        *pending = Some((url, attempt.expires));
        Ok(true)
    }

    pub fn take(&self) -> Option<String> {
        if !self.enabled {
            return None;
        }
        let (url, expires) = self.pending.lock().unwrap().take()?;
        (expires > now()).then(|| url.into())
    }
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

fn parse(link: &str) -> Option<(Url, String)> {
    let (base, query) = link.split_once('?')?;
    if base != CALLBACK || query.len() > 1100 || !query.bytes().all(|b| b.is_ascii_graphic()) {
        return None;
    }
    let url = Url::parse(link).ok()?;
    if url.fragment().is_some() {
        return None;
    }
    let mut state = None;
    let mut code = None;
    for (name, value) in url.query_pairs() {
        match name.as_ref() {
            "state"
                if state.is_none()
                    && value.len() == 32
                    && value
                        .bytes()
                        .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)) =>
            {
                state = Some(value.into_owned());
            }
            "code"
                if code.is_none()
                    && (1..=1024).contains(&value.len())
                    && value
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b"-._~".contains(&b)) =>
            {
                code = Some(value.into_owned());
            }
            _ => return None,
        }
    }
    let code = code?;
    let state = state?;
    let mut canonical = Url::parse(CALLBACK).ok()?;
    canonical
        .query_pairs_mut()
        .append_pair("code", &code)
        .append_pair("state", &state);
    Some((canonical, state))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn callback_is_gated_bound_to_an_attempt_and_consumed_once() {
        let temp = tempfile::tempdir().unwrap();
        let mut first = Callback::new(temp.path().into());
        let link = |state: &str| format!("{CALLBACK}?code=sample&state={state}");
        assert!(first.begin().is_err());
        assert!(!first.receive(&link("00000000000000000000000000000000")));
        first.enabled = true;
        let redirect = first.begin().unwrap();
        assert_eq!(redirect.path(), "/auth/tauri2-callback.html");
        let state = redirect.query_pairs().next().unwrap().1.into_owned();
        let mut restarted = Callback::new(temp.path().into());
        restarted.enabled = true;
        assert!(!restarted.receive(&link("00000000000000000000000000000000")));
        assert!(!restarted.receive(&format!("{}&code=duplicate", link(&state))));
        assert!(!restarted.receive(&format!("{}#access_token=ignored", link(&state))));
        assert!(!restarted.receive(&link(&state).replace("orbital-tauri2:", "diffusion:")));
        assert!(!restarted.receive(&link(&state).replace("orbital-tauri2:", "orbital-tauri:")));
        assert!(!restarted.receive(&link(&state).replace("/callback", "/other")));
        assert!(!restarted.receive(&link(&state).replace("sample", "sample%0A")));
        assert!(restarted.receive(&link(&state)));
        assert!(!restarted.receive(&link(&state)));
        assert_eq!(restarted.take(), Some(link(&state)));
        assert_eq!(restarted.take(), None);
        fs::write(
            &restarted.attempt_file,
            serde_json::to_vec(&Attempt {
                state: state.clone(),
                expires: now(),
            })
            .unwrap(),
        )
        .unwrap();
        assert!(!restarted.receive(&link(&state)));
        assert!(!restarted.attempt_file.exists());
    }
}
