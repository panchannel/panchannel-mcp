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
			{ param: 'channelId', key: 'channel_id', in: 'path', kind: 'channel', top: true },
			{ param: 'q', key: 'q', in: 'query', kind: 'string', top: false },
			{ param: 'name', key: 'name', in: 'body', kind: 'string', top: false },
			{ param: 'dates', key: 'dates', in: 'body', kind: 'list', top: true },
		],
		(field) =>
			({ channelId: 'ch 1', q: '', name: 'News', dates: '2026-12-01,2026-12-02' })[field.param],
		ORG,
	);
	assert.deepEqual(call, {
		path: { customer_id: ORG, channel_id: 'ch 1' },
		qs: {},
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

test('checking a day sends the programmes as JSON and save as asked', async () => {
	const path = `POST /api/customers/${ORG}/channels/ch-1/schedules/days/2026-12-01/draft`;
	const { out, calls } = await run({ [path]: { ok: true, saved: false } }, [
		{
			resource: 'day',
			operation: 'draft',
			channelId: 'ch-1',
			day: '2026-12-01',
			programmes: '[{"item_id": "i1", "start": "18:00"}, {"item_id": "i2"}]',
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
	const pages = { 1: [{ id: 1 }, { id: 2 }], 2: [{ id: 3 }, { id: 4 }], 3: [{ id: 5 }] };
	const { out, calls } = await run(
		{ [path]: (options) => ({ items: pages[options.qs.page], pages: 3, total: 5 }) },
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
		[1, 2],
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
