mod report;
mod schema;

use crate::sidecar::Error;
use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::{Value, json};
use std::{
    collections::VecDeque,
    fs::{self, Metadata, OpenOptions},
    io::{BufReader, Seek, Write},
    os::unix::fs::{MetadataExt, OpenOptionsExt, PermissionsExt},
    path::{Path, PathBuf},
    sync::{LazyLock, Mutex},
    time::Instant,
};
use tempfile::TempDir;

static CATALOG: LazyLock<Value> = LazyLock::new(|| {
    serde_json::from_str(include_str!("mcp/catalog.json")).expect("generated DAPI catalog")
});
static PREVIEWS: Mutex<VecDeque<Preview>> = Mutex::new(VecDeque::new());
pub(crate) fn clear_previews() {
    if let Ok(mut previews) = PREVIEWS.lock() {
        for preview in previews.drain(..) {
            preview.remove();
        }
    }
}

const MEDIA_LIMIT: usize = 4 * 1024 * 1024;
const RESPONSE_LIMIT: usize = 48 * 1024;
const PNG: &[u8] = b"\x89PNG\r\n\x1a\n";
type Callback<'a> = dyn Fn(Value) -> Result<Value, Error> + 'a;

pub(crate) fn dispatch(
    request: &Value,
    call: &Callback<'_>,
    deadline: Instant,
) -> Result<Value, Error> {
    dispatch_with_report(request, call, deadline, &|args| {
        report::report(args, env!("CARGO_PKG_VERSION"), deadline).map_err(str::to_owned)
    })
}

fn dispatch_with_report(
    request: &Value,
    call: &Callback<'_>,
    deadline: Instant,
    report: &dyn Fn(&Value) -> Result<Value, String>,
) -> Result<Value, Error> {
    let id = &request["id"];
    let response = |result: Value| json!({"jsonrpc": "2.0", "id": id, "result": result});
    let failure = |message: &str| {
        response(json!({"content": [{"type":"text","text":message}], "isError":true}))
    };
    let wrap = |body: Value| {
        let body = if request["method"] == "tools/call" && body.to_string().len() >= RESPONSE_LIMIT
        {
            failure("The tool result exceeds the 48 KiB response limit.")
        } else {
            body
        };
        Ok(json!({"status":200,"body":body}))
    };
    let list = request["method"] == "tools/list";
    let params = request.get("params");
    let arguments = params.and_then(|value| value.get("arguments"));
    let name_value = params.and_then(|value| value.get("name"));
    let invalid = |expected: &str, value, path: Value| {
        json!({"expected":expected,"code":"invalid_type","path":path,
            "message":format!("Invalid input: expected {expected}, received {}", schema::kind(value))})
    };
    let mut issues = Vec::new();
    if params.is_some_and(|value| {
        !value.is_object()
            || value.get("_meta").is_some_and(|meta| {
                !meta.is_object()
                    || meta
                        .get("progressToken")
                        .is_some_and(|token| !token.is_string() && !token.is_number())
            })
    }) {
        return Ok(
            json!({"status":400,"body":{"jsonrpc":"2.0","error":{"code":-32700,"message":"Parse error: Invalid JSON-RPC message"},"id":null}}),
        );
    }
    if list {
        if let Some(cursor) = params
            .and_then(|params| params.get("cursor"))
            .filter(|value| !value.is_string())
        {
            issues.push(invalid("string", Some(cursor), json!(["params", "cursor"])));
        }
    } else if params.is_none() {
        issues.push(invalid("object", params, json!(["params"])));
    } else {
        if !name_value.is_some_and(Value::is_string) {
            issues.push(invalid("string", name_value, json!(["params", "name"])));
        }
        if arguments.is_some_and(|value| !value.is_object()) {
            issues.push(invalid("record", arguments, json!(["params", "arguments"])));
        }
    }
    if !issues.is_empty() {
        let message =
            serde_json::to_string_pretty(&issues).expect("serializable validation issues");
        return wrap(json!({"jsonrpc":"2.0","id":id,"error":{"code":-32603,"message":message}}));
    }
    if list {
        return wrap(response(json!({"tools": CATALOG["tools"]})));
    }
    let name = name_value.and_then(Value::as_str).unwrap();
    let Some(tool) = CATALOG["tools"]
        .as_array()
        .unwrap()
        .iter()
        .find(|entry| entry["name"] == name)
    else {
        return wrap(failure(&format!("MCP error -32602: Tool {name} not found")));
    };
    let empty = json!({});
    let input = arguments.unwrap_or(&empty);
    let mut input_schema = tool["inputSchema"].clone();
    if name == "generate" {
        input_schema["properties"]["provider"] = CATALOG["provider"].clone();
    }
    let args = match schema::parse(Some(input), &input_schema, "") {
        Ok(args) => args,
        Err(error) => {
            return wrap(failure(&format!(
                "MCP error -32602: Input validation error: Invalid arguments for tool {name}: {error}"
            )));
        }
    };
    let mut cache = PREVIEWS.try_lock().map_err(|_| Error::Busy)?;
    let mut outputs = Outputs {
        cache: &mut cache,
        dir: None,
        images: Vec::new(),
        pending: None,
    };
    let raw = if name == "report" {
        report(&args)
    } else {
        run(name, &args, call, deadline, &mut outputs)?
    };
    let result = match raw {
        Ok(result) => result,
        Err(message) => return wrap(failure(&message)),
    };
    if let Err(error) = schema::parse(Some(&result), &tool["outputSchema"], "") {
        return wrap(failure(&format!(
            "MCP error -32602: Output validation error: Invalid structured content for tool {name}: {error}"
        )));
    }
    let mut content = vec![json!({"type":"text","text":result.to_string()})];
    let text_only = response(json!({"content": content, "structuredContent": result}));
    if text_only.to_string().len() >= RESPONSE_LIMIT {
        return wrap(failure(
            "The tool result exceeds the 48 KiB response limit.",
        ));
    }
    let body =
        if !outputs.images.is_empty()
            && outputs.images.len() <= 4
            && outputs.images.iter().all(|png| png.len() <= 1024 * 1024)
        {
            content.extend(outputs.images.iter().map(
                |png| json!({"type":"image","mimeType":"image/png","data":STANDARD.encode(png)}),
            ));
            let inline = response(json!({"content":content,"structuredContent":result}));
            if inline.to_string().len() < RESPONSE_LIMIT {
                inline
            } else {
                text_only
            }
        } else {
            text_only
        };
    if let Some(dir) = outputs.dir {
        let _ = dir.keep();
    }
    if let Some(preview) = outputs.pending {
        if cache.len() == 8
            && let Some(expired) = cache.pop_front()
        {
            expired.remove();
        }
        cache.push_back(preview);
    }
    wrap(body)
}

