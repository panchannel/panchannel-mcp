// Which tools from the PanChannel tool list become n8n operations, and the n8n wording for them.
// The routes, fields, types, defaults and enums come from the tool list itself (tests/tools.json).

export const RESOURCES = [
	{
		value: 'channel',
		name: 'Channel',
		operations: [
			{
				value: 'archive',
				name: 'Archive',
				tool: 'archive_channel',
				action: 'Archive a channel',
				description: 'Take a channel off air and move it to Archived, keeping its history',
			},
			{
				value: 'create',
				name: 'Create',
				tool: 'create_channel',
				action: 'Create a channel',
				description: 'Make a channel that runs its days on the given timezone',
			},
			{
				value: 'get',
				name: 'Get',
				tool: 'get_channel',
				action: 'Get a channel',
				description: 'Get a channel with its settings, what it is playing and its outputs',
			},
			{
				value: 'getAll',
				name: 'Get Many',
				tool: 'list_channels',
				many: true,
				action: 'Get many channels',
				description: 'Get many channels',
			},
			{
				value: 'pause',
				name: 'Pause',
				tool: 'pause_channel',
				action: 'Pause a channel',
				description: 'Take a channel off its box: nothing airs until it is resumed',
			},
			{
				value: 'resume',
				name: 'Resume',
				tool: 'resume_channel',
				action: 'Resume a channel',
				description: 'Put a paused channel back on a box',
			},
			{
				value: 'update',
				name: 'Update',
				tool: 'update_channel',
				optional: 'updateFields',
				action: 'Update a channel',
				description: "Change a channel's name, description or timezone",
			},
		],
	},
	{
		value: 'content',
		name: 'Content',
		operations: [
			{
				value: 'get',
				name: 'Get',
				tool: 'get_item',
				action: 'Get an item',
				description: 'Get an item of the content library in full',
			},
			{
				value: 'getAll',
				name: 'Get Many',
				tool: 'search_content',
				many: true,
				paged: true,
				action: 'Get many items',
				description: 'Search the content library, newest first',
			},
			{
				value: 'getTags',
				name: 'Get Tags',
				tool: 'list_tags',
				many: true,
				action: 'Get tags',
				description: "Get the organization's tags and how many items have each",
			},
			{
				value: 'tag',
				name: 'Tag',
				tool: 'tag_items',
				action: 'Tag items',
				description: 'Add and remove tags on up to 100 items at once',
			},
			{
				value: 'update',
				name: 'Update',
				tool: 'edit_item',
				optional: 'updateFields',
				action: 'Update an item',
				description: "Change an item's title or description",
			},
			{
				value: 'upload',
				name: 'Upload',
				custom: 'upload',
				action: 'Upload a video',
				description: 'Upload a video from a binary property into the content library',
			},
		],
	},
	{
		value: 'day',
		name: 'Day',
		operations: [
			{
				value: 'draft',
				name: 'Check or Save',
				tool: 'draft_day',
				promote: ['save'],
				action: 'Check or save a day',
				description: 'Lay out a day from a list of programmes, check it and save it if asked',
			},
			{
				value: 'fill',
				name: 'Fill',
				tool: 'fill_days',
				action: 'Fill days',
				description: "Fill one or more days from the channel's content",
			},
			{
				value: 'get',
				name: 'Get',
				tool: 'get_day',
				action: 'Get a day',
				description: 'Get what a day will play, in order, on the channel clock',
			},
			{
				value: 'getAll',
				name: 'Get Many',
				tool: 'list_days',
				many: true,
				action: 'Get many days',
				description: 'Get the days of a channel in a date range',
			},
			{
				value: 'move',
				name: 'Move Programme',
				tool: 'move_day_programme',
				action: 'Move a programme',
				description: 'Move a programme to a new start time. The others keep their times.',
			},
			{
				value: 'remove',
				name: 'Remove Programme',
				tool: 'remove_day_programme_leaving_gap',
				action: 'Remove a programme',
				description: 'Remove a programme and leave its time to the gap video',
			},
			{
				value: 'resize',
				name: 'Resize Programme',
				tool: 'resize_day_programme',
				action: 'Resize a programme',
				description: 'Shorten or lengthen a programme. Its neighbours keep their times.',
			},
			{
				value: 'swap',
				name: 'Swap Programmes',
				tool: 'swap_day_programmes',
				action: 'Swap two programmes',
				description: 'Exchange the starts of two programmes on a day',
			},
		],
	},
];

// Tools the node and the trigger call behind the scenes: their routes come from the tool list too.
export const HELPERS = [
	'attach_uploaded_videos',
	'create_source',
	'create_webhook',
	'delete_webhook',
	'get_source',
	'get_upload_link',
	'list_channels',
	'list_sources',
	'list_webhook_event_types',
	'list_webhooks',
	'search_content',
];

