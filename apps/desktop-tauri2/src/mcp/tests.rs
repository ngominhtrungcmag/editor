use super::*;
use crate::sidecar::Supervisor;
use std::{
    os::unix::fs::PermissionsExt,
    process::{Command, Stdio},
    time::Duration,
};

fn request(name: &str, args: Value) -> Value {
    json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":name,"arguments":args}})
}

fn deadline() -> Instant {
    Instant::now() + Duration::from_secs(3)
}

#[test]
fn wire_differential_and_native_requests_without_agent_host() {
    let scratch = tempfile::tempdir().unwrap();
    let supervisor = Supervisor::new(scratch.path().to_owned());
    let no_spawn = |case: &str| {
        assert_eq!(supervisor.spawn_count(), 0, "{case}");
        assert!(!supervisor.has_session(), "{case}");
        eprintln!("{case}: spawns=0 has_session=false");
    };
    let calls = vec![
        json!({"jsonrpc":"2.0","id":1,"method":"tools/list"}),
        json!({"jsonrpc":"2.0","id":1,"method":"tools/list","params":{"cursor":1}}),
        json!({"jsonrpc":"2.0","id":1,"method":"tools/list","params":null}),
        json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"window","_meta":{"progressToken":false}}}),
        request("context", json!({"ignore": true})),
        request("window", json!({})),
        request("open", json!({})),
        request("open", json!({"dir":1})),
        request("open", json!({"dir":"/tmp/synthetic"})),
        request("capture", json!({"id":"scene","times":[{}]})),
        request("generate", json!({"model":"sam-2.1","provider":"fal"})),
        request("generate", json!({"model":"flux-2-klein"})),
        request("job", json!({"id":"byok:synthetic"})),
        request("logs", json!({"byok":true})),
        request("logs", json!({"tail":-1})),
        request("export", json!({"id":"scene","path":"/tmp/synthetic.mp4"})),
        request("screenshot", json!({"output":"/tmp/synthetic"})),
        request(
            "transcribe",
            json!({"output":"/tmp/synthetic","path":"audio.wav"}),
        ),
        request(
            "grab",
            json!({"output":"/tmp/synthetic","path":"audio.wav"}),
        ),
        request("window", Value::Null),
        request("no-such-tool", json!({})),
    ];
    let fixture = r#"
        import { mcpRequest } from "./sidecar/mcp";
        const requests = await new Response(Bun.stdin.stream()).json();
        const cases = [];
        for (const body of requests) {
          const calls = [];
          const reply = await mcpRequest({body, version: "0.1.0"}, async (_, params) => {
            calls.push(params);
            switch (params.tool) {
              case "context": return {ok:true,data:{rootDir:null,projectDir:null,currentTime:0,fontFamilies:[]}};
              case "window": return {ok:true,data:{visible:true}};
              case "open": return {ok:false,error:{message:"synthetic renderer error"}};
              default: throw Error("Unexpected fixture tool");
            }
          }, () => { throw Error("Fixture must not invoke gh"); });
          cases.push({reply,calls});
        }
        console.log(JSON.stringify(cases));
    "#;
    let mut bun = Command::new("bun")
        .args(["-e", fixture])
        .current_dir(env!("CARGO_MANIFEST_DIR"))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    bun.stdin
        .take()
        .unwrap()
        .write_all(serde_json::to_string(&calls).unwrap().as_bytes())
        .unwrap();
    let output = bun.wait_with_output().unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    let expected: Vec<Value> = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(calls.len(), expected.len());
    for (request, expected) in calls.iter().zip(expected) {
        let observed = std::cell::RefCell::new(Vec::new());
        let renderer = |params: Value| {
            observed.borrow_mut().push(params.clone());
            Ok(match params["tool"].as_str().unwrap() {
                "context" => {
                    json!({"ok":true,"data":{"rootDir":null,"projectDir":null,"currentTime":0,"fontFamilies":[]}})
                }
                "window" => json!({"ok":true,"data":{"visible":true}}),
                "open" => json!({"ok":false,"error":{"message":"synthetic renderer error"}}),
                name => panic!("Unexpected fixture tool {name}"),
            })
        };
        let actual = dispatch(request, &renderer, deadline()).unwrap();
        assert_eq!(actual, expected["reply"], "{request}");
        assert_eq!(json!(observed.into_inner()), expected["calls"], "{request}");
        no_spawn(&format!("mcp.request {}", request["params"]["name"]));
    }

    let mock = scratch.path().join("gh");
    fs::write(&mock, "#!/bin/sh\n/bin/cat > \"$HOME/mock-issue\"\nprintf '%s\\n' https://github.com/ngominhtrungcmag/editor/issues/42\n").unwrap();
    fs::set_permissions(&mock, fs::Permissions::from_mode(0o700)).unwrap();
    let fixture_report = |args: &Value| {
        report::run(args, "0.1.0", &mock, Some(scratch.path()), deadline()).map_err(str::to_owned)
    };
    let no_renderer = |_| panic!("report must not call the renderer");
    let run_report = |logs| {
        dispatch_with_report(
            &request("report", json!({"title":"synthetic","logs":logs})),
            &no_renderer,
            deadline(),
            &fixture_report,
        )
        .unwrap()
    };
    assert_eq!(run_report(1)["body"]["result"]["isError"], true);
    assert!(!scratch.path().join("mock-issue").exists());
    no_spawn("report logs rejected");
    assert_eq!(
        run_report(0)["body"]["result"]["structuredContent"]["url"],
        "https://github.com/ngominhtrungcmag/editor/issues/42"
    );
    no_spawn("report");

    let transfer = |request: Value, data: Value| {
        let encoded = data.to_string();
        let renderer = |params: Value| {
            if params["tool"] == "media:read" {
                let offset = params["args"]["offset"].as_u64().unwrap() as usize;
                Ok(json!({"ok":true,"data":&encoded[offset..(offset + 8192).min(encoded.len())]}))
            } else {
                Ok(
                    json!({"ok":true,"data":{"id":"00000000-0000-0000-0000-000000000000","size":encoded.len()}}),
                )
            }
        };
        let result = dispatch(&request, &renderer, deadline()).unwrap();
        no_spawn(&format!("mcp.request {} media", request["params"]["name"]));
        result
    };
    let capture = request("capture", json!({"id":"scene","times":[0]}));
    let mut png = PNG.to_vec();
    png.resize(48 * 1024, 0);
    let result = transfer(
        capture.clone(),
        json!([{"timecode":"0f","png":STANDARD.encode(&png)}]),
    );
    let result = &result["body"]["result"];
    assert_eq!(result["content"].as_array().unwrap().len(), 1);
    let path = Path::new(
        result["structuredContent"]["images"][0]["path"]
            .as_str()
            .unwrap(),
    );
    let dir = path.parent().unwrap();
    assert_eq!(fs::metadata(path).unwrap().mode() & 0o777, 0o600);
    assert_eq!(fs::metadata(dir).unwrap().mode() & 0o777, 0o700);
    assert_eq!(fs::read(path).unwrap(), png);
    fs::remove_file(path).unwrap();
    fs::remove_dir(dir).unwrap();
    let result = transfer(
        capture,
        json!([{"timecode":"../escape","png":STANDARD.encode(PNG)}]),
    );
    assert_eq!(result["body"]["result"]["isError"], true);

    let local = "local-00000000-0000-0000-0000-000000000000";
    let job = request("job", json!({"id":local}));
    let data =
        json!({"job":{"id":local,"status":"succeeded","assets":[]},"image":STANDARD.encode(PNG)});
    let result = transfer(job.clone(), data.clone());
    let image = result["body"]["result"]["structuredContent"]["details"]["image"]
        .as_str()
        .unwrap();
    let again = transfer(job, data);
    assert_eq!(
        again["body"]["result"]["structuredContent"]["details"]["image"],
        image
    );
    clear_previews();
    assert!(!Path::new(image).exists());

    let oversized = |_: Value| {
        Ok(
            json!({"ok":true,"data":{"id":"00000000-0000-0000-0000-000000000000","size":MEDIA_LIMIT + 1}}),
        )
    };
    let result = dispatch(
        &request("listen", json!({"path":"audio.wav"})),
        &oversized,
        deadline(),
    )
    .unwrap();
    assert_eq!(
        result["body"]["result"]["content"][0]["text"],
        "The media exceeds the 4 MiB transfer limit."
    );
    no_spawn("mcp.request media limit");
    let oversized = |_| {
        Ok(
            json!({"ok":true,"data":{"id":"project","name":"x".repeat(RESPONSE_LIMIT),"dir":"/tmp/synthetic"}}),
        )
    };
    let result = dispatch(
        &request("open", json!({"dir":"/tmp/synthetic"})),
        &oversized,
        deadline(),
    )
    .unwrap();
    assert_eq!(
        result["body"]["result"]["content"][0]["text"],
        "The tool result exceeds the 48 KiB response limit."
    );
    no_spawn("mcp.request response limit");
}
