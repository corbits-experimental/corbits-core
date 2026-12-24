//! Every example runs as a reader would run it, and prints what it says it
//! prints: a `println!(..);` has its output beside it, `// Hello, Ada!`, or in
//! the comment lines right under it, or under the block that it ends. One whose
//! tools print says the whole of it at its top, after `It prints:`.

use std::collections::BTreeSet;
use std::fs;
use std::io::Read;
use std::num::NonZero;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{mpsc, Mutex};
use std::thread::available_parallelism;
use std::time::{Duration, Instant};

use serde_json::Value;

/// These work for a hub, so nothing here can run them: the tests of
/// `conformance/ts` do, with a hub in TypeScript.
const AT_A_HUB: [&str; 2] = ["worker", "document-worker"];

/// How long an example may take. Each is done in a moment.
const PATIENCE: Duration = Duration::from_secs(60);

struct Example {
    name: String,
    /// `01-agents/01-hello.rs`
    path: String,
    program: PathBuf,
}

/// Asked as the test runs: `env!` is the tree this was compiled in, which is
/// another one once a tree is copied with its target folder.
fn package() -> PathBuf {
    std::env::var_os("CARGO_MANIFEST_DIR").unwrap().into()
}

fn folder() -> PathBuf {
    package().join("examples")
}

/// The examples cargo knows, built by it: `cargo test` alone builds none when
/// it is asked for one test, and leaves old ones where they are.
fn built() -> Vec<Example> {
    let output = Command::new(env!("CARGO"))
        .args(["build", "--offline", "--package=corbits-core", "--examples"])
        .arg("--message-format=json-render-diagnostics")
        .current_dir(package())
        .stderr(Stdio::inherit())
        .output()
        .unwrap();
    assert!(output.status.success(), "the examples do not build");
    let said = String::from_utf8(output.stdout).unwrap();
    let said = said.lines().map(|line| serde_json::from_str(line).unwrap());
    let made = said.filter(|said: &Value| said["target"]["kind"][0] == "example");
    let example = |made: Value| {
        let of = |value: &Value| value.as_str().unwrap().to_owned();
        let source = PathBuf::from(of(&made["target"]["src_path"]));
        Example {
            name: of(&made["target"]["name"]),
            path: of(&source.strip_prefix(folder()).unwrap().to_str().into()),
            program: of(&made["executable"]).into(),
        }
    };
    let mut examples: Vec<Example> = made.map(example).collect();
    examples.sort_by(|a, b| a.path.cmp(&b.path));
    examples
}

/// The lines a program says it prints.
fn expected(source: &str) -> Result<Vec<&str>, String> {
    let of_comment = |line: &'_ str| -> Option<usize> {
        let text = line.trim_start().strip_prefix("//")?;
        Some(line.len() - text.strip_prefix(' ').unwrap_or(text).len())
    };
    let head = source.lines().take_while(|line| line.starts_with("//!"));
    let mut head = head.map(|line| line[3..].strip_prefix(' ').unwrap_or(&line[3..]));
    if head.any(|line| line == "It prints:") {
        let block = head.skip_while(|line| *line != "```text").skip(1);
        return Ok(block.take_while(|line| *line != "```").collect());
    }

    let program = source.split("\n#[cfg(test)]").next().unwrap_or(source);
    let mut lines = program.lines().enumerate().peekable();
    let mut expected = Vec::new();
    while let Some((at, line)) = lines.next() {
        if !line.trim_start().starts_with("println!(") {
            continue;
        }
        // One wrapped over several lines ends on a line of its own.
        let mut last = line;
        while !last.ends_with(");") && !last.contains("); // ") {
            last = lines.next().ok_or("a println! has no end")?.1;
        }
        if let Some((_, beside)) = last.split_once("); // ") {
            expected.push(beside);
            continue;
        }
        // The last of a loop or of an arm has its lines under the block.
        while lines.next_if(|(_, line)| line.trim() == "}").is_some() {}
        let before = expected.len();
        while let Some(text) = lines.peek().and_then(|(_, line)| of_comment(line)) {
            expected.push(&lines.next().unwrap().1[text..]);
        }
        if expected.len() == before {
            return Err(format!(
                "line {}: a println! says not what it prints: write that beside it, under it, \
                 or at the top of the file after `It prints:`",
                at + 1
            ));
        }
    }
    if expected.is_empty() {
        return Err("prints nothing that could be checked".into());
    }
    Ok(expected)
}

/// What the program printed, once it ended well and said nothing on stderr.
fn printed(program: &Path) -> Result<String, String> {
    let mut child = Command::new(program)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|why| why.to_string())?;
    // Read as it is written, or a program that says much waits for a reader.
    let read = |mut from: Box<dyn Read + Send>| {
        let (told, all) = mpsc::channel();
        std::thread::spawn(move || {
            let mut text = String::new();
            let _ = from.read_to_string(&mut text);
            let _ = told.send(text);
        });
        all
    };
    let stdout = read(Box::new(child.stdout.take().unwrap()));
    let stderr = read(Box::new(child.stderr.take().unwrap()));
    let begun = Instant::now();
    let status = loop {
        if let Some(status) = child.try_wait().unwrap() {
            break status;
        }
        if begun.elapsed() > PATIENCE {
            let _ = child.kill();
            let _ = child.wait();
            return Err(format!("still ran after {PATIENCE:?}"));
        }
        std::thread::sleep(Duration::from_millis(5));
    };
    let stderr = stderr.recv().unwrap();
    if !status.success() || !stderr.is_empty() {
        return Err(format!("ended with {status}, and said {stderr:?}"));
    }
    Ok(stdout.recv().unwrap())
}

