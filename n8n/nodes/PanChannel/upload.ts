import type {
	IBinaryData,
	IDataObject,
	IExecuteFunctions,
	IHttpRequestOptions,
	INodeProperties,
} from 'n8n-workflow';
import { NodeApiError, NodeOperationError } from 'n8n-workflow';

import { tools } from './actions.generated';
import { apiMessage, baseUrl, callTool } from './transport';

const UPLOADS = 'UploadedVideos';
const show = { resource: ['content'], operation: ['upload'] };

export const uploadProperties: INodeProperties[] = [
	{
		displayName: 'Input Binary Field',
		name: 'binaryPropertyName',
		type: 'string',
		required: true,
		default: 'data',
		hint: 'The name of the input binary field containing the video to upload',
		displayOptions: { show },
	},
	{
		displayName: 'Additional Fields',
		name: 'additionalFields',
		type: 'collection',
		placeholder: 'Add Field',
		default: {},
		displayOptions: { show },
		options: [
			{
				displayName: 'Duration (Seconds)',
				name: 'durationSeconds',
				type: 'number',
				typeOptions: { minValue: 1 },
				default: 0,
				description:
					'The length of the video. Without it PanChannel reads the length itself before the item can be scheduled.',
			},
			{
				displayName: 'Title',
				name: 'title',
				type: 'string',
				default: '',
				description:
					'The title the guide and on-air graphics show. Without it the file name is used.',
			},
			{
				displayName: 'Uploads Folder ID',
				name: 'sourceId',
				type: 'string',
				default: '',
				description:
					"An uploads folder's source ID. Without it the organization's first uploads folder is used, made if there is none.",
			},
		],
	},
];

/** The uploads folder to put the video in. */
async function uploadsFolder(
	this: IExecuteFunctions,
	organization: string,
	sourceId: string,
	index: number,
): Promise<string> {
	if (sourceId) {
		const found = await callTool.call(this, tools.get_source, {
			customer_id: organization,
			source_id: sourceId,
		});
		if (found?.kind !== UPLOADS) {
			throw new NodeOperationError(
				this.getNode(),
				`${sourceId} isn't an uploads folder: it's ${found?.kind}`,
				{ itemIndex: index },
			);
		}
		return String(found.id);
	}
	const sources = await callTool.call(this, tools.list_sources, { customer_id: organization });
	const folder = (Array.isArray(sources) ? sources : []).find(
		(source: IDataObject) => source.kind === UPLOADS,
	);
	if (folder) return String(folder.id);
	const made = await callTool.call(
		this,
		tools.create_source,
		{ customer_id: organization },
		{ body: { kind: UPLOADS, config: { label: 'Uploads' } } },
	);
	return String(made.id);
}

/** The file to the storage link the API gave. Never with the API key, which is for the API alone. */
async function putFile(
	this: IExecuteFunctions,
	url: string,
	file: Buffer,
	headers: Record<string, string>,
	index: number,
): Promise<void> {
	const request: IHttpRequestOptions = { method: 'PUT', url, body: file, headers, json: false };
	try {
		await this.helpers.httpRequest(request);
	} catch (error) {
		throw new NodeApiError(this.getNode(), error as never, {
			message: `The upload to storage failed: ${(error as Error).message}`,
			itemIndex: index,
		});
	}
}

/** Upload one input item's video into the content library. */
export async function uploadVideo(
	this: IExecuteFunctions,
	index: number,
	organization: string,
): Promise<IDataObject> {
	const property = this.getNodeParameter('binaryPropertyName', index) as string;
	const extra = this.getNodeParameter('additionalFields', index, {}) as IDataObject;
	const binary: IBinaryData = this.helpers.assertBinaryData(index, property);
	const file = await this.helpers.getBinaryDataBuffer(index, property);
	if (!file.length) {
		throw new NodeOperationError(this.getNode(), `The file in ${property} is empty`, {
			itemIndex: index,
		});
	}
	const filename = binary.fileName || `video.${binary.fileExtension || 'mp4'}`;
	const contentType = binary.mimeType || 'video/mp4';
	const folder = await uploadsFolder.call(this, organization, String(extra.sourceId ?? ''), index);
	const path = { customer_id: organization, source_id: folder };

	const link = await callTool.call(this, tools.get_upload_link, path, {
		body: { kind: 'content', filename, content_type: contentType, size: file.length },
	});
	const target = String(link.upload_url);
	const url = /^https?:\/\//.test(target) ? target : (await baseUrl.call(this)) + target;
	const headers: Record<string, string> = {
		...((link.headers as Record<string, string> | undefined) ?? { 'Content-Type': contentType }),
	};
	await putFile.call(this, url, file, headers, index);

	const video: IDataObject = {
		storage_key: link.key,
		location: link.location,
		filename,
		content_type: contentType,
		size: file.length,
	};
	if (extra.title) video.title = extra.title;
	if (extra.durationSeconds) video.duration_seconds = Math.round(Number(extra.durationSeconds));
	let attached: IDataObject;
	try {
		attached = await callTool.call(this, tools.attach_uploaded_videos, path, {
			body: { videos: [video] },
		});
	} catch (error) {
		throw new NodeOperationError(
			this.getNode(),
			`The file reached storage but couldn't be added: ${apiMessage(error) ?? (error as Error).message}`,
			{ itemIndex: index },
		);
	}
	const found = await callTool.call(this, tools.search_content, path, {
		qs: { source_id: folder, page_size: 100 },
	});
	const item = (found?.items ?? []).find((row: IDataObject) => row.external_id === link.key);
	return (item as IDataObject) ?? attached;
}
