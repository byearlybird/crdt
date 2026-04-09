export function mustGet<K, V>(map: ReadonlyMap<K, V>, key: K): V {
	const value = map.get(key);
	if (value === undefined) {
		throw new Error(`Invariant: missing key ${String(key)}`);
	}
	return value;
}
