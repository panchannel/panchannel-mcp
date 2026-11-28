// Writes nodes/PanChannel/actions.generated.ts from the PanChannel tool list, the same list the MCP
// server serves (tests/tools.json, refreshed from the API's GET /api/tools).
//
//   npm run generate            from ../tests/tools.json
//   npm run generate -- <file>  from another copy of the list
//   npm run generate -- --check fail if the generated file is out of date

import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import prettier from 'prettier';

import { FIELDS, HELPERS, HIDDEN, RESOURCES } from './actions.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'nodes/PanChannel/actions.generated.ts');
const args = process.argv.slice(2);
const check = args.includes('--check');
const source = args.find((arg) => !arg.startsWith('--')) ?? join(ROOT, '../tests/tools.json');

const DYNAMIC =
	'Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>';

const camel = (key) => key.replace(/_([a-z0-9])/g, (_, c) => c.toUpperCase());
const title = (word) => word.charAt(0).toUpperCase() + word.slice(1).replace(/_/g, ' ');

function resolve(spec) {
	if (spec.type || spec.enum || spec.$ref) return spec;
	const real = (spec.anyOf ?? []).filter((option) => option.type !== 'null');
	if (real.length !== 1) throw new Error(`Can't read the type of ${JSON.stringify(spec)}`);
	return { ...real[0], description: spec.description, default: spec.default };
}

function kindOf(key, spec) {
	if (FIELDS[key]?.channel) return 'channel';
	if (spec.enum) return 'options';
	if (spec.type === 'string') return spec.format === 'date-time' ? 'dateTime' : 'string';
	if (spec.type === 'integer' || spec.type === 'number') return 'number';
	if (spec.type === 'boolean') return 'boolean';
	if (spec.type === 'array' && spec.items?.type === 'string') return 'list';
	if (spec.type === 'array' || spec.type === 'object' || spec.$ref) return 'json';
	throw new Error(`No n8n type for ${key}: ${JSON.stringify(spec)}`);
}

function property(key, spec, kind, required) {
	const words = FIELDS[key];
	if (!words) throw new Error(`Add n8n wording for the field ${key} to scripts/actions.mjs`);
	if (kind === 'channel') {
		return {
			displayName: 'Channel Name or ID',
			name: camel(key),
			type: 'options',
			typeOptions: { loadOptionsMethod: 'getChannels' },
			...(required ? { required: true } : {}),
			default: '',
			description: DYNAMIC,
		};
	}
	const base = {
		displayName: words.displayName,
		name: camel(key),
		type: { list: 'string', channel: 'options' }[kind] ?? kind,
		...(required ? { required: true } : {}),
	};
	if (kind === 'options') {
		base.options = [...spec.enum].sort().map((value) => ({ name: title(String(value)), value }));
		base.default = spec.default ?? spec.enum[0];
	} else if (kind === 'boolean') {
		base.default = spec.default ?? false;
	} else if (kind === 'number') {
		base.default = spec.default ?? 0;
		if (spec.minimum !== undefined) base.typeOptions = { minValue: spec.minimum };
	} else if (kind === 'json') {
		base.default = words.default ?? (spec.type === 'object' ? '{}' : '[]');
	} else {
		base.default = spec.default ?? '';
	}
	if (words.placeholder) base.placeholder = words.placeholder;
	if (words.description) base.description = words.description;
	return base;
}