// The n8n label and help for each field, by its name in the tool list.
export const FIELDS = {
	add: { displayName: 'Tags to Add', description: 'Tags to add, comma-separated or a JSON array' },
	ad_type: {
		displayName: 'Ad Type',
		description: 'When listing ads: commercial, l_bar, picture_in_picture or split_screen',
	},
	added_after: {
		displayName: 'Added After',
		description: 'Only items added at or after this time',
	},
	channel_id: { channel: true },
	dates: {
		displayName: 'Dates',
		description: 'Days to fill on the channel clock as YYYY-MM-DD, comma-separated or a JSON array',
	},
	day: {
		displayName: 'Day',
		description: "The channel's calendar day, as YYYY-MM-DD",
		placeholder: '2026-12-01',
	},
	description: { displayName: 'Description' },
	duration_seconds: {
		displayName: 'Duration (Seconds)',
		description: 'The new length of the programme in seconds',
	},
	event_id: {
		displayName: 'Event ID',
		description: "The programme's event ID from Get Day, when the item airs more than once",
	},
	first_event_id: {
		displayName: 'First Event ID',
		description: "The first programme's event ID from Get Day, when the item airs more than once",
	},
	first_item_id: {
		displayName: 'First Item ID',
		description: 'The item ID of the first programme',
	},
	first_start: {
		displayName: 'First Start',
		description: 'When the first item airs more than once: its start as HH:MM',
		placeholder: '18:00',
	},
	from: {
		displayName: 'From',
		description: 'First date, as YYYY-MM-DD',
		placeholder: '2026-12-01',
	},
	item_id: { displayName: 'Item ID', description: 'The ID of an item in the content library' },
	item_ids: { displayName: 'Item IDs', description: 'Item IDs, comma-separated or a JSON array' },
	kind: {
		displayName: 'Kind',
		description: 'Source kind: MRSSFeed, UploadedVideos, LiveStream or AdLibrary',
	},
	mode: { displayName: 'Mode' },
	name: { displayName: 'Name' },
	output_size: {
		displayName: 'Output Size',
		description:
			'The size the channel airs at, such as 1920x1080 (the default), 1280x720, 1080x1920 or 720x1280',
		placeholder: '1920x1080',
	},
	overwrite: {
		displayName: 'Overwrite',
		description:
			'Whether to replace what the days already have. Off keeps programmes already on them.',
	},
	programmes: {
		displayName: 'Programmes',
		description:
			'The day in order, as a JSON array of {"item_id": ..., "start": "HH:MM"}. Start is optional and pins a programme to that time.',
		default: '[\n  {\n    "item_id": "",\n    "start": "18:00"\n  }\n]',
	},
	q: { displayName: 'Query', description: 'Text to look for in titles and tags' },
	remove: {
		displayName: 'Tags to Remove',
		description: 'Tags to remove, comma-separated or a JSON array',
	},
	save: {
		displayName: 'Save',
		description: 'Whether to save the day. Off only checks it and returns the problems found.',
	},
	second_event_id: {
		displayName: 'Second Event ID',
		description: "The second programme's event ID from Get Day, when the item airs more than once",
	},
	second_item_id: {
		displayName: 'Second Item ID',
		description: 'The item ID of the second programme',
	},
	second_start: {
		displayName: 'Second Start',
		description: 'When the second item airs more than once: its start as HH:MM',
		placeholder: '19:30',
	},
	source_id: { displayName: 'Source ID', description: 'Only items from this source' },
	start: {
		displayName: 'Start',
		description: 'When the item airs more than once: the start of the one meant, as HH:MM',
		placeholder: '18:00',
	},
	status: { displayName: 'Status', description: 'Playable or skipped' },
	tag: { displayName: 'Tag', description: 'Only items with this tag' },
	text: {
		displayName: 'Text',
		description:
			"Text to look for in titles, tags, descriptions and the provider's keywords and categories",
	},
	timezone: {
		displayName: 'Timezone',
		description:
			'An IANA timezone such as Europe/London. Each day runs midnight to midnight on it.',
		placeholder: 'Europe/London',
	},
	title: { displayName: 'Title' },
	to: {
		displayName: 'To',
		description: 'Last date, as YYYY-MM-DD. At most 62 days after From.',
		placeholder: '2026-12-31',
	},
	to_start: {
		displayName: 'To Start',
		description: 'The new start on the channel clock, as HH:MM',
		placeholder: '18:00',
	},
	untagged: { displayName: 'Untagged', description: 'Whether to return only items with no tags' },
};

// Fields the node handles itself rather than showing them.
export const HIDDEN = ['customer_id', 'page', 'page_size'];
