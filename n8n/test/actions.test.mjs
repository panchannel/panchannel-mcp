import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';

import { BASE, ORG, executeContext, fakeApi } from './fakes.mjs';

const require = createRequire(import.meta.url);
const { PanChannel } = require('../dist/nodes/PanChannel/PanChannel.node.js');
const { parseList, placeValues, rowsOf } = require('../dist/nodes/PanChannel/actions.js');
const { fillPath } = require('../dist/nodes/PanChannel/transport.js');

const organizations = { 'GET /api/customers': [{ id: ORG, name: 'Org' }] };

async function run(routes, parameters, extra) {
	const api = fakeApi({ ...organizations, ...routes });
	const context = executeContext(api, parameters, extra);
	const [out] = await new PanChannel().execute.call(context);
	return { out, calls: api.calls.filter((call) => call.key !== 'GET /api/customers') };
}

test('lists accept commas, new lines or a JSON array', () => {
	assert.deepEqual(parseList('a, b,\nc'), ['a', 'b', 'c']);
	assert.deepEqual(parseList('["2026-12-01", "2026-12-02"]'), ['2026-12-01', '2026-12-02']);
	assert.deepEqual(parseList(''), []);
});

test('values go to the path, the query or the body, and empty optional ones are left out', () => {
	const call = placeValues(
		[
			{ param: 'channelId', field: 'channel_id', in: 'path', kind: 'channel', top: true },
			{ param: 'q', field: 'q', in: 'query', kind: 'string', top: false },
			{ param: 'name', field: 'name', in: 'body', kind: 'string', top: false },
			{ param: 'dates', field: 'dates', in: 'body', kind: 'list', top: true },
		],
		(field) =>
			({ channelId: 'ch 1', q: '', name: 'News', dates: '2026-12-01,2026-12-02' })[field.param],
		ORG,
	);
	assert.deepEqual(call, {
		path: { customer_id: ORG, channel_id: 'ch 1' },
		qs: {},
		files: {},
		body: { name: 'News', dates: ['2026-12-01', '2026-12-02'] },
	});
	assert.equal(
		fillPath('/api/customers/{customer_id}/channels/{channel_id}', call.path),
		`/api/customers/${ORG}/channels/ch%201`,
	);
	assert.deepEqual(rowsOf({ items: [{ id: 1 }] }), [{ id: 1 }]);
});

test('pause sends the call for the chosen channel and gives back what the API answered', async () => {
	const { out, calls } = await run(
		{
			[`POST /api/customers/${ORG}/channels/ch-1/pause`]: {
				id: 'ch-1',
				paused_at: '2026-12-01T10:00:00Z',
			},
		},
		[{ resource: 'channel', operation: 'pause', channelId: 'ch-1' }],
	);
	assert.deepEqual(
		calls.map((call) => call.key),
		[`POST /api/customers/${ORG}/channels/ch-1/pause`],
	);
	assert.deepEqual(out, [
		{ json: { id: 'ch-1', paused_at: '2026-12-01T10:00:00Z' }, pairedItem: { item: 0 } },
	]);
});

test('the organization is asked once for many items', async () => {
	const api = fakeApi({
		...organizations,
		[`POST /api/customers/${ORG}/channels/a/resume`]: { id: 'a' },
		[`POST /api/customers/${ORG}/channels/b/resume`]: { id: 'b' },
	});
	const context = executeContext(api, [
		{ resource: 'channel', operation: 'resume', channelId: 'a' },
		{ resource: 'channel', operation: 'resume', channelId: 'b' },
	]);
	const [out] = await new PanChannel().execute.call(context);
	assert.equal(api.calls.filter((call) => call.key === 'GET /api/customers').length, 1);
	assert.deepEqual(
		out.map((item) => item.pairedItem.item),
		[0, 1],
	);
});

test('checking a day sends the programs as JSON and save as asked', async () => {
	const path = `POST /api/customers/${ORG}/channels/ch-1/schedules/days/2026-12-01/draft`;
	const { out, calls } = await run({ [path]: { ok: true, saved: false } }, [
		{
			resource: 'day',
			operation: 'draft',
			channelId: 'ch-1',
			day: '2026-12-01',
			programs: '[{"item_id": "i1", "start": "18:00"}, {"item_id": "i2"}]',
			save: false,
			additionalFields: { name: 'Friday' },
		},
	]);
	assert.deepEqual(calls[0].body, {
		programmes: [{ item_id: 'i1', start: '18:00' }, { item_id: 'i2' }],
		save: false,
		name: 'Friday',
	});
	assert.equal(out[0].json.ok, true);
});

