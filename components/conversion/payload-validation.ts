import protobuf from 'protobufjs';

/**
 * The pinned protobufjs decoder routes unknown wire fields through skipType and
 * preserves out-of-range closed enum values via raw (including packed enums).
 * Reject them when encountered, before a later oneof or map entry replaces them.
 */
class EvidenceReader extends protobuf.Reader {
  constructor(bytes: Uint8Array) {
    super(bytes);
    this.discardUnknown = false;
  }

  override skipType(): never {
    throw new Error('Unknown Protobuf field or wire type');
  }

  override raw(): never {
    throw new Error('Unknown Protobuf enum value');
  }

  override bytes(): Uint8Array {
    const length = this.size();
    const start = this.pos;
    this.skip(length);
    return super.raw(start, this.pos);
  }
}

function requireInitialized(type: protobuf.Type, value: Record<string, unknown>) {
  for (const field of type.fieldsArray) {
    if (!Object.hasOwn(value, field.name)) {
      if (field.required) throw Error("missing required '" + field.fullName + "'");
      continue;
    }
    const child = field.resolvedType;
    if (!(child instanceof protobuf.Type)) continue;
    const stored = value[field.name] as Record<string, unknown>;
    if (field.map || field.repeated) {
      for (const item of Object.values(stored)) requireInitialized(child, item as Record<string, unknown>);
    } else {
      requireInitialized(child, stored);
    }
  }
}

/** Check required fields on the final merged message when nested fragments are partial. */
export class PayloadValidator {
  private partial?: protobuf.Type;
  private wire?: protobuf.Type;

  constructor(private readonly type: protobuf.Type, private readonly partialType: (expandMaps: boolean) => protobuf.Type) {}

  validate(bytes: Uint8Array, evidence = false): void {
    if (evidence) {
      // Inspect each map entry as its original message, including repeated value fields within one entry.
      this.wire ??= this.partialType(true);
      this.wire.decode(new EvidenceReader(bytes));
    }
    try {
      this.type.decode(bytes);
    } catch (reason) {
      if (!(reason instanceof protobuf.util.ProtocolError)) throw reason;
      this.partial ??= this.partialType(false);
      const merged = this.partial.decode(bytes);
      requireInitialized(this.type, merged as unknown as Record<string, unknown>);
    }
  }
}
