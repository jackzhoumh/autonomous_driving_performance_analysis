// Dynamic protobuf field names are supplied by each file's embedded descriptor.
export type Message = Record<string, any>;
export type NativeFrame = 'map' | 'ego' | 'none';
export interface Binding { source: string; path: string; label: string; meaning: string; unit: string; frame: NativeFrame; reverseOffset?: number; defaultValue?: number; }
export interface Anchor { x: number; y: number; heading: number; }
export interface Point { t: number; breakBefore?: boolean; x?: number; y?: number; body?: number; travel?: number; station?: number; speed?: number; acceleration?: number; jerk?: number; kappa?: number; bodyKappa?: number; }
