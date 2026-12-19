use std::{
    fs,
    io::{BufRead, BufReader, Read},
    net::{Ipv4Addr, TcpListener, TcpStream},
    sync::mpsc,
    thread,
};

use ring::{
    rand::SystemRandom,
    signature::{Ed25519KeyPair, KeyPair},
};
use serde_json::{Value, json};
use tempfile::{TempDir, tempdir};

use super::{loopback::Loopback, *};

const CONTENT: &[u8] = b"synthetic signed update";
const READY: Readiness = Readiness {
    visible: true,
    renderer_busy: false,
    exporting: false,
    ai_busy: false,
    pending_writes: false,
};

struct Fixture {
    key: Ed25519KeyPair,
    public_key: [u8; 32],
    staging: TempDir,
}

impl Fixture {
    fn new() -> Self {
        let pkcs8 = Ed25519KeyPair::generate_pkcs8(&SystemRandom::new()).unwrap();
        let key = Ed25519KeyPair::from_pkcs8(pkcs8.as_ref()).unwrap();
        let public_key = key.public_key().as_ref().try_into().unwrap();
        Self {
            key,
            public_key,
            staging: tempdir().unwrap(),
        }
    }

    fn policy(&self) -> Policy<'_> {
        Policy {
            current: Version::new(1, 0, 0),
            os: "macos",
            arch: "aarch64",
            channel: "fixture",
            key: &self.public_key,
            staging: self.staging.path(),
        }
    }

    fn sign(&self, domain: &[u8], data: &[u8]) -> String {
        STANDARD.encode(self.key.sign(&[domain, data].concat()).as_ref())
    }

    fn manifest(&self, payload_url: &str) -> Value {
        let hash = Sha256::digest(CONTENT);
        json!({
            "version": "2.0.0",
            "os": "macos",
            "arch": "aarch64",
            "channel": "fixture",
            "expires": unix_now() + 300,
            "size": CONTENT.len(),
            "url": payload_url,
            "sha256": STANDARD.encode(hash),
            "signature": self.sign(PAYLOAD_DOMAIN, &hash),
        })
    }

    fn envelope(&self, manifest: Value) -> Vec<u8> {
        let data = serde_json::to_vec(&manifest).unwrap();
        serde_json::to_vec(&json!({
            "manifest": STANDARD.encode(&data),
            "signature": self.sign(MANIFEST_DOMAIN, &data),
        }))
        .unwrap()
    }

    fn assert_empty(&self, updater: &Updater) {
        assert!(self.staging.path().read_dir().unwrap().next().is_none());
        assert_eq!(updater.offer(READY), None);
        assert!(matches!(updater.state.lock().unwrap().phase, Phase::Idle));
    }
}

struct Server(TcpListener);

impl Server {
    fn new() -> Self {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        listener.set_nonblocking(true).unwrap();
        Self(listener)
    }

    fn transport(&self) -> Loopback {
        Loopback(self.0.local_addr().unwrap().port())
    }

    fn url(&self, path: &str) -> String {
        format!("http://{}{path}", self.0.local_addr().unwrap())
    }

