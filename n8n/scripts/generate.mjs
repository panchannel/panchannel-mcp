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

import {
	AMERICAN,
	CAPITALS,
	CUSTOM_TOOLS,
	FIELDS,
	HELPERS,
	HIDDEN,
	RESOURCES,
} from './actions.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'nodes/PanChannel/actions.generated.ts');
const args = process.argv.slice(2);
const check = args.includes('--check');
const source = args.find((arg) => !arg.startsWith('--')) ?? join(ROOT, '../tests/tools.json');

const DYNAMIC =
	'Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>';
// Names n8n or this node already uses for its own parameters.
const RESERVED = ['resource', 'operation', 'returnAll', 'additionalFields', 'updateFields'];
const SMALL = new Set([
	'a',
	'an',
	'and',
	'as',
	'by',
	'for',
	'from',
	'in',
	'of',
	'on',
	'or',
	'the',
	'to',
]);

const camel = (key) => key.replace(/_([a-z0-9])/g, (_, c) => c.toUpperCase());

/** American spelling for any text n8n shows. */
export function american(text) {
	let out = text;
	for (const [british, us] of AMERICAN) out = out.replaceAll(british, us);
	return out;
}

/** A field or option label in title case: "pip_size_percent" becomes "PiP Size Percent". */
function label(key) {
	return String(key)
		.split(/[_\s]+/)
		.filter(Boolean)
		.map((word, index) => {
			const lower = word.toLowerCase();
			if (CAPITALS[lower]) return CAPITALS[lower];
			if (index > 0 && SMALL.has(lower)) return lower;
			return lower.charAt(0).toUpperCase() + lower.slice(1);
		})
		.join(' ');
}

