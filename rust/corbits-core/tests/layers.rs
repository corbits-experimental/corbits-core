//! The layers of the crate: a module imports from its own layer and those
//! below it, never from one above. Code under `#[cfg(test)]` may import
//! anything.

use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Path, PathBuf};

/// Every top module of the crate, the lowest layer first.
const LAYERS: &[(&str, &[&str])] = &[
    (
        "text, bytes, panics, locks and waiting, of which nothing knows of a run",
        &[
            "sealed",
            "fnv",
            "hex",
            "sha256",
            "json",
            "guard",
            "locks",
            "recent",
            "cancelled",
        ],
    ),
    (
        "what a log may hold, and how it is written and read",
        &[
            "event", "values", "in_words", "name", "refs", "codec", "time",
        ],
    ),
    (
        "what a log means, and what may come next in it",
        &["state", "child", "transition", "readers", "ids"],
    ),
    (
        "what a run asks of the world, and where runs are kept",
        &[
            "ports",
            "blobs",
            "integrity",
            "integrity_sha256",
            "wire_shapes",
            "problems",
            "frames",
            "transport",
            "crypto",
            "hydrate",
        ],
    ),
    ("what a node answers of its stores", &["node"]),
    (
        "an author's own types in a log",
        &["modules", "shaped", "names"],
    ),
    ("functions a model may call", &["tool", "arguments"]),
    (
        "what decides a run, and what it may say",
        &[
            "director",
            "director_fn",
            "draft",
            "commands",
            "misfit",
            "parked",
        ],
    ),
    (
        "the ways to write a director",
        &["workflow", "document", "agent"],
    ),
    (
        "a run told to a person",
        &["report", "standing", "gates", "parked_words"],
    ),
    (
        "driving runs with directors and ports",
        &["executor", "heard", "served", "serving"],
    ),
    (
        "what an application starts",
        &["local", "runs", "worker", "testing"],
    ),
];

/// The imports that point up and stay, each a file and the module it asks. A
/// tool is given a `PortContext`, which carries the tools of its run: one
/// idea in two layers. A trait to part them would box each tool per call.
const KNOWN: &[(&str, &str)] = &[("ports/driven.rs", "tool")];

/// Files of a module that another does not reach into, for it has a door to
/// ask at: whose, of which module, and which files. A node writes its events
/// through `blobs::writing`, and knows neither how values and bytes get into
/// the blobs nor how they are taken back.
const CLOSED: &[(&str, &str, &[&str])] = &[("node", "blobs", &["bytes", "spilling"])];

fn layer_of(module: &str) -> Option<usize> {
    LAYERS
        .iter()
        .position(|(_, modules)| modules.contains(&module))
}

/// The files of `dir`, by their path from `src`, with their code: no comment,
/// and nothing of the tests at their end or in files of their own.
fn sources(src: &Path, dir: &Path, found: &mut BTreeMap<String, String>) {
    for entry in fs::read_dir(dir).unwrap() {
        let path: PathBuf = entry.unwrap().path();
        if path.is_dir() {
            sources(src, &path, found);
        } else if path.extension().is_some_and(|ext| ext == "rs") && !path.ends_with("tests.rs") {
            let text = fs::read_to_string(&path).unwrap();
            let code = text.split("\n#[cfg(test)]\nmod tests {").next().unwrap();
            let lines = code.lines().map(|line| line.split("//").next().unwrap());
            let name = path.strip_prefix(src).unwrap().to_str().unwrap();
            found.insert(
                name.replace('\\', "/"),
                lines.collect::<Vec<_>>().join("\n"),
            );
        }
    }
}

/// The paths that `text` begins with: `a::b` of `a::b;`, and `a::b` and `a::c`
/// of `a::{b, c}`.
fn paths(text: &str) -> Vec<String> {
    let name = word(text);
    let rest = &text[name.len()..];
    if name.is_empty() {
        return text.strip_prefix('{').map(group).unwrap_or_default();
    }
    match rest.strip_prefix("::").map(paths) {
        Some(inner) if !inner.is_empty() => {
            let whole = inner.iter().map(|path| format!("{name}::{path}"));
            whole.collect()
        }
        _ => vec![name],
    }
}

