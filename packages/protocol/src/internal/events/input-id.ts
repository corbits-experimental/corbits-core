// `inputId` is minted by whoever pushed the input and is the executor's dedup
// key, so a redelivered input is appended once. It is never empty, which
// would be one key every source could collide on. A file of its own, since a
// decision names one too (`message.sent`).
export const INPUT_ID = "string > 0";
