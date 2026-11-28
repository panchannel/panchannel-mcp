import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';

import { ORG, fakeApi, hookContext, webhookContext } from './fakes.mjs';

const require = createRequire(import.meta.url);
const { PanChannelTrigger } = require('../dist/nodes/PanChannelTrigger/PanChannelTrigger.node.js');
const { isSigned } = require('../dist/nodes/PanChannelTrigger/signature.js');

// Made by the backend's own app.services.webhooks.signature for these values.
const SECRET = 'whsec_MDEyMzQ1Njc4OWFiY2RlZmdoaWprbG1u';
const RAW = Buffer.from(
	'{"id":"evt_test","type":"channel.down","data":{"channel":{"id":"c1","name":"News"},"reason":"paused"}}',
);
const SIGNED_AT = 1795700000;
const SIGNATURE = 'v1,YW4kvcRrKqAzs2PDlKQUQ+kouz1Q+k294wD6noA5XQ8=';
const HEADERS = { id: 'evt_test', timestamp: String(SIGNED_AT), signature: SIGNATURE };

const URL = 'https://n8n.example.com/webhook/abc/webhook';
const hooks = `/api/customers/${ORG}/webhooks`;
const methods = new PanChannelTrigger().webhookMethods.default;

test('a delivery signed by PanChannel checks out', () => {
	assert.equal(isSigned(SECRET, HEADERS, RAW, SIGNED_AT + 10), true);
	assert.equal(
		isSigned(SECRET, { ...HEADERS, signature: `v1,bm9wZQ== ${SIGNATURE}` }, RAW, SIGNED_AT),
		true,
	);
});

test('a wrong secret, a changed body, an old delivery or another scheme is refused', () => {
	assert.equal(isSigned('whsec_b3RoZXJzZWNyZXRvdGhlcnNlY3JldA==', HEADERS, RAW, SIGNED_AT), false);
	assert.equal(isSigned(SECRET, HEADERS, Buffer.concat([RAW, Buffer.from(' ')]), SIGNED_AT), false);
	assert.equal(isSigned(SECRET, HEADERS, RAW, SIGNED_AT + 301), false);
	assert.equal(
		isSigned(SECRET, { ...HEADERS, signature: SIGNATURE.replace('v1,', 'v2,') }, RAW, SIGNED_AT),
		false,
	);
	assert.equal(isSigned(SECRET, { ...HEADERS, id: 'evt_other' }, RAW, SIGNED_AT), false);
});

test('turning the workflow on adds a webhook for the chosen events and keeps its secret', async () => {
	const api = fakeApi({
		'GET /api/customers': [{ id: ORG }],
		[`POST ${hooks}`]: (options) => ({ id: 'wh-1', secret: SECRET, ...options.body }),
	});
	const context = hookContext(api, { events: ['channel.down'], url: URL });
	assert.equal(await methods.create.call(context), true);
	const made = api.calls.find((call) => call.key === `POST ${hooks}`);
	assert.deepEqual(made.body, {
		url: URL,
		events: ['channel.down'],
		description: 'n8n: Channel down to Slack',
	});
	assert.deepEqual(context.staticData, { webhookId: 'wh-1', secret: SECRET });
});

test('an existing webhook with the same address and events is kept', async () => {
	const api = fakeApi({
		'GET /api/customers': [{ id: ORG }],
		[`GET ${hooks}`]: [{ id: 'wh-1', url: URL, events: ['day.refused', 'channel.down'] }],
	});
	const context = hookContext(api, {
		events: ['channel.down', 'day.refused'],
		url: URL,
		staticData: { webhookId: 'wh-1', secret: SECRET },
	});
	assert.equal(await methods.checkExists.call(context), true);
	assert.ok(!api.calls.some((call) => call.key.startsWith('DELETE')));
});

test('changed events or a lost secret replace the webhook rather than leaving it behind', async () => {
	const api = fakeApi({
		'GET /api/customers': [{ id: ORG }],
		[`GET ${hooks}`]: [
			{ id: 'wh-1', url: URL, events: ['channel.down'] },
			{ id: 'wh-old', url: URL, events: ['item.ready'] },
			{ id: 'someone-else', url: 'https://elsewhere.example.com', events: [] },
		],
		[`DELETE ${hooks}/wh-1`]: '',
		[`DELETE ${hooks}/wh-old`]: '',
	});
	const context = hookContext(api, {
		events: ['channel.down', 'item.ready'],
		url: URL,
		staticData: { webhookId: 'wh-1', secret: SECRET },
	});
	assert.equal(await methods.checkExists.call(context), false);
	assert.deepEqual(
		api.calls.filter((call) => call.key.startsWith('DELETE')).map((call) => call.key),
		[`DELETE ${hooks}/wh-1`, `DELETE ${hooks}/wh-old`],
	);
	assert.deepEqual(context.staticData, {});
});

test('turning the workflow off removes its webhook, even one already gone', async () => {
	const api = fakeApi({ 'GET /api/customers': [{ id: ORG }], [`DELETE ${hooks}/wh-1`]: '' });
	const context = hookContext(api, {
		events: [],
		url: URL,
		staticData: { webhookId: 'wh-1', secret: SECRET },
	});
	assert.equal(await methods.delete.call(context), true);
	assert.deepEqual(context.staticData, {});

	const gone = fakeApi({ 'GET /api/customers': [{ id: ORG }] });
	const again = hookContext(gone, {
		events: [],
		url: URL,
		staticData: { webhookId: 'wh-2', secret: SECRET },
	});
	assert.equal(await methods.delete.call(again), true);
});

function deliver(overrides = {}) {
	const now = Math.floor(Date.now() / 1000);
	const context = webhookContext({
		secret: SECRET,
		events: ['channel.down'],
		raw: RAW,
		headers: {},
		...overrides,
	});
	return { context, now };
}

test('a signed event starts the workflow with the event as its item', async () => {
	const realNow = Date.now;
	Date.now = () => SIGNED_AT * 1000;
	try {
		const { context } = deliver({
			headers: {
				'webhook-id': 'evt_test',
				'webhook-timestamp': String(SIGNED_AT),
				'webhook-signature': SIGNATURE,
			},
		});
		const result = await new PanChannelTrigger().webhook.call(context);
		assert.equal(result.workflowData[0][0].json.type, 'channel.down');
		assert.equal(result.workflowData[0][0].json.data.reason, 'paused');
	} finally {
		Date.now = realNow;
	}
});

test('an unsigned delivery is answered 401 and starts nothing', async () => {
	const { context } = deliver({
		headers: {
			'webhook-id': 'evt_test',
			'webhook-timestamp': String(SIGNED_AT),
			'webhook-signature': 'v1,AAAA',
		},
	});
	const result = await new PanChannelTrigger().webhook.call(context);
	assert.deepEqual(result, { noWebhookResponse: true });
	assert.equal(context.response.statusCode, 401);
});
