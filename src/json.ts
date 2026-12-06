import { Schema } from "effect";

/** An environment for the token lookup: the process environment, or values parsed from a .env. */
export type Env = Readonly<Record<string, string | undefined>>;

/** Narrows an unknown value to a plain object. */
export const isRecord = Schema.is(Schema.Record(Schema.String, Schema.Unknown));

/** Parses JSON text; undefined when the text is not JSON. */
export const parseJson = (text: string): unknown => {
	try {
		return JSON.parse(text);
	} catch {
		return undefined;
	}
};
