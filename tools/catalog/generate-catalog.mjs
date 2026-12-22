import fs from 'node:fs/promises';
import crypto from 'node:crypto';
import protobuf from 'protobufjs';
import { pathToFileURL } from 'node:url';
import { sep } from 'node:path';
import { centuryRoot } from '../../build/paths.ts';
const root = pathToFileURL(centuryRoot(true) + sep);
const source = await fs.readFile(new URL('modules/control/common/control_signal.cc', root), 'utf8');
const reasonSource = await fs.readFile(new URL('modules/control/controller/mpc_controller.cc', root), 'utf8');
const proto = await fs.readFile(new URL('modules/control/proto/control_cmd.proto', root), 'utf8');
const diagnostic = protobuf.parse(proto, { keepCase: true }).root.lookupType('century.control.MpcDiagnosticDebug');
function slots(name) {
  const entries = Object.entries(diagnostic.lookupEnum(name).values);
  const result = Object.fromEntries(entries.map(([label, slot]) => [slot, label]));
  if (!entries.length || Object.keys(result).length !== entries.length || entries.some(([, slot]) => slot < 0 || slot >= 128)) {
    throw Error('Invalid diagnostic slot enum: ' + name);
  }
  return result;
}
const infoSlots = slots('InfoSlot'), faultSlots = slots('FaultSlot');
const keys = new Map([...source.matchAll(/const ControlSignalKey\s+(\w+)\s*=\s*Key\([^;]*?MpcDiagnosticDebug\s*::\s*(\w+)\s*\);/g)].map(m => [m[1], m[2]]));
const faults = {}, faultUnits = {};
for (const [, key, name, unit] of source.matchAll(/\{\s*control_signal::\s*(\w+),\s*"([^"]+)",\s*"([^"]*)"/g)) {
  const id = keys.get(key), slot = diagnostic.lookupEnum('FaultSlot').values[id];
  if (id !== name.toUpperCase().replaceAll('.', '_') || faultSlots[slot] !== id || Object.hasOwn(faults, slot)) {
    throw Error('Unmatched control signal: ' + key);
  }
  faults[slot] = name;
  faultUnits[slot] = unit;
}
if (Object.keys(faults).length !== Object.keys(faultSlots).length || keys.size !== Object.keys(faults).length) throw Error('Incomplete control fault registry');
const reasons = [...reasonSource.match(/kControlReasonNames\s*=\s*\{([\s\S]*?)\};/)[1].matchAll(/"([^"]+)"/g)].map(m => m[1]);
const schema = new protobuf.Root();
for (const file of ['record.proto', 'proto_desc.proto']) protobuf.parse(await fs.readFile(new URL('cyber/proto/' + file, root), 'utf8'), schema, { keepCase: true });
const hash = text => crypto.createHash('sha256').update(text).digest('hex');
await fs.writeFile(new URL('../../components/recording/catalog.json', import.meta.url), JSON.stringify({
  sourceHash: hash(source), protoHash: hash(proto), controllerHash: hash(reasonSource), infoSlots, faultSlots, faults, faultUnits,
  reasons: Object.fromEntries(reasons.map((s, i) => [i, s])), record: schema.toJSON(),
}, null, 2) + '\n');
