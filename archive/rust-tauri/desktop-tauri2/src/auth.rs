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
const CHECKOUT_ENABLED: bool = false; // Enable only with the deployed checkout redirect.
const HOSTED_ORIGIN: &str = "https://app.diffusion.studio";
const HOSTED_PAGE: &str = if cfg!(feature = "electron-cutover") {
    "tauri-cutover-callback.html"
} else {
    "tauri2-callback.html"
};
const STATE_LIFETIME: Duration = Duration::from_secs(600);

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Attempt {
    state: String,
    expires: u64,
}

#[derive(Clone, Copy)]
pub enum Flow {
    Auth,
    Checkout,
}

impl Flow {
    fn host(self) -> &'static str {
        match self {
            Self::Auth => "auth",
            Self::Checkout => "checkout",
        }
    }

    pub fn event(self) -> &'static str {
        match self {
            Self::Auth => "auth:tauri-ready",
            Self::Checkout => "checkout:callback",
        }
    }
}

pub struct Checkout(pub Callback);

pub struct Callback {
    enabled: bool,
    flow: Flow,
    attempt_file: PathBuf,
    pending: Mutex<Option<(Url, u64)>>,
}

impl Callback {
    pub fn new(data: PathBuf, flow: Flow) -> Self {
        let (enabled, filename) = match flow {
            Flow::Auth => (ENABLED, "tauri-oauth-attempt.json"),
            Flow::Checkout => (CHECKOUT_ENABLED, "tauri-checkout-attempt.json"),
        };
        Self {
            enabled,
            flow,
            attempt_file: data.join(filename),
            pending: Mutex::new(None),
        }
    }

    #[cfg(test)]
    pub fn fixture(data: PathBuf, flow: Flow) -> Self {
        Self {
            enabled: true,
            ..Self::new(data, flow)
        }
    }

