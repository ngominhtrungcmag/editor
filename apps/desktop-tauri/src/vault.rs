//! Keychain records bind the credential and both policy flags to one provider.
use objc2::MainThreadMarker;
use objc2_app_kit::{NSAlert, NSAlertFirstButtonReturn, NSSecureTextField};
use objc2_foundation::{NSPoint, NSRect, NSSize, NSString};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::sync::{Mutex, mpsc};
use std::{ffi::c_void, ptr};
use tauri::{Manager, WebviewWindow};

const SERVICE: &str = "studio.diffusion.orbital.provider-credential.v1";
const PROVIDERS: &[&str] = &["google", "fal", "elevenlabs", "openai", "runway"];
const ITEM_NOT_FOUND: i32 = -25300;
static CREDENTIAL_WRITES: Mutex<()> = Mutex::new(());
const UNAVAILABLE: &str = "Secure credential storage is unavailable.";

// The default login Keychain provides the service/account namespace and item ACL.
#[link(name = "Security", kind = "framework")]
unsafe extern "C" {
    fn SecKeychainCopyDefault(keychain: *mut *mut c_void) -> i32;
    fn SecKeychainFindGenericPassword(
        keychain: *const c_void,
        service_len: u32,
        service: *const u8,
        account_len: u32,
        account: *const u8,
        length: *mut u32,
        data: *mut *mut c_void,
        item: *mut *mut c_void,
    ) -> i32;
    fn SecKeychainAddGenericPassword(
        keychain: *const c_void,
        service_len: u32,
        service: *const u8,
        account_len: u32,
        account: *const u8,
        length: u32,
        data: *const u8,
        item: *mut *mut c_void,
    ) -> i32;
    fn SecKeychainItemModifyAttributesAndData(
        item: *mut c_void,
        attributes: *const c_void,
        length: u32,
        data: *const u8,
    ) -> i32;
    fn SecKeychainItemFreeContent(attributes: *mut c_void, data: *mut c_void) -> i32;
    fn SecKeychainItemDelete(item: *mut c_void) -> i32;
}

#[link(name = "CoreFoundation", kind = "framework")]
unsafe extern "C" {
    fn CFRelease(item: *const c_void);
}

struct Item(*mut c_void);
impl Drop for Item {
    fn drop(&mut self) {
        // A successful Security lookup returns a retained item.
        unsafe { CFRelease(self.0) };
    }
}

fn default_keychain() -> Result<Item, i32> {
    let mut keychain = ptr::null_mut();
    let status = unsafe { SecKeychainCopyDefault(&mut keychain) };
    retained(status, keychain)
}

fn retained(status: i32, item: *mut c_void) -> Result<Item, i32> {
    if status == 0 && !item.is_null() {
        Ok(Item(item))
    } else {
        Err(status)
    }
}

fn find(
    keychain: &Item,
    provider: &str,
    length: *mut u32,
    data: *mut *mut c_void,
) -> Result<Item, i32> {
    let mut item = ptr::null_mut();
    // Strings are passed with explicit byte lengths. Output pointers are optional.
    let status = unsafe {
        SecKeychainFindGenericPassword(
            keychain.0,
            SERVICE.len() as u32,
            SERVICE.as_ptr(),
            provider.len() as u32,
            provider.as_ptr(),
            length,
            data,
            &mut item,
        )
    };
    retained(status, item)
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Record {
    version: u8,
    key: String,
    enabled: bool,
    allow_local_agents: bool,
    #[serde(default)]
    binding: Option<Binding>,
    #[serde(default)]
    agent_binding: Option<Binding>,
}

#[derive(Serialize, Deserialize)]
struct Binding {
    generation: uuid::Uuid,
    seal: uuid::Uuid,
}

impl Binding {
    fn new() -> Self {
        Self {
            generation: uuid::Uuid::new_v4(),
            seal: uuid::Uuid::new_v4(),
        }
    }
}

impl Record {
    fn summary(&self, provider: &str) -> Value {
        json!({"provider": provider, "enabled": self.enabled, "masked": "••••••••"})
    }
}

fn read(provider: &str) -> Result<Option<Record>, &'static str> {
    let keychain = default_keychain().map_err(|_| UNAVAILABLE)?;
    let mut length = 0;
    let mut data = ptr::null_mut();
    match find(&keychain, provider, &mut length, &mut data) {
        Ok(_item) => {
            if data.is_null() {
                return Err(UNAVAILABLE);
            }
            // Keychain owns this buffer until SecKeychainItemFreeContent.
            let record = if (1..=4096).contains(&length) {
                let bytes =
                    unsafe { std::slice::from_raw_parts(data.cast::<u8>(), length as usize) };
                decode_record(bytes)
            } else {
                Err(UNAVAILABLE)
            };
            unsafe { SecKeychainItemFreeContent(ptr::null_mut(), data) };
            record.map(Some)
        }
        Err(ITEM_NOT_FOUND) => Ok(None),
        Err(_) => Err(UNAVAILABLE),
    }
}

