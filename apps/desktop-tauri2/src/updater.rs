use std::{
    io::{self, Read, Seek, Write},
    path::Path,
    sync::Mutex,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

use base64::{Engine, engine::general_purpose::STANDARD};
use ring::signature::{ED25519, UnparsedPublicKey};
use semver::Version;
use serde::Deserialize;
use sha2::{Digest, Sha256};
use tempfile::NamedTempFile;
use url::Url;

#[cfg(target_os = "macos")]
pub mod host;
mod loopback;
#[cfg(test)]
mod tests;

const MANIFEST_LIMIT: u64 = 16 * 1024;
const PAYLOAD_LIMIT: u64 = 32 * 1024 * 1024;
const MAX_VALIDITY: u64 = 24 * 60 * 60;
const ATTEMPTS: u8 = 3;
const CHECK_TIMEOUT: Duration = Duration::from_secs(5);
const MANIFEST_DOMAIN: &[u8] = b"S20 manifest\0";
const PAYLOAD_DOMAIN: &[u8] = b"S20 payload SHA-256\0";

#[derive(Debug, PartialEq, Eq)]
enum Error {
    Disabled,
    Busy,
    Pending,
    Exhausted,
    Cancelled,
    Origin,
    Http,
    Status(u16),
    Timeout,
    Limit,
    Io(io::ErrorKind),
    Manifest,
    ManifestSignature,
    Metadata,
    PayloadSize,
    PayloadHash,
    PayloadSignature,
}

impl From<io::Error> for Error {
    fn from(error: io::Error) -> Self {
        Self::Io(error.kind())
    }
}

trait Transport {
    fn port(&self) -> u16;

    fn get(
        &self,
        path: &str,
        limit: u64,
        deadline: Instant,
        cancelled: &dyn Fn() -> bool,
        sink: &mut dyn FnMut(&[u8]) -> io::Result<()>,
    ) -> Result<(), Error>;
}

struct Policy<'a> {
    current: Version,
    os: &'a str,
    arch: &'a str,
    channel: &'a str,
    key: &'a [u8; 32],
    staging: &'a Path,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Envelope {
    manifest: String,
    signature: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Manifest {
    version: String,
    os: String,
    arch: String,
    channel: String,
    expires: u64,
    size: u64,
    url: String,
    sha256: String,
    signature: String,
}

fn unix_now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |duration| duration.as_secs())
}

fn loopback_path(raw: &str, port: u16) -> Result<String, Error> {
    let origin = format!("http://127.0.0.1:{port}/");
    let tail = raw.strip_prefix(&origin).ok_or(Error::Origin)?;
    let url = Url::parse(raw).map_err(|_| Error::Origin)?;
    if port == 0
        || url.query().is_some()
        || url.fragment().is_some()
        || url.path().strip_prefix('/') != Some(tail)
    {
        return Err(Error::Origin);
    }
    Ok(url.path().to_owned())
}

fn verify(key: &[u8; 32], domain: &[u8], data: &[u8], signature: &[u8]) -> bool {
    UnparsedPublicKey::new(&ED25519, key)
        .verify(&[domain, data].concat(), signature)
        .is_ok()
}

struct Pending {
    version: Version,
    expires: u64,
    offer: Offer,
    _artifact: NamedTempFile,
    hash: [u8; 32],
}

#[derive(PartialEq, Eq)]
enum Offer {
    Unshown,
    Shown,
    Deferred,
}

#[derive(Clone, Copy, Default)]
struct Readiness {
    visible: bool,
    renderer_busy: bool,
    exporting: bool,
    ai_busy: bool,
    pending_writes: bool,
}

impl Readiness {
    fn ready(self) -> bool {
        self.visible
            && !(self.renderer_busy || self.exporting || self.ai_busy || self.pending_writes)
    }
}

#[derive(Default)]
enum Phase {
    #[default]
    Idle,
    Checking {
        cancelled: bool,
    },
    Pending(Pending),
}

#[derive(Default)]
struct State {
    phase: Phase,
    stopped: bool,
    attempts: u8,
    readiness: Readiness,
}

#[derive(Default)]
struct Updater {
    enabled: bool,
    state: Mutex<State>,
}

impl Updater {
    #[cfg(any(test, feature = "updater-fixture"))]
    fn enabled() -> Self {
        Self {
            enabled: true,
            ..Self::default()
        }
    }

    fn check(
        &self,
        transport: &impl Transport,
        url: &str,
        policy: &Policy<'_>,
    ) -> Result<(), Error> {
        if !self.enabled {
            return Err(Error::Disabled);
        }
        let path = loopback_path(url, transport.port())?;
        {
            let mut state = self.state.lock().unwrap();
            if state.stopped {
                return Err(Error::Cancelled);
            }
            match &state.phase {
                Phase::Checking { .. } => return Err(Error::Busy),
                Phase::Pending(pending) if pending.expires <= unix_now() => {
                    state.phase = Phase::Idle
                }
                Phase::Pending(_) => return Err(Error::Pending),
                Phase::Idle => {}
            }
            if state.attempts >= ATTEMPTS {
                return Err(Error::Exhausted);
            }
            state.attempts += 1;
            state.phase = Phase::Checking { cancelled: false };
        }

        let cancelled = || {
            matches!(
                self.state.lock().unwrap().phase,
                Phase::Checking { cancelled: true }
            )
        };
        let result = fetch(transport, &path, policy, &cancelled);
        let mut state = self.state.lock().unwrap();
        if matches!(state.phase, Phase::Checking { cancelled: true }) {
            drop(result);
            state.phase = Phase::Idle;
            return Err(Error::Cancelled);
        }
        match result {
            Ok(pending) => {
                state.phase = Phase::Pending(pending);
                Ok(())
            }
            Err(error) => {
                state.phase = Phase::Idle;
                Err(error)
            }
        }
    }