test('Get Many pages through content until the limit and returns one item per row', async () => {
	const path = `GET /api/customers/${ORG}/items`;
	const all = [1, 2, 3, 4, 5].map((id) => ({ id }));
	const page = (qs) => all.slice((qs.page - 1) * qs.page_size, qs.page * qs.page_size);
	const { out, calls } = await run(
		{ [path]: (options) => ({ items: page(options.qs), total: 5 }) },
		[
			{
				resource: 'content',
				operation: 'getAll',
				returnAll: false,
				limit: 3,
				additionalFields: { tag: 'news' },
			},
		],
	);
	assert.deepEqual(
		out.map((item) => item.json.id),
		[1, 2, 3],
	);
	assert.deepEqual(
		calls.map((call) => call.qs.page),
		[1],
	);
	assert.equal(calls[0].qs.tag, 'news');
	assert.equal(calls[0].qs.page_size, 3);
});

test('an upload puts the file to storage without the key, then adds it to the uploads folder', async () => {
	const puts = [];
	const file = Buffer.from('not really a video');
	const { out, calls } = await run(
		{
			[`GET /api/customers/${ORG}/sources`]: [
				{ id: 'feed', kind: 'MRSSFeed' },
				{ id: 'up', kind: 'UploadedVideos' },
			],
			[`POST /api/customers/${ORG}/uploads`]: {
				upload_url: '/api/local-upload/abc',
				key: 'uploads/abc.mp4',
				location: 's3://bucket/uploads/abc.mp4',
				headers: { 'Content-Type': 'video/mp4' },
			},
			[`POST /api/customers/${ORG}/sources/up/videos`]: { added: 1 },
			[`GET /api/customers/${ORG}/items`]: {
				items: [{ id: 'item-9', external_id: 'uploads/abc.mp4', title: 'Clip' }],
			},
		},
		[
			{
				resource: 'content',
				operation: 'upload',
				binaryPropertyName: 'data',
				additionalFields: { title: 'Clip' },
			},
		],
		{
			assertBinaryData: () => ({ fileName: 'clip.mp4', mimeType: 'video/mp4' }),
			getBinaryDataBuffer: async () => file,
			httpRequest: async (options) => {
				puts.push(options);
				return '';
			},
		},
	);
	assert.equal(puts.length, 1);
	assert.equal(puts[0].method, 'PUT');
	assert.equal(puts[0].url, `${BASE}/api/local-upload/abc`);
	assert.equal(puts[0].headers.Authorization, undefined);
	assert.equal(puts[0].body, file);
	const link = calls.find((call) => call.key === `POST /api/customers/${ORG}/uploads`);
	assert.deepEqual(link.body, {
		kind: 'content',
		filename: 'clip.mp4',
		content_type: 'video/mp4',
		size: file.length,
	});
	const attach = calls.find((call) => call.key === `POST /api/customers/${ORG}/sources/up/videos`);
	assert.deepEqual(attach.body.videos[0], {
		storage_key: 'uploads/abc.mp4',
		location: 's3://bucket/uploads/abc.mp4',
		filename: 'clip.mp4',
		content_type: 'video/mp4',
		size: file.length,
		title: 'Clip',
	});
	assert.equal(out[0].json.id, 'item-9');
});

test('a refusal carries the reason PanChannel gave', async () => {
	const api = fakeApi(organizations);
	const context = executeContext(api, [
		{ resource: 'channel', operation: 'pause', channelId: 'ch-1' },
	]);
	context.helpers.httpRequestWithAuthentication = async (_name, options) => {
		if (options.url.endsWith('/api/customers')) return [{ id: ORG }];
		const error = new Error('Request failed with status code 403');
		error.response = { status: 403, data: { detail: 'Your plan does not allow pausing.' } };
		throw error;
	};
	await assert.rejects(new PanChannel().execute.call(context), /Your plan does not allow pausing/);
});

test('a file operation sends a form with the input file and the other fields', async () => {
	const path = `POST /api/customers/${ORG}/channels/ch-1/schedules/import-epg`;
	const file = Buffer.from('<tv></tv>');
	const { calls } = await run(
		{ [path]: { imported: 3 } },
		[
			{
				resource: 'schedule',
				operation: 'importEpg',
				channelId: 'ch-1',
				binaryPropertyName: 'data',
				additionalFields: { replace: true, xmltvChannel: 'news.example' },
			},
		],
		{
			assertBinaryData: () => ({ fileName: 'guide.xml', mimeType: 'application/xml' }),
			getBinaryDataBuffer: async () => file,
		},
	);
	const body = calls[0].body;
	assert.ok(body instanceof FormData);
	const sent = body.get('file');
	assert.equal(sent.name, 'guide.xml');
	assert.equal(sent.type, 'application/xml');
	assert.equal(Buffer.from(await sent.arrayBuffer()).toString(), '<tv></tv>');
	assert.equal(body.get('replace'), 'true');
	assert.equal(body.get('xmltv_channel'), 'news.example');
});

