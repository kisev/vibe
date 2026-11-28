/**
 * The final path segment, tolerating both separators. For display when no catalog
 * name is known: a model file's friendly name starts from its file name.
 */
export function basename(path: string) {
	return path.split(/[/\\]/).pop() ?? path
}