    fn request(&self, path: &str) -> TcpStream {
        let deadline = Instant::now() + Duration::from_secs(2);
        let (stream, peer) = loop {
            match self.0.accept() {
                Err(error)
                    if error.kind() == io::ErrorKind::WouldBlock && Instant::now() < deadline =>
                {
                    thread::sleep(Duration::from_millis(1));
                }
                result => break result.unwrap(),
            }
        };
        assert_eq!(peer.ip(), Ipv4Addr::LOCALHOST);
        stream.set_nonblocking(false).unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(1)))
            .unwrap();
        stream
            .set_write_timeout(Some(Duration::from_secs(1)))
            .unwrap();
        let mut request = BufReader::new(stream);
        let mut line = String::new();
        request.read_line(&mut line).unwrap();
        assert_eq!(line, format!("GET {path} HTTP/1.1\r\n"));
        let mut host = false;
        loop {
            line.clear();
            assert_ne!(request.read_line(&mut line).unwrap(), 0);
            if line == "\r\n" {
                break;
            }
            host |= line == format!("Host: {}\r\n", self.0.local_addr().unwrap());
        }
        assert!(host);
        request.into_inner()
    }

    fn no_request(&self) {
        assert!(matches!(self.0.accept(), Err(error) if error.kind() == io::ErrorKind::WouldBlock));
    }

    fn check(
        &self,
        updater: &Updater,
        policy: &Policy<'_>,
        respond: impl FnOnce(),
    ) -> Result<(), Error> {
        thread::scope(|scope| {
            let check =
                scope.spawn(|| updater.check(&self.transport(), &self.url("/manifest"), policy));
            respond();
            let result = check.join().unwrap();
            self.no_request();
            result
        })
    }

    fn send(&self, path: &str, bytes: &[u8]) {
        let mut stream = self.request(path);
        let mut response =
            format!("HTTP/1.1 200 OK\r\nContent-Length: {}\r\n\r\n", bytes.len()).into_bytes();
        response.extend_from_slice(bytes);
        stream.write_all(&response).unwrap();
    }
}

#[test]
fn validates_signatures_with_ephemeral_keys() {
    let fixture = Fixture::new();
    let wrong_key = Fixture::new();
    let digest = Sha256::digest(CONTENT);
    let signature = STANDARD
        .decode(fixture.sign(PAYLOAD_DOMAIN, &digest))
        .unwrap();
    assert!(verify(
        &fixture.public_key,
        PAYLOAD_DOMAIN,
        &digest,
        &signature
    ));
    assert!(!verify(
        &wrong_key.public_key,
        PAYLOAD_DOMAIN,
        &digest,
        &signature
    ));
    assert!(!verify(
        &fixture.public_key,
        MANIFEST_DOMAIN,
        &digest,
        &signature
    ));
    assert!(!verify(
        &fixture.public_key,
        PAYLOAD_DOMAIN,
        &Sha256::digest(b"changed"),
        &signature
    ));
}

#[test]
fn disabled_and_bad_manifest_origins_stop_before_transport() {
    let fixture = Fixture::new();
    let transport = Loopback(18345);
    let policy = fixture.policy();
    let url = "http://127.0.0.1:18345/manifest";
    assert_eq!(
        Updater::default().check(&transport, url, &policy),
        Err(Error::Disabled)
    );
    let enabled = Updater::enabled();
    for wrong in [
        "http://192.0.2.1/manifest",
        "http://localhost:8080/manifest",
        "http://127.1:8080/manifest",
        "http://[::1]:8080/manifest",
        &url.replace("http", "https"),
        &url.replace("127.0.0.1", "user@127.0.0.1"),
        &format!("{url}#fragment"),
        &format!("{url}?query"),
    ] {
        assert_eq!(
            enabled.check(&transport, wrong, &policy),
            Err(Error::Origin),
            "{wrong}"
        );
    }
    fixture.assert_empty(&enabled);
}

#[test]
fn disabled_updater_does_not_contact_loopback() {
    let fixture = Fixture::new();
    let server = Server::new();
    assert_eq!(
        Updater::default().check(
            &server.transport(),
            &server.url("/manifest"),
            &fixture.policy()
        ),
        Err(Error::Disabled)
    );
    server.no_request();
}

