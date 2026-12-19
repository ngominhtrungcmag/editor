use crate::{app_origin, app_url, scoped_fs::Result};
use tauri::{Url, WebviewWindow};
use uuid::Uuid;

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
        let mut url = app_url();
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

#[cfg(test)]
mod tests {
    use super::*;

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
    fn document_handoff_is_limited_to_the_expected_local_url() {
        let (document, expected) = Document::for_project("fixture").unwrap();
        assert!(document.script(&expected, true).is_ok());
        for invalid in [
            format!("{}/", crate::APP_ORIGIN),
            "https://localhost/".into(),
            "tauri://localhost.example/".into(),
            "tauri://user@localhost/".into(),
        ] {
            assert!(document.script(&invalid.parse().unwrap(), true).is_err());
        }
    }
}