struct Preview {
    id: String,
    path: PathBuf,
    parent: (u64, u64),
    stamp: Stamp,
    digest: [u8; 32],
}

fn identity(info: &Metadata) -> (u64, u64) {
    (info.dev(), info.ino())
}

fn parent_identity(path: &Path) -> Option<(u64, u64)> {
    let info = fs::symlink_metadata(path.parent()?).ok()?;
    info.is_dir().then(|| identity(&info))
}

type Stamp = (u64, u64, u64, i64, i64, i64, i64);

fn file_stamp(path: &Path) -> Option<Stamp> {
    let info = fs::symlink_metadata(path).ok()?;
    (info.is_file() && info.nlink() == 1).then(|| {
        (
            info.dev(),
            info.ino(),
            info.size(),
            info.mtime(),
            info.mtime_nsec(),
            info.ctime(),
            info.ctime_nsec(),
        )
    })
}

impl Preview {
    fn intact(&self) -> bool {
        parent_identity(&self.path) == Some(self.parent)
            && file_stamp(&self.path) == Some(self.stamp)
    }

    fn remove(self) {
        if parent_identity(&self.path) == Some(self.parent) {
            if file_stamp(&self.path) == Some(self.stamp) {
                let _ = fs::remove_file(&self.path);
            }
            if let Some(dir) = self.path.parent() {
                let _ = fs::remove_dir(dir);
            }
        }
    }
}

struct Outputs<'a> {
    cache: &'a mut VecDeque<Preview>,
    dir: Option<TempDir>,
    images: Vec<Vec<u8>>,
    pending: Option<Preview>,
}

