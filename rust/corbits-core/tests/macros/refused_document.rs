// Documents that do not compile, as refused.rs has tools: each after the line
// that says what it is, its error where the `//~` stands.

// --- a field that is not there
fn made(doc: &mut DocumentBuilder, order: Later<Order>) {
doc.add("a", call!(reserve { order: order.idd, item: order.item })); //~ no field `idd` on type `Later<Order>`
}

// --- a wrong type
fn made(doc: &mut DocumentBuilder, order: Later<Order>) {
doc.add("a", call!(charge { order: order.id, cents: order.item })); //~ a `u32` is read here, and this is `Later<String>`
}

// --- a tool's bare number
fn made(doc: &mut DocumentBuilder, order: Later<Order>) {
let n = doc.add("n", call!(count { order: order.id }));
doc.add("a", call!(charge { order: order.id, cents: n })); //~ a `u32` is read here, and this is `StepRef<TextOf<u32>>`
}

// --- an argument left out
fn made(doc: &mut DocumentBuilder, order: Later<Order>) {
doc.add("a", call!(charge { order: order.id })); //~ missing field `cents`
}

// --- a method within the call
fn made(doc: &mut DocumentBuilder, order: Later<Order>) {
doc.add("a", call!(charge { order: order.id, cents: 5 }.retry(3, S))); //~ close `call!(..)` before this: `call!(charge { .. }).retry(..)`
}

// --- a name alone
fn made(doc: &mut DocumentBuilder, order: Later<Order>) {
doc.add("a", call!(charge)); //~ a tool with no arguments is `call!(tick {})`; one whose input is a whole value is `tool(charge::TOOL).input(&order)`
}

// --- await within
fn made(doc: &mut DocumentBuilder, order: Later<Order>) {
doc.add("a", call!(charge { order: order.id, cents: price.await? })); //~ nothing is awaited here: a document is written down, not run.
}

// --- arithmetic
fn made(doc: &mut DocumentBuilder, order: Later<Order>) {
doc.add("a", call!(charge { order: order.id, cents: order.cents + 1 })); //~ a document computes nothing: have a `compute` step do it
}

// --- a rest
fn made(doc: &mut DocumentBuilder, order: Later<Order>) {
doc.add("a", call!(charge { cents: 5, ..order })); //~ say each field here; for the whole of a value it is `tool(charge::TOOL).input(&order)`
}

// --- a struct that is no tool
fn made(doc: &mut DocumentBuilder, order: Later<Order>) {
doc.add("a", call!(Payment { number: order.id })); //~ `Payment` is not the arguments of a tool
}

// --- a when over a bool of now
fn made(doc: &mut DocumentBuilder, order: Later<Order>) {
doc.add("a", wait(S).when(true)); //~ a run decides this by what it knows, and this is `bool`
}

// --- a variable set in a when
fn made(doc: &mut DocumentBuilder, order: Later<Order>) {
let mut size = 1;
doc.when(&order.vip, |doc| { size = 2; }); //~ cannot assign to `size`
}

// --- undo
fn made(doc: &mut DocumentBuilder, order: Later<Order>) {
doc.add("a", wait(S).undo(|_| wait(S))); //~ a step of a document has no `undo`
}

// --- retry on a wait
fn made(doc: &mut DocumentBuilder, order: Later<Order>) {
doc.add("a", wait(S).retry(3, S)); //~ a `WaitStep` takes no `retry`
}

// --- timeout on a race
fn made(doc: &mut DocumentBuilder, order: Later<Order>) {
doc.add("a", race().racer("a", wait(S)).timeout(S)); //~ a `RaceStep` takes no `timeout`
}

// --- a racer that cannot be
fn made(doc: &mut DocumentBuilder, order: Later<Order>) {
doc.add("a", race().racer("a", send("x"))); //~ a `SendStep` does not race
}

// --- a map of a map
fn made(doc: &mut DocumentBuilder, order: Later<Order>) {
doc.add("a", map(map(tool("a")))); //~ a map's step is not a `MapStep`
}

// --- a wrong input of a run
fn made(doc: &mut DocumentBuilder, order: Later<Order>) {
doc.add("a", run(EDITOR).input(&order.id)); //~ a `Payment` is read here, and this is `&Later<String>`
}

// --- a while that answers text
fn made(doc: &mut DocumentBuilder, order: Later<Order>) {
doc.add("a", loop_while(EDITOR, WRONG, 3)); //~ a function that answers `bool` is named here
}

// --- an answer without Shaped
fn made(doc: &mut DocumentBuilder, order: Later<Order>) {
doc.add("a", call!(plain { order: order.id })); //~ a document does not know `Plain`
}

// --- a tool for an op
fn made(doc: &mut DocumentBuilder, order: Later<Order>) {
doc.add("a", call_op(charge::TOOL)); //~ names no op
}

// --- after a value
fn made(doc: &mut DocumentBuilder, order: Later<Order>) {
doc.add("a", wait(S).after(&order.id)); //~ `&Later<String>` names no step
}
// --- a function under the name of another
fn f() -> Registry {
    Registry::new().function(WRONG, "1", |_: Turn<Payment>| true) //~ is no function a document can name
}
