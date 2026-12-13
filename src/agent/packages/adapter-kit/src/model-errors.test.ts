import { describe, expect, it } from "vitest";
import { isRetryableProviderUnavailable, isTransientModelError } from "./model-errors.js";

describe("transient model errors", () => {
  it.each([
    [
      "in-stream overload",
      "Codex error: Our servers are currently overloaded. Please try again later.",
    ],
    ["overloaded status", "529 overloaded_error: Overloaded"],
    ["concurrency limit wrapped as auth", 'authentication failed (status:503): {"error":"Too many concurrent requests"}'],
    [
      "provider concurrency limit",
      "ResourceExhausted: Worker local total request limit reached (16/16)",
    ],
    [
      "rate limit",
      "429 rate_limit_error: Number of request tokens has exceeded your per-minute rate limit",
    ],
    [
      "per-minute quota",
      { status: 429, message: "Quota exceeded for quota metric 'requests' per minute" },
    ],
    ...[
      "You have hit your usage limit for requests per minute; retry after 1 second.",
      "You have hit your usage limit for tokens per minute.",
      "You have hit your usage limit per-second.",
      "Rate limit per second.",
      "Usage limit: requests-per-minute.",
      "Usage limit: tokens-per-minute.",
      "Usage limit: RPM.",
      "Usage limit: TPM.",
      "Usage limit; retry-after: 1 second.",
    ].map((message): [string, unknown] => [message, { status: 429, message }]),
    ["service unavailable", { status: 503, message: "service unavailable" }],
    [
      "gateway reports a malformed upstream reply",
      '400 {"type":"error","error":{"type":"api_error","message":"Upstream request failed: [api_error] Upstream response was not valid JSON"}}',
    ],
    ["bad gateway", new Error("502 Bad Gateway")],
    ["empty truncated stream", new Error("Stream ended without finish_reason")],
    ["dropped fetch body", new TypeError("terminated")],
    ["provider network stop", new Error("Provider finish_reason: network_error")],
    ["fetch failure", new TypeError("fetch failed")],
    ["SDK connection failure", new Error("Connection error.")],
    ["SDK connection timeout", new Error("Request timed out.")],
    ["connection reset", new Error("read ECONNRESET")],
    ["socket hang up", new Error("socket hang up")],
    ["closed websocket", "WebSocket closed 1006"],
    ["idle stream", "Codex stream idle timeout"],
  ])("treats %s as transient", (_label, error) => {
    expect(isTransientModelError(error)).toBe(true);
  });

  it.each([
    ["usage limit", "You have hit your ChatGPT usage limit (plus plan). Try again in ~158 min."],
    [
      "exhausted quota",
      {
        status: 429,
        message: "You exceeded your current quota, please check your plan and billing details.",
        code: "insufficient_quota",
      },
    ],
    ["billing", { status: 402, message: "provider quota exhausted" }],
    ["auth rejection even with concurrency text", 'authentication failed (status:401): {"error":"Too many concurrent requests"}'],
    ["payment required", '402: {"message":"This request requires more credits.","code":402}'],
    ["credit balance", "Your credit balance is too low to access the API."],
    ...[
      "You have hit your ChatGPT usage limit.",
      "insufficient_quota",
      "You exceeded your current quota.",
      "Quota exhausted.",
      "Billing limit reached.",
      "Payment required.",
      "Out of budget.",
      "You've reached your monthly usage limit; retry after 1 second.",
    ].map((message): [string, unknown] => [message, { status: 429, message }]),
    ["invalid key", { status: 401, message: "invalid_api_key: Incorrect API key provided" }],
    ["forbidden", "403 Forbidden"],
    ["context overflow", "context_length_exceeded: maximum context length is 128000 tokens"],
    ["bad request", { status: 400, message: "Unsupported parameter: temperature" }],
    ["gateway upstream refusal", { status: 400, message: "Upstream request failed: invalid API key" }],
    ["auth failure mentioning a connection error", { status: 401, message: "Connection error." }],
    ["cancellation", new Error("Request was aborted")],
    ["unknown", new Error("Model stream ended without a terminal event")],
    [
      "a key that is not a valid header value",
      new TypeError(
        'Headers.append: "example key\nclient = Client(timeout=30, rate_limit=1)" is an invalid header value.',
      ),
    ],
  ])("treats %s as permanent", (_label, error) => {
    expect(isTransientModelError(error)).toBe(false);
  });

  it.each([
    "You've reached your 5-hour usage limit.",
    "You’ve reached your 5-hour usage limit.",
    "You've reached your weekly (7-day) usage limit.",
    "You've reached your monthly usage limit.",
    "You've reached your usage limit for this billing cycle.",
  ])("treats the exhausted usage window as permanent: %s", (message) => {
    expect(isTransientModelError({ status: 403, type: "permission_error", message })).toBe(false);
  });
});

