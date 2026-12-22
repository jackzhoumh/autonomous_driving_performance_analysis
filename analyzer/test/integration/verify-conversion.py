"""Inspect downloaded ZIP entries or compare messages with independent record and MCAP readers."""
import hashlib
import itertools
import json
import shutil
from contextlib import nullcontext
from pathlib import Path
import struct
import sys
import tempfile
from zipfile import ZipFile


def verify_zip(archive_path, target=None):
    entries = []
    with ZipFile(archive_path) as archive:
        if target and len(archive.infolist()) != 1:
            raise ValueError("Expected a single converted recording")
        for info in archive.infolist():
            digest = hashlib.sha256()
            # Reading through EOF checks the ZIP CRC as well as the DEFLATE stream.
            with archive.open(info) as source, (open(target, "wb") if target else nullcontext()) as output:
                for chunk in iter(lambda: source.read(1024 * 1024), b""):
                    digest.update(chunk)
                    if output:
                        output.write(chunk)
            entries.append(dict(path=info.filename, size=info.file_size, compressed=info.compress_size,
                                method=info.compress_type, crc32=f"{info.CRC:08x}", sha256=digest.hexdigest()))
    return dict(bytes=Path(archive_path).stat().st_size, entries=entries)


if sys.argv[1] == "--zip":
    print(json.dumps(verify_zip(*sys.argv[2:])))
    sys.exit(0)

sys.path.insert(0, sys.argv[1])
from cyber_record.record import Record
from mcap.reader import make_reader


def channel_evidence(path):
    with open(path, "rb") as stream:
        summary = make_reader(stream, validate_crcs=True).get_summary()
        entries = []
        for channel in summary.channels.values():
            value = channel.metadata.get("cyber_record.descriptor_resolution")
            if value is None:
                continue
            proof = json.loads(value)
            schema = summary.schemas[channel.schema_id]
            assert proof["schema_sha256"] == hashlib.sha256(schema.data).hexdigest()
            entries.append(dict(topic=channel.topic, type=schema.name, evidence=proof))
        return entries


if sys.argv[2] == "--channel-evidence":
    print(json.dumps(channel_evidence(sys.argv[3])))
    sys.exit(0)


def record_rows(path, indexed):
    with Record(str(path), allow_unindexed=not indexed) as record:
        read = record.read_messages if indexed else record.read_messages_section_scan
        for topic, _, timestamp in read():
            yield topic, timestamp, record._reader._last_message_content


def mcap_rows(path, chronological, from_record=False):
    with open(path, "rb") as stream:
        reader = make_reader(stream, validate_crcs=True)
        for _, channel, message in reader.iter_messages(log_time_order=chronological):
            if from_record and message.publish_time != message.log_time:
                raise ValueError(f"MCAP publication and record timestamps differ for {channel.topic} at {message.log_time}")
            yield channel.topic, message.log_time, message.data


def compare(left, right):
    digest = hashlib.sha256()
    count = 0
    topics = set()
    for a, b in itertools.zip_longest(left, right):
        if a != b:
            raise ValueError(f"Message {count} differs: {a and a[:2]} vs {b and b[:2]}")
        topic, stamp, data = a
        name = topic.encode()
        digest.update(struct.pack("<IQQ", len(name), stamp, len(data)))
        digest.update(name)
        digest.update(data)
        count += 1
        topics.add(topic)
    return dict(messages=count, active_topics=len(topics), ordered_sha256=digest.hexdigest())


def selected_channels(path, is_record):
    if is_record:
        with Record(str(path)) as record:
            return {c.name: (c.message_type, c.message_number, bytes(c.proto_desc)) for c in record.get_channel_cache()}
    with open(path, "rb") as stream:
        summary = make_reader(stream, validate_crcs=True).get_summary()
        return {c.topic: (summary.schemas[c.schema_id].name, summary.schemas[c.schema_id].data,
                          json.loads(c.metadata.get("cyber_record.descriptor_resolution", "null")))
                for c in summary.channels.values()}


if sys.argv[2] == "--mcap-record":
    print(json.dumps(compare(mcap_rows(sys.argv[3], True), record_rows(sys.argv[4], True))))
    sys.exit(0)


if sys.argv[2] == "--compare-selected":
    archive_path, reference_path, mode = sys.argv[3:]
    result = {}
    with tempfile.TemporaryDirectory() as scratch, ZipFile(archive_path) as archive:
        for item in archive.infolist():
            assert item.filename == Path(item.filename).name
            web = Path(scratch, "decoded")
            with archive.open(item) as source, web.open("wb") as target:
                shutil.copyfileobj(source, target, 1024 * 1024)
            cli = Path(reference_path, item.filename) if mode == "separate" else Path(reference_path)
            assert selected_channels(web, mode == "record") == selected_channels(cli, mode == "record")
            if mode == "record":
                result[item.filename] = compare(record_rows(cli, True), record_rows(web, True))
            else:
                result[item.filename] = compare(mcap_rows(cli, False, True), mcap_rows(web, False, True))
    print(json.dumps(result))
    sys.exit(0)


def merge_summary(path):
    with open(path, "rb") as stream:
        reader = make_reader(stream, validate_crcs=True)
        summary = reader.get_summary()
        schemas = {channel.topic: (summary.schemas[channel.schema_id].name, summary.schemas[channel.schema_id].data)
                   for channel in summary.channels.values()}
        meta = next(item.metadata for item in reader.iter_metadata() if item.name == "cyber_record.merge.v1")
        fields = ["read_messages", "filtered_messages", "deduplicated_messages", "output_messages"]
        schema_map = json.loads(meta["schema_map"])
        sources = []
        for s in json.loads(meta["sources"]):
            index = s["input_index"]
            names = {v["original_topic"]: v["message_type"] for v in schema_map if index in v["source_file_indices"]}
            choices = s.get("descriptor_resolutions", {})
            entries = [dict(output="merged.mcap", inputIndex=index, source=Path(s["path"]).name,
                            topic=topic, type=names[topic], evidence=choices[topic]) for topic in sorted(choices)]
            sources.append({**{k: s[k] for k in fields}, "skipped": s.get("skipped_messages", 0),
                            "roots": s.get("bundled_schema_roots", {}), "resolutions": entries})
        failures = json.loads(meta.get("skipped_topics", "{}"))
        for failure in failures.values():
            assert failure["reason"]
        mapped = {m["original_topic"] for m in json.loads(meta["schema_map"])}
        assert not failures.keys() & mapped
        return schemas, len(summary.schemas), sources, {t: Path(f["source"]).name for t, f in failures.items()}


result = {}
if sys.argv[2] == "--merge-only":
    merges = sys.argv[3:]
else:
    source_record, converted_mcap, source_mcap, converted_record, *merges = sys.argv[2:]
    result["record_to_mcap"] = compare(record_rows(source_record, False), mcap_rows(converted_mcap, False, from_record=True))
    result["mcap_to_record"] = compare(mcap_rows(source_mcap, True), record_rows(converted_record, True))
if merges:
    merged = compare(mcap_rows(merges[0], False, from_record=True), mcap_rows(merges[1], False, from_record=True))
    reference = merge_summary(merges[0])
    if reference != merge_summary(merges[1]):
        raise ValueError("Merged channels, schemas, per-file counts, recovery evidence or skipped topics differ from cyber_record")
    schemas, schema_count, sources, failures = reference
    result["merged"] = dict(merged, channels=len(schemas), schemas=schema_count, skipped_topics=sorted(failures),
                            skipped_messages=sum(s["skipped"] for s in sources),
                            resolutions=[e for s in sources for e in s["resolutions"]])
print(json.dumps(result))