test('extending a live block sends its minutes as the body', async () => {
	const path = `POST /api/customers/${ORG}/channels/ch-1/live/extend`;
	const { calls } = await run({ [path]: { ok: true } }, [
		{ resource: 'live', operation: 'extend', channelId: 'ch-1', additionalFields: { minutes: 30 } },
	]);
	assert.deepEqual(calls[0].body, { minutes: 30 });
});

test('a list that pages by its total and names its rows changes is read to the end', async () => {
	const path = `GET /api/customers/${ORG}/item-changes`;
	const all = [1, 2, 3].map((id) => ({ id }));
	const page = (qs) => all.slice((qs.page - 1) * qs.page_size, qs.page * qs.page_size);
	const { out, calls } = await run(
		{ [path]: (options) => ({ changes: page(options.qs), total: 3, page: options.qs.page }) },
		[{ resource: 'content', operation: 'getChanges', returnAll: true, additionalFields: {} }],
	);
	assert.deepEqual(
		out.map((item) => item.json.id),
		[1, 2, 3],
	);
	assert.equal(calls.length, 1);
});

test("a list with the API's own limit gives every row it answers with", async () => {
	const path = `GET /api/customers/${ORG}/webhooks/deliveries`;
	const { out, calls } = await run({ [path]: [{ id: 'd1' }, { id: 'd2' }] }, [
		{ resource: 'webhook', operation: 'getDeliveries', additionalFields: { limit: 2 } },
	]);
	assert.deepEqual(
		out.map((item) => item.json.id),
		['d1', 'd2'],
	);
	assert.equal(calls[0].qs.limit, 2);
});

test('Return All reads every page of a long list', async () => {
	const path = `GET /api/customers/${ORG}/items`;
	const all = Array.from({ length: 250 }, (_, index) => ({ id: index + 1 }));
	const page = (qs) => all.slice((qs.page - 1) * qs.page_size, qs.page * qs.page_size);
	const { out, calls } = await run(
		{ [path]: (options) => ({ items: page(options.qs), total: 250 }) },
		[{ resource: 'content', operation: 'getAll', returnAll: true, additionalFields: {} }],
	);
	assert.equal(out.length, 250);
	assert.deepEqual(
		calls.map((call) => [call.qs.page, call.qs.page_size]),
		[
			[1, 100],
			[2, 100],
			[3, 100],
		],
	);
});

test('a text answer and a list of plain values still give n8n object items', async () => {
	const catalog = await run({ [`GET /api/customers/${ORG}/channels/ch-1/mrss`]: '<rss></rss>' }, [
		{ resource: 'channel', operation: 'getCatalog', channelId: 'ch-1' },
	]);
	assert.deepEqual(catalog.out[0].json, { data: '<rss></rss>' });
	const kinds = await run(
		{ [`GET /api/customers/${ORG}/sources/kinds`]: ['MRSSFeed', 'UploadedVideos'] },
		[{ resource: 'source', operation: 'getKinds', returnAll: true }],
	);
	assert.deepEqual(
		kinds.out.map((item) => item.json),
		[{ value: 'MRSSFeed' }, { value: 'UploadedVideos' }],
	);
});

test("n8n's own wrapped error gets PanChannel's reason instead of a generic line", async () => {
	const { NodeApiError } = require('n8n-workflow');
	const api = fakeApi(organizations);
	const context = executeContext(api, [
		{ resource: 'channel', operation: 'pause', channelId: 'ch-1' },
	]);
	context.helpers.httpRequestWithAuthentication = async (_name, options) => {
		if (options.url.endsWith('/api/customers')) return [{ id: ORG }];
		const cause = new Error('Request failed with status code 409');
		cause.response = { status: 409, data: { detail: 'Nothing is live on this channel.' } };
		throw new NodeApiError({ name: 'PanChannel', type: 'x', typeVersion: 1 }, cause);
	};
	await assert.rejects(new PanChannel().execute.call(context), /Nothing is live on this channel/);
});
