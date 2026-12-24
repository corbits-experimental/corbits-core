// Every shape the format names, closed, written from the protocol's shapes,
// with lengths and patterns as the published JSON
// Schema states them. Leaves first: a shape points only at shapes above it.
#include "corbits/shapes.hpp"

namespace corbits::shapes {

using shape::any_of;
using shape::array;
using shape::Field;
using shape::integer;
using shape::Kind;
using shape::number;
using shape::object;
using shape::of;
using shape::one_of;
using shape::record;
using shape::tagged;
using shape::Variant;

namespace {

// --- leaves ---
constexpr Shape kString = shape::string();
constexpr Shape kBool = of(Kind::boolean, "a boolean");
constexpr Shape kNumber = number();
constexpr Shape kMessageId = of(Kind::message_id, "a bare message id: no <, > or white space");
constexpr Shape kBlobName = of(Kind::blob_name, "a blob name, sha256-<64 hex>");
constexpr Shape kMediaType = of(Kind::media_type, "a media type, type/subtype");
constexpr Shape kModuleName = of(Kind::module_name, "a module name, [a-z][a-z0-9-]* and not intent, outcome or input");
constexpr Shape kCount = integer(1);
constexpr Shape kSize = integer(0);
constexpr Shape kOpenObject = record(&kAny);
constexpr Shape kStrings = array(&kString);
constexpr Shape kMessageIds = array(&kMessageId);
constexpr Shape kLabelValue = shape::string(1, 256);
constexpr Shape kLabels = {.kind = Kind::labels, .what = "Labels", .item = &kLabelValue};

constexpr Field kRefFields[] = {{"ref", &kString, true}};
constexpr Shape kRef = object(kRefFields, "a ref, { ref }");

constexpr Field kTriggerFields[] = {{"type", &kNonEmpty, true}, {"payload", &kAny, true}};
constexpr Shape kTrigger = object(kTriggerFields, "a Trigger");

constexpr Field kModuleRefFields[] = {{"name", &kModuleName, true}, {"version", &kCount, true}};
constexpr Shape kModuleRef = object(kModuleRefFields, "a ModuleRef");
constexpr Shape kModuleRefs = array(&kModuleRef);

constexpr Field kTokenUsageFields[] = {{"input", &kNumber, true},
                                       {"output", &kNumber, true},
                                       {"cacheRead", &kNumber, true},
                                       {"cacheWrite", &kNumber, true},
                                       {"thinking", &kNumber, true}};
constexpr Shape kTokenUsage = object(kTokenUsageFields, "a TokenUsage");

constexpr Field kSourceRefFields[] = {{"sourceId", &kString, true}, {"model", &kString, false}};
constexpr Shape kSourceRef = object(kSourceRefFields, "an InferenceSourceRef");

constexpr Field kSourceUsageFields[] = {
    {"sourceId", &kString, true}, {"model", &kString, false}, {"usage", &kTokenUsage, true}};
constexpr Shape kSourceUsage = object(kSourceUsageFields, "a SourceUsage");
constexpr Shape kSourceUsages = array(&kSourceUsage);

constexpr Field kToolCallFields[] = {
    {"id", &kString, true}, {"name", &kString, true}, {"arguments", &kOpenObject, true}};
constexpr Shape kToolCall = object(kToolCallFields, "a ToolCall");

constexpr Field kToolDefinitionFields[] = {
    {"name", &kString, true}, {"description", &kString, true}, {"inputSchema", &kOpenObject, true}};
constexpr Shape kToolDefinition = object(kToolDefinitionFields, "a ToolDefinition");
constexpr Shape kToolDefinitions = array(&kToolDefinition);

constexpr Field kGrantRefFields[] = {{"grantId", &kString, true}};
constexpr Shape kGrantRef = object(kGrantRefFields, "a GrantRef");
constexpr Shape kGrantRefs = array(&kGrantRef);

// --- content ---
// A source of kind blob is bytes in the run's blobs, by their descriptor
// (§3.7); the content never rides in the event.
constexpr Field kBlobSourceFields[] = {
    {"blob", &kBlobName, true}, {"mediaType", &kMediaType, true}, {"size", &kSize, true}};
constexpr Field kFileRefFields[] = {{"mediaType", &kMediaType, true}, {"reference", &kString, true}};
constexpr Field kUrlFields[] = {{"mediaType", &kMediaType, true}, {"url", &kString, true}};
constexpr Shape kBlobSource = object(kBlobSourceFields);
constexpr Shape kFileRef = object(kFileRefFields);
constexpr Shape kUrl = object(kUrlFields);
constexpr Variant kMediaSources[] = {{"blob", &kBlobSource}, {"file-reference", &kFileRef}, {"url", &kUrl}};
constexpr Shape kMediaSource = tagged("kind", kMediaSources, "a MediaSource");

constexpr Field kTextFields[] = {{"text", &kString, true}, {"signature", &kString, false}};
constexpr Field kThinkingFields[] = {{"thinking", &kString, true}, {"signature", &kString, false}};
constexpr Field kRedactedFields[] = {{"data", &kString, true}};
constexpr Field kRefusalFields[] = {{"reason", &kNonEmpty, true}};
constexpr Field kImageFields[] = {{"source", &kMediaSource, true}, {"signature", &kString, false}};
constexpr Field kMediaFields[] = {{"source", &kMediaSource, true}};
constexpr Field kDocumentFields[] = {
    {"source", &kMediaSource, true}, {"title", &kString, false}, {"context", &kString, false}};
constexpr Shape kText = object(kTextFields);
constexpr Shape kThinking = object(kThinkingFields);
constexpr Shape kRedacted = object(kRedactedFields);
constexpr Shape kRefusal = object(kRefusalFields);
constexpr Shape kImage = object(kImageFields);
constexpr Shape kMedia = object(kMediaFields);
constexpr Shape kDocument = object(kDocumentFields);

constexpr Field kDocumentRefFields[] = {{"index", &kNumber, true}};
constexpr Shape kDocumentRef = object(kDocumentRefFields);
constexpr Field kCitationSourceFields[] = {
    {"title", &kString, false}, {"uri", &kString, false}, {"documentRef", &kDocumentRef, false}};
constexpr Shape kCitationSource = object(kCitationSourceFields);
constexpr std::string_view kLocationKinds[] = {"page", "char", "content-block"};
constexpr Shape kLocationKind = one_of(kLocationKinds, "one of page, char, content-block");
constexpr Field kLocationFields[] = {
    {"kind", &kLocationKind, true}, {"start", &kNumber, true}, {"end", &kNumber, true}};
constexpr Shape kLocation = object(kLocationFields);
constexpr Field kOffsetFields[] = {{"start", &kNumber, true}, {"end", &kNumber, true}};
constexpr Shape kOffset = object(kOffsetFields);
constexpr Field kCitationFields[] = {{"citedText", &kString, true},
                                     {"source", &kCitationSource, true},
                                     {"location", &kLocation, false},
                                     {"textOffset", &kOffset, false}};
constexpr Shape kCitation = object(kCitationFields);

constexpr Field kSafetyFields[] = {{"blockReason", &kNonEmpty, true}};
constexpr Shape kSafety = object(kSafetyFields);
constexpr Field kCodeRequestFields[] = {
    {"id", &kString, true}, {"code", &kString, true}, {"language", &kString, false}, {"signature", &kString, false}};
constexpr Shape kCodeRequest = object(kCodeRequestFields);
constexpr std::string_view kCodeStatuses[] = {"ok", "error", "aborted", "timeout"};
constexpr Shape kCodeStatus = one_of(kCodeStatuses, "one of ok, error, aborted, timeout");
constexpr Field kCodeResultFields[] = {{"requestId", &kString, true},   {"status", &kCodeStatus, true},
                                       {"stdout", &kString, false},     {"stderr", &kString, false},
                                       {"returnCode", &kNumber, false}, {"providerOutcome", &kString, false},
                                       {"abortReason", &kString, false}};
constexpr Shape kCodeResult = object(kCodeResultFields);

// What a tool_result block, and so a call's result, may hold.
constexpr Variant kResultBlocks[] = {
    {"text", &kText}, {"image", &kImage}, {"audio", &kMedia}, {"video", &kMedia}, {"document", &kDocument}};
constexpr Shape kResultBlock = tagged("type", kResultBlocks, "a text, image, audio, video or document block");
constexpr Shape kResultBlockList = array(&kResultBlock);

constexpr Field kToolResultBlockFields[] = {{"callId", &kString, true},
                                            {"content", &kResultBlockList, true},
                                            {"detail", &kAny, false},
                                            {"isError", &kBool, false}};
constexpr Shape kToolResultBlock = object(kToolResultBlockFields);
constexpr Field kToolCallBlockFields[] = {{"id", &kString, true},
                                          {"name", &kString, true},
                                          {"arguments", &kOpenObject, true},
                                          {"signature", &kString, false}};
constexpr Shape kToolCallBlock = object(kToolCallBlockFields);

constexpr Variant kContentBlocks[] = {{"text", &kText},
                                      {"thinking", &kThinking},
                                      {"redacted_thinking", &kRedacted},
                                      {"refusal", &kRefusal},
                                      {"image", &kImage},
                                      {"audio", &kMedia},
                                      {"video", &kMedia},
                                      {"document", &kDocument},
                                      {"citation", &kCitation},
                                      {"safety_rating", &kSafety},
                                      {"code_execution_request", &kCodeRequest},
                                      {"code_execution_result", &kCodeResult},
                                      {"tool_call", &kToolCallBlock},
                                      {"tool_result", &kToolResultBlock}};
constexpr Shape kContentBlock = tagged("type", kContentBlocks, "a ContentBlock");
constexpr Shape kContent = array(&kContentBlock);

constexpr std::string_view kRoles[] = {"user", "assistant", "system"};
constexpr Shape kRole = one_of(kRoles, "one of user, assistant, system");

constexpr Variant kResultContents[] = {{"", &kString}, {"", &kResultBlockList}, {"", &kOpenObject}};
constexpr Shape kResultContent =
    any_of(kResultContents, "a ResultContent: a string, an array of result blocks or an object");

constexpr Shape kRetryAfter = number(0, 86400000);
constexpr Field kToolErrorFields[] = {{"code", &kString, true},
                                      {"message", &kString, true},
                                      {"retryable", &kBool, false},
                                      {"retryAfterMs", &kRetryAfter, false}};
constexpr Shape kToolError = object(kToolErrorFields);
constexpr Field kPendingFields[] = {{"request", &kAny, false}};
constexpr Shape kPending = object(kPendingFields);
constexpr Field kToolResultFields[] = {{"callId", &kString, true},    {"content", &kResultContent, true},
                                       {"detail", &kAny, false},      {"isError", &kBool, false},
                                       {"error", &kToolError, false}, {"pending", &kPending, false}};
constexpr Shape kToolResult = object(kToolResultFields, "a ToolResult");

// --- messages ---
constexpr Field kAttachmentFields[] = {
    {"name", &kString, true}, {"blob", &kBlobName, true}, {"mediaType", &kMediaType, true}, {"size", &kSize, true}};
constexpr Shape kAttachment = object(kAttachmentFields, "an Attachment, { name, blob, mediaType, size }");
constexpr Shape kAttachments = array(&kAttachment);

constexpr Field kInboundFields[] = {{"messageId", &kMessageId, false},  {"from", &kString, false},
                                    {"to", &kStrings, false},           {"cc", &kStrings, false},
                                    {"replyTo", &kString, false},       {"subject", &kString, false},
                                    {"date", &kString, false},          {"content", &kString, false},
                                    {"payload", &kOpenObject, false},   {"attachments", &kAttachments, false},
                                    {"inReplyTo", &kMessageId, false},  {"references", &kMessageIds, false},
                                    {"correlationId", &kString, false}, {"fromRunId", &shapes::kId, false}};
constexpr Shape kInbound = object(kInboundFields, "an InboundMessage");

constexpr Variant kRecipientKinds[] = {{"", &kString}, {"", &kStrings}};
constexpr Shape kRecipients = any_of(kRecipientKinds, "a string or an array of strings");
constexpr Field kOutboundFields[] = {{"to", &kRecipients, true},
                                     {"cc", &kRecipients, false},
                                     {"replyTo", &kString, false},
                                     {"subject", &kString, false},
                                     {"content", &kString, false},
                                     {"payload", &kOpenObject, false},
                                     {"attachments", &kAttachments, false},
                                     {"inReplyTo", &kMessageId, false},
                                     {"references", &kMessageIds, false},
                                     {"correlationId", &kString, false}};
constexpr Shape kOutbound = object(kOutboundFields, "an OutboundMessage");

constexpr std::string_view kReceiptStatuses[] = {"delivered", "queued"};
constexpr Shape kReceiptStatus = one_of(kReceiptStatuses, "one of delivered, queued");
constexpr Field kReceiptFields[] = {{"messageId", &kMessageId, true}, {"status", &kReceiptStatus, true}};
constexpr Shape kReceipt = object(kReceiptFields, "a SendReceipt");

// --- inference ---
constexpr Field kThinkingOptionFields[] = {{"enabled", &kBool, true}, {"budgetTokens", &kCount, false}};
constexpr Shape kThinkingOption = object(kThinkingOptionFields);
constexpr std::string_view kEfforts[] = {"low", "medium", "high", "max"};
constexpr Shape kEffort = one_of(kEfforts, "one of low, medium, high, max");
constexpr Shape kTemperature = number(0);
constexpr Field kOptionsFields[] = {{"maxTokens", &kCount, false},
                                    {"temperature", &kTemperature, false},
                                    {"thinking", &kThinkingOption, false},
                                    {"effort", &kEffort, false},
                                    {"systemPrompt", &kString, false}};
constexpr Shape kOptions = object(kOptionsFields, "InferenceOptions");
constexpr Shape kTurns = array(&kTurn);
constexpr std::string_view kStopReasons[] = {"end", "max-tokens", "refusal", "tool-use"};
constexpr Shape kStopReason = one_of(kStopReasons, "a StopReason: end, max-tokens, refusal or tool-use");
constexpr Shape kConversation = integer(0);

// --- isolation ---
constexpr Shape kEnv = record(&kString);
constexpr Field kSidecarSpecFields[] = {
    {"command", &kStrings, false}, {"image", &kString, false}, {"env", &kEnv, false}};
constexpr Shape kSidecarSpec = object(kSidecarSpecFields, "a SidecarSpec");

// --- decisions ---
constexpr std::string_view kChildStatuses[] = {"completed", "failed", "cancelled"};
constexpr Shape kChildStatus = one_of(kChildStatuses, "one of completed, failed, cancelled");
constexpr std::string_view kGateTypes[] = {"approval", "answer"};
constexpr Shape kGateType = one_of(kGateTypes, "a GateType: approval or answer");
constexpr std::string_view kDecisions[] = {"approved", "denied"};
constexpr Shape kGateDecision = one_of(kDecisions, "approved or denied");
constexpr std::string_view kOrigins[] = {"self", "operator", "parent", "admin"};
constexpr Shape kOrigin = one_of(kOrigins, "one of self, operator, parent, admin");
constexpr std::string_view kAccessDecisions[] = {"allow", "deny", "ask"};
constexpr Shape kAccessDecision = one_of(kAccessDecisions, "one of allow, deny, ask");

constexpr Field kBlobEntryFields[] = {
    {"path", &kString, true}, {"blob", &kBlobName, true}, {"size", &kSize, true}, {"mediaType", &kMediaType, false}};
constexpr Shape kBlobEntry = object(kBlobEntryFields, "a BlobEntry");

}  // namespace

constexpr Shape kAny = shape::any();
constexpr Shape kId = of(Kind::id, "an id of 1 to 128 letters, digits, _ or -");
constexpr Shape kName = of(Kind::name, "a name");
constexpr Shape kTime = of(Kind::time, "an IsoTime, YYYY-MM-DDTHH:MM:SS[.fraction]Z");
constexpr Shape kNonEmpty = shape::string(1);
constexpr Shape kPrincipal = shape::string(1, 256);

constexpr Field kFailureFields[] = {{"message", &kString, true},
                                    {"code", &kString, false},
                                    {"retryable", &kBool, false},
                                    {"retryAfterMs", &kRetryAfter, false},
                                    {"rule", &kString, false}};
constexpr Shape kFailure = object(kFailureFields, "a Failure");

constexpr Field kProofFields[] = {{"key", &kNonEmpty, true}, {"sig", &kNonEmpty, true}};
constexpr Shape kProof = object(kProofFields, "a Proof, { key, sig }");
constexpr Shape kSigs = array(&kProof, 1, 8, "1 to 8 signatures");
constexpr Shape kBlobs = array(&kBlobEntry, 1, shape::kSafe, "a non-empty array of BlobEntry");

constexpr Field kTurnFields[] = {
    {"role", &kRole, true}, {"content", &kContent, true}, {"model", &kString, false}, {"at", &kTime, true}};
constexpr Shape kTurn = object(kTurnFields, "a Turn");

constexpr Field kGateAnswerFields[] = {{"decision", &kGateDecision, false},
                                       {"content", &kResultContent, false},
                                       {"reason", &kString, false},
                                       {"principal", &kPrincipal, false},
                                       {"sigs", &kSigs, false}};
constexpr Shape kGateAnswer = object(kGateAnswerFields, "a GateAnswer");

namespace data {

constexpr Field kRunStarted[] = {{"directorRef", &kName, true},
                                 {"trigger", &kTrigger, true},
                                 {"directorHash", &kNonEmpty, false},
                                 {"principal", &kPrincipal, false},
                                 {"sigs", &kSigs, false},
                                 {"labels", &kLabels, false},
                                 {"pool", &kName, false},
                                 {"scheduleToStartMs", &kCount, false}};
constexpr Shape run_started = object(kRunStarted);
constexpr Field kDirectorResolved[] = {
    {"directorRef", &kName, true}, {"directorHash", &kString, true}, {"modules", &kModuleRefs, false}};
constexpr Shape director_resolved = object(kDirectorResolved);
constexpr Field kRunCompleted[] = {{"output", &kRef, false}};
constexpr Shape run_completed = object(kRunCompleted);
constexpr Field kRunFailed[] = {{"error", &kFailure, true}};
constexpr Shape run_failed = object(kRunFailed);
constexpr Shape run_cancelled = object({});
constexpr Field kCancelPropagated[] = {{"stepId", &kId, true}, {"by", &kId, false}};
constexpr Shape cancel_propagated = object(kCancelPropagated);

constexpr Field kStepStarted[] = {{"stepId", &kId, true}, {"attempt", &kCount, true}, {"input", &kRef, true}};
constexpr Shape step_started = object(kStepStarted);
constexpr Field kStepCompleted[] = {
    {"stepId", &kId, true}, {"attempt", &kCount, true}, {"output", &kRef, true}, {"inputId", &kString, false}};
constexpr Shape step_completed = object(kStepCompleted);
constexpr Field kStepFailed[] = {{"stepId", &kId, true},
                                 {"attempt", &kCount, true},
                                 {"error", &kFailure, true},
                                 {"retriesExhausted", &kBool, true},
                                 {"routedTo", &kId, false}};
constexpr Shape step_failed = object(kStepFailed);
constexpr Field kStepAttemptScheduled[] = {
    {"stepId", &kId, true}, {"nextAttempt", &kCount, true}, {"timerId", &kId, true}, {"fireAt", &kTime, true}};
constexpr Shape step_attempt_scheduled = object(kStepAttemptScheduled);
constexpr Field kStepSkipped[] = {{"stepId", &kId, true}, {"by", &kId, false}};
constexpr Shape step_skipped = object(kStepSkipped);
constexpr Field kTimerSet[] = {{"timerId", &kId, true}, {"at", &kTime, true}};
constexpr Shape timer_set = object(kTimerSet);
constexpr Field kTimerCleared[] = {{"timerId", &kId, true}};
constexpr Shape timer_cleared = object(kTimerCleared);
// The node's record of an erasure (§3.7): values names the values erased,
// each by its position or bytes by their blob, and without it every value
// at or before the event is.
constexpr Shape kValueSeq = integer(1);
constexpr Field kValuePositionFields[] = {{"seq", &kValueSeq, true}, {"path", &kString, true}};
constexpr Shape kValuePosition = object(kValuePositionFields, "a ValuePosition, { seq, path }");
constexpr Field kBytesRefFields[] = {{"blob", &kBlobName, true}};
constexpr Shape kBytesRef = object(kBytesRefFields, "bytes by their blob, { blob }");
constexpr Variant kValueRefForms[] = {{"", &kValuePosition}, {"", &kBytesRef}};
constexpr Shape kValueRef = any_of(kValueRefForms, "a ValueRef, { seq, path } or { blob }");
constexpr Shape kValueRefs = array(&kValueRef, 1, shape::kSafe, "a non-empty array of ValueRef");
constexpr Field kValuesErased[] = {{"values", &kValueRefs, false}, {"principal", &kPrincipal, false}};
constexpr Shape values_erased = object(kValuesErased);

constexpr Field kSignalWait[] = {
    {"stepId", &kId, false}, {"signalName", &kString, true}, {"correlationId", &kString, false}};
constexpr Shape signal_awaited = object(kSignalWait);
constexpr Shape signal_abandoned = object(kSignalWait);
// The marker of a gate a run is parked at: two hashes, never a value.
constexpr Field kParkedFields[] = {{"directorHash", &kNonEmpty, true}, {"wentOnHash", &kNonEmpty, true}};
constexpr Shape kParked = object(kParkedFields);
constexpr Field kGateOpened[] = {{"gateId", &kId, true},       {"type", &kGateType, true}, {"stepId", &kId, false},
                                 {"call", &kToolCall, false},  {"request", &kAny, false},  {"reason", &kString, false},
                                 {"expiresAt", &kTime, false}, {"parked", &kParked, false}};
constexpr Shape gate_opened = object(kGateOpened);
constexpr Field kGateCleared[] = {{"gateId", &kId, true}};
constexpr Shape gate_cleared = object(kGateCleared);

constexpr Field kChildSpawned[] = {{"stepId", &kId, false},
                                   {"childRunId", &kId, true},
                                   {"directorRef", &kName, true},
                                   {"input", &kRef, true},
                                   {"directorHash", &kNonEmpty, false},
                                   {"pool", &kName, false},
                                   {"scheduleToStartMs", &kCount, false}};
constexpr Shape child_spawned = object(kChildSpawned);
// `input`: what the node pushes in the cancel's place to a child whose
// director declares the module.
constexpr Shape kInputKind = of(Kind::input_kind, "the kind of a module's input");
constexpr Field kCancelInputFields[] = {{"kind", &kInputKind, true}, {"data", &kAny, true}};
constexpr Shape kCancelInput = object(kCancelInputFields);
constexpr Field kChildCancelRequested[] = {{"childRunId", &kId, true}, {"input", &kCancelInput, false}};
constexpr Shape child_cancel_requested = object(kChildCancelRequested);
// `to` is `parent`, itself an id, or a child's run id.
constexpr Field kMessageSent[] = {{"messageId", &kNonEmpty, true}, {"to", &kId, true}, {"message", &kInbound, true}};
constexpr Shape message_sent = object(kMessageSent);

constexpr Field kTurnAppended[] = {{"turn", &kTurn, true}};
constexpr Shape turn_appended = object(kTurnAppended);
constexpr Shape kSeq = integer(1);
constexpr Field kTurnCompacted[] = {{"fromSeq", &kSeq, true},
                                    {"toSeq", &kSeq, true},
                                    {"summary", &kTurns, true},
                                    {"compactor", &kString, true},
                                    {"reason", &kString, true}};
constexpr Shape turn_compacted = object(kTurnCompacted);
constexpr Field kUsageRecorded[] = {{"usage", &kTokenUsage, true}, {"source", &kSourceRef, true}};
constexpr Shape usage_recorded = object(kUsageRecorded);
constexpr Field kCheckpoint[] = {{"message", &kString, true}};
constexpr Shape checkpoint = object(kCheckpoint);

constexpr Field kInputMessage[] = {{"inputId", &kNonEmpty, true},
                                   {"message", &kInbound, true},
                                   {"principal", &kPrincipal, false},
                                   {"sigs", &kSigs, false}};
constexpr Shape input_message = object(kInputMessage);
constexpr Field kInputSignal[] = {
    {"inputId", &kNonEmpty, true}, {"signalName", &kString, true},     {"signalId", &kId, true},
    {"payload", &kAny, true},      {"correlationId", &kString, false}, {"principal", &kPrincipal, false},
    {"sigs", &kSigs, false}};
constexpr Shape input_signal = object(kInputSignal);
constexpr Field kInputCancel[] = {{"inputId", &kNonEmpty, true},
                                  {"reason", &kString, true},
                                  {"origin", &kOrigin, true},
                                  {"principal", &kPrincipal, false},
                                  {"sigs", &kSigs, false}};
constexpr Shape input_cancel = object(kInputCancel);
constexpr Field kInputTimer[] = {{"inputId", &kNonEmpty, true}, {"timerId", &kId, true}};
constexpr Shape input_timer = object(kInputTimer);
constexpr Field kInputAnswer[] = {
    {"inputId", &kNonEmpty, true}, {"gateId", &kId, true}, {"answer", &kGateAnswer, true}};
constexpr Shape input_answer = object(kInputAnswer);
// A child's end, pushed by its node to its parent (§3.3).
constexpr Field kChildEndFields[] = {{"status", &kChildStatus, true},
                                     {"output", &kRef, false},
                                     {"error", &kFailure, false},
                                     {"usage", &kSourceUsages, false}};
constexpr Shape kChildEnd = object(kChildEndFields, "a ChildEnd");
constexpr Field kInputChildEnded[] = {
    {"inputId", &kNonEmpty, true}, {"childRunId", &kId, true}, {"end", &kChildEnd, true}};
constexpr Shape input_child_ended = object(kInputChildEnded);
constexpr Field kInputRefused[] = {{"inputId", &kNonEmpty, true},
                                   {"kind", &kString, true},
                                   {"code", &kString, true},
                                   {"rule", &kString, false},
                                   {"message", &kString, true}};
constexpr Shape input_refused = object(kInputRefused);

constexpr Field kModuleDecision[] = {{"data", &kAny, true}};
constexpr Shape module_decision = object(kModuleDecision);
constexpr Field kModuleIntent[] = {{"intentId", &kId, true}, {"key", &kNonEmpty, false}, {"input", &kAny, true}};
constexpr Shape module_intent = object(kModuleIntent);
constexpr Shape kAnyResult = shape::result(&kAny);
constexpr Field kModuleOutcome[] = {{"intentId", &kId, true}, {"result", &kAnyResult, true}};
constexpr Shape module_outcome = object(kModuleOutcome);
constexpr Field kModuleInput[] = {
    {"inputId", &kNonEmpty, true}, {"principal", &kPrincipal, false}, {"sigs", &kSigs, false}, {"data", &kAny, true}};
constexpr Shape module_input = object(kModuleInput);

}  // namespace data

namespace op {

constexpr Field kInferenceIssued[] = {{"source", &kSourceRef, true},
                                      {"conversation", &kConversation, false},
                                      {"turns", &kTurns, false},
                                      {"tools", &kToolDefinitions, true},
                                      {"options", &kOptions, false}};
constexpr Shape inference_complete_issued = object(kInferenceIssued);
constexpr Field kInferenceOutput[] = {{"turn", &kTurn, true},
                                      {"usage", &kTokenUsage, true},
                                      {"stopReason", &kStopReason, true},
                                      {"served", &kSourceRef, false}};
constexpr Shape inference_complete_output = object(kInferenceOutput);

constexpr Field kToolsRunIssued[] = {{"call", &kToolCall, true}, {"grants", &kGrantRefs, true}};
constexpr Shape tools_run_issued = object(kToolsRunIssued);
constexpr Field kToolsRunOutput[] = {{"result", &kToolResult, true}};
constexpr Shape tools_run_output = object(kToolsRunOutput);
constexpr Shape tools_list_issued = object({});
constexpr Field kToolsListOutput[] = {{"tools", &kToolDefinitions, true}};
constexpr Shape tools_list_output = object(kToolsListOutput);

constexpr Field kSendIssued[] = {{"message", &kOutbound, true}};
constexpr Shape messaging_send_issued = object(kSendIssued);
constexpr Field kSendOutput[] = {{"receipt", &kReceipt, true}};
constexpr Shape messaging_send_output = object(kSendOutput);

constexpr Field kAccessIssued[] = {{"agent", &kString, true},
                                   {"action", &kString, true},
                                   {"resource", &kString, true},
                                   {"context", &kOpenObject, false}};
constexpr Shape access_decide_issued = object(kAccessIssued);
constexpr Field kAccessOutput[] = {{"decision", &kAccessDecision, true},
                                   {"matched", &kGrantRefs, false},
                                   {"reason", &kString, false},
                                   {"request", &kAny, false}};
constexpr Shape access_decide_output = object(kAccessOutput);

constexpr Field kResolveIssued[] = {{"handle", &kId, true}, {"agent", &kString, true}};
constexpr Shape secrets_resolve_issued = object(kResolveIssued);
constexpr Field kResolveOutput[] = {{"credentialId", &kString, true}, {"version", &kString, true}};
constexpr Shape secrets_resolve_output = object(kResolveOutput);
constexpr Field kSealIssued[] = {{"credentialId", &kString, true},
                                 {"version", &kString, true},
                                 {"recipientPublicKey", &kString, true},
                                 {"agent", &kString, true}};
constexpr Shape secrets_seal_issued = object(kSealIssued);
constexpr Field kSealOutput[] = {{"envelope", &kString, true}, {"envelopeHash", &kString, true}};
constexpr Shape secrets_seal_output = object(kSealOutput);
constexpr Field kSealRecorded[] = {{"envelopeHash", &kString, true}};
constexpr Shape secrets_seal_recorded = object(kSealRecorded);

constexpr Field kStartIssued[] = {{"spec", &kSidecarSpec, true}};
constexpr Shape isolation_start_issued = object(kStartIssued);
constexpr Field kStartOutput[] = {{"sidecarId", &kId, true}, {"publicKey", &kString, true}};
constexpr Shape isolation_start_output = object(kStartOutput);
constexpr Field kDeliverIssued[] = {
    {"sidecarId", &kId, true}, {"envelopeHash", &kString, true}, {"name", &kNonEmpty, true}};
constexpr Shape isolation_deliver_issued = object(kDeliverIssued);
constexpr Field kDeliverOutput[] = {{"envelopeHash", &kString, true}};
constexpr Shape isolation_deliver_output = object(kDeliverOutput);
constexpr Field kCallIssued[] = {{"sidecarId", &kId, true}, {"call", &kToolCall, true}, {"grants", &kGrantRefs, true}};
constexpr Shape isolation_call_issued = object(kCallIssued);
constexpr Shape isolation_call_output = object(kToolsRunOutput);
constexpr Field kStopIssued[] = {{"sidecarId", &kId, true}};
constexpr Shape isolation_stop_issued = object(kStopIssued);
constexpr Shape isolation_stop_output = object({});

}  // namespace op

}  // namespace corbits::shapes
