import type { Json } from "../json.ts";

export declare const GIVES: unique symbol;
export declare const SKIPPED: unique symbol;

// What every function has and a reference has not: named here, or `.name` of what holds no name would be a text.
type NoMembers = {
  readonly [
    K in
      | "name"
      | "length"
      | "apply"
      | "call"
      | "bind"
      | "caller"
      | "arguments"
      | "prototype"
  ]?: never;
};
/** What a step will have given, or a part of it: written down as a path. Callable in its type alone, so that `if (ref)` is refused where nothing in the branch reads it. */
export type Ref<T> = Omit<NoMembers, T extends object ? keyof T : never> & {
  (
    a: "a plan's reference has no value yet: use `when`, or read it in a compute",
  ): never;
  readonly [GIVES]: T;
} & (T extends readonly unknown[]
    ? unknown
    : T extends object
      ? { readonly [K in keyof T]-?: Ref<T[K]> }
      : unknown);
/** What a step gives that may be skipped: read it with `or`. A step that reads it is skipped with it. */
export type Maybe<T> = {
  readonly [GIVES]: T | undefined;
  readonly [SKIPPED]: T;
} & (T extends readonly unknown[]
  ? unknown
  : T extends object
    ? { readonly [K in keyof T]-?: Maybe<T[K]> }
    : unknown);
/** A reference with no parts to read: place it whole. */
export interface Whole<T> {
  readonly [GIVES]: T;
}
export type AnyStep = Whole<unknown>;
/** A value, a reference to one, sure or not, or an object or a list of them. */
export type Put<T> =
  | T
  | Whole<T | undefined>
  | (T extends object ? { readonly [K in keyof T]: Put<T[K]> } : never);
type Plain = string | number | boolean | null | undefined;
/** What stands there once it is read; nothing is skipped by then. */
export type PutOf<S> = S extends { readonly [SKIPPED]: infer T }
  ? T
  : S extends { readonly [GIVES]: infer T }
    ? T
    : S extends Plain
      ? S
      : { -readonly [K in keyof S]: PutOf<S[K]> };
/** Whether something in it may be skipped, however deep it stands. */
type MayLack<S> = S extends { readonly [SKIPPED]: unknown }
  ? true
  : S extends { readonly [GIVES]: unknown } | Plain
    ? false
    : true extends { [K in keyof S]: MayLack<S[K]> }[keyof S]
      ? true
      : false;
/** How a step's own options make it one that may be skipped. */
type MaySkip<O> = O extends { readonly when: AnyStep }
  ? true
  : O extends { readonly onFailure: string }
    ? true
    : false;
/** What a step gives: sure where all it reads is, and neither `when` nor `onFailure` can keep it back. */
export type Step<T, S, O> = true extends MayLack<S> | MaySkip<O>
  ? Maybe<T>
  : Ref<T>;
export type Computed<T> = Json<T>;