/** The tool list's help for a field, worded for n8n: no tool names, n8n's punctuation rules. */
function help(text, toolNames) {
	if (!text) return undefined;
	const named = (part) =>
		[...part.matchAll(/\b[a-z]+(?:_[a-z0-9]+)+\b/g)].some((m) => toolNames.has(m[0]));
	let out = american(text)
		.replace(/`/g, '')
		.replace(/<([^>]+)>/g, '$1')
		.replace(/\s*\(from [^)]*\)/g, '')
		.replace(
			/,?\s*from (?:[a-z]+(?:_[a-z0-9]+)+)(?: or [a-z]+(?:_[a-z0-9]+)+)?(?: \/ the schedule document)?/g,
			'',
		)
		.replace(/\bids\b/g, 'IDs')
		.replace(/\bid\b/g, 'ID')
		.replace(/\burl\b/gi, 'URL')
		.replace(/\bjson\b/gi, 'JSON');
	const sentences = out
		.split(/(?<=\.)\s+/)
		.map((sentence) => sentence.trim())
		.filter((sentence) => sentence && !named(sentence));
	if (!sentences.length) return undefined;
	out = sentences.join(' ');
	out = out.charAt(0).toUpperCase() + out.slice(1);
	if (sentences.length === 1) return out.replace(/\.$/, '');
	return out.endsWith('.') ? out : `${out}.`;
}

function resolve(spec, defs) {
	if (spec.$ref) return resolve(defs[spec.$ref.split('/').pop()], defs);
	if (spec.type || spec.enum) return spec;
	const real = (spec.anyOf ?? []).filter((option) => option.type !== 'null');
	if (real.length !== 1) throw new Error(`Can't read the type of ${JSON.stringify(spec)}`);
	const inner = resolve(real[0], defs);
	return { ...inner, description: spec.description ?? inner.description, default: spec.default };
}

function kindOf(key, spec, words) {
	if (words.channel) return 'channel';
	if (words.binary) return 'binary';
	if (spec.enum) return 'options';
	if (spec.type === 'string') return spec.format === 'date-time' ? 'dateTime' : 'string';
	if (spec.type === 'integer' || spec.type === 'number') return 'number';
	if (spec.type === 'boolean') return 'boolean';
	if (spec.type === 'array' && spec.items?.type === 'string') return 'list';
	if (spec.type === 'array' || spec.type === 'object') return 'json';
	throw new Error(`No n8n type for ${key}: ${JSON.stringify(spec)}`);
}

function property(key, spec, kind, required, words, toolNames) {
	const name = words.param ?? camel(key);
	if (kind === 'channel') {
		return {
			displayName: 'Channel Name or ID',
			name,
			type: 'options',
			typeOptions: { loadOptionsMethod: 'getChannels' },
			...(required ? { required: true } : {}),
			default: '',
			description: DYNAMIC,
		};
	}
	if (kind === 'binary') {
		return {
			displayName: 'Input Binary Field',
			name,
			type: 'string',
			...(required ? { required: true } : {}),
			default: 'data',
			hint: 'The name of the input binary field containing the file to send',
		};
	}
	const base = {
		displayName: american(words.displayName ?? label(key)),
		name,
		type: { list: 'string' }[kind] ?? kind,
		...(required ? { required: true } : {}),
	};
	if (kind === 'options') {
		const names = words.options ?? {};
		base.options = spec.enum
			.map((value) => ({ name: names[value] ?? label(value), value }))
			.sort((a, b) => a.name.localeCompare(b.name));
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
	if (key === 'email') base.placeholder = 'name@email.com';
	if (/password|secret|passphrase|private_key|header_value/.test(key)) {
		base.typeOptions = { ...(base.typeOptions ?? {}), password: true };
	}
	const description = words.description
		? american(words.description)
		: help(spec.description, toolNames);
	if (description && description !== base.displayName) base.description = description;
	if (kind === 'boolean' && !base.description?.startsWith('Whether')) {
		throw new Error(`Add a description starting "Whether" for the yes/no field ${key}`);
	}
	if (RESERVED.includes(name)) throw new Error(`${key} would take n8n's own name ${name}`);
	return base;
}

function operation(resource, op, byName, toolNames) {
	const tool = byName.get(op.tool);
	if (!tool) throw new Error(`The tool list has no ${op.tool}`);
	const schema = tool.input_schema ?? {};
	const defs = schema.$defs ?? {};
	const pathParams = new Set(tool.path_params ?? []);
	const queryParams = new Set(tool.query_params ?? []);
	const bodyType = tool.body?.type ?? null;
	let properties = schema.properties ?? {};
	let required = new Set(schema.required ?? []);
	let bodyFields = new Set(tool.body?.fields ?? []);
	if (tool.body?.nested) {
		// The body is one object: its own fields are the operation's body fields.
		const inner = resolve(properties.body, defs);
		properties = { ...properties, ...inner.properties };
		delete properties.body;
		required = new Set([...required, ...(inner.required ?? [])].filter((key) => key !== 'body'));
		bodyFields = new Set(Object.keys(inner.properties ?? {}));
	}
	const show = { resource: [resource.value], operation: [op.value] };
	const collection = op.optional ?? 'additionalFields';
	const ownLimit = 'limit' in properties;
	const many = op.value === 'getAll' || /^(list|search)_/.test(tool.name);
	const paged = queryParams.has('page') && queryParams.has('page_size');
	const top = [];
	const extra = [];
	const fields = [];

	for (const key of Object.keys(properties).sort()) {
		if (HIDDEN.includes(key)) continue;
		const words = { ...(FIELDS[key] ?? {}), ...(op.fields?.[key] ?? {}) };
		const spec = resolve(properties[key], defs);
		const kind = kindOf(key, spec, words);
		const where = pathParams.has(key)
			? 'path'
			: queryParams.has(key)
				? 'query'
				: bodyFields.has(key)
					? 'body'
					: null;
		if (!where) throw new Error(`${op.tool} has ${key} in no path, query or body`);
		const isTop = required.has(key) || where === 'path' || (op.promote ?? []).includes(key);
		const prop = property(key, spec, kind, required.has(key) || where === 'path', words, toolNames);
		if (isTop) top.push({ ...prop, displayOptions: { show } });
		else extra.push(prop);
		fields.push({ param: prop.name, field: key, in: where, kind, top: isTop });
	}

	const list = [...top];
	if (many && !ownLimit) {
		list.push(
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
		list.push({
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
		body: bodyType,
		fields,
		many: many ? (ownLimit ? 'rows' : 'limit') : false,
		paged,
		collection,
	};
	return { properties: list, route };
}

function build(list) {
	const byName = new Map(list.tools.map((tool) => [tool.name, tool]));
	const toolNames = new Set(byName.keys());
	const covered = new Set([
		...CUSTOM_TOOLS,
		...RESOURCES.flatMap((resource) => resource.operations.map((op) => op.tool).filter(Boolean)),
	]);
	const missing = [...toolNames].filter((name) => !covered.has(name));
	if (missing.length)
		throw new Error(`Put these tools in scripts/actions.mjs: ${missing.join(', ')}`);
	const resources = [...RESOURCES].sort((a, b) => a.name.localeCompare(b.name));
	const resourceProperty = {
		displayName: 'Resource',
		name: 'resource',
		type: 'options',
		noDataExpression: true,
		options: resources.map(({ name, value }) => ({ name, value })),
		default: 'channel',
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
				name: american(name),
				value,
				description: american(description),
				action: american(action),
			})),
			default: ops.find((op) => op.value === 'get')?.value ?? ops[0].value,
		});
		for (const op of ops) {
			if (op.custom) continue;
			const made = operation(resource, op, byName, toolNames);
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