#[test]
fn keeps_one_verified_update_and_reoffers_after_deferral_and_readiness_change() {
    let fixture = Fixture::new();
    let protected = tempdir().unwrap();
    let fixtures = [
        ("current-app", b"read-only running app".as_slice()),
        ("project", b"timeline and media"),
        ("settings", b"preferences and consent"),
    ];
    for (path, content) in fixtures {
        fs::write(protected.path().join(path), content).unwrap();
    }
    let server = Server::new();
    let updater = Updater::enabled();
    let policy = fixture.policy();
    let envelope = fixture.envelope(fixture.manifest(&server.url("/payload")));
    server
        .check(&updater, &policy, || {
            server.send("/manifest", &envelope);
            server.send("/payload", CONTENT);
        })
        .unwrap();
    assert_eq!(fixture.staging.path().read_dir().unwrap().count(), 1);
    let path = fixture
        .staging
        .path()
        .read_dir()
        .unwrap()
        .next()
        .unwrap()
        .unwrap()
        .path();
    assert_eq!(fs::read(path).unwrap(), CONTENT);
    assert_eq!(
        updater.check(&server.transport(), &server.url("/manifest"), &policy),
        Err(Error::Pending)
    );
    server.no_request();

    let version = Some(Version::new(2, 0, 0));
    for blocked in [
        Readiness {
            visible: false,
            ..READY
        },
        Readiness {
            renderer_busy: true,
            ..READY
        },
        Readiness {
            exporting: true,
            ..READY
        },
        Readiness {
            ai_busy: true,
            ..READY
        },
        Readiness {
            pending_writes: true,
            ..READY
        },
    ] {
        assert_eq!(updater.offer(blocked), None);
        assert_eq!(updater.offer(READY), version);
        assert_eq!(updater.offer(READY), None);
        updater.defer();
        assert_eq!(updater.offer(READY), None);
    }
    drop(updater);
    assert_eq!(fixture.staging.path().read_dir().unwrap().count(), 0);
    assert_eq!(protected.path().read_dir().unwrap().count(), fixtures.len());
    for (path, content) in fixtures {
        assert_eq!(fs::read(protected.path().join(path)).unwrap(), content);
    }
}

#[test]
fn rejects_signed_ineligible_metadata_before_payload_request() {
    let fixture = Fixture::new();
    let server = Server::new();
    let other_port = Server::new();
    for (field, value, expected) in [
        ("expires", json!(unix_now() - 1), Error::Metadata),
        (
            "expires",
            json!(unix_now() + MAX_VALIDITY + 60),
            Error::Metadata,
        ),
        ("version", json!("0.9.0"), Error::Metadata),
        ("version", json!("1.0.0+rebuild"), Error::Metadata),
        ("version", json!("2"), Error::Metadata),
        ("os", json!("windows"), Error::Metadata),
        ("arch", json!("x86_64"), Error::Metadata),
        ("channel", json!("other"), Error::Metadata),
        ("size", json!(0), Error::Metadata),
        ("size", json!(PAYLOAD_LIMIT + 1), Error::Metadata),
        ("url", json!("http://192.0.2.1/payload"), Error::Origin),
        ("url", json!(other_port.url("/payload")), Error::Origin),
        ("sha256", json!("AAAA"), Error::Metadata),
        ("signature", json!("AAAA"), Error::Metadata),
    ] {
        let updater = Updater::enabled();
        let mut manifest = fixture.manifest(&server.url("/payload"));
        manifest[field] = value;
        let envelope = fixture.envelope(manifest);
        assert_eq!(
            server.check(&updater, &fixture.policy(), || server
                .send("/manifest", &envelope)),
            Err(expected),
            "{field}"
        );
        fixture.assert_empty(&updater);
        other_port.no_request();
    }
}

#[test]
fn rejects_bad_manifest_envelope_and_signature_before_payload() {
    let fixture = Fixture::new();
    let wrong_key = Fixture::new();
    let server = Server::new();
    let mut malformed_manifest = fixture.manifest(&server.url("/payload"));
    malformed_manifest["size"] = json!("wrong type");
    let mut tampered: Value =
        serde_json::from_slice(&fixture.envelope(fixture.manifest(&server.url("/payload"))))
            .unwrap();
    tampered["manifest"] = json!(STANDARD.encode(b"changed manifest"));
    for (bytes, expected) in [
        (b"not JSON".to_vec(), Error::Manifest),
        (fixture.envelope(malformed_manifest), Error::Manifest),
        (
            wrong_key.envelope(fixture.manifest(&server.url("/payload"))),
            Error::ManifestSignature,
        ),
        (
            serde_json::to_vec(&tampered).unwrap(),
            Error::ManifestSignature,
        ),
    ] {
        let updater = Updater::enabled();
        assert_eq!(
            server.check(&updater, &fixture.policy(), || server
                .send("/manifest", &bytes)),
            Err(expected)
        );
        fixture.assert_empty(&updater);
    }
}

