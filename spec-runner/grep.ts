export function parseGrep(pattern?: string) {
	if (!pattern) return undefined;
	const match = pattern.match(/^\/(.*)\/([dgimsuvy]*)$/);
	if (!match) return new RegExp(pattern);
	return new RegExp(match[1] ?? '', match[2]);
}
