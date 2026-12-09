# TypeScript Coding Rules

Apply when writing or modifying TypeScript.

Objective: simple, boring, obvious code. Write for a junior developer who is new to
TypeScript: they should understand each line on first read, without knowing language tricks
or functional programming idioms. When several forms work, pick the one a reader understands
without asking a question. Clever is a cost; clarity is the goal.

The simplicity test: if a plain imperative version (`if`, `for...of`, a named variable) is
about as short as the compact version, write the plain version. Use a compact or functional
form only when it is objectively shorter and clearer, and a newcomer could read it aloud
without stopping. When in doubt, take more lines over more cleverness.

Formatting, quotes, semicolons, line width, and import sorting belong to the formatter.
Never hand-tune them and never raise them as review points.

These rules assume strict TypeScript: `strict`, `noImplicitReturns`,
`noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `noFallthroughCasesInSwitch`
(`useUnknownInCatchVariables` already comes with `strict`). Prefer compiler-enforced safety
over convention: if a setting catches what a rule below only discourages, turn the setting on.
Write code that holds under these settings even where a project has not enabled them all.

## Before Coding

- State assumptions. Two plausible interpretations means present both, never pick silently.
- If a simpler approach exists, say so before writing the complex one.
- Unclear requirement means stop and ask. Never encode a guess.

## Surgical Changes

- Touch only what the request requires. Every changed line traces to the ask.
- Match surrounding style even when you would write it differently.
- Delete only the orphans your own change created. Mention unrelated dead code, leave it.

## File Layout

Order every file: imports (one formatter-sorted block, no manual grouping), types, constants
and lookup tables, exported entry points, then private helpers in call order. The reader
learns what the file does before how, and never scrolls up.

- Use the project path alias across module boundaries, relative paths inside a module.
- Use `import type` (or inline `type`) for type-only imports.
- Two blank lines between top-level declarations, one between related lines. A function under
  10 lines needs no internal blank line; needing one means split it.

## Readable Code

Write each statement so it does one thing. Give every step a name.

- One statement, one idea. Do not pack a lookup, a condition, and a transformation into one
  line. Use intermediate variables with descriptive names instead.
- Name a non-trivial condition. `const canRetry = attempts < maxAttempts && !isFatal;` then
  `if (canRetry)`, never a long inline condition.
- Prefer a plain `if` statement over `&&`, `||`, or `??` used to run side effects:
  `if (verbose) log(message);`, never `verbose && log(message)`.
- No clever tricks: no comma operator, no bitwise operators for logic, no `!!` or unary `+` to
  convert types (use `Boolean(x)` or `Number(x)`), no relying on operator precedence
  (add parentheses or split the expression).
- Prefer explicit over implicit: write the loop, the `if`, the early `return`. Do not hide
  control flow inside callbacks or chains.
- Avoid dense one-liners. If a line needs rereading to understand, split it.
- Plain objects and arrays over exotic structures. Do not use generators, iterators,
  `Symbol`, getters/setters, or tagged templates unless the surrounding code already does.

```typescript
// Too clever: five ideas in one line.
const label = (user?.profile?.name ?? user?.email?.split("@")[0] ?? "guest").trim() || "guest";