#[test]
fn rejects_bad_payload_signature_before_staging_or_requesting_payload() {
    let fixture = Fixture::new();
    let wrong_key = Fixture::new();
    let server = Server::new();
    let mut manifest = fixture.manifest(&server.url("/payload"));
    manifest["signature"] = json!(wrong_key.sign(PAYLOAD_DOMAIN, &Sha256::digest(CONTENT)));
    let envelope = fixture.envelope(manifest);
    let missing = fixture.staging.path().join("missing");
    assert!(!missing.exists());
    for staging in [fixture.staging.path(), missing.as_path()] {
        let updater = Updater::enabled();
        let policy = Policy {
            staging,
            ..fixture.policy()
        };
        assert_eq!(
            server.check(&updater, &policy, || server.send("/manifest", &envelope)),
            Err(Error::PayloadSignature)
        );
        fixture.assert_empty(&updater);
    }
}

#[test]
fn rejects_wrong_payload_size_hash_and_cleans_partial_files() {
    let fixture = Fixture::new();
    let server = Server::new();
    let envelope = fixture.envelope(fixture.manifest(&server.url("/payload")));
    let mut tampered = CONTENT.to_vec();
    tampered[0] ^= 1;
    for (bytes, expected) in [
        (&CONTENT[1..], Error::PayloadSize),
        (&[b'x'; CONTENT.len() + 1][..], Error::Limit),
        (&tampered, Error::PayloadHash),
    ] {
        let updater = Updater::enabled();
        assert_eq!(
            server.check(&updater, &fixture.policy(), || {
                server.send("/manifest", &envelope);
                server.send("/payload", bytes);
            }),
            Err(expected)
        );
        fixture.assert_empty(&updater);
    }
}

#[test]
fn rejects_redirects_at_both_steps_without_following_and_bounds_manifest() {
    let fixture = Fixture::new();
    let server = Server::new();
    let redirected = Server::new();
    for path in ["/manifest", "/payload"] {
        for target in [
            server.url("/redirected"),
            redirected.url("/redirected"),
            "http://192.0.2.1/".into(),
        ] {
            let updater = Updater::enabled();
            assert_eq!(
                server.check(&updater, &fixture.policy(), || {
                    if path == "/payload" {
                        server.send(
                            "/manifest",
                            &fixture.envelope(fixture.manifest(&server.url("/payload"))),
                        );
                    }
                    let mut stream = server.request(path);
                    write!(
                        stream,
                        "HTTP/1.1 302 Found\r\nLocation: {target}\r\nContent-Length: 0\r\n\r\n"
                    )
                    .unwrap();
                }),
                Err(Error::Status(302))
            );
            redirected.no_request();
            fixture.assert_empty(&updater);
        }
    }
    let updater = Updater::enabled();
    assert_eq!(
        server.check(&updater, &fixture.policy(), || {
            let mut stream = server.request("/manifest");
            write!(
                stream,
                "HTTP/1.1 200 OK\r\nContent-Length: {}\r\n\r\n",
                MANIFEST_LIMIT + 1
            )
            .unwrap();
        }),
        Err(Error::Limit)
    );
    fixture.assert_empty(&updater);
}

