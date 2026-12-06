import { Redacted, Schema } from "effect";

/** Configuration is missing or invalid (no token, bad ORBIT_URL). Never carries the token. */
export class OrbitConfigError extends Schema.TaggedError<
	OrbitConfigError,
	{ readonly brand: unique symbol }
>()("OrbitConfigError", { message: Schema.String }) {}

/** Orbit rejected the token (HTTP 401/403). `hint` says what to check. */
export class OrbitAuthError extends Schema.TaggedError<
	OrbitAuthError,
	{ readonly brand: unique symbol }
>()("OrbitAuthError", {
	status: Schema.Finite,
	scope: Schema.optionalKey(Schema.String),
	hint: Schema.String,
	message: Schema.String,
}) {}

/** Non-auth HTTP failure, transport failure or timeout. */
export class OrbitHttpError extends Schema.TaggedError<
	OrbitHttpError,
	{ readonly brand: unique symbol }
>()("OrbitHttpError", {
	status: Schema.optionalKey(Schema.Finite),
	message: Schema.String,
}) {}

/** JSON-RPC `error` envelope from Orbit. */
export class OrbitRpcError extends Schema.TaggedError<
	OrbitRpcError,
	{ readonly brand: unique symbol }
>()("OrbitRpcError", { code: Schema.Finite, message: Schema.String }) {}

/** Tool-level failure: `tools/call` answered with `isError: true`. */
export class OrbitToolError extends Schema.TaggedError<
	OrbitToolError,
	{ readonly brand: unique symbol }
>()("OrbitToolError", { op: Schema.String, message: Schema.String }) {}

/** Arguments do not match the op's declared parameters. Raised before any request. */
export class OrbitInputError extends Schema.TaggedError<
	OrbitInputError,
	{ readonly brand: unique symbol }
>()("OrbitInputError", { message: Schema.String }) {}

export type OrbitError =
	| OrbitConfigError
	| OrbitAuthError
	| OrbitHttpError
	| OrbitRpcError
	| OrbitToolError
	| OrbitInputError;

/** Replaces every occurrence of a secret in text, so error messages can never echo it. */
export const redact = (
	text: string,
	secret: string | Redacted.Redacted<string> | undefined,
): string => {
	const plain =
		secret === undefined || typeof secret === "string" ? secret : Redacted.value(secret);
	return plain === undefined || plain === "" ? text : text.split(plain).join("[redacted]");
};
