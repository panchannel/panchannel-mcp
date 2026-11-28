import { createHmac, timingSafeEqual } from 'crypto';

/** How far a delivery's timestamp may be from now, in seconds, before it is refused as a replay. */
export const TOLERANCE_SECONDS = 5 * 60;

const PREFIX = 'whsec_';

/**
 * Whether a delivery is signed with this secret (Standard Webhooks): the webhook-signature header
 * holds `v1,<base64 HMAC-SHA256 of "{id}.{timestamp}.{raw body}">` entries separated by spaces,
 * keyed with the bytes the secret encodes after `whsec_`.
 */
export function isSigned(
	secret: string,
	headers: { id?: string; timestamp?: string; signature?: string },
	body: Buffer,
	nowSeconds: number,
): boolean {
	const { id, timestamp, signature } = headers;
	if (!secret.startsWith(PREFIX) || !id || !timestamp || !signature) return false;
	if (!/^\d+$/.test(timestamp)) return false;
	if (Math.abs(nowSeconds - Number(timestamp)) > TOLERANCE_SECONDS) return false;
	const key = Buffer.from(secret.slice(PREFIX.length), 'base64');
	const expected = createHmac('sha256', key).update(`${id}.${timestamp}.`).update(body).digest();
	return signature.split(' ').some((entry) => {
		const [version, value] = entry.split(',', 2);
		if (version !== 'v1' || !value) return false;
		const given = Buffer.from(value, 'base64');
		return given.length === expected.length && timingSafeEqual(given, expected);
	});
}
