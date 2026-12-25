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

/// The paths that `text` begins with: `a::b` of `a::b as c;`, `a::*` of
/// `a::*;`, and `a::b` and `a::c` of `a::{b, c}`.
fn paths(text: &str) -> Vec<String> {
    let name = word(text);
    let rest = &text[name.len()..];
    if name.is_empty() {
        let all = || text.starts_with('*').then(|| "*".to_owned());
        let group = text.strip_prefix('{').map(group);
        return group.unwrap_or_else(|| all().into_iter().collect());
    }
    match rest.strip_prefix("::").map(paths) {
        Some(inner) if !inner.is_empty() => {
            let whole = inner.iter().map(|path| format!("{name}::{path}"));
            whole.collect()
        }
        _ => vec![name],
    }
}

/// How much of `text` the paths it begins with take.
fn extent(text: &str) -> usize {
    let is_path = |c: char| c.is_alphanumeric() || c == '_' || c == ':';
    let end = text.find(|c| !is_path(c)).unwrap_or(text.len());
    let mut depth = 0;
    for (at, c) in text[end..].char_indices() {
        match c {
            '{' if at == 0 || depth > 0 => depth += 1,
            '}' if depth > 0 => depth -= 1,
            _ => {}
        }
        if depth == 0 {
            return if c == '}' { end + at + 1 } else { end };
        }
    }
    text.len()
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

/// The names a path out of a module begins with. `corbits_core` is what the
/// crate calls itself for its own macros.
const ROOTS: &[&str] = &["crate", "corbits_core", "super"];

/// The paths the code of `file` takes from the crate, by their names from its
/// root, however they are written: a `super::` is followed to where it leads
/// from the file. One that names the root itself is `self`.
///
/// In a module written inside of a file a `super` leads one module less far
/// than is read here, which can only find too much.
fn taken(file: &str, code: &str) -> Vec<String> {
    let mut module: Vec<&str> = file.trim_end_matches(".rs").split('/').collect();
    if module.last() == Some(&"mod") {
        module.pop();
    }
    let from_root = |path: String| {
        let mut at = module.clone();
        for name in path.split("::") {
            match name {
                "super" => drop(at.pop()),
                "crate" | "corbits_core" => at.clear(),
                name => at.push(name),
            }
        }
        let path = at.join("::");
        if path.is_empty() {
            "self".to_owned()
        } else {
            path
        }
    };
    let (mut found, mut at) = (Vec::new(), 0);
    while at < code.len() {
        let rest = &code[at..];
        let name = word(rest);
        let after = &rest[name.len()..];
        let is_path = after.starts_with("::") || after.starts_with(" as ");
        if ROOTS.contains(&&*name) && is_path {
            found.extend(paths(rest).into_iter().map(from_root));
            at += extent(rest);
        } else {
            let other = rest.chars().next().map_or(1, char::len_utf8);
            at += name.len().max(other);
        }
    }
    found
}

/// Whether the code of `file` takes the whole crate, by another name or by
/// all it has: what it asks for after that is not seen.
fn takes_all(file: &str, code: &str) -> bool {
    let mut taken = taken(file, code).into_iter();
    taken.any(|path| path == "self" || path == "*")
}

/// What `code` names of the crate: the first name of each path.
fn named(file: &str, code: &str) -> BTreeSet<String> {
    taken(file, code).iter().map(|path| word(path)).collect()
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

/// The modules of a layer above its own that the code of `file` asks.
fn asked_above(
    file: &str,
    code: &str,
    handed_out: &BTreeMap<String, String>,
) -> BTreeSet<&'static str> {
    let Some(own) = layer_of(top_module(file)) else {
        return BTreeSet::new();
    };
    let all = || LAYERS.iter().flat_map(|(_, all)| all.iter().copied());
    let module_of = |name: String| {
        let module = all().find(|module| *module == name);
        module.or_else(|| {
            let of = handed_out.get(&name)?;
            all().find(|module| module == of)
        })
    };
    let asked = named(file, code).into_iter().filter_map(module_of);
    asked
        .filter(|module| layer_of(module) > Some(own))
        .collect()
}

/// The paths by which the code of `file` reaches past a door.
fn past_doors(file: &str, code: &str) -> Vec<String> {
    let mut past = Vec::new();
    for (whose, module, closed) in CLOSED {
        let inside = |path: &String| {
            let mut names = path.split("::");
            // The module under one name, or all it has, hides what follows.
            names.next() == Some(module)
                && names
                    .next()
                    .is_none_or(|name| ["self", "*"].contains(&name) || closed.contains(&name))
        };
        if top_module(file) == *whose {
            past.extend(taken(file, code).into_iter().filter(inside));
        }
    }
    past
}

#[test]
fn no_module_imports_from_a_layer_above_its_own() {
    let found = crate_sources();
    let handed_out = handed_out(&found["lib.rs"]);
    let mut up = Vec::new();
    for (file, code) in &found {
        let above = asked_above(file, code, &handed_out);
        up.extend(above.into_iter().map(|module| (file.as_str(), module)));
    }
    assert_eq!(up, KNOWN, "left: what points up; right: what is known to");
}

#[test]
fn no_module_reaches_past_the_door_of_another() {
    let mut past = Vec::new();
    for (file, code) in &crate_sources() {
        let paths = past_doors(file, code).into_iter();
        past.extend(paths.map(|path| format!("{file}: {path}")));
    }
    assert!(past.is_empty(), "{past:#?}");
}

#[test]
fn no_way_to_write_an_import_gets_past_a_door() {
    let file = "node/drive/duties.rs";
    let planted = [
        "use crate::blobs::bytes::hand_off;",
        "use crate::blobs::{store::Put, bytes::{self as b}};",
        "let taken = crate::blobs::spilling::x();",
        "use crate::blobs; fn f() { blobs::bytes::x() }",
        "use crate::blobs::{self, store::Put};",
        "use crate::blobs::{self as b};",
        "use crate::blobs as b;",
        "use crate::{blobs as b, event::Id};",
        "use crate::blobs::*;",
        "use crate::blobs::{store::Put, *};",
        "use super::super::super::blobs::bytes::x;",
        "use super::{Node, super::{super::blobs::bytes::x}};",
        "let taken = super::super::super::blobs::bytes::x();",
        "use super::super::super::blobs;",
        "let taken = corbits_core::blobs::bytes::x();",
    ];
    let missed = planted.map(|code| (code, past_doors(file, code)));
    let missed = missed.into_iter().filter(|(_, past)| past.is_empty());
    assert_eq!(missed.collect::<Vec<_>>(), []);
    let fair = "use crate::blobs::{store::Put, writing::Writing}; use super::blobs::bytes;";
    assert_eq!(past_doors(file, fair), [""; 0]);
}

#[test]
fn no_way_to_write_an_import_hides_a_layer_above() {
    let handed_out = BTreeMap::from([("Executor".to_owned(), "executor".to_owned())]);
    let planted = [
        ("node/drive/duties.rs", "use crate::executor;"),
        ("node/drive/duties.rs", "use crate::Executor as E;"),
        (
            "node/drive/duties.rs",
            "use super::super::super::executor::Executor;",
        ),
        ("node/drive/duties.rs", "use super::super::super::Executor;"),
        (
            "node/drive/duties.rs",
            "use super::{super::super::executor as e};",
        ),
        (
            "node/drive/mod.rs",
            "use super::super::{event::Id, executor};",
        ),
        ("node/mod.rs", "let ran = super::executor::run();"),
        ("child.rs", "use super::executor::*;"),
    ];
    for (file, code) in planted {
        let above = asked_above(file, code, &handed_out);
        assert_eq!(above, BTreeSet::from(["executor"]), "{file}: {code}");
    }
    let fair = "use super::executor::x; use super::super::event::Id; use self::executor::y;";
    let above = asked_above("node/drive/mod.rs", fair, &handed_out);
    assert_eq!(above, BTreeSet::new());
}

#[test]
fn no_module_takes_the_whole_crate_under_one_name() {
    let mut whole = Vec::new();
    for (file, code) in &crate_sources() {
        if file != "lib.rs" && takes_all(file, code) {
            whole.push(file.clone());
        }
    }
    assert!(
        whole.is_empty(),
        "what these ask for cannot be read: {whole:#?}"
    );
    let planted = [
        "use crate::{self as k};",
        "use crate::{self as k, event::Id};",
        "use crate as k;",
        "use corbits_core as k;",
        "use crate::*;",
        "use super::super as k;",
        "use super::super::*;",
        "use super::super::{self as k};",
    ];
    for code in planted {
        assert!(takes_all("node/start.rs", code), "{code}");
    }
    let fair = "use super::*; use super::{self as node}; pub(crate) use crate::event::*;";
    assert!(!takes_all("node/start.rs", fair));
}

#[test]
fn an_import_is_read_as_the_paths_it_takes() {
    let code = "use crate::a::{b::{self, c}, d};\nuse crate::{e, f::g};\nlet x = crate::h::i(1);";
    let is = ["a::b::self", "a::b::c", "a::d", "e", "f::g", "h::i"];
    assert_eq!(taken("a.rs", code), is);
}