// Plain: one idea per line.
let label = "guest";
if (user?.profile?.name) {
  label = user.profile.name;
} else if (user?.email) {
  label = user.email;
}
```

## Functions

- One function, one idea. 10 to 20 lines. If it needs a section comment, split it.
- Use `function` declarations for named application behaviour. Use arrow functions only for
  short inline callbacks, such as `users.filter((user) => user.isActive)`.
- A function takes plain values and returns a plain value, `void`, or a `Promise` of one.
  Do not return functions, and do not write function factories, currying, partial
  application, `compose`, or decorators-by-closure. If behaviour must vary, pass a plain
  argument or an options object, or write a second named function.
- Accept a callback parameter only for a real extension point, and keep its signature trivial.
  Do not build higher-order helpers just to avoid repeating a few lines.
- Do not keep state in closures. Keep state in an object or variable that is passed in, or
  visible at the call site.
- Three or more parameters, or any boolean parameter, means one options object:
  `renderHelp({ formats: true, fields: false, limit: true })`, never `renderHelp(true, false, true)`.
- Separate computation from side effects where doing so makes the logic easier to test or
  understand. Never hide I/O in a function that appears to be pure: `calculateTotal` must not
  write to storage, while `saveOrder` obviously may.
- Avoid overloads where a union parameter works.
- Avoid `this`, classes used as namespaces, and dependency-injection containers. Pass
  dependencies as arguments.

## Naming

- Functions are verbs: `fetchOrder`, `buildFilter`, `parseRange`.
- Variables are nouns: `authToken`, `pendingOrders`. Booleans are questions: `isActive`, `canSubmit`.
- Types are PascalCase nouns: `OrderSummary`, `ApiResponse<T>`. Never `IOrder` or `TOrder`.
- Use full, descriptive words. A name should make sense to someone who has never seen the file.
- Avoid generic names such as `data`, `item`, `result`, `value`, `temp`, `handle`, or `process`
  when a domain-specific name would add useful information. Short generic names are fine in a
  small, obvious scope such as a loop body or a one-line transform.
- Abbreviate only where universal: `id`, `url`, `err`, `pk`.
- If you want to add a clarifying comment, rename instead.

## Control Flow

- Guards first. Happy path last and unindented.
- Nesting caps at two levels. Deeper means extract a named function.
- Ternary for one trivial choice only. Two branches with logic means `if`/`else`. Never nest ternaries.
- Three or more fixed cases on one value means a `switch` that returns per case, or a lookup
  table when the cases are pure data.
- When switching on a union, annotate the return type and return from every case. A forgotten
  case then fails to compile, so no `never` sentinel and no `default: throw` is needed.
- Use `for...of` for loops that do real work. Do not use `reduce`; accumulate into a named
  variable in a `for...of` loop instead.

## Types

- `interface` for object shapes. `type` for unions, aliases, and derived types.
- A union of string literals, never `enum`. No runtime cost and exhaustively checkable.
- Keep types readable at a glance. No conditional types, `infer`, recursive types, template
  literal types, or custom mapped types. The built-in helpers `Partial`, `Pick`, `Omit`,
  `Record`, and `Readonly` are fine. If a type needs more than this, simplify the design or
  write the type out by hand.

Inference. Infer local variables and obvious return values; never repeat a type the compiler
already makes obvious. Annotate exported APIs, public boundaries, recursive functions, and
anywhere the annotation documents intent rather than restating it.

```typescript
const users = await loadUsers(); // not: const users: User[] = await loadUsers()

export function findUser(id: UserId): User | undefined {
  return users.find((user) => user.id === id);
}
```

Verification. To have the compiler check a shape, use a plain type annotation:
`const config: ClientConfig = { ... }`. Use `satisfies` only when you need the narrow literal
type kept. An assertion (`as`) skips the compiler's checks, so a misspelled key still
compiles. Use `as` only for what the compiler genuinely cannot derive, such as
`Object.keys(TABLE) as Field[]`, never to silence an error.

Generics. Use a generic only to preserve a caller's type; a type parameter used once is noise,
so delete it. Prefer duplicated concrete code over a generic abstraction whose name,
parameters, or types are harder to understand than the duplication. Abstract once the repeated
concept is clear, not once the second repeated line appears.

## Illegal States

Model mutually exclusive states as a union, not as a combination of booleans and optional
properties. Prefer types that stop an invalid combination from compiling over checks that
detect it at runtime. The same applies to a function's inputs: a discriminated parameter beats
optional fields that implicitly select a mode.

```typescript
type Authentication =
  | { state: "anonymous" }
  | { state: "authenticated"; user: User }
  | { state: "mfaRequired"; challengeId: string };
