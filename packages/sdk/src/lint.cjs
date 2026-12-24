// A rule for oxlint: a generator that is called and never run does nothing, and says nothing.
//
// The runtime finds a step that was made and not waited for, but not a helper:
// `ship(flow)` without `yield*` never begins, so nobody is there to be told.
// The rule sees the generators of the file it reads. One that is imported looks
// like any other function to it.

const GROUPS = new Set(["all", "race"]);
const FUNCTIONS = new Set([
  "FunctionDeclaration",
  "FunctionExpression",
  "ArrowFunctionExpression",
]);
// What hands a value on as it is.
const THROUGH = new Set([
  "ParenthesizedExpression",
  "TSAsExpression",
  "TSNonNullExpression",
  "TSSatisfiesExpression",
  "ConditionalExpression",
  "LogicalExpression",
]);

const holderOf = (node) => {
  let at = node;
  while (THROUGH.has(at.parent.type)) at = at.parent;
  return at.parent;
};
const functionOf = (node) => {
  let at = node.parent;
  while (at && !FUNCTIONS.has(at.type)) at = at.parent;
  return at;
};
const isGroup = (node) =>
  node.type === "CallExpression" &&
  node.callee.type === "MemberExpression" &&
  GROUPS.has(node.callee.property.name);
const isInGroup = (node) => {
  for (let at = node.parent; at; at = at.parent) if (isGroup(at)) return true;
  return false;
};

/** Whether nobody can run what this call gives; a name it is given is looked at where it is read. */
const isLost = (call) => {
  const holder = holderOf(call);
  switch (holder.type) {
    case "ExpressionStatement":
    case "MemberExpression":
    case "AwaitExpression":
      return true;
    case "YieldExpression":
      return !holder.delegate;
    case "ReturnStatement":
      return functionOf(call)?.generator === true && !isInGroup(call);
    case "VariableDeclarator":
      return holder.id.type !== "Identifier";
    default:
      return false;
  }
};

const rule = {
  meta: {
    type: "problem",
    docs: { description: "A generator helper is run with yield*." },
    messages: {
      lost: "{{name}} is a generator and does nothing until it is run: write yield* {{name}}(..), or give it to flow.all or flow.race",
    },
    schema: [],
  },
  create: (context) => {
    const generators = new Set();
    const calls = [];
    return {
      FunctionDeclaration: (node) => {
        if (node.generator && node.id) generators.add(node.id.name);
      },
      VariableDeclarator: ({ id, init }) => {
        if (init?.type !== "FunctionExpression" || !init.generator) return;
        if (id.type === "Identifier") generators.add(id.name);
      },
      CallExpression: (node) => {
        if (node.callee.type === "Identifier") calls.push(node);
      },
      "Program:exit": () => {
        for (const node of calls) {
          const { name } = node.callee;
          if (generators.has(name) && isLost(node)) {
            context.report({ node, messageId: "lost", data: { name } });
          }
        }
      },
    };
  },
};

const plugin = { meta: { name: "core" }, rules: { "yield-star": rule } };
module.exports = plugin;
