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
	/** File fields: the API's field name and the input binary field holding the file. */
	files: Record<string, string>;
}

/** Sort the given values into the path, the query and the body. Empty optional values are left out. */
export function placeValues(
	fields: FieldRoute[],
	read: (field: FieldRoute) => unknown,
	organization: string,
): Call {
	const call: Call = { path: { customer_id: organization }, qs: {}, body: {}, files: {} };
	for (const field of fields) {
		const raw = read(field);
		if (raw === undefined || (!field.top && raw === '')) continue;
		if (field.kind === 'binary') {
			call.files[field.field] = String(raw);
			continue;
		}
		const value = convert(field.kind, raw);
		if (value === undefined) continue;
		if (field.in === 'path') call.path[field.field] = String(value);
		else if (field.in === 'query') call.qs[field.field] = value as IDataObject[keyof IDataObject];
		else call.body[field.field] = value as IDataObject[keyof IDataObject];
	}
	return call;
}

/** Rows of a list answer: the answer itself, its items, or its one list (such as changes). */
export function rowsOf(answer: unknown): IDataObject[] {
	if (Array.isArray(answer)) return answer as IDataObject[];
	if (!answer || typeof answer !== 'object') return [];
	const page = answer as Record<string, unknown>;
	if (Array.isArray(page.items)) return page.items as IDataObject[];
	const lists = Object.values(page).filter(Array.isArray);
	return lists.length === 1 ? (lists[0] as IDataObject[]) : [];
}

/** A form for a route that takes a file: each file from its input binary field, the rest as text. */
async function form(this: IExecuteFunctions, call: Call, index: number): Promise<FormData> {
	const data = new FormData();
	for (const [key, property] of Object.entries(call.files)) {
		const binary = this.helpers.assertBinaryData(index, property);
		const file = await this.helpers.getBinaryDataBuffer(index, property);
		const type = binary.mimeType || 'application/octet-stream';
		data.append(key, new Blob([new Uint8Array(file)], { type }), binary.fileName || key);
	}
	for (const [key, value] of Object.entries(call.body)) {
		data.append(key, typeof value === 'object' ? JSON.stringify(value) : String(value));
	}
	return data;
}

const PAGE_SIZE = 100;

/** n8n items are objects: a plain value in a list becomes {value}. */
export function asObject(row: unknown): IDataObject {
	return row !== null && typeof row === 'object' && !Array.isArray(row)
		? (row as IDataObject)
		: { value: row as IDataObject[keyof IDataObject] };
}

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
	const body =
		route.body === 'multipart'
			? await form.call(this, call, index)
			: route.method === 'GET' || route.method === 'DELETE'
				? undefined
				: call.body;

	if (!route.many) {
		const answer = await callTool.call(this, route, call.path, { qs: call.qs, body });
		if (answer === undefined || answer === null || answer === '') return { success: true };
		if (Array.isArray(answer)) return answer.map(asObject);
		return typeof answer === 'object' ? (answer as IDataObject) : { data: answer };
	}

	const returnAll =
		route.many === 'rows' || (this.getNodeParameter('returnAll', index, false) as boolean);
	const limit = returnAll ? Infinity : (this.getNodeParameter('limit', index, 50) as number);
	if (!route.paged) {
		const answer = await callTool.call(this, route, call.path, { qs: call.qs, body });
		return rowsOf(answer).slice(0, limit).map(asObject);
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
		const { pages, total } = (answer ?? {}) as { pages?: number; total?: number };
		const last =
			found.length < pageSize ||
			(typeof total === 'number' && rows.length >= total) ||
			(typeof pages === 'number' && page >= pages);
		if (last) break;
	}
	return rows.slice(0, limit).map(asObject);
}