```

Not `{ user?: User; requiresMfa?: boolean; challengeId?: string }`, where eight combinations
compile and three are meaningful.

## Boundaries

Validate and normalize external data once, where it enters. Convert nullable, loosely typed,
`snake_case`, stringly typed, or third-party shapes into internal types in one mapping
function, then trust the internal types inward.

- Name the external shape so it is visibly foreign, and never let it past the mapper.
- Parse timestamps, numbers, and enums at the boundary, not at each use site.
- A field that resists normalization means the internal type is wrong, not that the external
  shape should leak inward.

```typescript
function toOrder(row: ApiOrder): Order {
  const order: Order = { id: row.order_id };
  if (row.placed_at) {
    order.placedAt = new Date(row.placed_at);
  }
  return order;
}
```

## Nullability

- `undefined` means not provided: optional parameters and properties.
- `null` means known to be absent: returned domain data.
- Index access yields `T | undefined`. Check it. Never use `!`.
- An optional property is absent or a real value, never explicitly `undefined`. Add it with an
  `if` after building the object, as in the mapper above. Do not use conditional spread.
- No `any`. Use `unknown` and narrow. The only exception is an untyped third-party surface,
  with a lint suppression that states the reason.

## Errors

Throw where the problem is detected, catch once at the boundary. No `Result` or `Either`
return types, no `[value, error]` tuples.

- Throw a typed `Error` subclass carrying what the boundary needs to react, such as an exit
  code or status.
- The message states what failed and what to do next, in the vocabulary of whoever reads it.
  Never leak internal field names.
- `try`/`catch` belongs at the process boundary or around one specific recoverable call.
  Never as control flow.
- Never swallow: no empty `catch`, no `catch { return null }` that hides a real failure.

## Async

- Use `async`/`await` only. No `.then` chains. No `new Promise` around something that already
  returns a promise.
- Independent awaits go in `Promise.all`. Sequential awaits in a loop are a bug unless order matters.
- For a conditional load, use an `if` and a variable instead of a trick inside `Promise.all`:
  `let extras: Extra[] = []; if (needed) { extras = await loadExtras(); }`.
- Do not mark a function `async` when it never awaits.

## Collections and Data

- Use `map`, `filter`, `find`, `some`, and `every` for simple one-step operations with a short
  callback. Use a `for...of` loop when the body needs more than one expression, an early exit,
  or more than one result.
- One array method per statement is the default; two chained is the limit. Name the
  intermediate step instead of chaining a third.

```typescript
const activeUsers = users.filter((user) => user.isActive);
const emails = activeUsers.map((user) => user.email);
```

- Do not build objects with `Object.fromEntries`, `Object.entries(...).map(...)`, or spread
  inside `reduce`. Create an empty object or `Map` and fill it in a `for...of` loop.
- Do not write arrays of functions, or objects of functions chosen at runtime, to avoid a
  `switch` or `if`. A lookup table of plain data is fine.
- Treat inputs as immutable. Build new objects and arrays, never mutate a parameter.
- Mark exported constant arrays `readonly` and literal tables `as const`.
- In object literals, put short primitive values first and nested or computed values last.
- Use `Set` and `Map` for membership tests and grouping, not repeated `Array.includes`.

## Syntax

Use shallow destructuring, optional chaining, `??`, default parameters, and template literals
where they make the line shorter and still obvious.

Avoid deep destructuring such as `const { a: { b: { c } } } = obj`; chains of more than two
`?.` or `??` in one expression; `||` where `??` is correct, because `0` and `''` are real
values; boolean gymnastics such as `!!user && !(!user.active || user.deleted)`; and `let`
where a helper can return the value.

## Never

- `enum`, `namespace`, decorators, `Proxy`, `eval`.
- `pipe`/`flow`/`compose`/monad chains, `Result` or `Either` return types.
- Functions that return functions, currying, and closure-based factories.
- `reduce`. Use a `for...of` loop with a named accumulator.
- Inheritance for code reuse. Subclass only `Error`.
- Catch-all modules named `helpers.ts`, `common.ts`, or `misc.ts`. A shared module is named
  after its concern or it does not exist.
- Comments that restate the code. Comment why, or the external quirk being worked around.