#[test]
fn accepts_one_check_at_a_time_and_can_cancel_during_download() {
    let fixture = Fixture::new();
    let server = Server::new();
    let updater = Updater::enabled();
    let policy = fixture.policy();
    assert_eq!(
        server.check(&updater, &policy, || {
            server.send(
                "/manifest",
                &fixture.envelope(fixture.manifest(&server.url("/payload"))),
            );
            let mut stream = server.request("/payload");
            write!(
                stream,
                "HTTP/1.1 200 OK\r\nContent-Length: {}\r\n\r\n",
                CONTENT.len()
            )
            .unwrap();
            stream.write_all(CONTENT).unwrap();
            assert_eq!(
                updater.check(&server.transport(), &server.url("/manifest"), &policy),
                Err(Error::Busy)
            );
            assert_eq!(updater.offer(READY), None);
            let path = fixture
                .staging
                .path()
                .read_dir()
                .unwrap()
                .next()
                .unwrap()
                .unwrap()
                .path();
            let deadline = Instant::now() + Duration::from_secs(1);
            while fs::metadata(&path).unwrap().len() < CONTENT.len() as u64 {
                assert!(Instant::now() < deadline, "payload did not reach staging");
                thread::sleep(Duration::from_millis(1));
            }
            updater.cancel();
            match stream.read(&mut [0]) {
                Ok(0) => {}
                Err(error) if error.kind() == io::ErrorKind::ConnectionReset => {}
                result => panic!("expected the cancelled client to close, got {result:?}"),
            }
        }),
        Err(Error::Cancelled)
    );
    fixture.assert_empty(&updater);
    server
        .check(&updater, &policy, || {
            server.send(
                "/manifest",
                &fixture.envelope(fixture.manifest(&server.url("/payload"))),
            );
            server.send("/payload", CONTENT);
        })
        .unwrap();
    assert_eq!(updater.offer(READY), Some(Version::new(2, 0, 0)));
}

#[test]
fn retries_offline_and_interrupted_download_only_up_to_attempt_limit() {
    let fixture = Fixture::new();
    let server = Server::new();
    let offline = Server::new();
    let transport = offline.transport();
    let url = offline.url("/manifest");
    drop(offline);
    let updater = Updater::enabled();
    let policy = fixture.policy();
    assert_eq!(
        updater.check(&transport, &url, &policy),
        Err(Error::Io(io::ErrorKind::ConnectionRefused))
    );
    fixture.assert_empty(&updater);
    for _ in 1..ATTEMPTS {
        assert_eq!(
            server.check(&updater, &policy, || {
                server.send(
                    "/manifest",
                    &fixture.envelope(fixture.manifest(&server.url("/payload"))),
                );
                let mut stream = server.request("/payload");
                write!(
                    stream,
                    "HTTP/1.1 200 OK\r\nContent-Length: {}\r\n\r\n",
                    CONTENT.len()
                )
                .unwrap();
                stream.write_all(&CONTENT[..2]).unwrap();
            }),
            Err(Error::Io(io::ErrorKind::UnexpectedEof))
        );
        fixture.assert_empty(&updater);
    }
    assert_eq!(
        updater.check(&server.transport(), &server.url("/manifest"), &policy),
        Err(Error::Exhausted)
    );
    server.no_request();
}

#[test]
fn times_out_a_stalled_socket_and_rejects_invalid_framing() {
    let server = Server::new();
    thread::scope(|scope| {
        let result = scope.spawn(|| {
            server.transport().get(
                "/manifest",
                MANIFEST_LIMIT,
                Instant::now() + Duration::from_millis(500),
                &|| false,
                &mut |_| panic!("unexpected body"),
            )
        });
        let mut stream = server.request("/manifest");
        stream
            .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: ")
            .unwrap();
        assert_eq!(result.join().unwrap(), Err(Error::Timeout));
    });
    let fixture = Fixture::new();
    for headers in [
        "Content-Length: 0\r\nContent-Length: 0",
        "Content-Length: 0\r\nTransfer-Encoding: chunked",
        "Content-Length: +0",
        "Ignored: no-content-length",
    ] {
        let updater = Updater::enabled();
        assert_eq!(
            server.check(&updater, &fixture.policy(), || {
                let mut stream = server.request("/manifest");
                write!(stream, "HTTP/1.1 200 OK\r\n{headers}\r\n\r\n").unwrap();
            }),
            Err(Error::Http)
        );
        fixture.assert_empty(&updater);
    }
}

