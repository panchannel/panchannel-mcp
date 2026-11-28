import type {
	IAuthenticateGeneric,
	Icon,
	ICredentialTestRequest,
	ICredentialType,
	INodeProperties,
} from 'n8n-workflow';

export class PanChannelApi implements ICredentialType {
	name = 'panChannelApi';

	displayName = 'PanChannel API';

	icon: Icon = { light: 'file:../icons/panchannel.svg', dark: 'file:../icons/panchannel.dark.svg' };

	documentationUrl = 'https://github.com/panchannel/panchannel-mcp/tree/main/n8n#credentials';

	properties: INodeProperties[] = [
		{
			displayName: 'API Key',
			name: 'apiKey',
			type: 'string',
			typeOptions: { password: true },
			required: true,
			default: '',
			placeholder: 'pc_live_...',
			description:
				'An organization API key, made on the Developer page of the PanChannel dashboard. The trigger and every change need a key with full access.',
		},
		{
			displayName: 'Dashboard URL',
			name: 'url',
			type: 'string',
			required: true,
			default: 'https://app.panchannel.com',
			description: 'The address you open the PanChannel dashboard at',
		},
	];

	authenticate: IAuthenticateGeneric = {
		type: 'generic',
		properties: {
			headers: {
				Authorization: '=Bearer {{$credentials.apiKey}}',
			},
		},
	};

	test: ICredentialTestRequest = {
		request: {
			baseURL: '={{$credentials.url.replace(/\\/+$/, "")}}',
			url: '/api/customers',
			method: 'GET',
		},
	};
}