fn decode_record(bytes: &[u8]) -> Result<Record, &'static str> {
    let record: Record = serde_json::from_slice(bytes).map_err(|_| UNAVAILABLE)?;
    if record.version != 1 || !valid_key(&record.key) {
        return Err(UNAVAILABLE);
    }
    Ok(record)
}

fn write(provider: &str, record: &Record) -> Result<(), &'static str> {
    let keychain = default_keychain().map_err(|_| UNAVAILABLE)?;
    let bytes = serde_json::to_vec(record).map_err(|_| UNAVAILABLE)?;
    let status = match find(&keychain, provider, ptr::null_mut(), ptr::null_mut()) {
        Ok(item) => unsafe {
            SecKeychainItemModifyAttributesAndData(
                item.0,
                ptr::null(),
                bytes.len() as u32,
                bytes.as_ptr(),
            )
        },
        Err(ITEM_NOT_FOUND) => unsafe {
            SecKeychainAddGenericPassword(
                keychain.0,
                SERVICE.len() as u32,
                SERVICE.as_ptr(),
                provider.len() as u32,
                provider.as_ptr(),
                bytes.len() as u32,
                bytes.as_ptr(),
                ptr::null_mut(),
            )
        },
        Err(_) => return Err(UNAVAILABLE),
    };
    if status == 0 {
        Ok(())
    } else {
        Err(UNAVAILABLE)
    }
}

fn valid_key(key: &str) -> bool {
    (1..=1024).contains(&key.len()) && key.bytes().all(|byte| (0x21..=0x7e).contains(&byte))
}

fn request(data: &Value, flag: Option<&str>) -> Result<(&'static str, Option<bool>), &'static str> {
    const INVALID: &str = "Invalid credential request.";
    let object = data.as_object().ok_or(INVALID)?;
    if object.len() != 1 + usize::from(flag.is_some()) {
        return Err(INVALID);
    }
    let provider = data["provider"].as_str().ok_or(INVALID)?;
    let provider = PROVIDERS
        .iter()
        .copied()
        .find(|id| *id == provider)
        .ok_or(INVALID)?;
    let value = flag
        .map(|name| data[name].as_bool().ok_or(INVALID))
        .transpose()?;
    Ok((provider, value))
}

fn native_entry<T: Send + 'static>(
    window: &WebviewWindow,
    action: impl FnOnce(MainThreadMarker, &NSAlert) -> T + Send + 'static,
) -> Result<T, &'static str> {
    let (send, receive) = mpsc::sync_channel(1);
    window
        .run_on_main_thread(move || {
            let Some(main) = MainThreadMarker::new() else {
                return;
            };
            let alert = NSAlert::new(main);
            let _ = send.send(action(main, &alert));
        })
        .map_err(|_| "Could not open the native credential dialog.")?;
    receive
        .recv()
        .map_err(|_| "The native credential dialog closed.")
}

