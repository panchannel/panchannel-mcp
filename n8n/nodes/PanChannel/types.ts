import type { IHttpRequestMethods } from 'n8n-workflow';

export type FieldKind =
	| 'binary'
	| 'boolean'
	| 'channel'
	| 'dateTime'
	| 'json'
	| 'list'
	| 'number'
	| 'options'
	| 'string';

/** Where one node parameter goes in the API call. */
export interface FieldRoute {
	/** The n8n parameter name. */
	param: string;
	/** The field's name in the API. */
	field: string;
	in: 'body' | 'path' | 'query';
	kind: FieldKind;
	/** Shown on its own rather than in the collection of optional fields. */
	top: boolean;
}

/** One node operation: the API call it makes, from the tool list. */
export interface Route {
	tool: string;
	method: IHttpRequestMethods;
	path: string;
	/** How the body is sent: JSON, a multipart form with a file, or no body. */
	body: 'json' | 'multipart' | null;
	fields: FieldRoute[];
	/** A list: split into items, with Return All and Limit, or as the API's own limit gives it. */
	many: 'limit' | 'rows' | false;
	paged: boolean;
	/** The name of the collection holding the optional fields. */
	collection: string;
}

export interface ToolRoute {
	method: IHttpRequestMethods;
	path: string;
}
