export interface AudioDevice {
	isDefault: boolean
	isInput: boolean
	/** Outputs only: whether a monitor/loopback source exists. Absent means "not reported". */
	supportsLoopback?: boolean
	id: string
	name: string
}
