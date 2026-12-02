// Stand-ins for the n8n contexts a node runs in, with a fake PanChannel API behind them.

export const ORG = 'org-1';
export const BASE = 'https://app.example.com';

/** A fake API: `routes` maps "METHOD /path" to an answer or a function of the request. */
export function fakeApi(routes) {
	const calls = [];
	const answer = async (options) => {
		const url = new URL(options.url);
		const key = `${options.method} ${url.pathname}`;
		calls.push({ key, qs: options.qs ?? {}, body: options.body, headers: options.headers });
		if (!(key in routes)) {
			const error = new Error(`No fake for ${key}`);
			error.httpCode = '404';
			throw error;
		}
		const found = routes[key];
		return typeof found === 'function' ? found(options) : found;
	};
	return { calls, answer };
}

function helpers(api, extra = {}) {
	return {
		httpRequestWithAuthentication: async function (name, options) {
			if (name !== 'panChannelApi') throw new Error(`Unexpected credential ${name}`);
			return await api.answer(options);
		},
		returnJsonArray: (data) => (Array.isArray(data) ? data : [data]).map((json) => ({ json })),
		constructExecutionMetaData: (items, { itemData }) =>
			items.map((item) => ({ ...item, pairedItem: itemData })),
		...extra,
	};
}

const node = {
	name: 'PanChannel',
	type: '@panchannel-admin/n8n-nodes-panchannel.panChannel',
	typeVersion: 1,
};

export function executeContext(api, parameters, extra = {}) {
	const items = parameters.map(() => ({ json: {} }));
	return {
		getInputData: () => items,
		getNodeParameter: (name, index, fallback) => {
			const value = parameters[index][name];
			return value === undefined ? fallback : value;
		},
		getCredentials: async () => ({ apiKey: 'pc_live_test', url: `${BASE}/` }),
		getNode: () => node,
		continueOnFail: () => false,
		helpers: helpers(api, extra),
	};
}

export function hookContext(api, { events, url, staticData = {} }) {
	return {
		staticData,
		getWorkflowStaticData: () => staticData,
		getNodeWebhookUrl: () => url,
		getNodeParameter: (name) => ({ events })[name],
		getCredentials: async () => ({ apiKey: 'pc_live_test', url: BASE }),
		getNode: () => node,
		getWorkflow: () => ({ id: 'wf-1', name: 'Channel down to Slack', active: true }),
		logger: { info() {}, debug() {}, warn() {}, error() {} },
		helpers: helpers(api),
	};
}

export function webhookContext({ secret, events, headers, raw }) {
	const response = { statusCode: 200, body: undefined };
	return {
		response,
		getRequestObject: () => ({ rawBody: raw, readRawBody: async () => {} }),
		getResponseObject: () => ({
			status(code) {
				response.statusCode = code;
				return this;
			},
			json(body) {
				response.body = body;
				return this;
			},
		}),
		getWorkflowStaticData: () => ({ webhookId: 'wh-1', secret }),
		getHeaderData: () => headers,
		getBodyData: () => JSON.parse(raw.toString()),
		getNodeParameter: (name) => ({ events })[name],
		helpers: {
			returnJsonArray: (data) => (Array.isArray(data) ? data : [data]).map((json) => ({ json })),
		},
	};
}
