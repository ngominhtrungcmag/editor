use serde_json::{Value, json};

pub(super) fn kind(value: Option<&Value>) -> &'static str {
    match value {
        None => "undefined",
        Some(Value::Null) => "null",
        Some(Value::Bool(_)) => "boolean",
        Some(Value::Number(_)) => "number",
        Some(Value::String(_)) => "string",
        Some(Value::Array(_)) => "array",
        Some(Value::Object(_)) => "object",
    }
}

pub(super) fn parse(value: Option<&Value>, schema: &Value, path: &str) -> Result<Value, String> {
    let fail = |message: String| {
        Err(if path.is_empty() {
            message
        } else {
            format!("{message} at {path}")
        })
    };
    let child = |key: &str| {
        if path.is_empty() {
            key.to_owned()
        } else {
            format!("{path}.{key}")
        }
    };
    if let Some(choices) = schema["anyOf"].as_array() {
        return choices
            .iter()
            .find_map(|choice| parse(value, choice, path).ok())
            .map_or_else(|| fail("Invalid input".to_owned()), Ok);
    }
    if let Some(choices) = schema["enum"].as_array()
        && !value.is_some_and(|value| choices.contains(value))
    {
        let separator = if choices.len() == 1 { "" } else { "one of " };
        return fail(format!(
            "Invalid option: expected {separator}{}",
            choices
                .iter()
                .map(Value::to_string)
                .collect::<Vec<_>>()
                .join("|")
        ));
    }
    let expected = schema["type"].as_str().unwrap_or_default();
    let actual = kind(value);
    let value = value.unwrap_or(&Value::Null);
    let number = value.as_f64();
    if expected == "integer" && actual == "number" && !number.is_some_and(|n| n.fract() == 0.0) {
        return fail("Invalid input: expected int, received number".into());
    }
    if expected != actual && !expected.is_empty() && !(expected == "integer" && actual == "number")
    {
        let expected = if expected == "integer" {
            "number"
        } else {
            expected
        };
        return fail(format!(
            "Invalid input: expected {expected}, received {actual}"
        ));
    }
    if let Some(value) = value.as_str()
        && let Some(min) = schema["minLength"].as_u64()
        && (value.encode_utf16().count() as u64) < min
    {
        return fail(format!(
            "Too small: expected string to have >={min} characters"
        ));
    }
    if let Some(n) = number {
        for (key, comparison, violates, size) in [
            (
                "minimum",
                ">=",
                (|n, b| n < b) as fn(f64, f64) -> bool,
                "small",
            ),
            ("maximum", "<=", |n, b| n > b, "big"),
            ("exclusiveMinimum", ">", |n, b| n <= b, "small"),
        ] {
            if let Some(bound) = schema[key].as_f64()
                && violates(n, bound)
            {
                return fail(format!(
                    "Too {size}: expected number to be {comparison}{bound}"
                ));
            }
        }
    }
    if let Some(items) = value.as_array() {
        return items
            .iter()
            .enumerate()
            .map(|(index, item)| parse(Some(item), &schema["items"], &format!("{path}[{index}]")))
            .collect();
    }
    if let Some(object) = value.as_object() {
        let mut output = serde_json::Map::new();
        let mut failures = Vec::new();
        let props = schema["properties"].as_object();
        if let Some(props) = props {
            for (name, property) in props {
                let provided = object.get(name);
                let required = schema["required"]
                    .as_array()
                    .is_some_and(|fields| fields.iter().any(|field| field == name));
                if provided.is_none() && !required {
                    if let Some(default) = property.get("default") {
                        output.insert(name.clone(), default.clone());
                    }
                    continue;
                }
                match parse(provided, property, &child(name)) {
                    Ok(parsed) => {
                        output.insert(name.clone(), parsed);
                    }
                    Err(error) => failures.push(error),
                }
            }
        }
        if let Some(additional) = schema["additionalProperties"].as_object() {
            let additional = json!(additional);
            for (name, field) in object {
                if !props.is_some_and(|props| props.contains_key(name)) {
                    match parse(Some(field), &additional, &child(name)) {
                        Ok(parsed) => {
                            output.insert(name.clone(), parsed);
                        }
                        Err(error) => failures.push(error),
                    }
                }
            }
        } else if expected != "object" {
            return Ok(value.clone());
        }
        if failures.is_empty() {
            return Ok(Value::Object(output));
        }
        return Err(failures.join("\n"));
    }
    Ok(value.clone())
}
