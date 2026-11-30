import type {
	IDataObject,
	IHookFunctions,
	ILoadOptionsFunctions,
	INodePropertyOptions,
	INodeType,
	INodeTypeDescription,
	IWebhookFunctions,
	IWebhookResponseData,
	JsonObject,
} from 'n8n-workflow';
import { NodeApiError, NodeConnectionTypes } from 'n8n-workflow';

import { tools } from '../PanChannel/actions.generated';
import { callTool, organizationId } from '../PanChannel/transport';
import { isSigned } from './signature';

const TEST_EVENT = 'webhook.test';

interface Saved {
	webhookId?: string;
	secret?: string;
}

function sameEvents(left: unknown, right: string[]): boolean {
	const given = Array.isArray(left) ? left.map(String).sort() : [];
	const wanted = [...right].sort();
	return given.length === wanted.length && given.every((name, index) => name === wanted[index]);
}

function notFound(error: unknown): boolean {
	return (error as { httpCode?: string })?.httpCode === '404';
}

export class PanChannelTrigger implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'PanChannel Trigger',
		name: 'panChannelTrigger',
		icon: {
			light: 'file:../../icons/panchannel.svg',
			dark: 'file:../../icons/panchannel.dark.svg',
		},
		group: ['trigger'],
		version: 1,
		subtitle: '={{($parameter["events"] || []).join(", ")}}',
		description: 'Starts the workflow when PanChannel sends an event, such as a channel going down',
		defaults: {
			name: 'PanChannel Trigger',
		},
		inputs: [],
		outputs: [NodeConnectionTypes.Main],
		credentials: [
			{
				name: 'panChannelApi',
				required: true,
			},
		],
		webhooks: [
			{
				name: 'default',
				httpMethod: 'POST',
				responseMode: 'onReceived',
				path: 'webhook',
			},
		],
		properties: [
			{
				displayName: 'Event Names or IDs',
				name: 'events',
				type: 'multiOptions',
				typeOptions: { loadOptionsMethod: 'getEvents' },
				required: true,
				default: [],
				description:
					'Choose from the list, or specify IDs using an <a href="https://docs.n8n.io/code/expressions/">expression</a>',
			},
			{
				displayName:
					"To try it, sign in to PanChannel as the organization and open Developer, then Webhooks. Send test next to this workflow's webhook runs the workflow with a webhook.test event.",
				name: 'notice',
				type: 'notice',
				default: '',
			},
		],
	};

	methods = {
		loadOptions: {
			async getEvents(this: ILoadOptionsFunctions): Promise<INodePropertyOptions[]> {
				const organization = await organizationId.call(this);
				const events = await callTool.call(this, tools.list_webhook_event_types, {
					customer_id: organization,
				});
				return (Array.isArray(events) ? events : [])
					.map((event: IDataObject) => ({
						name: String(event.type),
						value: String(event.type),
						description: String(event.description ?? ''),
					}))
					.sort((a, b) => a.name.localeCompare(b.name));
			},
		},
	};

	webhookMethods = {
		default: {
			async checkExists(this: IHookFunctions): Promise<boolean> {
				const saved = this.getWorkflowStaticData('node') as Saved;
				const url = this.getNodeWebhookUrl('default');
				const events = this.getNodeParameter('events') as string[];
				const organization = await organizationId.call(this);
				const hooks = await callTool.call(this, tools.list_webhooks, { customer_id: organization });
				const list: IDataObject[] = Array.isArray(hooks) ? hooks : [];
				const mine = list.find((hook) => hook.id === saved.webhookId);
				if (mine && saved.secret && mine.url === url && sameEvents(mine.events, events)) {
					return true;
				}
				// One this workflow made before but can't check deliveries for any more: its secret
				// was shown only once, so it is replaced.
				for (const stale of list.filter(
					(hook) => hook.id === saved.webhookId || hook.url === url,
				)) {
					await callTool.call(this, tools.delete_webhook, {
						customer_id: organization,
						webhook_id: String(stale.id),
					});
				}
				delete saved.webhookId;
				delete saved.secret;
				return false;
			},

			async create(this: IHookFunctions): Promise<boolean> {
				const saved = this.getWorkflowStaticData('node') as Saved;
				const organization = await organizationId.call(this);
				const name = this.getWorkflow().name ?? this.getWorkflow().id ?? 'workflow';
				const made = await callTool.call(
					this,
					tools.create_webhook,
					{ customer_id: organization },
					{
						body: {
							url: this.getNodeWebhookUrl('default'),
							events: this.getNodeParameter('events') as string[],
							description: `n8n: ${name}`.slice(0, 200),
						},
					},
				);
				if (!made?.id || !made?.secret) {
					throw new NodeApiError(this.getNode(), made ?? {}, {
						message: 'PanChannel added the webhook but gave no secret to check it with',
					});
				}
				saved.webhookId = String(made.id);
				saved.secret = String(made.secret);
				return true;
			},

			async delete(this: IHookFunctions): Promise<boolean> {
				const saved = this.getWorkflowStaticData('node') as Saved;
				if (!saved.webhookId) return true;
				const organization = await organizationId.call(this);
				try {
					await callTool.call(this, tools.delete_webhook, {
						customer_id: organization,
						webhook_id: saved.webhookId,
					});
				} catch (error) {
					if (!notFound(error)) throw new NodeApiError(this.getNode(), error as JsonObject);
					this.logger.info(`PanChannel webhook ${saved.webhookId} was already removed`);
				}
				delete saved.webhookId;
				delete saved.secret;
				return true;
			},
		},
	};

	async webhook(this: IWebhookFunctions): Promise<IWebhookResponseData> {
		const request = this.getRequestObject();
		const saved = this.getWorkflowStaticData('node') as Saved;
		if (!request.rawBody) await request.readRawBody();
		const signed = isSigned(
			saved.secret ?? '',
			{
				id: this.getHeaderData()['webhook-id'] as string | undefined,
				timestamp: this.getHeaderData()['webhook-timestamp'] as string | undefined,
				signature: this.getHeaderData()['webhook-signature'] as string | undefined,
			},
			request.rawBody ?? Buffer.alloc(0),
			Math.floor(Date.now() / 1000),
		);
		if (!signed) {
			this.getResponseObject().status(401).json({ message: 'The signature does not match' });
			return { noWebhookResponse: true };
		}
		const event = this.getBodyData();
		const events = this.getNodeParameter('events') as string[];
		if (event.type !== TEST_EVENT && events.length && !events.includes(String(event.type))) {
			return { webhookResponse: { ignored: event.type } };
		}
		return { workflowData: [this.helpers.returnJsonArray(event)] };
	}
}