/// What is wrong with the example.
fn check(example: &Example) -> Result<(), String> {
    let source = fs::read_to_string(folder().join(&example.path)).unwrap();
    let expected = expected(&source)?;
    let printed = printed(&example.program)?;
    let printed: Vec<&str> = printed.trim_end().lines().collect();
    let differs =
        (0..expected.len().max(printed.len())).find(|&n| expected.get(n) != printed.get(n));
    differs.map_or(Ok(()), |n| {
        let show = |line: Option<&&str>| line.map_or("nothing".into(), |line| format!("{line:?}"));
        let (said, did) = (show(expected.get(n)), show(printed.get(n)));
        Err(format!("line {} is said to be {said}, and is {did}", n + 1))
    })
}

#[test]
fn every_example_prints_what_it_says() {
    let examples = built();
    let offline = examples
        .iter()
        .filter(|one| !AT_A_HUB.contains(&&*one.name));
    // One for each core: all at once, a busy machine starts some too late.
    let offline = Mutex::new(offline);
    let next = || offline.lock().unwrap().next();
    let runners = available_parallelism().map_or(4, NonZero::get);
    let mut wrong: Vec<String> = std::thread::scope(|scope| {
        let run = || {
            let checked = std::iter::from_fn(next)
                .filter_map(|one| Some(format!("{}: {}", one.path, check(one).err()?)));
            checked.collect::<Vec<_>>()
        };
        let running: Vec<_> = (0..runners).map(|_| scope.spawn(run)).collect();
        let found = running.into_iter().flat_map(|one| one.join().unwrap());
        found.collect()
    });
    wrong.sort();
    assert!(wrong.is_empty(), "{}", wrong.join("\n"));
}

/// `01-hello` of `01-hello.rs`, `None` of a name that has no number.
fn numbered(name: &str) -> Option<&str> {
    let (number, name) = name.split_once('-')?;
    let is_number = number.len() == 2 && number.bytes().all(|b| b.is_ascii_digit());
    is_number.then_some(name)
}

#[test]
fn every_file_is_an_example_of_a_chapter_that_the_index_lists() {
    let mut files = BTreeSet::new();
    for entry in fs::read_dir(folder()).unwrap() {
        let chapter = entry.unwrap();
        let name = chapter.file_name().into_string().unwrap();
        // The index, and the documents that examples of any chapter load.
        if name == "README.md" || name == "documents" {
            continue;
        }
        assert!(numbered(&name).is_some(), "{name} is no chapter");
        for file in fs::read_dir(chapter.path()).unwrap() {
            let file = file.unwrap().file_name().into_string().unwrap();
            files.insert(format!("{name}/{file}"));
        }
    }
    let examples = built();
    let known: BTreeSet<String> = examples.iter().map(|one| one.path.clone()).collect();
    assert_eq!(files, known, "every file has its [[example]] in Cargo.toml");
    for Example { name, path, .. } in &examples {
        let file = path.split_once('/').unwrap().1;
        let slug = file.strip_suffix(".rs").and_then(numbered);
        assert_eq!(slug, Some(&**name), "{path} is named for its file");
    }

    let index = fs::read_to_string(folder().join("README.md")).unwrap();
    let linked = index
        .split("](")
        .skip(1)
        .filter_map(|rest| rest.split(')').next());
    let linked = linked.filter(|link| Path::new(link).extension().is_some_and(|of| of == "rs"));
    let linked: BTreeSet<String> = linked.map(Into::into).collect();
    assert_eq!(
        files, linked,
        "README.md links to every example, and to no other"
    );
}

#[test]
fn what_a_program_says_it_prints_is_read_where_it_says_so() {
    let beside = "fn main() {\n    println!(\"{}\", 1); // 1\n    println!(\n        \"{}\",\n        2\n    ); // 2\n}\n#[cfg(test)]\nmod tests { println!(\"x\"); }";
    assert_eq!(expected(beside).unwrap(), ["1", "2"]);
    let under = "    println!(\"{x}\");\n    // {\n    //   a\n    //\n    // }\n\n    // Another matter.\n";
    assert_eq!(expected(under).unwrap(), ["{", "  a", "", "}"]);
    let looped = "    for x in xs {\n        if y {\n            println!(\"{x}\");\n        }\n    }\n    // 1\n    // 2\n";
    assert_eq!(expected(looped).unwrap(), ["1", "2"]);
    let whole =
        "//! It.\n//!\n//! It prints:\n//!\n//! ```text\n//!   a\n//!\n//! b\n//! ```\nprintln!();";
    assert_eq!(expected(whole).unwrap(), ["  a", "", "b"]);
    assert!(expected("println!(\"x\");\nlet y = 1;")
        .unwrap_err()
        .contains("line 1"));
    assert!(expected("fn main() {}").is_err());
}