fn prompt(window: &WebviewWindow, provider: &'static str) -> Result<Option<String>, &'static str> {
    native_entry(window, move |main, alert| {
        alert.setMessageText(&NSString::from_str(&format!(
            "Enter the {provider} API key"
        )));
        alert.addButtonWithTitle(&NSString::from_str("Save"));
        alert.addButtonWithTitle(&NSString::from_str("Cancel"));
        let field = NSSecureTextField::initWithFrame(
            main.alloc(),
            NSRect::new(NSPoint::new(0.0, 0.0), NSSize::new(320.0, 24.0)),
        );
        field.setPlaceholderString(Some(&NSString::from_str("API key")));
        alert.setAccessoryView(Some(&field));
        alert.window().setInitialFirstResponder(Some(&field));
        let saved = alert.runModal() == NSAlertFirstButtonReturn;
        let value = saved.then(|| field.stringValue().to_string());
        field.setStringValue(&NSString::from_str(""));
        value
    })
}

fn confirm_agent(window: &WebviewWindow, provider: &'static str) -> Result<bool, &'static str> {
    native_entry(window, move |_, alert| {
        alert.setMessageText(&NSString::from_str(&format!(
            "Allow local agents to use {provider}?"
        )));
        alert.setInformativeText(&NSString::from_str(
            "Local agents can submit jobs through the private socket. The provider may bill you for these jobs.",
        ));
        alert.addButtonWithTitle(&NSString::from_str("Cancel"));
        alert.addButtonWithTitle(&NSString::from_str("Allow"));
        alert.runModal() == objc2_app_kit::NSAlertSecondButtonReturn
    })
}

fn credential(
    mut data: Value,
    for_agent: bool,
    test: bool,
    binding_only: bool,
) -> Result<Value, crate::sidecar::Error> {
    use crate::sidecar::Error;

    let expected = data
        .as_object_mut()
        .and_then(|object| object.remove("generation"));
    let (provider, _) = request(&data, None).map_err(|_| Error::Denied)?;
    if binding_only && (provider != "fal" || test || expected.is_some()) {
        return Err(Error::Denied);
    }
    let _guard = CREDENTIAL_WRITES.lock().map_err(|_| Error::Unavailable)?;
    let Some(mut entry) = read(provider)
        .map_err(|_| Error::Unavailable)?
        .filter(|entry| (test || entry.enabled) && (!for_agent || entry.allow_local_agents))
    else {
        return Ok(Value::Null);
    };
    let binding = if for_agent {
        &mut entry.agent_binding
    } else {
        &mut entry.binding
    };
    if binding_only {
        if binding.is_none() {
            *binding = Some(Binding::new());
            write(provider, &entry).map_err(|_| Error::Unavailable)?;
        }
        return Ok(if for_agent {
            json!(entry.agent_binding)
        } else {
            json!(entry.binding)
        });
    }
    if !test
        && (provider != "fal"
            || expected.is_none()
            || binding
                .as_ref()
                .is_none_or(|binding| expected != Some(json!(binding.generation))))
    {
        return Ok(Value::Null);
    }
    Ok(json!(entry.key))
}

pub(crate) fn dispatch(
    window: &WebviewWindow,
    channel: &str,
    data: &Value,
) -> Result<Value, &'static str> {
    match channel {
        "credentials:status" if data.is_null() => {
            let mut summaries = Vec::new();
            let mut access = serde_json::Map::new();
            let mut available = true;
            for &provider in PROVIDERS {
                let allowed = match read(provider) {
                    Ok(Some(entry)) => {
                        summaries.push(entry.summary(provider));
                        entry.allow_local_agents
                    }
                    Ok(None) => false,
                    Err(_) => {
                        available = false;
                        false
                    }
                };
                access.insert(provider.into(), json!(allowed));
            }
            access.insert("apple".into(), json!(false));
            Ok(
                json!({"storageAvailable": available, "providers": summaries, "allowLocalAgents": access}),
            )
        }
        "credentials:save" => {
            let (provider, _) = request(data, None)?;
            let Some(key) = prompt(window, provider)? else {
                return Ok(Value::Null);
            };
            if !valid_key(&key) {
                return Err("Invalid API key.");
            }
            let _guard = CREDENTIAL_WRITES.lock().map_err(|_| UNAVAILABLE)?;
            let mut entry = read(provider)?.unwrap_or(Record {
                version: 1,
                key: String::new(),
                enabled: true,
                allow_local_agents: false,
                binding: None,
                agent_binding: None,
            });
            entry.key = key;
            entry.binding = Some(Binding::new());
            entry.agent_binding = Some(Binding::new());
            write(provider, &entry)?;
            Ok(entry.summary(provider))
        }
        "credentials:remove" => {
            let (provider, _) = request(data, None)?;
            let _guard = CREDENTIAL_WRITES.lock().map_err(|_| UNAVAILABLE)?;
            let keychain = default_keychain().map_err(|_| UNAVAILABLE)?;
            match find(&keychain, provider, ptr::null_mut(), ptr::null_mut()) {
                Ok(item) if unsafe { SecKeychainItemDelete(item.0) } == 0 => {}
                Err(ITEM_NOT_FOUND) => {}
                _ => return Err(UNAVAILABLE),
            }
            Ok(Value::Null)
        }
        "credentials:enable" | "credentials:agent-access" => {
            let flag = if channel == "credentials:enable" {
                "enabled"
            } else {
                "allowed"
            };
            let (provider, value) = request(data, Some(flag))?;
            let value = value.ok_or("Invalid credential policy.")?;
            if flag == "allowed"
                && value
                && !read(provider)?.is_some_and(|entry| entry.allow_local_agents)
                && !confirm_agent(window, provider)?
            {
                return Ok(Value::Null);
            }
            let _guard = CREDENTIAL_WRITES.lock().map_err(|_| UNAVAILABLE)?;
            let mut entry = read(provider)?.ok_or("Credential is not configured.")?;
            let policy = if flag == "enabled" {
                &mut entry.enabled
            } else {
                &mut entry.allow_local_agents
            };
            if *policy == value {
                return Ok(Value::Null);
            }
            *policy = value;
            if flag == "enabled" {
                entry.binding = Some(Binding::new());
            }
            entry.agent_binding = Some(Binding::new());
            write(provider, &entry)?;
            Ok(Value::Null)
        }
        _ => Err("Invalid credential request."),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_renderer_keys_and_unknown_providers() {
        assert_eq!(
            request(&json!({"provider": "fal"}), None),
            Ok(("fal", None))
        );
        assert!(request(&json!({"provider": "fal", "key": "synthetic"}), None).is_err());
        assert!(request(&json!({"provider": "apple"}), None).is_err());
        assert!(request(&json!({"provider": "fal", "allowed": 1}), Some("allowed")).is_err());
    }

    #[test]
    fn rejects_unknown_keychain_records() {
        assert!(
            decode_record(
                br#"{"version":1,"key":"fixture","enabled":true,"allow_local_agents":false}"#
            )
            .is_ok()
        );
        assert!(
            decode_record(
                br#"{"version":2,"key":"fixture","enabled":true,"allow_local_agents":false}"#
            )
            .is_err()
        );
        assert!(decode_record(br#"{"version":1,"key":"fixture","enabled":true}"#).is_err());
    }

    #[test]
    fn validates_header_credentials_and_masks_summary() {
        assert!(valid_key("synthetic"));
        for invalid in ["", "with space", "with\nnewline", "🔒", &"a".repeat(1025)] {
            assert!(!valid_key(invalid));
        }
        let entry = Record {
            version: 1,
            key: "synthetic".into(),
            enabled: true,
            allow_local_agents: false,
            binding: None,
            agent_binding: None,
        };
        assert_eq!(
            entry.summary("fal"),
            json!({"provider":"fal","enabled":true,"masked":"••••••••"})
        );
    }
}

pub(crate) fn ai_source(
    directory: &std::path::Path,
    channel: &str,
    data: &Value,
) -> Result<Value, &'static str> {
    use std::io::Write;

    let path = directory.join("byok-mode");
    match channel {
        "ai-source:get" if data.is_null() => Ok(json!(if source_enabled(directory) {
            "byok"
        } else {
            "cloud"
        })),
        "ai-source:set" if data.as_object().is_some_and(|object| object.len() == 1) => {
            let source = data["source"]
                .as_str()
                .filter(|source| matches!(*source, "byok" | "cloud"))
                .ok_or("Invalid AI source.")?;
            std::fs::create_dir_all(directory).map_err(|_| "Could not save the AI source.")?;
            let mut file = tempfile::NamedTempFile::new_in(directory)
                .map_err(|_| "Could not save the AI source.")?;
            file.write_all(source.as_bytes())
                .map_err(|_| "Could not save the AI source.")?;
            file.persist(path)
                .map_err(|_| "Could not save the AI source.")?;
            Ok(json!(source))
        }
        _ => Err("Invalid AI source."),
    }
}

fn source_enabled(directory: &std::path::Path) -> bool {
    std::fs::read(directory.join("byok-mode")).is_ok_and(|contents| contents == b"byok")
}

fn has_recovery(directory: &std::path::Path, agent: bool) -> bool {
    std::fs::read_dir(
        directory
            .join("byok-recovery")
            .join(if agent { "agent" } else { "desktop" }),
    )
    .is_ok_and(|mut entries| {
        entries.any(|entry| {
            entry.is_ok_and(|entry| entry.path().extension().is_some_and(|ext| ext == "json"))
        })
    })
}

pub(crate) fn is_byok_request(channel: &str) -> bool {
    matches!(
        channel,
        "credentials:test" | "byok:generate" | "byok:job" | "byok:jobs" | "byok:diagnostics"
    )
}

type PollResult = Result<Value, &'static str>;

struct ActivePoll {
    scope: (uuid::Uuid, Value, bool, String),
    cancel: Option<mpsc::SyncSender<PollResult>>,
    delivered: bool,
}

static ACTIVE_POLL: Mutex<Option<ActivePoll>> = Mutex::new(None);

fn poll_args(channel: &str, data: &Value) -> Option<(String, bool)> {
    if channel != "byok:job" {
        return None;
    }
    let object = data.as_object()?;
    let cancel = match object.get("cancel") {
        Some(value) if object.len() == 2 => value.as_bool()?,
        None if object.len() == 1 => false,
        _ => return None,
    };
    let id = object.get("id")?.as_str()?.strip_prefix("byok:")?;
    let parsed = uuid::Uuid::parse_str(id).ok()?;
    (parsed.to_string() == id).then(|| (format!("byok:{id}"), cancel))
}

pub(crate) async fn byok_request(
    window: WebviewWindow,
    channel: String,
    data: Value,
    directory: std::path::PathBuf,
    generation: Option<uuid::Uuid>,
    project: Value,
    document: Option<uuid::Uuid>,
) -> Result<Value, &'static str> {
    use crate::{
        bridge::Host,
        sidecar::{Error, Supervisor},
    };

    let runtime = tokio::runtime::Handle::current();
    tauri::async_runtime::spawn_blocking(move || {
        let agent = document.is_none();
        let state = window.state::<Host>();
        let supervisor = window.state::<Supervisor>();
        let test = channel == "credentials:test" && !agent;
        let mode = || source_enabled(&directory);
        let current_project = || {
            if test {
                return document
                    .is_some_and(|token| runtime.block_on(state.active_document(token)));
            }
            generation.is_some()
                && state.dapi_generation() == generation
                && runtime
                    .block_on(state.dapi_scope())
                    .is_ok_and(|(active, path)| {
                        active == generation
                            && path.as_deref() == project["dir"].as_str().map(std::path::Path::new)
                    })
        };
        let renderer = |params: Value| {
            let tool = params["tool"].as_str().ok_or(Error::Denied)?;
            if !matches!(
                tool,
                "byok:import-start" | "byok:import-chunk" | "byok:import-finish"
            ) {
                return Err(Error::Denied);
            }
            if tool == "byok:import-start"
                && (project.is_null()
                    || params["args"]["metadata"]["projectDir"] != project["dir"]
                    || params["args"]["metadata"]["projectId"] != project["id"])
            {
                return Err(Error::Denied);
            }
            runtime
                .block_on(state.call_dapi(
                    generation,
                    project["dir"].as_str().map(Into::into),
                    tool.into(),
                    params["args"].clone(),
                ))
                .map_err(|_| Error::Denied)
        };
        run_byok_request(
            &supervisor,
            &ACTIVE_POLL,
            ByokRequest {
                channel: &channel,
                data,
                directory: &directory,
                generation,
                project: &project,
                agent,
            },
            &mode,
            &current_project,
            &credential,
            &renderer,
        )
    })
    .await
    .map_err(|_| "The BYOK host closed.")?
}

struct ByokRequest<'a> {
    channel: &'a str,
    data: Value,
    directory: &'a std::path::Path,
    generation: Option<uuid::Uuid>,
    project: &'a Value,
    agent: bool,
}

fn run_byok_request(
    supervisor: &crate::sidecar::Supervisor,
    active_poll: &Mutex<Option<ActivePoll>>,
    request: ByokRequest<'_>,
    mode: &dyn Fn() -> bool,
    current_project: &dyn Fn() -> bool,
    credential: &dyn Fn(Value, bool, bool, bool) -> Result<Value, crate::sidecar::Error>,
    import: &dyn Fn(Value) -> Result<Value, crate::sidecar::Error>,
) -> PollResult {
    use crate::sidecar::Error;
    let ByokRequest {
        channel,
        data,
        directory,
        generation,
        project,
        agent,
    } = request;
    let test = channel == "credentials:test" && !agent;
    let list = channel == "byok:jobs" && data.is_null();
    if list && (!mode() || (!supervisor.has_session() && !has_recovery(directory, agent)))
    {
        return Ok(json!({"data": []}));
    }
    let authorized = || (test || mode()) && current_project();
    if !authorized() || (!test && generation.is_none()) {
        return Err("Select BYOK in the active desktop document.");
    }
    let busy = "The BYOK host is unavailable or busy.";
    let poll = poll_args(channel, &data).map(|(id, cancel)| {
        (
            (
                generation.expect("authorized document"),
                project.clone(),
                agent,
                id,
            ),
            cancel,
        )
    });
    let mut owns_poll = false;
    if let Some((scope, cancel)) = poll {
        let mut active = active_poll.lock().map_err(|_| busy)?;
        if cancel {
            if let Some(pending) = active.as_mut().filter(|pending| pending.scope == scope) {
                if pending.cancel.is_some() {
                    return Err(busy);
                }
                let (send, receive) = mpsc::sync_channel(1);
                pending.cancel = Some(send);
                drop(active);
                return receive
                    .recv_timeout(std::time::Duration::from_secs(180))
                    .map_err(|_| busy)?;
            }
        } else if active.is_none() {
            *active = Some(ActivePoll {
                scope,
                cancel: None,
                delivered: false,
            });
            owns_poll = true;
        } else {
            return Err(busy);
        }
    }
    let cancel_pending = |params: Value| {
        if !authorized() || !owns_poll || !params.is_null() {
            return Err(Error::Denied);
        }
        let mut active = active_poll.lock().map_err(|_| Error::Unavailable)?;
        let pending = active.as_mut().ok_or(Error::Denied)?;
        pending.delivered = pending.cancel.is_some();
        Ok(json!(pending.delivered))
    };
    let get_credential = |data| {
        if !authorized() {
            return Err(Error::Denied);
        }
        let result = credential(data, agent, test, false)?;
        if !authorized() {
            return Err(Error::Denied);
        }
        Ok(result)
    };
    let get_binding = |data| {
        if !authorized() {
            return Err(Error::Denied);
        }
        credential(data, agent, test, true)
    };
    let renderer = |data| {
        if !authorized() {
            return Err(Error::Denied);
        }
        import(data)
    };
    // Leave time for the provider request and the separate renderer import.
    let timeout = std::time::Duration::from_secs(180);
    let result = supervisor.call(
            "desktop.byok",
            json!({"channel": channel, "data": data, "directory": directory, "project": project, "agent": agent}),
            timeout,
            &[("byok.credential", &get_credential), ("byok.binding", &get_binding), ("byok.renderer", &renderer), ("byok.cancel-pending", &cancel_pending)],
        ).or_else(|error| match error {
            Error::Busy if list && !agent => Ok(json!({"error": {"code": "byok-host-busy", "message": busy}})),
            _ if channel == "byok:generate" => Err("Could not confirm submission. Check the provider dashboard before submitting again."),
            _ => Err(busy),
        });
    let result = if authorized() {
        result
    } else {
        Err("The BYOK document is no longer active.")
    };
    if owns_poll {
        let mut active = active_poll.lock().map_err(|_| busy)?;
        if let Some(poll) = active.take() {
            if let Some(cancel) = poll.cancel {
                let _ = cancel.send(if poll.delivered {
                    result.clone()
                } else {
                    Err(busy)
                });
            }
        }
    }
    result
}

pub(crate) struct PrivateAgent {
    endpoint: std::sync::Mutex<Option<AgentEndpoint>>,
}

struct AgentEndpoint {
    directory: tempfile::TempDir,
    token: String,
    task: tauri::async_runtime::JoinHandle<()>,
}

impl PrivateAgent {
    pub(crate) fn new() -> Self {
        Self {
            endpoint: std::sync::Mutex::new(None),
        }
    }

    pub(crate) fn stop(&self) {
        if let Some(endpoint) = self.endpoint.lock().unwrap().take() {
            endpoint.task.abort();
        }
    }

    pub(crate) fn listen(&self, window: &WebviewWindow, directory: &std::path::Path) -> bool {
        use crate::sidecar::Supervisor;
        use axum::{Router, routing::post};
        use std::time::Duration;

        if !source_enabled(directory) {
            return false;
        }
        let mut endpoint = self.endpoint.lock().unwrap();
        if endpoint.is_none() {
            let Ok(dir) = tempfile::Builder::new()
                .prefix("orbital-agent-")
                .tempdir_in("/private/tmp")
            else {
                return false;
            };
            let Ok(listener) = std::os::unix::net::UnixListener::bind(dir.path().join("rpc"))
            else {
                return false;
            };
            if listener.set_nonblocking(true).is_err() {
                return false;
            }
            let token = format!(
                "{}{}",
                uuid::Uuid::new_v4().simple(),
                uuid::Uuid::new_v4().simple()
            );
            let access = AgentAccess {
                window: window.clone(),
                directory: directory.into(),
                authorization: format!("Bearer {token}"),
            };
            let task = tauri::async_runtime::spawn(async move {
                if let Ok(listener) = tokio::net::UnixListener::from_std(listener) {
                    let router = Router::new()
                        .route("/agent", post(agent_http))
                        .with_state(access);
                    let _ = axum::serve(listener, router).await;
                }
            });
            *endpoint = Some(AgentEndpoint {
                directory: dir,
                token,
                task,
            });
        }
        let Some(endpoint) = endpoint.as_ref() else {
            return false;
        };
        window.state::<Supervisor>().call(
            "desktop.byok-listen",
            json!({"path": endpoint.directory.path().join("rpc"), "token": endpoint.token, "version": env!("CARGO_PKG_VERSION")}),
            Duration::from_secs(5),
            &[],
        ).is_ok_and(|value| value["listening"] == true)
    }
}

#[derive(Clone)]
struct AgentAccess {
    window: WebviewWindow,
    directory: std::path::PathBuf,
    authorization: String,
}

async fn agent_http(
    axum::extract::State(access): axum::extract::State<AgentAccess>,
    request: axum::extract::Request,
) -> Result<axum::Json<Value>, axum::http::StatusCode> {
    use axum::http::{StatusCode, header};
    use std::time::Duration;
    use subtle::ConstantTimeEq;

    let headers = request.headers();
    if headers.contains_key(header::ORIGIN)
        || headers.get_all(header::AUTHORIZATION).iter().count() != 1
        || !headers.get(header::AUTHORIZATION).is_some_and(|value| {
            bool::from(value.as_bytes().ct_eq(access.authorization.as_bytes()))
        })
        || !source_enabled(&access.directory)
    {
        return Err(StatusCode::FORBIDDEN);
    }
    let body = tokio::time::timeout(
        Duration::from_secs(3),
        axum::body::to_bytes(request.into_body(), 16 * 1024),
    )
    .await
    .map_err(|_| StatusCode::REQUEST_TIMEOUT)?
    .map_err(|_| StatusCode::PAYLOAD_TOO_LARGE)?;
    let value: Value = serde_json::from_slice(&body).map_err(|_| StatusCode::BAD_REQUEST)?;
    let channel = value["channel"]
        .as_str()
        .filter(|channel| {
            matches!(*channel, "byok:diagnostics" | "byok:generate" | "byok:job")
                || (*channel == "byok:jobs" && value["data"].is_null())
        })
        .ok_or(StatusCode::BAD_REQUEST)?
        .to_owned();
    let host = access.window.state::<crate::bridge::Host>();
    let (generation, project) = host
        .byok_context()
        .await
        .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;
    let mut data = value["data"].clone();
    if channel == "byok:generate" {
        let object = data.as_object_mut().ok_or(StatusCode::BAD_REQUEST)?;
        let path = object.remove("output").ok_or(StatusCode::BAD_REQUEST)?;
        if object.len() != 2
            || !object.contains_key("provider")
            || !object.contains_key("input")
            || project.is_null()
        {
            return Err(StatusCode::BAD_REQUEST);
        }
        object.insert(
            "target".into(),
            json!({"kind": "library", "projectDir": project["dir"], "path": path}),
        );
    }
    byok_request(
        access.window,
        channel,
        data,
        access.directory,
        generation,
        project,
        None,
    )
    .await
    .map(axum::Json)
    .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)
}