function operation(resource, op, byName) {
	const tool = byName.get(op.tool);
	if (!tool) throw new Error(`The tool list has no ${op.tool}`);
	const schema = tool.input_schema ?? {};
	const required = new Set(schema.required ?? []);
	const pathParams = new Set(tool.path_params ?? []);
	const queryParams = new Set(tool.query_params ?? []);
	const bodyFields = new Set(tool.body?.fields ?? []);
	const show = { resource: [resource.value], operation: [op.value] };
	const collection = op.optional ?? 'additionalFields';
	const top = [];
	const extra = [];
	const fields = [];

	for (const key of Object.keys(schema.properties ?? {}).sort()) {
		if (HIDDEN.includes(key)) continue;
		const spec = resolve(schema.properties[key]);
		const kind = kindOf(key, spec);
		const where = pathParams.has(key)
			? 'path'
			: queryParams.has(key)
				? 'query'
				: bodyFields.has(key)
					? 'body'
					: null;
		if (!where) throw new Error(`${op.tool} has ${key} in no path, query or body`);
		const isTop = required.has(key) || where === 'path' || (op.promote ?? []).includes(key);
		const prop = property(key, spec, kind, required.has(key) || where === 'path');
		if (isTop) top.push({ ...prop, displayOptions: { show } });
		else extra.push(prop);
		fields.push({ param: camel(key), key, in: where, kind, top: isTop });
	}

	const properties = [...top];
	if (op.many) {
		properties.push(
			{
				displayName: 'Return All',
				name: 'returnAll',
				type: 'boolean',
				default: false,
				description: 'Whether to return all results or only up to a given limit',
				displayOptions: { show },
			},
			{
				displayName: 'Limit',
				name: 'limit',
				type: 'number',
				typeOptions: { minValue: 1 },
				default: 50,
				description: 'Max number of results to return',
				displayOptions: { show: { ...show, returnAll: [false] } },
			},
		);
	}
	if (extra.length) {
		properties.push({
			displayName: collection === 'updateFields' ? 'Update Fields' : 'Additional Fields',
			name: collection,
			type: 'collection',
			placeholder: 'Add Field',
			default: {},
			displayOptions: { show },
			options: extra.sort((a, b) => a.displayName.localeCompare(b.displayName)),
		});
	}
	const route = {
		tool: tool.name,
		method: tool.method,
		path: tool.path,
		fields,
		many: Boolean(op.many),
		paged: Boolean(op.paged),
		collection,
	};
	return { properties, route };
}

function build(list) {
	const byName = new Map(list.tools.map((tool) => [tool.name, tool]));
	const resources = [...RESOURCES].sort((a, b) => a.name.localeCompare(b.name));
	const resourceProperty = {
		displayName: 'Resource',
		name: 'resource',
		type: 'options',
		noDataExpression: true,
		options: resources.map(({ name, value }) => ({ name, value })),
		default: resources[0].value,
	};
	const operations = [];
	const fields = [];
	const routes = {};
	for (const resource of resources) {
		const ops = [...resource.operations].sort((a, b) => a.name.localeCompare(b.name));
		operations.push({
			displayName: 'Operation',
			name: 'operation',
			type: 'options',
			noDataExpression: true,
			displayOptions: { show: { resource: [resource.value] } },
			options: ops.map(({ name, value, action, description }) => ({
				name,
				value,
				description,
				action,
			})),
			default: ops.find((op) => op.value === 'get')?.value ?? ops[0].value,
		});
		for (const op of ops) {
			if (op.custom) continue;
			const made = operation(resource, op, byName);
			fields.push(...made.properties);
			routes[`${resource.value}:${op.value}`] = made.route;
		}
	}
	const helpers = {};
	for (const name of [...HELPERS].sort()) {
		const tool = byName.get(name);
		if (!tool) throw new Error(`The tool list has no ${name}`);
		helpers[name] = { method: tool.method, path: tool.path };
	}
	const json = (value) => JSON.stringify(value, null, '\t');
	return [
		'// Generated by scripts/generate.mjs from the PanChannel tool list. Run `npm run generate` after',
		'// the list changes. Do not edit by hand.',
		'',
		"import type { INodeProperties } from 'n8n-workflow';",
		'',
		"import type { Route, ToolRoute } from './types';",
		'',
		`export const toolListVersion = ${json(list.version ?? '')};`,
		'',
		`export const resourceProperty: INodeProperties = ${json(resourceProperty)};`,
		'',
		`export const operationProperties: INodeProperties[] = ${json(operations)};`,
		'',
		`export const fieldProperties: INodeProperties[] = ${json(fields)};`,
		'',
		`export const routes: Record<string, Route> = ${json(routes)};`,
		'',
		`export const tools: Record<string, ToolRoute> = ${json(helpers)};`,
		'',
	].join('\n');
}

const list = JSON.parse(readFileSync(source, 'utf8'));
const options = (await prettier.resolveConfig(OUT)) ?? {};
const text = await prettier.format(build(list), { ...options, parser: 'typescript' });
if (check) {
	let current = '';
	try {
		current = readFileSync(OUT, 'utf8');
	} catch {
		current = '';
	}
	if (current !== text) {
		console.error('nodes/PanChannel/actions.generated.ts is out of date. Run npm run generate.');
		process.exit(1);
	}
	console.log('actions.generated.ts matches the tool list.');
} else {
	writeFileSync(OUT, text);
	console.log(`Wrote nodes/PanChannel/actions.generated.ts from ${source}`);
}