impl Outputs<'_> {
    fn write(&mut self, name: &str, bytes: &[u8]) -> Result<String, String> {
        let dir = match &self.dir {
            Some(dir) => dir,
            None => self.dir.insert(
                tempfile::Builder::new()
                    .prefix("orbital-dapi-")
                    .permissions(fs::Permissions::from_mode(0o700))
                    .tempdir()
                    .map_err(media_io)?,
            ),
        };
        let path = dir.path().join(name);
        OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(&path)
            .and_then(|mut file| file.write_all(bytes))
            .map_err(media_io)?;
        path.into_os_string()
            .into_string()
            .map_err(|_| "Invalid preview path.".into())
    }

    fn image(&mut self, name: &str, bytes: Vec<u8>) -> Result<String, String> {
        let path = self.write(name, &bytes)?;
        self.images.push(bytes);
        Ok(path)
    }
}

fn media_io(_: std::io::Error) -> String {
    "Could not write the private media file.".into()
}

fn renderer(call: &Callback<'_>, tool: &str, args: &Value) -> Result<Result<Value, String>, Error> {
    let Ok(mut reply) = call(json!({"tool":tool, "args":args})) else {
        return Ok(Err(String::new()));
    };
    Ok(if reply["ok"] == true {
        Ok(reply["data"].take())
    } else {
        Err(reply["error"]["message"]
            .as_str()
            .unwrap_or_default()
            .to_owned())
    })
}

fn read_media(
    call: &Callback<'_>,
    transfer: &Value,
    deadline: Instant,
    json_limit: bool,
) -> Result<Result<Value, String>, Error> {
    let size = transfer["size"]
        .as_u64()
        .and_then(|n| usize::try_from(n).ok())
        .unwrap_or(0);
    let Some(id) = transfer["id"].as_str().filter(|id| {
        id.len() == 36
            && id
                .bytes()
                .all(|b| b.is_ascii_digit() || matches!(b, b'a'..=b'f' | b'-'))
    }) else {
        return Ok(Err("Invalid preview transfer.".into()));
    };
    let limit = if json_limit {
        MEDIA_LIMIT
    } else {
        MEDIA_LIMIT.div_ceil(3) * 4 + 8192
    };
    if size == 0 || size > limit {
        return Ok(Err(if json_limit && size > limit {
            "The media exceeds the 4 MiB transfer limit."
        } else {
            "Invalid preview transfer."
        }
        .into()));
    }
    let mut bytes = match tempfile::tempfile() {
        Ok(bytes) => bytes,
        Err(error) => return Ok(Err(media_io(error))),
    };
    let mut written = 0;
    let mut offset = 0;
    while offset < size {
        if Instant::now() >= deadline {
            return Err(Error::Timeout);
        }
        let data = match renderer(call, "media:read", &json!({"id":id,"offset":offset}))? {
            Ok(data) => data,
            Err(error) => return Ok(Err(error)),
        };
        let expected = 8192.min(size - offset);
        let Some(chunk) = data.as_str() else {
            return Ok(Err("Invalid preview chunk.".into()));
        };
        let count = chunk.encode_utf16().count();
        if count != expected && !(expected == 8192 && count == 8191) {
            return Ok(Err("Invalid preview chunk.".into()));
        }
        written += chunk.len();
        if written > limit {
            return Ok(Err(if json_limit {
                "The media exceeds the 4 MiB transfer limit."
            } else {
                "Invalid preview transfer."
            }
            .into()));
        }
        if let Err(error) = bytes.write_all(chunk.as_bytes()) {
            return Ok(Err(media_io(error)));
        }
        offset += count;
    }
    if let Err(error) = bytes.rewind() {
        return Ok(Err(media_io(error)));
    }
    Ok(serde_json::from_reader(BufReader::new(bytes)).map_err(|_| "Invalid media JSON.".into()))
}

fn decode(data: &Value, total: &mut usize, png: bool) -> Result<Vec<u8>, String> {
    let data = data
        .as_str()
        .filter(|s| !s.is_empty() && s.len() % 4 == 0)
        .ok_or("Invalid media data.")?;
    let bytes = base64::engine::GeneralPurpose::new(
        &base64::alphabet::STANDARD,
        base64::engine::general_purpose::GeneralPurposeConfig::new()
            .with_decode_allow_trailing_bits(true),
    )
    .decode(data)
    .map_err(|_| "Invalid media data.")?;
    *total += bytes.len();
    if *total > MEDIA_LIMIT {
        return Err("The media exceeds the transfer limit.".into());
    }
    if png && !bytes.starts_with(PNG) {
        return Err("Invalid preview PNG.".into());
    }
    Ok(bytes)
}

