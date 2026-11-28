import type {
	IDataObject,
	IExecuteFunctions,
	ILoadOptionsFunctions,
	INodeExecutionData,
	INodePropertyOptions,
	INodeType,
	INodeTypeDescription,
	JsonObject,
} from 'n8n-workflow';
import { NodeApiError, NodeConnectionTypes, NodeOperationError } from 'n8n-workflow';

import { runRoute } from './actions';
import {
	fieldProperties,
	operationProperties,
	resourceProperty,
	routes,
	tools,
} from './actions.generated';
import { callTool, organizationId } from './transport';
import { uploadProperties, uploadVideo } from './upload';

// Programmatic rather than declarative: every path needs the key's organization, asked once per
// run, and an upload is three calls with the file sent to storage between them.
export class PanChannel implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'PanChannel',
		name: 'panChannel',
		icon: {
			light: 'file:../../icons/panchannel.svg',
			dark: 'file:../../icons/panchannel.dark.svg',
		},
		group: ['transform'],
		version: 1,
		subtitle: '={{$parameter["operation"] + ": " + $parameter["resource"]}}',
		description: 'Run PanChannel linear TV channels: channels, days, content and uploads',
		defaults: {
			name: 'PanChannel',
		},
		usableAsTool: true,
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		credentials: [
			{
				name: 'panChannelApi',
				required: true,
			},
		],
		properties: [resourceProperty, ...operationProperties, ...fieldProperties, ...uploadProperties],
	};

	methods = {
		loadOptions: {
			async getChannels(this: ILoadOptionsFunctions): Promise<INodePropertyOptions[]> {
				const organization = await organizationId.call(this);
				const channels = await callTool.call(this, tools.list_channels, {
					customer_id: organization,
				});
				return (Array.isArray(channels) ? channels : [])
					.map((channel: IDataObject) => ({
						name: String(channel.name),
						value: String(channel.id),
						description: String(channel.timezone ?? ''),
					}))
					.sort((a, b) => a.name.localeCompare(b.name));
			},
		},
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const items = this.getInputData();
		const returnData: INodeExecutionData[] = [];
		let organization: string | undefined;

		for (let i = 0; i < items.length; i++) {
			try {
				const resource = this.getNodeParameter('resource', i) as string;
				const operation = this.getNodeParameter('operation', i) as string;
				organization ??= await organizationId.call(this);
				let result: IDataObject | IDataObject[];
				if (resource === 'content' && operation === 'upload') {
					result = await uploadVideo.call(this, i, organization);
				} else {
					const route = routes[`${resource}:${operation}`];
					if (!route) {
						throw new NodeOperationError(
							this.getNode(),
							`The operation ${operation} on ${resource} is not known`,
							{ itemIndex: i },
						);
					}
					result = await runRoute.call(this, route, i, organization);
				}
				returnData.push(
					...this.helpers.constructExecutionMetaData(this.helpers.returnJsonArray(result), {
						itemData: { item: i },
					}),
				);
			} catch (error) {
				if (this.continueOnFail()) {
					returnData.push({ json: { error: (error as Error).message }, pairedItem: { item: i } });
					continue;
				}
				// Both hand back an error that is already theirs unchanged.
				if (error instanceof NodeApiError) {
					throw new NodeApiError(this.getNode(), error as unknown as JsonObject, { itemIndex: i });
				}
				throw new NodeOperationError(this.getNode(), error as Error, { itemIndex: i });
			}
		}
		return [returnData];
	}
}
