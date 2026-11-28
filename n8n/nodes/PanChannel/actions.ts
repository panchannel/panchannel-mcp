import type { IDataObject, IExecuteFunctions } from 'n8n-workflow';
import { NodeOperationError } from 'n8n-workflow';

import { callTool } from './transport';
import type { FieldKind, FieldRoute, Route } from './types';

/** A list field: a JSON array, or values separated by commas or new lines. */
export function parseList(value: unknown): string[] {
	if (Array.isArray(value)) return value.map(String);
	const text = String(value ?? '').trim();
	if (!text) return [];
	if (text.startsWith('[')) {
		const parsed = JSON.parse(text);
		if (!Array.isArray(parsed)) throw new Error('Expected a JSON array');
		return parsed.map(String);
	}
	return text
		.split(/[,\n]/)
		.map((part) => part.trim())
		.filter(Boolean);
}

/** A parameter's value as the API wants it. */
export function convert(kind: FieldKind, value: unknown): unknown {
	switch (kind) {
		case 'list':
			return parseList(value);
		case 'json':
			return typeof value === 'string' ? (value.trim() ? JSON.parse(value) : undefined) : value;
		case 'number':
			return typeof value === 'number' ? value : Number(value);
		case 'boolean':
			return Boolean(value);
		case 'dateTime':
			return value ? new Date(String(value)).toISOString() : undefined;
		default:
			return value;
	}
}

export interface Call {
	path: Record<string, string>;
	qs: IDataObject;
	body: IDataObject;
}

/** Sort the given values into the path, the query and the body. Empty optional values are left out. */
export function placeValues(
	fields: FieldRoute[],
	read: (field: FieldRoute) => unknown,
	organization: string,
): Call {
	const call: Call = { path: { customer_id: organization }, qs: {}, body: {} };
	for (const field of fields) {
		const raw = read(field);
		if (raw === undefined || (!field.top && raw === '')) continue;
		const value = convert(field.kind, raw);
		if (value === undefined) continue;
		if (field.in === 'path') call.path[field.key] = String(value);
		else if (field.in === 'query') call.qs[field.key] = value as IDataObject[keyof IDataObject];
		else call.body[field.key] = value as IDataObject[keyof IDataObject];
	}
	return call;
}

/** Rows of a list answer: the answer itself, or its items. */
export function rowsOf(answer: unknown): IDataObject[] {
	if (Array.isArray(answer)) return answer as IDataObject[];
	const items = (answer as { items?: unknown } | null)?.items;
	return Array.isArray(items) ? (items as IDataObject[]) : [];
}

const PAGE_SIZE = 100;

/** Run one generated operation for one input item. */
export async function runRoute(
	this: IExecuteFunctions,
	route: Route,
	index: number,
	organization: string,
): Promise<IDataObject | IDataObject[]> {
	const optional = this.getNodeParameter(route.collection, index, {}) as IDataObject;
	let call: Call;
	try {
		call = placeValues(
			route.fields,
			(field) =>
				field.top ? this.getNodeParameter(field.param, index, '') : optional[field.param],
			organization,
		);
	} catch (error) {
		throw new NodeOperationError(this.getNode(), error as Error, { itemIndex: index });
	}
	const body = route.method === 'GET' || route.method === 'DELETE' ? undefined : call.body;

	if (!route.many) {
		const answer = await callTool.call(this, route, call.path, { qs: call.qs, body });
		return answer === undefined || answer === null || answer === ''
			? { success: true }
			: (answer as IDataObject);
	}

	const returnAll = this.getNodeParameter('returnAll', index, false) as boolean;
	const limit = returnAll ? Infinity : (this.getNodeParameter('limit', index, 50) as number);
	if (!route.paged) {
		const answer = await callTool.call(this, route, call.path, { qs: call.qs, body });
		return rowsOf(answer).slice(0, limit);
	}
	const rows: IDataObject[] = [];
	const pageSize = returnAll ? PAGE_SIZE : Math.min(PAGE_SIZE, limit);
	for (let page = 1; rows.length < limit; page++) {
		const answer = await callTool.call(this, route, call.path, {
			qs: { ...call.qs, page, page_size: pageSize },
			body,
		});
		const found = rowsOf(answer);
		rows.push(...found);
		const pages = Number((answer as { pages?: unknown })?.pages ?? page);
		if (!found.length || page >= pages) break;
	}
	return rows.slice(0, limit);
}