#[test]
fn rejects_trailing_bytes_in_same_write_or_after_body_is_read() {
    let server = Server::new();
    for delayed in [false, true] {
        let server_transport = server.transport();
        let (body_read, received) = mpsc::channel();
        thread::scope(|scope| {
            let result = scope.spawn(move || {
                server_transport.get(
                    "/payload",
                    1,
                    Instant::now() + Duration::from_secs(2),
                    &|| false,
                    &mut |bytes| {
                        if !bytes.is_empty() {
                            assert_eq!(bytes, b"x");
                            body_read.send(()).unwrap();
                        }
                        Ok(())
                    },
                )
            });
            let mut stream = server.request("/payload");
            if delayed {
                stream
                    .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 1\r\n\r\nx")
                    .unwrap();
                received.recv_timeout(Duration::from_secs(1)).unwrap();
                stream.write_all(b"y").unwrap();
            } else {
                stream
                    .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 1\r\n\r\nxy")
                    .unwrap();
            }
            drop(stream);
            assert_eq!(result.join().unwrap(), Err(Error::Http));
        });
    }
}

#[test]
fn handles_unwritable_staging_and_releases_expired_pending_update() {
    let fixture = Fixture::new();
    let server = Server::new();
    let updater = Updater::enabled();
    let occupied = fixture.staging.path().join("not-a-directory");
    fs::write(&occupied, b"untouched").unwrap();
    let policy = Policy {
        staging: &occupied,
        ..fixture.policy()
    };
    let envelope = fixture.envelope(fixture.manifest(&server.url("/payload")));
    assert!(matches!(
        server.check(&updater, &policy, || server.send("/manifest", &envelope)),
        Err(Error::Io(_))
    ));
    assert_eq!(fs::read(&occupied).unwrap(), b"untouched");
    fs::remove_file(occupied).unwrap();
    fixture.assert_empty(&updater);

    server
        .check(&updater, &fixture.policy(), || {
            server.send("/manifest", &envelope);
            server.send("/payload", CONTENT);
        })
        .unwrap();
    {
        let mut state = updater.state.lock().unwrap();
        let Phase::Pending(pending) = &mut state.phase else {
            unreachable!();
        };
        pending.expires = 0;
    }
    assert_eq!(updater.offer(READY), None);
    fixture.assert_empty(&updater);
}

#[test]
fn stages_verified_bytes_and_cleans_up_after_injected_storage_failure() {
    struct Memory<'a> {
        envelope: &'a [u8],
        storage_full: bool,
    }

    impl Transport for Memory<'_> {
        fn port(&self) -> u16 {
            18345
        }

        fn get(
            &self,
            path: &str,
            limit: u64,
            _: Instant,
            _: &dyn Fn() -> bool,
            sink: &mut dyn FnMut(&[u8]) -> io::Result<()>,
        ) -> Result<(), Error> {
            match path {
                "/manifest" => {
                    assert!(self.envelope.len() as u64 <= limit);
                    sink(self.envelope)?;
                }
                "/payload" => {
                    assert_eq!(CONTENT.len() as u64, limit);
                    if self.storage_full {
                        sink(&CONTENT[..1])?;
                        return Err(Error::Io(io::ErrorKind::StorageFull));
                    }
                    sink(CONTENT)?;
                }
                _ => panic!("unexpected request path"),
            }
            Ok(())
        }
    }

    let fixture = Fixture::new();
    let envelope = fixture.envelope(fixture.manifest("http://127.0.0.1:18345/payload"));
    let transport = Memory {
        envelope: &envelope,
        storage_full: true,
    };
    let updater = Updater::enabled();
    let url = "http://127.0.0.1:18345/manifest";
    assert_eq!(
        updater.check(&transport, url, &fixture.policy()),
        Err(Error::Io(io::ErrorKind::StorageFull))
    );
    fixture.assert_empty(&updater);

    updater
        .check(
            &Memory {
                storage_full: false,
                ..transport
            },
            url,
            &fixture.policy(),
        )
        .unwrap();
    assert_eq!(
        updater.offer(Readiness {
            pending_writes: true,
            ..READY
        }),
        None
    );
    assert_eq!(updater.offer(READY), Some(Version::new(2, 0, 0)));
    assert_eq!(updater.offer(READY), None);
    drop(updater);
    assert_eq!(fixture.staging.path().read_dir().unwrap().count(), 0);
}