/// The paths of the `a::b, c` that a `{a::b, c}` holds.
fn group(text: &str) -> Vec<String> {
    let (mut depth, mut start, mut found) = (0, 0, Vec::new());
    for (at, c) in text.char_indices() {
        match c {
            '{' => depth += 1,
            '}' if depth > 0 => depth -= 1,
            ',' if depth == 0 => {
                found.extend(paths(text[start..at].trim()));
                start = at + 1;
            }
            '}' => {
                found.extend(paths(text[start..at].trim()));
                return found;
            }
            _ => {}
        }
    }
    found
}

fn word(text: &str) -> String {
    let is_word = |c: &char| c.is_alphanumeric() || *c == '_';
    text.chars().take_while(is_word).collect()
}

/// The paths `code` takes from the crate, without the `crate::` of each.
fn taken(code: &str) -> Vec<String> {
    code.split("crate::").skip(1).flat_map(paths).collect()
}

/// What `code` names of the crate: the first name of each path.
fn named(code: &str) -> BTreeSet<String> {
    taken(code).iter().map(|path| word(path)).collect()
}

/// The module that each name `lib.rs` hands out is of.
fn handed_out(lib: &str) -> BTreeMap<String, String> {
    let mut of = BTreeMap::new();
    for import in lib.split("pub use ").skip(1) {
        let import = import.split(';').next().unwrap();
        let module = word(import.trim_start_matches("crate::"));
        for name in import.split(|c: char| !c.is_alphanumeric() && c != '_') {
            of.insert(name.to_owned(), module.clone());
        }
    }
    of
}

fn crate_sources() -> BTreeMap<String, String> {
    let src = Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    let mut found = BTreeMap::new();
    sources(&src, &src, &mut found);
    found
}

fn top_module(file: &str) -> &str {
    file.split('/').next().unwrap().trim_end_matches(".rs")
}

#[test]
fn every_module_has_one_layer() {
    let found = crate_sources();
    let modules: BTreeSet<&str> = found.keys().map(|file| top_module(file)).collect();
    let mut placed: Vec<&str> = LAYERS
        .iter()
        .flat_map(|(_, all)| all.iter().copied())
        .collect();
    placed.sort_unstable();
    let modules: Vec<&str> = modules.into_iter().filter(|name| *name != "lib").collect();
    assert_eq!(placed, modules);
}

#[test]
fn no_module_imports_from_a_layer_above_its_own() {
    let found = crate_sources();
    let handed_out = handed_out(&found["lib.rs"]);
    let mut up = Vec::new();
    for (file, code) in &found {
        let Some(own) = layer_of(top_module(file)) else {
            continue;
        };
        let modules: BTreeSet<&str> = named(code)
            .iter()
            .filter_map(|name| {
                let names = LAYERS.iter().flat_map(|(_, all)| all.iter().copied());
                let module = names.clone().find(|module| module == name);
                module.or_else(|| {
                    let of = handed_out.get(name)?;
                    names.clone().find(|module| module == of)
                })
            })
            .collect();
        for module in modules {
            if layer_of(module) > Some(own) {
                up.push((file.as_str(), module));
            }
        }
    }
    assert_eq!(up, KNOWN, "left: what points up; right: what is known to");
}

#[test]
fn no_module_reaches_past_the_door_of_another() {
    let found = crate_sources();
    let mut past = Vec::new();
    for (file, code) in &found {
        for (whose, module, closed) in CLOSED {
            let inside = |path: &String| {
                let mut names = path.split("::");
                names.next() == Some(module)
                    && names.next().is_some_and(|name| closed.contains(&name))
            };
            if top_module(file) == *whose {
                let paths = taken(code).into_iter().filter(inside);
                past.extend(paths.map(|path| format!("{file}: {path}")));
            }
        }
    }
    assert!(past.is_empty(), "{past:#?}");
}

#[test]
fn an_import_is_read_as_the_paths_it_takes() {
    let code = "use crate::a::{b::{self, c}, d};\nuse crate::{e, f::g};\nlet x = crate::h::i(1);";
    let is = ["a::b::self", "a::b::c", "a::d", "e", "f::g", "h::i"];
    assert_eq!(taken(code), is);
}