describe("provider availability classification", () => {
  it.each([
    ["dropped fetch body", new TypeError("terminated"), true],
    [
      "Codex overload",
      new Error("Codex error: Our servers are currently overloaded. Please try again later."),
      true,
    ],
    [
      "HTTP 400 before retry text",
      { status: 400, message: "429 rate limit; Retry-After 3301s" },
      false,
    ],
    [
      "HTTP 401 before retry text",
      { statusCode: 401, message: "429 rate limit; Retry-After 3301s" },
      false,
    ],
    [
      "HTTP 403 before retry text",
      { httpStatus: 403, message: "429 rate limit; Retry-After 3301s" },
      false,
    ],
    [
      "unprocessable input before retry text",
      { status: 422, message: "The request cannot be processed; 429 rate limit" },
      false,
    ],
    [
      "cancellation",
      new Error("user cancelled request; retry after 3301 seconds; 429 rate limit"),
      false,
    ],
    [
      "consent refusal",
      new Error("user declined consent; retry after 3301 seconds; 429 rate limit"),
      false,
    ],
    [
      "Kimi 403 5-hour usage limit",
      {
        status: 403,
        type: "permission_error",
        message:
          "You've reached your 5-hour usage limit. Your quota will reset when the current 5-hour window ends.",
      },
      true,
    ],
    [
      "Kimi 403 5-hour usage limit, curly apostrophe",
      {
        status: 403,
        type: "permission_error",
        message: "You\u2019ve reached your 5-hour usage limit.",
      },
      true,
    ],
    [
      "Kimi 403 weekly usage limit",
      {
        status: 403,
        type: "permission_error",
        message: "You've reached your weekly (7-day) usage limit.",
      },
      true,
    ],
    [
      "Kimi 403 monthly usage limit",
      {
        status: 403,
        type: "permission_error",
        message: "You've reached your monthly usage limit.",
      },
      true,
    ],
    [
      "Kimi 403 billing-cycle usage limit",
      {
        status: 403,
        type: "permission_error",
        message: "You've reached your usage limit for this billing cycle.",
      },
      true,
    ],
    [
      "HTTP 401 with nested Kimi 403 usage limit",
      {
        status: 401,
        cause: { status: 403, message: "You've reached your monthly usage limit." },
      },
      false,
    ],
    [
      "Kimi 403 monthly usage limit not reached",
      {
        status: 403,
        message: "You have not reached your monthly usage limit; access denied",
      },
      false,
    ],
    [
      "Kimi 401",
      {
        status: 401,
        type: "invalid_authentication_error",
        message: "The API Key appears to be invalid or may have expired.",
      },
      false,
    ],
    [
      "Kimi 403 concurrent request limit",
      {
        status: 403,
        message:
          "You've reached your concurrent request limit. Please wait for your ongoing requests to finish and try again.",
      },
      false,
    ],
    [
      "generic 403 permission_error",
      { status: 403, type: "permission_error", message: "permission denied" },
      false,
    ],
    [
      "ChatGPT usage limit",
      new Error("You have hit your ChatGPT usage limit (plus plan). Try again in ~158 min."),
      true,
    ],
    ["ChatGPT usage limit without a plan", "You have hit your ChatGPT usage limit.", true],
    [
      "HTTP 401 with ChatGPT usage limit text",
      { status: 401, message: "You have hit your ChatGPT usage limit." },
      false,
    ],
    [
      "OpenCode empty balance reported as 401",
      '401: {"type":"error","error":{"type":"CreditsError","message":"Insufficient balance. Manage your billing here: https://opencode.ai/workspace/x/billing"}}',
      true,
    ],
    [
      "401 rejected key that mentions credits elsewhere",
      { status: 401, message: "Invalid API key. Check your credits at the dashboard." },
      false,
    ],
    [
      "OpenCode Go used-up limit with an empty balance (402 labelled invalid_request_error)",
      '402: {"type":"invalid_request_error","message":"Your OpenCode Go limit is used up. Use balance is on, but the workspace balance is empty. An owner or admin can add balance at https://opencode.ai/console/wrk_X/billing?credits=1, or wait until the limit resets."}',
      true,
    ],
    [
      "402 invalid request that is not about balance",
      '402: {"type":"invalid_request_error","message":"The request body is malformed."}',
      false,
    ],
    ["quota exhaustion", { status: 402, message: "provider quota exhausted" }, true],
    ["insufficient balance", { status: 402, message: "Insufficient Balance" }, true],
    [
      "explicit balance error with generic request code",
      '402: {"message":"Insufficient Balance","type":"insufficient_balance_error","code":"invalid_request_error"}',
      true,
    ],
    [
      "authentication failure with a nested balance error",
      { status: 401, cause: { status: 402, type: "insufficient_balance_error" } },
      false,
    ],
    [
      "balance error with invalid parameters",
      { status: 402, type: "insufficient_balance_error", message: "Unsupported parameter" },
      false,
    ],
    [
      "payment status with an ordinary invalid request",
      { status: 402, code: "invalid_request_error", message: "Invalid tool schema" },
      false,
    ],
    ["plain status", new Error("503 provider unavailable"), true],
    ["HTTP server status", new Error("HTTP 500"), true],
    ["context overflow", new Error("context_length_exceeded; retry after 60s"), false],
    ["transient server failure", { status: 503, message: "service unavailable" }, true],
    [
      "bracketed out-of-credits status from a compatible provider",
      new Error("[openai-compatible-chat-1/deepseek/deepseek-v4.1-flash-1017] [402]: This API key's workspace (Default) is out of Antseed credits for this request. A workspace admin can add funds in the gateway console under Wallet & Funding, then retry."),
      true,
    ],
    ["bracketed invalid request", new Error("[openai-compatible-chat-1/model] [400]: Invalid tool schema"), false],
  ])("classifies %s", (_label, error, expected) => {
    expect(isRetryableProviderUnavailable(error)).toBe(expected);
  });
});