#[cfg(target_os = "macos")]
#[test]
fn host_installs_only_a_currently_ready_verified_update() {
    use super::host::{Lifecycle, LocalChannel};

    struct Channel {
        manifest: Vec<u8>,
        interrupted: bool,
    }

    impl Transport for Channel {
        fn port(&self) -> u16 {
            8099
        }

        fn get(
            &self,
            path: &str,
            limit: u64,
            _: Instant,
            _: &dyn Fn() -> bool,
            sink: &mut dyn FnMut(&[u8]) -> io::Result<()>,
        ) -> Result<(), Error> {
            let bytes = if path == "/manifest" {
                &self.manifest
            } else {
                CONTENT
            };
            assert!(bytes.len() as u64 <= limit);
            if path == "/payload" && self.interrupted {
                sink(&bytes[..3])?;
                return Err(Error::Io(io::ErrorKind::ConnectionReset));
            }
            sink(bytes)?;
            Ok(())
        }
    }

    let fixture = Fixture::new();
    let protected = tempdir().unwrap();
    for file in ["project", "settings"] {
        fs::write(protected.path().join(file), file).unwrap();
    }
    let lifecycle = Lifecycle::local(LocalChannel {
        port: 8099,
        key: fixture.public_key,
        staging: fixture.staging.path().into(),
        installer: |file, _| {
            let mut bytes = Vec::new();
            file.read_to_end(&mut bytes)?;
            assert_eq!(bytes, CONTENT);
            Ok(())
        },
    });
    let mut manifest = fixture.manifest("http://127.0.0.1:8099/payload");
    manifest["channel"] = json!("local");
    manifest["os"] = json!(std::env::consts::OS);
    manifest["arch"] = json!(std::env::consts::ARCH);
    let mut channel = Channel {
        manifest: fixture.envelope(manifest),
        interrupted: false,
    };
    let good = channel.manifest.clone();
    let mut bad: Value = serde_json::from_slice(&good).unwrap();
    bad["signature"] = json!(STANDARD.encode([0; 64]));
    channel.manifest = serde_json::to_vec(&bad).unwrap();
    let current = Version::new(1, 0, 0);
    assert_eq!(
        lifecycle.check(&channel, current.clone()),
        Err(Error::ManifestSignature)
    );
    assert!(fixture.staging.path().read_dir().unwrap().next().is_none());
    channel.manifest = good;
    channel.interrupted = true;
    assert_eq!(
        lifecycle.check(&channel, current.clone()),
        Err(Error::Io(io::ErrorKind::ConnectionReset))
    );
    assert!(fixture.staging.path().read_dir().unwrap().next().is_none());
    channel.interrupted = false;
    lifecycle.check(&channel, current).unwrap();
    assert_eq!(lifecycle.offer(Readiness::default()), None);
    assert_eq!(lifecycle.offer(READY), Some(Version::new(2, 0, 0)));
    let busy = Readiness {
        renderer_busy: true,
        ..READY
    };
    assert_eq!(lifecycle.install(busy), Err(Error::Busy));
    assert_eq!(lifecycle.offer(READY), Some(Version::new(2, 0, 0)));
    assert_eq!(lifecycle.install(READY), Ok(()));
    assert_eq!(lifecycle.install(READY), Err(Error::Pending));
    assert!(fixture.staging.path().read_dir().unwrap().next().is_none());
    for file in ["project", "settings"] {
        assert_eq!(
            fs::read(protected.path().join(file)).unwrap(),
            file.as_bytes()
        );
    }
}
