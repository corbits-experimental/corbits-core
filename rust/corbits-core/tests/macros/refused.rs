// Programs that do not compile, each after the line that says what it is. An
// error stands where its `//~` does, and the first of a program is one of
// those. `the_macros_refuse_where_the_mistake_is` in ../tools.rs builds them.

// --- a method
struct Shop;
impl Shop {
    /// Charges.
    #[tool]
    fn charge(&self, cents: u32) {} //~ a tool is a function of its own: give it what it works on by a `#[with]` argument
}

// --- not a function
#[tool]
struct Charge; //~ `#[tool]` takes a function

// --- an option there is not
/// Charges.
#[tool(approve)] //~ a tool takes `name = ".."`, `needs_approval` and `crate = ".."`
fn charge(cents: u32) {}

// --- a name of nothing
/// Charges.
#[tool(name = "")] //~ a tool's name is not empty
fn charge(cents: u32) {}

// --- no doc comment
#[tool]
fn charge(cents: u32) {} //~ say what the tool does in a doc comment: a model chooses it by that

// --- an argument without a name
/// Charges.
#[tool]
fn charge((order, cents): (u32, u32)) {} //~ a tool's argument has a name, which the caller sends it under

// --- borrowed arguments, each an error
/// Charges.
#[tool]
fn charge(
    order: &str, //~ a tool owns its arguments, which come out of a log: `String` for `&str`
    notes: Vec<std::borrow::Cow<'_, str>>, //~ a tool owns its arguments, which come out of a log: `String` for `&str`
) {
}

// --- a type parameter
/// Charges.
#[tool]
fn charge<T>(cents: T) {} //~ a tool's types are known: it takes no parameters

// --- an argument of some type
/// Charges.
#[tool]
fn charge(cents: impl Into<u32>) {} //~ a tool's argument has one type

// --- an answer of some type
/// Charges.
#[tool]
fn charge(cents: u32) -> impl Serialize {} //~ what a tool answers has one type

// --- unsafe
/// Charges.
#[tool]
unsafe fn charge(cents: u32) {} //~ a tool is called with whatever a model sends: it cannot be `unsafe`

