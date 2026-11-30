import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { HELPERS, RESOURCES } from '../scripts/actions.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const generated = require('../dist/nodes/PanChannel/actions.generated.js');
const list = JSON.parse(readFileSync(join(ROOT, '../tests/tools.json'), 'utf8'));
const byName = new Map(list.tools.map((tool) => [tool.name, tool]));

test('the generated operations match the tool list the MCP server uses', () => {
	execFileSync(process.execPath, [join(ROOT, 'scripts/generate.mjs'), '--check'], {
		stdio: 'pipe',
	});
});

test('every operation and helper is a tool on the list, with its route', () => {
	for (const resource of RESOURCES) {
		for (const op of resource.operations) {
			if (op.custom) continue;
			const route = generated.routes[`${resource.value}:${op.value}`];
			const tool = byName.get(op.tool);
			assert.ok(tool, op.tool);
			assert.equal(route.method, tool.method);
			assert.equal(route.path, tool.path);
		}
	}
	for (const name of HELPERS) {
		assert.deepEqual(generated.tools[name], {
			method: byName.get(name).method,
			path: byName.get(name).path,
		});
	}
});

test('every path value is a required field of its operation', () => {
	for (const [key, route] of Object.entries(generated.routes)) {
		const inPath = [...route.path.matchAll(/\{([a-z_]+)\}/g)]
			.map((match) => match[1])
			.filter((name) => name !== 'customer_id');
		const fields = route.fields.filter((field) => field.in === 'path' && field.top);
		assert.deepEqual(fields.map((field) => field.field).sort(), inPath.sort(), key);
	}
});

test('the ticket asks for channels, days, content, uploads, pause and resume', () => {
	const keys = Object.keys(generated.routes);
	for (const wanted of [
		'channel:pause',
		'channel:resume',
		'channel:getAll',
		'day:draft',
		'day:get',
		'content:getAll',
	]) {
		assert.ok(keys.includes(wanted), wanted);
	}
	const content = generated.operationProperties.find((op) =>
		op.displayOptions.show.resource.includes('content'),
	);
	assert.ok(content.options.some((option) => option.value === 'upload'));
});

test('each field is shown for its own operation only', () => {
	for (const field of generated.fieldProperties) {
		const show = field.displayOptions.show;
		assert.equal(show.resource.length, 1);
		assert.equal(show.operation.length, 1);
		assert.ok(generated.routes[`${show.resource[0]}:${show.operation[0]}`], field.name);
	}
});

test('every tool on the list is an operation of the node', () => {
	const routed = new Set(Object.values(generated.routes).map((route) => route.tool));
	const missing = list.tools
		.map((tool) => tool.name)
		.filter((name) => !routed.has(name) && name !== 'upload_video');
	assert.deepEqual(missing, []);
	assert.equal(routed.size, list.tools.length - 1);
});

test('everything the node shows is in American English, without semicolons', () => {
	const texts = [];
	const walk = (prop) => {
		for (const key of ['displayName', 'description', 'name', 'action', 'placeholder', 'hint']) {
			if (typeof prop[key] === 'string') texts.push(prop[key]);
		}
		(prop.options ?? []).forEach(walk);
	};
	[
		generated.resourceProperty,
		...generated.operationProperties,
		...generated.fieldProperties,
	].forEach(walk);
	const british =
		/programme|colour|neighbour|organis|catalogue|behaviour|centre|licence|cancelled|labelled|;/i;
	assert.deepEqual(
		texts.filter((text) => british.test(text)),
		[],
	);
});

test('the credential points at the PanChannel dashboard by default', () => {
	const { PanChannelApi } = require('../dist/credentials/PanChannelApi.credentials.js');
	const url = new PanChannelApi().properties.find((prop) => prop.name === 'url');
	assert.equal(url.default, 'https://panchannel.com');
});
