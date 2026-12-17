use crate::{APP_URL, app_origin, scoped_fs::Result};
use tauri::{Url, WebviewWindow};
use uuid::Uuid;

pub(crate) enum Load {
    Committed,
    Finished,
    Failed,
}

pub(crate) struct Document {
    token: Uuid,
    query: Option<String>,
}

impl Default for Document {
    fn default() -> Self {
        Self {
            token: Uuid::new_v4(),
            query: None,
        }
    }
}

impl Document {
    pub(crate) fn for_project(id: &str) -> Result<(Self, Url)> {
        let mut url = Url::parse(APP_URL)?;
        url.query_pairs_mut()
            .append_pair("session", &Uuid::new_v4().simple().to_string());
        url.set_fragment(Some(&format!("/projects/{id}")));
        Ok((
            Self {
                query: url.query().map(str::to_owned),
                ..Self::default()
            },
            url,
        ))
    }

    pub(crate) fn admits(&self, token: Option<Uuid>) -> bool {
        token == Some(self.token)
    }

    pub(crate) fn token(&self) -> Uuid {
        self.token
    }

    fn script(&self, url: &Url, acknowledge: bool) -> Result<String> {
        if !app_origin(url) || url.path() != "/" || url.query() != self.query.as_deref() {
            return Err("Unexpected desktop document.".into());
        }
        let mut expected = url.clone();
        expected.set_fragment(None);
        let url = serde_json::to_string(expected.as_str())?;
        let token = serde_json::to_string(&self.token)?;
        // Eval can be delivered after another navigation. Check the expected
        // address inside the main frame before publishing the document token.
        Ok(format!(
            r##"(async () => {{
            if (window !== window.top || location.href.split("#")[0] !== {url}) return;
            if ({acknowledge}) {{
                try {{
                    const reply = await window.__TAURI__.core.invoke("main_request", {{
                        document: {token},
                        request: {{ id: "document-ready", channel: "window:document-ready", data: null }},
                    }});
                    if (reply?.ok !== true) return;
                }} catch {{
                    return;
                }}
                if (location.href.split("#")[0] !== {url}) return;
            }}
            Object.defineProperty(window, "__orbitalDocument", {{ value: {token}, configurable: true }});
            window.dispatchEvent(new Event("orbital-native-document"));
        }})()"##
        ))
    }

    pub(crate) fn refresh(&mut self, window: &WebviewWindow, url: &Url) {
        let next = Self {
            token: Uuid::new_v4(),
            query: self.query.clone(),
        };
        if next.deliver(window, url, false).is_ok() {
            *self = next;
        }
    }

    pub(crate) fn deliver(
        &self,
        window: &WebviewWindow,
        url: &Url,
        acknowledge: bool,
    ) -> Result<()> {
        window.eval(self.script(url, acknowledge)?)?;
        Ok(())
    }
}

// CEF alpha.8's inert initial document, as emitted by its native frame.
const CEF_PLACEHOLDER: &str = concat!(
    "data:text/html;charset=utf-8,",
    "%3C!doctype%20html%3E",
    "%3Chtml%20data-tauri-cef-internal%3D%22initial-load%22%3E",
    "%3Chead%3E",
    "%3Cmeta%20charset%3D%22utf-8%22%3E",
    "%3Ctitle%3ETauri%20CEF%20Initial%20Load%3C%2Ftitle%3E",
    "%3C%2Fhead%3E",
    "%3Cbody%20data-tauri-cef-internal%3D%22initial-load%22%3E",
    "%3C!--%20Tauri%20CEF%20internal%20initial%20load%20placeholder%20--%3E",
    "%3C%2Fbody%3E",
    "%3C%2Fhtml%3E",
);

pub(crate) fn is_placeholder(url: &str) -> bool {
    matches!(url, "about:blank" | CEF_PLACEHOLDER)
}