    #[cfg(test)]
    fn cancel(&self) {
        if let Phase::Checking { cancelled } = &mut self.state.lock().unwrap().phase {
            *cancelled = true;
        }
    }

    #[cfg(target_os = "macos")]
    fn stop(&self) {
        let mut state = self.state.lock().unwrap();
        state.stopped = true;
        match &mut state.phase {
            Phase::Checking { cancelled } => *cancelled = true,
            _ => state.phase = Phase::Idle,
        }
    }

    fn offer(&self, readiness: Readiness) -> Option<Version> {
        let mut state = self.state.lock().unwrap();
        let became_ready = !state.readiness.ready() && readiness.ready();
        state.readiness = readiness;
        let Phase::Pending(pending) = &mut state.phase else {
            return None;
        };
        if pending.expires <= unix_now() {
            state.phase = Phase::Idle;
            return None;
        }
        if readiness.ready()
            && (pending.offer == Offer::Unshown
                || (pending.offer == Offer::Deferred && became_ready))
        {
            pending.offer = Offer::Shown;
            return Some(pending.version.clone());
        }
        None
    }

    fn install(
        &self,
        readiness: Readiness,
        installer: impl FnOnce(&mut std::fs::File) -> io::Result<()>,
    ) -> Result<(), Error> {
        let mut state = self.state.lock().unwrap();
        state.readiness = readiness;
        let Phase::Pending(pending) = &mut state.phase else {
            return Err(Error::Pending);
        };
        if pending.expires <= unix_now() {
            state.phase = Phase::Idle;
            return Err(Error::Metadata);
        }
        if !readiness.ready() || pending.offer != Offer::Shown {
            pending.offer = Offer::Deferred;
            return Err(Error::Busy);
        }
        let Phase::Pending(mut pending) = std::mem::take(&mut state.phase) else {
            unreachable!();
        };
        let file = pending._artifact.as_file_mut();
        file.rewind()?;
        let mut digest = Sha256::new();
        io::copy(&mut file.take(PAYLOAD_LIMIT + 1), &mut digest)?;
        if <[u8; 32]>::from(digest.finalize()) != pending.hash {
            return Err(Error::PayloadHash);
        }
        file.rewind()?;
        installer(file)?;
        Ok(())
    }

    fn defer(&self) {
        if let Phase::Pending(pending) = &mut self.state.lock().unwrap().phase
            && pending.offer == Offer::Shown
        {
            pending.offer = Offer::Deferred;
        }
    }
}

fn fetch(
    transport: &impl Transport,
    manifest_path: &str,
    policy: &Policy<'_>,
    cancelled: &dyn Fn() -> bool,
) -> Result<Pending, Error> {
    let deadline = Instant::now() + CHECK_TIMEOUT;
    let mut envelope = Vec::new();
    transport.get(
        manifest_path,
        MANIFEST_LIMIT,
        deadline,
        cancelled,
        &mut |bytes| {
            envelope.extend_from_slice(bytes);
            Ok(())
        },
    )?;
    let envelope: Envelope = serde_json::from_slice(&envelope).map_err(|_| Error::Manifest)?;
    let data = STANDARD
        .decode(envelope.manifest)
        .map_err(|_| Error::Manifest)?;
    let signature = STANDARD
        .decode(envelope.signature)
        .map_err(|_| Error::ManifestSignature)?;
    if !verify(policy.key, MANIFEST_DOMAIN, &data, &signature) {
        return Err(Error::ManifestSignature);
    }

    let manifest: Manifest = serde_json::from_slice(&data).map_err(|_| Error::Manifest)?;
    let version = Version::parse(&manifest.version).map_err(|_| Error::Metadata)?;
    let now = unix_now();
    if !version.cmp_precedence(&policy.current).is_gt()
        || manifest.os != policy.os
        || manifest.arch != policy.arch
        || manifest.channel != policy.channel
        || !(1..=PAYLOAD_LIMIT).contains(&manifest.size)
        || manifest.expires <= now
        || manifest.expires - now > MAX_VALIDITY
    {
        return Err(Error::Metadata);
    }
    let payload_path = loopback_path(&manifest.url, transport.port())?;
    let hash: [u8; 32] = STANDARD
        .decode(manifest.sha256)
        .ok()
        .and_then(|bytes| bytes.try_into().ok())
        .ok_or(Error::Metadata)?;
    let signature: [u8; 64] = STANDARD
        .decode(manifest.signature)
        .ok()
        .and_then(|bytes| bytes.try_into().ok())
        .ok_or(Error::Metadata)?;
    if !verify(policy.key, PAYLOAD_DOMAIN, &hash, &signature) {
        return Err(Error::PayloadSignature);
    }

    let mut artifact = NamedTempFile::new_in(policy.staging)?;
    let mut digest = Sha256::new();
    let mut size = 0;
    transport.get(
        &payload_path,
        manifest.size,
        deadline,
        cancelled,
        &mut |bytes| {
            artifact.write_all(bytes)?;
            digest.update(bytes);
            size += bytes.len() as u64;
            Ok(())
        },
    )?;
    if size != manifest.size {
        return Err(Error::PayloadSize);
    }
    let digest: [u8; 32] = digest.finalize().into();
    if digest != hash {
        return Err(Error::PayloadHash);
    }
    if manifest.expires <= unix_now() {
        return Err(Error::Metadata);
    }
    artifact.flush()?;
    Ok(Pending {
        version,
        expires: manifest.expires,
        offer: Offer::Unshown,
        _artifact: artifact,
        hash,
    })
}