// --- an argument that is there in some builds
/// Charges.
#[tool]
fn charge(#[cfg(unix)] cents: u32) {} //~ a tool's arguments are the same in every build: put the `cfg` on the function

// --- an argument without a shape
#[derive(Serialize, Deserialize)]
struct Card;
/// Charges.
#[tool]
fn charge(card: Card) {} //~ `Card` does not say its shape in JSON

// --- an argument that serde cannot read
#[derive(Shaped)]
struct Card {
    number: String,
}
/// Charges.
#[tool]
fn charge(
    card: Card, //~ the trait bound `Card: serde::Serialize` is not satisfied
) {
}

// --- an answer that is no JSON
struct Receipt;
/// Charges.
#[tool]
fn charge(cents: u32) -> Receipt { //~ a tool cannot answer `Receipt`
    Receipt
}

// --- a result that is no JSON
struct Receipt;
/// Charges.
#[tool]
fn charge(cents: u32) -> Result<Receipt, Failure> { //~ a tool cannot answer `Receipt`
    Ok(Receipt)
}

// --- an error that is none
struct Broke;
/// Charges.
#[tool]
fn charge(cents: u32) -> Result<u32, Broke> { //~ a tool cannot fail with `Broke`
    Ok(cents)
}

// --- a result by another name
type Outcome = Result<u32, Failure>;
/// Charges.
#[tool]
fn charge(cents: u32) -> Outcome { //~ this is a `Result` by another name: write `Result<..>` out, or a tool's failure is told as its answer
    Ok(cents)
}

// --- a future that is not `Send`
/// Charges.
#[tool] //~ future cannot be sent between threads safely
async fn charge(cents: u32) {
    let held = std::rc::Rc::new(cents);
    async {}.await;
    drop(held);
}

// --- a borrowed `#[with]`
struct Till;
/// Charges.
#[tool]
fn charge(#[with] till: &Till) {} //~ each call is given a clone of a `#[with]` argument: take it by value, an `Arc` say

// --- a `#[with]` that is not `Clone`
struct Till;
/// Charges.
#[tool]
fn charge(#[with] till: Till) {} //~ the trait bound `Till: Clone` is not satisfied

// --- a `#[with]` that serde is told of
/// Charges.
#[tool]
fn charge(#[with] #[serde(default)] till: String) {} //~ no caller sends a `#[with]` argument, so `serde` reads none

// --- a tool made without its `#[with]`
/// Charges.
#[tool]
fn charge(#[with] till: String) {}
fn of() -> Tool {
    charge::tool() //~ this function takes 1 argument but 0 arguments were supplied
}

// --- two of the call's own
/// Charges.
#[tool]
fn charge(one: ToolUse, two: ToolUse) {} //~ a tool is given one `ToolUse`

// --- the call's own, borrowed
/// Charges.
#[tool]
fn charge(used: &ToolUse) {} //~ a tool is given its `ToolUse` by value

// --- a mistake in the function, told once
/// Charges.
#[tool]
fn charge(cents: u32) -> u32 {
    "forty" //~ mismatched types
}

// --- a call that leaves an argument out
/// Charges.
#[tool]
fn charge(order: u32, cents: u32) {}
fn of() {
    let _ = charge { order: 1 }; //~ missing field `cents` in initializer of `charge`
}

// --- a test's reply of another type
/// Charges.
#[tool]
fn charge(cents: u32) -> u32 {
    cents
}
fn of(run: &mut corbits_core::testing::TestRun) {
    run.tool_replies(charge::TOOL, "forty"); //~ mismatched types
}

// --- a function that answers other than its name says
const CHARGE: ToolName<Cents, u32> = ToolName::new("charge");
#[derive(Serialize, Deserialize, Shaped)]
struct Cents {
    cents: u32,
}
async fn charge(cents: Cents) -> Result<String, Failure> {
    Ok(String::new())
}
fn of() -> Tool {
    Tool::new(CHARGE, "Charges.", charge) //~ is no function a tool can run
}

// --- a function that takes other than its name says
const CHARGE: ToolName<Cents, u32> = ToolName::new("charge");
#[derive(Serialize, Deserialize, Shaped)]
struct Cents {
    cents: u32,
}
async fn charge(cents: serde_json::Value) -> Result<u32, Failure> {
    Ok(1)
}
fn of() -> Tool {
    Tool::new(CHARGE, "Charges.", charge) //~ is no function a tool can run
}

// --- a name that leaves out what the tool answers
const CHARGE: ToolName<u32> = ToolName::new("charge"); //~ struct takes 2 generic arguments but 1 generic argument was supplied

// --- arguments without a shape, by hand
#[derive(Deserialize)]
struct Cents {
    cents: u32,
}
async fn charge(cents: Cents) -> Result<u32, Failure> {
    Ok(1)
}
fn of() -> Tool {
    Tool::new("charge", "Charges.", charge) //~ `Cents` does not say its shape in JSON
}

// --- borrowed arguments, by hand
#[derive(Deserialize, Shaped)]
struct Order<'a> {
    id: &'a str, //~ `&'a str` does not say its shape in JSON
}

// --- a struct without names
#[derive(Shaped)]
struct Cents(u32); //~ Shaped takes a struct with named fields: write `impl Shaped` by hand for another

// --- variants that hold several values, each an error
#[derive(Shaped)]
enum Paid {
    Card(u32, String), //~ no shape says a list of so many values, each of its own type
    Cash,
    Gift { code: u32 },
    Split(u32, u32), //~ no shape says a list of so many values, each of its own type
}

// --- a variant that holds what has no shape
struct Card;
#[derive(Shaped)]
#[serde(tag = "by")]
enum Paid {
    Card(Card), //~ `Card` does not say its shape in JSON
}

// --- a variant that holds its enum
#[derive(Shaped)]
enum Paid {
    Twice(Box<Paid>), //~ Paid holds itself, so its shape has no end
}

// --- an enum that does not say which variant it is
#[derive(Serialize, Deserialize, Shaped)]
#[serde(untagged)] //~ nothing in the JSON says which variant is meant
enum Paid {
    Card { number: u32 },
    Gift { code: u32 },
}

// --- an error that has no code
fn cents(said: &str) -> Result<u32, Failure> {
    let cents = said.parse()?; //~ say what failed by a code of yours: `.map_err(|why| Failure::caused_by(
    Ok(cents)
}

// --- an error that has no code, in a workflow
async fn import(flow: Flow, path: String) -> Result<String, Failure> {
    let read = std::fs::read_to_string(path)?; //~ say what failed by a code of yours: `.map_err(|why| Failure::caused_by(
    Ok(read)
}

// --- an enum of nothing
#[derive(Shaped)]
enum Paid {} //~ an enum without variants has no JSON

// --- a union
#[derive(Shaped)]
union Paid { //~ a union has no JSON
    cents: u32,
}

// --- serde's attributes that a shape cannot follow, each an error
#[derive(Serialize, Deserialize, Shaped)]
struct Order {
    #[serde(alias = "number")] //~ Shaped cannot follow this serde attribute: write `impl Shaped` by hand
    id: u32,
    #[serde(flatten)] //~ Shaped cannot follow this serde attribute: write `impl Shaped` by hand
    rest: std::collections::BTreeMap<String, u32>,
}

// --- a case there is not
#[derive(Shaped)]
#[serde(rename_all = "camel")] //~ serde has no case camel
struct Order {
    id: u32,
}

// --- another option of the derive
#[derive(Shaped)]
#[shaped(krate = "core")] //~ `#[shaped(..)]` takes `crate = ".."` alone
struct Order {
    id: u32,
}

// --- a type that holds itself
#[derive(Shaped)]
struct Order {
    next: Option<Box<Order>>, //~ Order holds itself, so its shape has no end
}

// --- a field without a shape
struct Card;
#[derive(Shaped)]
struct Order {
    id: u32,
    cards: Vec<Card>, //~ `Card` does not say its shape in JSON
}