#[derive(Default)]
pub(crate) enum Recovery {
    #[default]
    AwaitingDocument,
    Placeholder,
    Failed,
    Stopping,
    RetryCheckScheduled,
    RetryTaken,
    Done,
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum RetryAction {
    StopLoad,
    LoadRoot,
}

impl Recovery {
    pub(crate) fn committed(&mut self, url: &str) {
        if !is_placeholder(url) {
            self.close();
        } else if matches!(self, Self::AwaitingDocument) {
            *self = Self::Placeholder;
        }
    }

    pub(crate) fn started(&mut self, url: &str) {
        if url != APP_URL && !is_placeholder(url) {
            self.close();
        }
    }

    pub(crate) fn close(&mut self) {
        *self = Self::Done;
    }

    pub(crate) fn failed(&mut self, url: &str) {
        if url == APP_URL && matches!(self, Self::Placeholder) {
            *self = Self::Failed;
        }
    }

    pub(crate) fn finished_loading(&mut self) -> bool {
        if matches!(self, Self::Failed | Self::Stopping) {
            *self = Self::RetryCheckScheduled;
            return true;
        }
        false
    }

    pub(crate) fn take_retry(
        &mut self,
        loading: bool,
        current_url: Option<&str>,
        deadline_elapsed: bool,
    ) -> std::result::Result<RetryAction, &'static str> {
        match self {
            Self::Done | Self::RetryTaken => return Err("recovery closed"),
            Self::AwaitingDocument => return Err("no committed placeholder"),
            Self::Failed => return Err("waiting for failed load to finish"),
            Self::Stopping => return Err("waiting for stopped load to finish"),
            Self::Placeholder | Self::RetryCheckScheduled => {}
        }
        if loading {
            if deadline_elapsed
                && current_url == Some(CEF_PLACEHOLDER)
                && matches!(self, Self::Placeholder)
            {
                *self = Self::Stopping;
                return Ok(RetryAction::StopLoad);
            }
            return Err("browser loading");
        }
        match current_url {
            Some(url) if is_placeholder(url) => {
                *self = Self::RetryTaken;
                Ok(RetryAction::LoadRoot)
            }
            Some(_) => Err("current document is not the placeholder"),
            None => Err("main frame unavailable"),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{Document, Recovery, RetryAction, is_placeholder};

    #[test]
    fn new_document_rejects_old_queued_requests() {
        let first = Document::default();
        let (second, url) = Document::for_project("project-b").unwrap();
        assert_ne!(first.query, second.query);
        assert_eq!(url.fragment(), Some("/projects/project-b"));
        assert!(first.admits(Some(first.token)));
        assert!(!second.admits(Some(first.token)));
        assert!(!second.admits(None));
        assert!(second.admits(Some(second.token)));
    }

    #[test]
    fn recovery_requires_a_committed_idle_placeholder_and_runs_once() {
        let mut recovery = Recovery::default();
        assert!(
            recovery
                .take_retry(false, Some("about:blank"), true)
                .is_err()
        );
        recovery.committed("about:blank");
        assert!(
            recovery
                .take_retry(true, Some("about:blank"), true)
                .is_err()
        );
        assert!(recovery.take_retry(false, None, true).is_err());
        assert!(
            recovery
                .take_retry(false, Some(crate::APP_URL), true)
                .is_err()
        );
        assert!(
            recovery
                .take_retry(false, Some("about:blank"), true)
                .is_ok()
        );
        recovery.committed("about:blank");
        recovery.failed(crate::APP_URL);
        assert!(!recovery.finished_loading());
        assert!(
            recovery
                .take_retry(false, Some("about:blank"), true)
                .is_err()
        );
    }

    #[test]
    fn root_failure_after_a_busy_check_can_retry_when_loading_finishes() {
        let mut recovery = Recovery::default();
        recovery.committed("about:blank");
        assert!(
            recovery
                .take_retry(true, Some("about:blank"), true)
                .is_err()
        );
        for url in [
            "http://tauri.localhost/?session=handoff",
            "http://tauri.localhost/#/projects/fixture",
            "http://tauri.localhost/editor",
        ] {
            recovery.failed(url);
            assert!(!recovery.finished_loading());
        }
        recovery.failed(crate::APP_URL);
        assert!(
            recovery
                .take_retry(false, Some("about:blank"), true)
                .is_err()
        );
        assert!(recovery.finished_loading());
        recovery.failed(crate::APP_URL);
        assert!(!recovery.finished_loading());
        assert!(
            recovery
                .take_retry(false, Some("about:blank"), true)
                .is_ok()
        );
    }

    #[test]
    fn a_non_placeholder_commit_permanently_closes_startup_recovery() {
        for url in [crate::APP_URL, "chrome-error://chromewebdata/"] {
            let mut recovery = Recovery::default();
            recovery.committed("about:blank");
            recovery.failed(crate::APP_URL);
            recovery.committed(url);
            assert!(!recovery.finished_loading());
            recovery.committed("about:blank");
            assert!(
                recovery
                    .take_retry(false, Some("about:blank"), true)
                    .is_err()
            );
        }
    }

    #[test]
    fn deadline_can_cancel_only_the_exact_busy_cef_placeholder_once() {
        let mut recovery = Recovery::default();
        let placeholder = super::CEF_PLACEHOLDER;
        assert!(recovery.take_retry(true, Some(placeholder), true).is_err());
        recovery.committed(placeholder);
        assert!(recovery.take_retry(true, Some(placeholder), false).is_err());
        assert!(
            recovery
                .take_retry(true, Some("about:blank"), true)
                .is_err()
        );
        assert_eq!(
            recovery.take_retry(true, Some(placeholder), true),
            Ok(RetryAction::StopLoad)
        );
        recovery.failed(crate::APP_URL);
        assert!(recovery.take_retry(false, Some(placeholder), true).is_err());
        assert!(recovery.take_retry(true, Some(placeholder), true).is_err());
        assert!(recovery.finished_loading());
        assert!(!recovery.finished_loading());
        assert!(recovery.take_retry(true, Some(placeholder), true).is_err());
        assert!(
            recovery
                .take_retry(false, Some(crate::APP_URL), false)
                .is_err()
        );
        assert_eq!(
            recovery.take_retry(false, Some(placeholder), false),
            Ok(RetryAction::LoadRoot)
        );
        assert!(
            recovery
                .take_retry(false, Some(placeholder), false)
                .is_err()
        );
    }

    #[test]
    fn cancellation_completion_cannot_retry_after_commit_or_handoff() {
        let placeholder = super::CEF_PLACEHOLDER;
        for (url, committed) in [
            (crate::APP_URL, true),
            ("http://tauri.localhost/?session=handoff", false),
        ] {
            let mut recovery = Recovery::default();
            recovery.committed(placeholder);
            assert_eq!(
                recovery.take_retry(true, Some(placeholder), true),
                Ok(RetryAction::StopLoad)
            );
            if committed {
                recovery.committed(url);
            } else {
                recovery.started(url);
            }
            assert!(!recovery.finished_loading());
            assert!(
                recovery
                    .take_retry(false, Some(placeholder), false)
                    .is_err()
            );
        }
    }

    #[test]
    fn handoff_start_closes_recovery_before_commit() {
        let placeholder = super::CEF_PLACEHOLDER;
        let mut recovery = Recovery::default();
        recovery.committed(placeholder);
        recovery.started(crate::APP_URL);
        recovery.started("http://tauri.localhost/?session=handoff");
        assert!(recovery.take_retry(true, Some(placeholder), true).is_err());
    }

    #[test]
    fn only_retries_from_cef_startup_documents() {
        assert!(is_placeholder("about:blank"));
        assert!(is_placeholder(super::CEF_PLACEHOLDER));
        for url in [
            crate::APP_URL,
            "http://tauri.localhost/editor?project=fixture",
            "https://example.com/",
            "data:text/html;charset=utf-8,%3C!doctype%20html%3E",
            &format!("{}extra", super::CEF_PLACEHOLDER),
        ] {
            assert!(!is_placeholder(url), "unexpected retry for {url}");
        }
    }
}