fn run(
    name: &str,
    args: &Value,
    call: &Callback<'_>,
    deadline: Instant,
    outputs: &mut Outputs<'_>,
) -> Result<Result<Value, String>, Error> {
    let id = args["id"].as_str().unwrap_or_default();
    if (name == "logs" && args["byok"] == true)
        || (name == "generate" && args.get("provider").is_some())
        || (name == "job" && id.starts_with("byok:"))
    {
        return Ok(Err("BYOK is unavailable on the TCP endpoint.".into()));
    }
    if (name == "generate" && (args["model"] != "sam-2.1" || args.get("output").is_some()))
        || (name == "job" && !id.starts_with("local-"))
    {
        return Ok(Err(
            "Tauri DAPI supports local model jobs with the default project destination.".into(),
        ));
    }
    let destination = match name {
        "export" => ("path", "DAPI exports"),
        "transcribe" => ("output", "transcripts"),
        "screenshot" => ("output", "screenshots"),
        _ => ("output", "previews"),
    };
    let media = matches!(
        name,
        "capture"
            | "grab"
            | "filmstrip"
            | "waveform"
            | "transcribe"
            | "listen"
            | "generate"
            | "job"
            | "export"
            | "screenshot"
    );
    if media && args.get(destination.0).is_some() {
        return Ok(Err(format!(
            "Tauri {} use a private temporary directory.",
            destination.1
        )));
    }
    let data = match renderer(call, name, args)? {
        Ok(data) => data,
        Err(error) => return Ok(Err(error)),
    };
    if !media {
        return Ok(Ok(data));
    }
    let data = match read_media(
        call,
        &data,
        deadline,
        matches!(name, "transcribe" | "listen"),
    )? {
        Ok(data) => data,
        Err(error) => return Ok(Err(error)),
    };
    Ok(present_media(name, args, data, outputs))
}

