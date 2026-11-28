import type {
	IDataObject,
	IExecuteFunctions,
	IHookFunctions,
	IHttpRequestMethods,
	ILoadOptionsFunctions,
	JsonObject,
} from 'n8n-workflow';
import { NodeApiError, NodeOperationError } from 'n8n-workflow';

import type { ToolRoute } from './types';

export type Context = IExecuteFunctions | IHookFunctions | ILoadOptionsFunctions;

/** The dashboard address from the credential, without a trailing slash. */
export async function baseUrl(this: Context): Promise<string> {
	const credentials = await this.getCredentials('panChannelApi');
	return String(credentials.url ?? '').replace(/\/+$/, '');
}

/** One call to the PanChannel API with the credential's key. */
export async function apiRequest(
	this: Context,
	method: IHttpRequestMethods,
	path: string,
	options: { qs?: IDataObject; body?: IDataObject } = {},
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
): Promise<any> {
	const base = await baseUrl.call(this);
	const hasBody = options.body !== undefined && method !== 'GET' && method !== 'DELETE';
	try {
		return await this.helpers.httpRequestWithAuthentication.call(this, 'panChannelApi', {
			method,
			url: base + path,
			qs: options.qs,
			...(hasBody ? { body: options.body } : {}),
			json: true,
		});
	} catch (error) {
		throw new NodeApiError(this.getNode(), error as JsonObject, {
			message: apiMessage(error) ?? undefined,
		});
	}
}

/** The reason PanChannel gave for refusing a call, when it gave one. */
export function apiMessage(error: unknown): string | null {
	const found = error as {
		response?: { body?: unknown; data?: unknown };
		cause?: { response?: { data?: unknown } };
		description?: unknown;
	};
	const body = found?.response?.body ?? found?.response?.data ?? found?.cause?.response?.data;
	const detail = (body as { detail?: unknown } | undefined)?.detail;
	if (typeof detail === 'string') return detail;
	if (Array.isArray(detail) && detail.length) {
		return detail
			.map((part: { loc?: unknown[]; msg?: string }) =>
				[part.loc?.filter((step) => step !== 'body').join('.'), part.msg]
					.filter(Boolean)
					.join(': '),
			)
			.join('. ');
	}
	return null;
}

/** The organization the key acts for. */
export async function organizationId(this: Context): Promise<string> {
	const found = await apiRequest.call(this, 'GET', '/api/customers');
	if (!Array.isArray(found) || !found.length || !found[0]?.id) {
		throw new NodeOperationError(this.getNode(), 'This API key has no organization');
	}
	return String(found[0].id);
}

/** A tool's path with the organization and the given path values filled in. */
export function fillPath(path: string, values: Record<string, string>): string {
	return path.replace(/\{([a-z_]+)\}/g, (whole, key: string) => {
		const value = values[key];
		if (value === undefined || value === '') {
			throw new Error(`Missing ${key} for ${path}`);
		}
		return encodeURIComponent(value);
	});
}

/** Call one tool by its route from the tool list. */
export async function callTool(
	this: Context,
	tool: ToolRoute,
	values: Record<string, string>,
	options: { qs?: IDataObject; body?: IDataObject } = {},
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
): Promise<any> {
	return await apiRequest.call(this, tool.method, fillPath(tool.path, values), options);
}
