/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, you can obtain one at https://mozilla.org/MPL/2.0/. */

use std::collections::BTreeMap;

use orbital_edit::edit;
use serde_json::{Value, json};

fn snapshot(source: &str) -> BTreeMap<String, String> {
    BTreeMap::from([("index.tsx".into(), source.into())])
}

fn source(output: &Value) -> &str {
    assert_eq!(output["skipped"], json!([]), "{output}");
    output["files"]["index.tsx"].as_str().unwrap()
}

#[test]
fn timeline_reassigns_positional_ids_before_moving_and_removing() {
    // Same source and edit batch as bridge.rs's timeline save/reopen test.
    let original = r#"export default () => <stage id="stage">
                <scene id="a"><text>Drop</text><text>Move</text><text>Keep</text><text>Drop too</text></scene>
                <scene id="b"><text>Anchor</text></scene>
            </stage>;"#;
    let mut approved = snapshot(original);
    approved.insert(
        "other.tsx".into(),
        r#"export default () => <scene id="a" />;"#.into(),
    );
    for invalid in [
        json!([{"kind":"remove","source":"index.tsx:stage"}]),
        json!([{"kind":"move","source":"index.tsx:3","parent":"other.tsx:a"}]),
    ] {
        assert!(edit(&approved, invalid).is_err());
    }
    let out = edit(
        &approved,
        json!([
            {"kind":"remove","source":"index.tsx:2"},
            {"kind":"move","source":"index.tsx:3","parent":"index.tsx:b","before":"index.tsx:7"},
            {"kind":"set","source":"index.tsx:4","props":{"fill":"red"}},
            {"kind":"remove","source":"index.tsx:5"}
        ]),
    )
    .unwrap();
    let saved = source(&out);
    assert!(!saved.contains("Drop"));
    assert!(saved.contains(r#"fill="red">Keep"#));
    assert!(saved.find(r#"<scene id="b">"#).unwrap() < saved.find(">Move</text>").unwrap());
    assert!(saved.find(">Move</text>").unwrap() < saved.find(">Anchor</text>").unwrap());
    let anchor = out["ids"]["index.tsx:7"].as_str().unwrap();
    assert!(saved.contains(anchor.split_once(':').unwrap().1));
    let second = edit(
        &snapshot(saved),
        json!([
            {"kind":"set","source":anchor,"props":{"fill":"green"}}
        ]),
    )
    .unwrap();
    assert!(source(&second).contains(r#"fill="green">Anchor"#));
    assert_eq!(approved["index.tsx"], original);
}

#[test]
fn rejects_duplicate_id_attributes_before_addressing_elements() {
    let original = r#"export default () => <scene><rect id="first" id="victim"/><rect id="victim" id="other"/></scene>;"#;
    let approved = snapshot(original);
    for edits in [
        json!([{"kind":"remove","source":"index.tsx:victim"}]),
        json!([{"kind":"set","source":"index.tsx:victim","props":{"fill":"red"}}]),
    ] {
        assert_eq!(
            edit(&approved, edits).unwrap_err(),
            "Duplicate JSX id attributes."
        );
    }
    let corrected =
        r#"export default () => <scene id="scene"><rect id="victim"/><rect id="other"/></scene>;"#;
    let out = edit(
        &snapshot(corrected),
        json!([{"kind":"remove","source":"index.tsx:victim"}]),
    )
    .unwrap();
    assert_eq!(
        source(&out),
        r#"export default () => <scene id="scene"><rect id="other"/></scene>;"#
    );
}

#[test]
fn no_op_move_persists_remaps_for_immediate_followup_edits() {
    let original = r#"export default () => <scene id="scene">
  <rect />
  <text />
</scene>;"#;
    let approved = snapshot(original);
    let failed = edit(
        &approved,
        json!([{"kind":"move","source":"index.tsx:1","parent":"index.tsx:scene","before":"index.tsx:1"}]),
    )
    .unwrap();
    assert_eq!(
        failed,
        json!({"files":{},"skipped":["index.tsx:1"],"ids":{}})
    );

    let out = edit(
        &approved,
        json!([{"kind":"move","source":"index.tsx:1","parent":"index.tsx:scene","before":"index.tsx:2"}]),
    )
    .unwrap();
    let rect = out["ids"]["index.tsx:1"].as_str().unwrap();
    let label = out["ids"]["index.tsx:2"].as_str().unwrap();
    let rect_id = rect.strip_prefix("index.tsx:").unwrap();
    let label_id = label.strip_prefix("index.tsx:").unwrap();
    let saved = source(&out);
    assert_eq!(
        saved,
        format!(
            "export default () => <scene id=\"scene\">\n  <rect id=\"{rect_id}\" />\n  <text id=\"{label_id}\" />\n</scene>;"
        )
    );
    let followup = edit(
        &snapshot(saved),
        json!([
            {"kind":"set","source":rect,"props":{"fill":"red"}},
            {"kind":"set","source":label,"props":{"fill":"blue"}}
        ]),
    )
    .unwrap();
    assert!(source(&followup).contains(&format!(r#"<rect id="{rect_id}" fill="red" />"#)));
    assert!(source(&followup).contains(&format!(r#"<text id="{label_id}" fill="blue" />"#)));
}

#[test]
fn loop_remove_keeps_other_iterations_addressable_across_writes() {
    // Raw bridge.rs loop fixture, including its invalid iteration variants.
    let original = r#"import { For } from "solid-js";
export default () => <stage id="stage"><scene id="scene">
    <For each={["One", "Two", "Three"]}>{(label) => <text fill={label}>{label}</text>}</For>
    <text>Unaffected</text>
</scene></stage>;"#;
    let approved = snapshot(original);
    let unroll = json!({
        "kind":"unroll", "source":"index.tsx:3", "iterations":[
            {"index.tsx:3":{"props":{"fill":"red"},"text":"One"}},
            {"index.tsx:3":{"props":{"fill":"blue"},"text":"Two","pending":"pending#2"}},
            {"index.tsx:3":{"props":{"fill":"green"},"text":"Three","pending":"pending#3"}}
        ]
    });
    let mut duplicate = unroll.clone();
    duplicate["iterations"][2]["index.tsx:3"]["pending"] = json!("pending#2");
    let mut wrong_body = unroll.clone();
    wrong_body["iterations"][0] = json!({"index.tsx:4":{"props":{}}});
    let mut unsafe_props = unroll.clone();
    unsafe_props["iterations"][1]["index.tsx:3"]["props"] =
        json!({"fill":{"__proto__":{"malicious":true}}});
    let mut unbounded = unroll.clone();
    unbounded["iterations"] = json!(vec![unroll["iterations"][0].clone(); 65]);
    let mut missing_prop = unroll.clone();
    missing_prop["iterations"][0]["index.tsx:3"]["props"] = json!({});
    for invalid in [duplicate, wrong_body, unsafe_props, unbounded, missing_prop] {
        assert!(edit(&approved, json!([invalid])).is_err());
        assert_eq!(approved["index.tsx"], original);
    }
    let first = edit(
        &approved,
        json!([unroll, {"kind":"remove","source":"index.tsx:3"}]),
    )
    .unwrap();
    assert!(!source(&first).contains(">One<"));
    assert!(source(&first).contains(">Two<"));
    let out = edit(
        &approved,
        json!([
            unroll,
            {"kind":"remove","source":"pending#2"},
            {"kind":"set","source":"pending#3","props":{"fill":"purple"}}
        ]),
    )
    .unwrap();
    assert_eq!(out["unrolled"], json!(["index.tsx:3"]));
    assert!(out["ids"]["index.tsx:4"].is_string());
    assert!(source(&out).contains(r#"fill="purple">Three"#));
    let reopened = edit(
        &snapshot(source(&out)),
        json!([
            {"kind":"set","source":out["ids"]["pending#3"],"props":{"fill":"orange"}}
        ]),
    )
    .unwrap();
    let saved = source(&reopened);
    assert!(!saved.contains("<For"));
    assert!(!saved.contains(">Two<"));
    assert!(saved.contains(r#"fill="red">One"#));
    assert!(saved.contains(r#"fill="orange">Three"#));
    assert!(saved.contains("Unaffected"));
}

#[test]
fn duplicate_attributes_reject_loop_expansion() {
    // Port of compiler.test.mjs, including the last-literal-ID address.
    for (attributes, id, duplicates) in [
        ("fill={color}", "index.tsx:3", false),
        (r#"fill="red" fill={color}"#, "index.tsx:3", true),
        (
            r#"id="first" id="last" fill={color}"#,
            "index.tsx:last",
            true,
        ),
    ] {
        let original = format!(
            r#"import {{ For }} from "solid-js";
export default () => <stage><scene>
  <For each={{["blue"]}}>{{(color) => <text {attributes}>Label</text>}}</For>
</scene></stage>;"#
        );
        let approved = snapshot(&original);
        let out = edit(
            &approved,
            json!([
                {"kind":"unroll","source":id,"iterations":[{id:{"props":{"fill":"blue"}}}]}
            ]),
        );
        if duplicates {
            assert_eq!(
                out.unwrap_err(),
                "Loop body contains duplicate JSX attributes."
            );
        } else {
            assert_eq!(out.unwrap()["unrolled"], json!([id]));
        }
        assert_eq!(approved["index.tsx"], original);
    }
}

#[test]
fn inserts_pending_element_and_applies_followup_set() {
    let approved = snapshot(r#"export default () => <stage id="stage" />;"#);
    let out = edit(&approved, json!([
        {"kind":"insert","source":"pending:test","parent":"index.tsx:stage","tag":"scene","props":{"duration":9}},
        {"kind":"insert","source":"pending:caption","parent":"pending:test","tag":"text","props":{"muted":true},"text":"Caption"},
        {"kind":"set","source":"pending:caption","props":{"muted":false,"x":1.235,"fill":"red&blue"},"text":" Xin chào < "}
    ])).unwrap();
    let saved = source(&out);
    assert!(saved.contains("duration={9}"));
    assert!(saved.contains(r#"x={1.24} fill={"red&blue"}>{" Xin chào < "}</text>"#));
    assert!(!saved.contains("muted"));
    assert!(out["ids"]["pending:test"].is_string());
    assert!(out["ids"]["pending:caption"].is_string());
    for invalid in [
        json!({"kind":"insert","source":"pending:unsafe","parent":"index.tsx:stage","tag":"html","props":{}}),
        json!({"kind":"set","source":"index.tsx:stage","props":{"background} onload":{"call":"arbitrary"}}}),
        json!({"kind":"set","source":"index.tsx:stage","props":{"onClick":"handler"}}),
    ] {
        assert!(edit(&approved, json!([invalid])).is_err());
    }
}

#[test]
fn set_preserves_paint_comments_and_unrelated_source() {
    let input = r#"const title: string = "Tiếng Việt";
export default () => <scene><text muted={false}>{title}{/* note */}<stroke width={2} /> Tail</text></scene>;"#;
    let out = edit(
        &snapshot(input),
        json!([
            {"kind":"set","source":"index.tsx:1","props":{"muted":true},"text":"🪐 Hello"}
        ]),
    )
    .unwrap();
    let saved = source(&out);
    assert!(saved.starts_with("const title: string = \"Tiếng Việt\";"));
    assert!(saved.contains(r#">🪐 Hello{/* note */}<stroke width={2} /></text>"#));
    assert!(saved.contains("<text muted id="));
    assert!(out["ids"]["index.tsx:1"].is_string());
}

#[test]
fn unroll_honors_solid_binding_and_expands_spreads() {
    let project = r#"import { Index } from "solid-js";
import { Text } from "@diffusionstudio/jsx";
export default () => <scene><Index each={["one"]}>{(item) => {
    return (<><Text id="label" { /* before */ ...item() /* after */ }>{item()}</Text><rect id="box" /></>);
}}</Index></scene>;"#;
    let unroll = json!([{"kind":"unroll","source":"index.tsx:label","iterations":[
        {"index.tsx:label":{"props":{"x":2},"text":"one"},"index.tsx:box":{"props":{}}},
        {"index.tsx:label":{"props":{"x":3},"text":"two","pending":"pending#2"},"index.tsx:box":{"props":{},"pending":"pending#3"}}
    ]}]);
    let renamed = project.replace("@diffusionstudio/jsx", "@orbital/jsx");
    for input in [project, &renamed] {
        let out = edit(&snapshot(input), unroll.clone()).unwrap();
        assert!(source(&out).contains(r#"id="label" x={2}>one"#));
        assert!(source(&out).contains(r#"x={3}>two"#));
        assert!(!source(&out).contains("...item()"));
    }
    let shadowed = project.replace("export default () =>", "export default (Index: any) =>");
    assert_eq!(
        edit(&snapshot(&shadowed), unroll).unwrap_err(),
        "Unsupported or duplicate loop expansion."
    );
}

#[test]
fn rolls_back_invalid_file_and_reports_ambiguous_ids() {
    let invalid = snapshot("export default () => <scene><text>");
    let out = edit(
        &invalid,
        json!([{"kind":"set","source":"index.tsx:1","props":{"fill":"red"}}]),
    )
    .unwrap();
    assert_eq!(out, json!({"files":{},"skipped":["index.tsx:1"]}));

    let ambiguous =
        snapshot(r#"export default () => <scene><text id="same" /><text id="same" /></scene>;"#);
    let out = edit(
        &ambiguous,
        json!([{"kind":"set","source":"index.tsx:same","props":{"fill":"red"}}]),
    )
    .unwrap();
    assert_eq!(out, json!({"files":{},"skipped":["index.tsx:same"]}));
    let ambiguous = snapshot(r#"export default () => <scene><text id="2" /><text /></scene>;"#);
    let out = edit(
        &ambiguous,
        json!([{"kind":"remove","source":"index.tsx:2"}]),
    );
    assert_eq!(out.unwrap_err(), "Ambiguous positional JSX address.");
}

#[test]
fn set_keeps_attribute_spacing_and_compiler_preserves_id_lookup_rules() {
    let project = "\u{feff}export default () => <scene><text id=\"a&amp;b\" fill = \"old\" muted = {false}> foo <stroke/> bar </text></scene>;";
    let approved = snapshot(project);
    let out = edit(
        &approved,
        json!([
            {"kind":"set","source":"index.tsx:a&b","props":{"fill":"red"}}
        ]),
    )
    .unwrap();
    assert_eq!(out, json!({"files":{},"skipped":["index.tsx:a&b"]}));
    let out = edit(&approved, json!([
        {"kind":"set","source":"index.tsx:a&amp;b","props":{"fill":"new","muted":true,"x":1e308},"text":"new"}
    ])).unwrap();
    assert_eq!(
        source(&out),
        "\u{feff}export default () => <scene><text id=\"a&amp;b\" fill = \"new\" muted x={Infinity}>new<stroke/></text></scene>;"
    );
}

#[test]
fn stamp_counts_svg_fragments_and_component_elements_in_document_order() {
    let project = r#"export default () => <stage id="stage"><scene id="scene">
  <htmlPaint><svg><rect /></svg></htmlPaint>
  <><Component /></>
  <text>Drop</text><rect />
</scene></stage>;"#;
    let out = edit(
        &snapshot(project),
        json!([
            {"kind":"remove","source":"index.tsx:6"}
        ]),
    )
    .unwrap();
    let saved = source(&out);
    assert!(!saved.contains("Drop"));
    assert!(saved.contains("<svg><rect /></svg>"));
    assert!(out["ids"]["index.tsx:4"].is_null());
    assert!(out["ids"]["index.tsx:5"].is_null());
    assert!(out["ids"]["index.tsx:7"].is_string());
}