fn present_media(
    name: &str,
    args: &Value,
    mut data: Value,
    outputs: &mut Outputs<'_>,
) -> Result<Value, String> {
    let mut total = 0;
    match name {
        "capture" | "grab" | "filmstrip" | "waveform" => {
            if matches!(name, "filmstrip" | "waveform") && data.get("png").is_some() {
                let path = outputs.image("preview.png", decode(&data["png"], &mut total, true)?)?;
                let object = data.as_object_mut().unwrap();
                object.shift_remove("png");
                let mut result = json!({"path":path});
                result.as_object_mut().unwrap().append(object);
                return Ok(result);
            }
            let frames = data
                .as_array()
                .filter(|frames| frames.len() <= 256)
                .ok_or("Invalid preview frames.")?;
            let mut images = Vec::with_capacity(frames.len());
            for frame in frames {
                let timecode = frame["timecode"]
                    .as_str()
                    .filter(|time| {
                        !time.is_empty()
                            && time.len() <= 64
                            && time.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
                    })
                    .ok_or("Invalid preview timecode.")?;
                let path = outputs.image(
                    &format!("{timecode}.png"),
                    decode(&frame["png"], &mut total, true)?,
                )?;
                images.push(json!({"timecode":timecode,"path":path}));
            }
            Ok(json!({"images":images}))
        }
        "screenshot" => {
            let png = decode(&data["png"], &mut total, true)?;
            if png.len() < 33 || &png[8..16] != b"\0\0\0\x0dIHDR" {
                return Err("Invalid screenshot PNG.".into());
            }
            let width = u32::from_be_bytes(png[16..20].try_into().unwrap());
            let height = u32::from_be_bytes(png[20..24].try_into().unwrap());
            if width == 0 || height == 0 || u64::from(width) * u64::from(height) > 8_000_000 {
                return Err("Invalid screenshot dimensions.".into());
            }
            let path = outputs.image("screenshot.png", png)?;
            Ok(json!({"path":path,"width":width,"height":height}))
        }
        "export" => {
            let file = decode(&data["bytes"], &mut total, false)?;
            let format = data["config"]["format"].as_str().unwrap_or_default();
            let valid = match format {
                "mp4" | "mov" => file.get(4..8) == Some(b"ftyp"),
                "webm" => file.starts_with(b"\x1a\x45\xdf\xa3"),
                "ogg" => file.starts_with(b"OggS"),
                _ => false,
            };
            if !valid || data["size"].as_u64() != Some(file.len() as u64) {
                return Err("Invalid export media.".into());
            }
            let path = outputs.write(&format!("export.{format}"), &file)?;
            data.as_object_mut().unwrap().shift_remove("bytes");
            data["path"] = path.into();
            Ok(data)
        }
        "transcribe" => {
            let parsed = schema::parse(Some(&data), &CATALOG["transcript"], "")
                .map_err(|_| "Invalid transcript data.")?;
            let segments = parsed["segments"].as_array().unwrap();
            let words: usize = segments
                .iter()
                .map(|segment| segment["words"].as_array().unwrap().len())
                .sum();
            if words == 0 {
                return Err("No speech detected.".into());
            }
            let path = outputs.write("transcript.json", parsed.to_string().as_bytes())?;
            Ok(json!({"path":path,"segments":segments.len(),"words":words}))
        }
        "listen" => {
            if !data["result"].is_string() {
                return Err("Invalid audio analysis.".into());
            }
            let tools = CATALOG["tools"].as_array().unwrap();
            let listen = tools.iter().find(|tool| tool["name"] == "listen").unwrap();
            schema::parse(Some(&data), &listen["outputSchema"], "")
                .map_err(|_| "Invalid audio analysis.".into())
        }
        "generate" | "job" => {
            if args["estimate"] == true {
                return Ok(data);
            }
            let mut job = data["job"].take();
            let id = job["id"]
                .as_str()
                .filter(|id| id.starts_with("local-"))
                .ok_or("Invalid local model job.")?
                .to_owned();
            let assets = job["assets"].as_array().ok_or("Invalid local model job.")?;
            let valid = |file: &Value| {
                file.get("url").is_none()
                    && file.get("bytes").is_none()
                    && file["path"]
                        .as_str()
                        .is_some_and(|p| p.starts_with('/') && p.ends_with(".mask"))
                    && file["src"].as_str().is_some_and(|p| {
                        p.starts_with("masks/")
                            && p.ends_with(".mask")
                            && !p.contains([':', '\\', '\0'])
                            && !p.split('/').any(|part| matches!(part, "" | "." | ".."))
                    })
            };
            if (name == "job" && args["id"] != id) || assets.len() > 1 || !assets.iter().all(valid)
            {
                return Err("Invalid local model job.".into());
            }
            let fallback = !assets.is_empty();
            if let Some(details) = job["details"].as_object_mut() {
                details.shift_remove("image");
            }
            if let Some(image) = data.get("image") {
                match preview(&id, image, outputs) {
                    Ok(path) => {
                        if !job["details"].is_object() {
                            job["details"] = json!({});
                        }
                        job["details"]["image"] = path.into();
                    }
                    Err(_) if fallback => {
                        outputs.dir = None;
                        outputs.pending = None;
                    }
                    Err(error) => return Err(error),
                }
            }
            Ok(job)
        }
        _ => Err("This tool is unavailable on the Tauri host.".into()),
    }
}

fn preview(id: &str, image: &Value, outputs: &mut Outputs<'_>) -> Result<String, String> {
    let png = decode(image, &mut 0, true)?;
    let slug = id.strip_prefix("local-").unwrap_or_default();
    if uuid::Uuid::parse_str(slug).is_err()
        || slug.len() != 36
        || slug.bytes().any(|b| b.is_ascii_uppercase())
    {
        return Err("Invalid preview job id.".into());
    }
    use sha2::{Digest, Sha256};
    let digest = Sha256::digest(&png).into();
    if let Some(index) = outputs.cache.iter().position(|preview| preview.id == id) {
        let cached = &outputs.cache[index];
        if cached.digest == digest && cached.intact() {
            return Ok(cached.path.to_string_lossy().into_owned());
        }
        outputs.cache.remove(index).unwrap().remove();
    }
    let name = outputs.write("preview.png", &png)?;
    let path = PathBuf::from(&name);
    let parent = parent_identity(&path).ok_or("The preview file changed while saving.")?;
    let stamp = file_stamp(&path).ok_or("The preview file changed while saving.")?;
    outputs.pending = Some(Preview {
        id: id.into(),
        path,
        parent,
        stamp,
        digest,
    });
    Ok(name)
}

#[cfg(test)]
mod tests;