    pub fn begin(&self) -> io::Result<Url> {
        if !self.enabled {
            return Err(io::Error::other(match self.flow {
                Flow::Auth => "Tauri sign-in is unavailable.",
                Flow::Checkout => "Tauri checkout is unavailable.",
            }));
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
        let mut redirect = Url::parse(&format!(
            "{HOSTED_ORIGIN}/{}/{HOSTED_PAGE}",
            self.flow.host()
        ))
        .expect("valid hosted callback");
        redirect.query_pairs_mut().append_pair("state", &state);
        Ok(redirect)
    }

    pub fn receive(&self, link: &str) -> bool {
        self.enabled && self.accept(link).unwrap_or(false)
    }

    fn accept(&self, link: &str) -> io::Result<bool> {
        let Some((url, state)) = parse(self.flow, link) else {
            return Ok(false);
        };
        let mut pending = self.pending.lock().unwrap();
        let mut options = File::options();
        options.read(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
        }
        let file = options.open(&self.attempt_file)?;
        let metadata = file.metadata()?;
        if !metadata.is_file() || metadata.len() > 512 {
            return Ok(false);
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            if metadata.uid() != unsafe { libc::geteuid() }
                || metadata.mode() & 0o077 != 0
                || metadata.nlink() != 1
            {
                return Ok(false);
            }
        }
        let attempt: Attempt = serde_json::from_reader(file.take(513))?;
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

fn callback_base(flow: Flow) -> String {
    format!("{}://{}/callback", crate::identity::SCHEME, flow.host())
}

fn parse(flow: Flow, link: &str) -> Option<(Url, String)> {
    let (base, query) = link.split_once('?')?;
    if base != callback_base(flow)
        || query.len() > 1100
        || !query.bytes().all(|b| b.is_ascii_graphic())
        || !query.split('&').all(|part| {
            part.split_once('=').is_some_and(|(key, _)| {
                !key.is_empty() && key.bytes().all(|byte| byte.is_ascii_lowercase())
            })
        })
    {
        return None;
    }
    let url = Url::parse(link).ok()?;
    if url.fragment().is_some() {
        return None;
    }
    let mut fields = std::collections::BTreeMap::new();
    for (key, value) in url.query_pairs() {
        if fields.insert(key, value).is_some() {
            return None;
        }
    }
    let state = fields.remove("state")?.into_owned();
    if state.len() != 32
        || !state
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    {
        return None;
    }
    let mut canonical = Url::parse(base).ok()?;
    {
        let mut query = canonical.query_pairs_mut();
        match flow {
            Flow::Auth => {
                let code = fields.remove("code")?;
                if !(1..=1024).contains(&code.len())
                    || !code
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b"-._~".contains(&b))
                {
                    return None;
                }
                query.append_pair("code", &code);
                query.append_pair("state", &state);
            }
            Flow::Checkout => {
                let status = fields.remove("status")?;
                query.append_pair("status", &status);
                match status.as_ref() {
                    "cancel" => (),
                    "success" => match (fields.remove("plan"), fields.remove("credits")) {
                        (Some(plan), None) if matches!(plan.as_ref(), "pro" | "plus" | "max") => {
                            query.append_pair("plan", &plan);
                        }
                        (None, Some(credits))
                            if matches!(
                                credits.as_ref(),
                                "1000" | "2000" | "5000" | "10000" | "25000"
                            ) =>
                        {
                            query.append_pair("credits", &credits);
                        }
                        _ => return None,
                    },
                    _ => return None,
                }
            }
        }
        if !fields.is_empty() {
            return None;
        }
    }
    Some((canonical, state))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn callback_is_gated_bound_to_an_attempt_and_consumed_once() {
        let temp = tempfile::tempdir().unwrap();
        let mut first = Callback::new(temp.path().into(), Flow::Auth);
        let link = |state: &str| format!("{}?code=sample&state={state}", callback_base(Flow::Auth));
        assert!(first.begin().is_err());
        assert!(!first.receive(&link("00000000000000000000000000000000")));
        first.enabled = true;
        let redirect = first.begin().unwrap();
        assert_eq!(redirect.path(), format!("/auth/{HOSTED_PAGE}"));
        let state = redirect.query_pairs().next().unwrap().1.into_owned();
        let mut restarted = Callback::new(temp.path().into(), Flow::Auth);
        restarted.enabled = true;
        assert!(!restarted.receive(&link("00000000000000000000000000000000")));
        assert!(!restarted.receive(&format!("{}&code=duplicate", link(&state))));
        assert!(!restarted.receive(&format!("{}#access_token=ignored", link(&state))));
        assert!(!restarted.receive(&link(&state).replace(crate::identity::SCHEME, "foreign")));
        assert!(
            !restarted.receive(&link(&state).replace(crate::identity::SCHEME, "orbital-tauri"))
        );
        assert!(!restarted.receive(&link(&state).replace("/callback", "/other")));
        assert!(!restarted.receive(&link(&state).replace("sample", "sample%0A")));
        assert!(restarted.receive(&link(&state)));
        assert!(!restarted.receive(&link(&state)));
        assert_eq!(restarted.take(), Some(link(&state)));
        assert_eq!(restarted.take(), None);
        let mut expired = tempfile::NamedTempFile::new_in(temp.path()).unwrap();
        serde_json::to_writer(
            &mut expired,
            &Attempt {
                state: state.clone(),
                expires: now(),
            },
        )
        .unwrap();
        expired.persist(&restarted.attempt_file).unwrap();
        assert!(!restarted.receive(&link(&state)));
        assert!(!restarted.attempt_file.exists());
    }
    #[test]
    fn checkout_accepts_all_configured_credit_tiers() {
        let temp = tempfile::tempdir().unwrap();
        let checkout = Callback::fixture(temp.path().into(), Flow::Checkout);
        for credits in ["1000", "2000", "5000", "10000", "25000"] {
            let redirect = checkout.begin().unwrap();
            let state = redirect.query_pairs().next().unwrap().1;
            let success = format!(
                "{}?status=success&credits={credits}",
                callback_base(Flow::Checkout)
            );
            assert!(checkout.receive(&format!("{success}&state={state}")));
            assert_eq!(checkout.take(), Some(success));
        }
    }

    #[test]
    fn checkout_callback_is_scoped_and_consumed_once_after_restart() {
        let temp = tempfile::tempdir().unwrap();
        let mut first = Callback::new(temp.path().into(), Flow::Checkout);
        assert!(first.begin().is_err());
        first.enabled = true;
        let redirect = first.begin().unwrap();
        assert_eq!(
            redirect.origin().ascii_serialization(),
            "https://app.diffusion.studio"
        );
        assert_eq!(redirect.path(), format!("/checkout/{HOSTED_PAGE}"));
        let state = redirect.query_pairs().next().unwrap().1;
        let callback = format!(
            "{}?status=success&plan=plus&state={state}",
            callback_base(Flow::Checkout)
        );
        let mut cold = Callback::new(temp.path().into(), Flow::Checkout);
        cold.enabled = true;
        for invalid in [
            callback.replace("plan=plus", "plan=plus&credits=1000"),
            callback.replace("plan=plus", "plan=unknown"),
            callback.replace("plan=plus", "credits=01000"),
            callback.replace("status=success", "status=cancel"),
            callback.replace("/callback", "/callback/other"),
            callback.replace("://", "://user@"),
            format!("{callback}&"),
            format!("{callback}#token"),
        ] {
            assert!(!cold.receive(&invalid));
        }
        assert!(cold.receive(&callback));
        assert!(!cold.receive(&callback));
        assert_eq!(
            cold.take(),
            Some(format!(
                "{}?status=success&plan=plus",
                callback_base(Flow::Checkout)
            ))
        );
        assert_eq!(cold.take(), None);
    }
}