#[cfg(test)]
mod paid_rpc_tests {
    use super::*;
    use crate::sidecar::Supervisor;
    use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
    use std::time::{Duration, Instant};

    #[test]
    fn private_stdio_enforces_paid_recovery_cloud_test_and_concurrent_cancel() {
        let temp = tempfile::tempdir().unwrap();
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
        let executable = temp.path().join("mock-sidecar");
        assert!(
            std::process::Command::new("bun")
                .args([
                    "build",
                    "--compile",
                    "--no-compile-autoload-dotenv",
                    "--no-compile-autoload-bunfig"
                ])
                .arg(root.join("scripts/tauri/vault-fixture.ts"))
                .arg("--outfile")
                .arg(&executable)
                .output()
                .unwrap()
                .status
                .success()
        );
        let spawn = || Supervisor::test_executable(executable.clone());
        let active = Mutex::new(None);
        let generation = Some(uuid::Uuid::new_v4());
        let project_a = json!({"dir": temp.path().join("a"), "id": "project-a"});
        let project_b = json!({"dir": temp.path().join("b"), "id": "project-b"});
        let mode = AtomicBool::new(false);
        let opted_in = AtomicBool::new(false);
        let account = AtomicUsize::new(1);
        let key_reads = AtomicUsize::new(0);
        let revoke_after_intent = AtomicBool::new(false);
        let credential = |data: Value, agent: bool, test: bool, binding: bool| {
            if agent && !opted_in.load(Ordering::Acquire) {
                return Ok(Value::Null);
            }
            let account = account.load(Ordering::Acquire).to_string();
            if binding {
                assert_eq!(data, json!({"provider":"fal"}));
                return Ok(
                    json!({"generation": account, "seal": format!("synthetic-seal-{account}")}),
                );
            }
            if !test && data["generation"] != account {
                return Ok(Value::Null);
            }
            key_reads.fetch_add(1, Ordering::Release);
            if revoke_after_intent.load(Ordering::Acquire) && has_recovery(temp.path(), true) {
                opted_in.store(false, Ordering::Release);
                return Ok(Value::Null);
            }
            Ok(json!("synthetic-fixture-key"))
        };
        let imports = Mutex::new(Vec::new());
        let import = |data: Value| {
            if data["tool"] == "byok:import-start" {
                imports
                    .lock()
                    .unwrap()
                    .push(data["args"]["metadata"].clone());
            }
            Ok(
                json!({"ok": true, "data": if data["tool"] == "byok:import-finish" {
                json!([{"filename": "image.png", "path": "/fixture/image.png", "src": "image.png"}])
            } else { Value::Null }}),
            )
        };
        let request = |supervisor: &Supervisor, channel: &str, data, agent, project: &Value| {
            run_byok_request(
                supervisor,
                &active,
                ByokRequest {
                    channel,
                    data,
                    directory: temp.path(),
                    generation,
                    project,
                    agent,
                },
                &|| mode.load(Ordering::Acquire),
                &|| true,
                &credential,
                &import,
            )
        };
        let generate = |prompt: &str, provider: &str| {
            json!({
                "provider": provider, "input": {"prompt": prompt, "outputFormat":"png"},
                "target": {"kind":"library", "projectDir": project_a["dir"], "path": null}
            })
        };
        let requests = || std::fs::read_to_string(temp.path().join("mock-requests")).unwrap();
        let first = spawn();
        let cloud_test = run_byok_request(
            &first,
            &active,
            ByokRequest {
                channel: "credentials:test",
                data: json!({"provider":"google"}),
                directory: temp.path(),
                generation: None,
                project: &Value::Null,
                agent: false,
            },
            &|| false,
            &|| true,
            &credential,
            &import,
        )
        .unwrap();
        assert_eq!(cloud_test, json!({"data":{"result":"valid"}}));
        assert_eq!(requests(), "GET\n");

        mode.store(true, Ordering::Release);
        assert_eq!(
            request(
                &first,
                "byok:generate",
                generate("queued", "runway"),
                true,
                &project_a
            )
            .unwrap(),
            json!({"error":{"code":"unsupported"}})
        );
        assert_eq!(
            request(
                &first,
                "byok:generate",
                generate("queued", "fal"),
                true,
                &project_a
            )
            .unwrap(),
            json!({"error":{"code":"no-credential"}})
        );
        assert_eq!(requests(), "GET\n");
        opted_in.store(true, Ordering::Release);
        revoke_after_intent.store(true, Ordering::Release);
        assert_eq!(
            request(
                &first,
                "byok:generate",
                generate("revoke-after-intent", "fal"),
                true,
                &project_a
            )
            .unwrap(),
            json!({"error":{"code":"no-credential"}})
        );
        assert!(!has_recovery(temp.path(), true));
        assert_eq!(requests(), "GET\n");
        revoke_after_intent.store(false, Ordering::Release);
        opted_in.store(true, Ordering::Release);
        let job = request(
            &first,
            "byok:generate",
            generate("queued", "fal"),
            true,
            &project_a,
        )
        .unwrap();
        let id = job["data"]["id"].as_str().unwrap();
        first.shutdown();
        assert_eq!(requests(), "GET\nPOST\n");

        let second = spawn();
        let reads = key_reads.load(Ordering::Acquire);
        let list = |project| request(&second, "byok:jobs", Value::Null, true, project).unwrap();
        assert_eq!(list(&project_b), json!({"data":[]}));
        let replacement = json!({"dir": project_a["dir"], "id": "replacement-project"});
        assert_eq!(list(&replacement), json!({"data":[]}));
        assert_eq!(
            list(&project_a),
            json!({"data":[{"id":id,"status":"queued"}]})
        );
        let poll = json!({"id": id});
        mode.store(false, Ordering::Release);
        assert!(request(&second, "byok:job", poll.clone(), true, &project_a).is_err());
        mode.store(true, Ordering::Release);
        opted_in.store(false, Ordering::Release);
        assert_eq!(
            request(&second, "byok:job", poll.clone(), true, &project_a).unwrap(),
            json!({"error":{"code":"no-credential"}})
        );
        assert_eq!(list(&project_a), json!({"data":[]}));
        opted_in.store(true, Ordering::Release);
        account.store(2, Ordering::Release);
        assert_eq!(list(&project_a), json!({"data":[]}));
        assert_eq!(
            request(&second, "byok:job", poll.clone(), true, &project_a).unwrap(),
            json!({"error":{"code":"not-found"}})
        );
        assert_eq!(key_reads.load(Ordering::Acquire), reads);
        assert_eq!(requests(), "GET\nPOST\n");
        account.store(1, Ordering::Release);
        let recovered = request(&second, "byok:job", poll.clone(), true, &project_b).unwrap();
        assert_eq!(recovered["data"]["id"], id);
        assert_eq!(recovered["data"]["pendingProject"], project_a["dir"]);
        assert!(imports.lock().unwrap().is_empty());
        let delivered = request(&second, "byok:job", poll, true, &project_a).unwrap();
        assert_eq!(delivered["data"]["assets"][0]["src"], "image.png");
        assert_eq!(imports.lock().unwrap()[0]["path"], Value::Null);
        assert_eq!(
            requests()
                .lines()
                .filter(|method| *method == "POST")
                .count(),
            1
        );

        assert!(
            request(
                &second,
                "byok:generate",
                generate("lose-response", "fal"),
                true,
                &project_a
            )
            .is_err()
        );
        let third = spawn();
        let listed = request(&third, "byok:jobs", Value::Null, true, &project_a).unwrap();
        assert_eq!(listed["data"][0]["error"]["code"], "submit-unknown");
        let ambiguous = &listed["data"][0]["id"];
        let before = requests();
        request(
            &third,
            "byok:job",
            json!({"id":ambiguous}),
            true,
            &project_a,
        )
        .unwrap();
        assert_eq!(requests(), before);

        let job = request(
            &third,
            "byok:generate",
            generate("cancel", "fal"),
            true,
            &project_a,
        )
        .unwrap();
        let id = job["data"]["id"].as_str().unwrap();
        let start = Instant::now();
        std::thread::scope(|scope| {
            let poll =
                scope.spawn(|| request(&third, "byok:job", json!({"id":id}), true, &project_a));
            while requests().lines().last() != Some("GET") {
                assert!(start.elapsed() < Duration::from_secs(3));
                std::thread::sleep(Duration::from_millis(10));
            }
            let listed = request(&third, "byok:jobs", Value::Null, false, &project_a).unwrap();
            assert_eq!(listed["error"]["code"], "byok-host-busy");
            assert!(
                request(
                    &third,
                    "byok:job",
                    json!({"id":id,"cancel":true}),
                    true,
                    &project_b
                )
                .is_err()
            );
            let canceled = request(
                &third,
                "byok:job",
                json!({"id":id,"cancel":true}),
                true,
                &project_a,
            )
            .unwrap();
            assert_eq!(canceled["data"]["status"], "canceled");
            assert_eq!(poll.join().unwrap().unwrap(), canceled);
        });
        assert!(start.elapsed() < Duration::from_millis(1500));
        assert_eq!(requests().lines().last(), Some("PUT"));
        third.shutdown();
    }
}
