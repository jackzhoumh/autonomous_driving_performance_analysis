// Browser port of the section, ChunkBody and descriptor-evidence contracts of
// the project-pinned cyber_record reader, writer and protobuf_evidence.py.
#include <cstdint>
#include <limits>
#include <memory>
#include <string>
#include <vector>
#include <google/protobuf/descriptor.h>
#include <google/protobuf/descriptor.pb.h>
#include <google/protobuf/dynamic_message.h>
#include <google/protobuf/io/coded_stream.h>
#include <google/protobuf/io/zero_copy_stream_impl_lite.h>
#include <google/protobuf/wire_format_lite.h>

namespace protobuf = google::protobuf;
using Input = protobuf::io::CodedInputStream;
using Wire = protobuf::internal::WireFormatLite;
namespace {
struct Span {
  uint32_t topic = 0, topic_size = 0, low = 0, high = 0, body = 0, body_size = 0;
};
std::vector<Span> spans;
std::string encoded;

bool Bytes(Input* input, uint32_t* offset, uint32_t* size) {
  if (!input->ReadVarint32(size) || *size > INT32_MAX) return false;
  *offset = static_cast<uint32_t>(input->CurrentPosition());
  return input->Skip(static_cast<int>(*size));
}

bool Envelope(Input* input, Span* span) {
  for (uint32_t tag; (tag = input->ReadTag()) != 0;) {
    switch (tag) {
      case 10:
        if (!Bytes(input,&span->topic,&span->topic_size)) return false;
        break;
      case 16: {
        uint64_t time;
        if (!input->ReadVarint64(&time)) return false;
        span->low = static_cast<uint32_t>(time);
        span->high = static_cast<uint32_t>(time >> 32);
        break;
      }
      case 26:
        if (!Bytes(input,&span->body,&span->body_size)) return false;
        break;
      default:
        if (!Wire::SkipField(input,tag)) return false;
    }
  }
  return input->ConsumedEntireMessage();
}

// Python descriptor pools also accept explicitly named map-entry descriptors.
// C++ requires the synthetic name inferred from the map field. Normalize a
// private copy; fingerprints and exported descriptor bytes remain original.
void NormalizeMaps(protobuf::DescriptorProto* owner, const std::string& prefix) {
  const std::string path = prefix + "." + owner->name();
  for (auto& child : *owner->mutable_nested_type()) {
    if (child.options().map_entry()) {
      for (auto& field : *owner->mutable_field()) {
        if (field.type_name() != path + "." + child.name()) continue;
        std::string name;
        bool upper = true;
        for (char c : field.name()) {
          if (c == '_') { upper = true; continue; }
          name += upper && c >= 'a' && c <= 'z' ? static_cast<char>(c - 'a' + 'A') : c;
          upper = false;
        }
        child.set_name(name + "Entry");
        field.set_type_name(path + "." + child.name());
      }
    }
    NormalizeMaps(&child,path);
  }
}

struct Schema {
  protobuf::DescriptorPool pool{protobuf::DescriptorPool::generated_pool()};
  protobuf::DynamicMessageFactory factory{&pool};
  const protobuf::Descriptor* descriptor = nullptr;
};

bool KnownEnum(const protobuf::FieldDescriptor* field, Input* input) {
  uint64_t value;
  return input->ReadVarint64(&value) &&
      (!field->enum_type()->is_closed() ||
       field->enum_type()->FindValueByNumber(static_cast<int32_t>(value)));
}

// Validate each original occurrence before protobuf merging can discard a
// previous map value or oneof member. Required fields apply after the merge.
bool Recognizes(const protobuf::Descriptor* desc, Input* input, int end_group, unsigned depth) {
  if (depth > 100) return false;
  for (uint32_t tag; (tag = input->ReadTag()) != 0;) {
    const int number = Wire::GetTagFieldNumber(tag);
    const auto wire = Wire::GetTagWireType(tag);
    if (wire == Wire::WIRETYPE_END_GROUP) return end_group == number;
    const auto* field = desc->FindFieldByNumber(number);
    if (!field) field = desc->file()->pool()->FindExtensionByNumber(desc,number);
    if (!field) return false;
    const auto type = field->type();
    const auto expected = Wire::WireTypeForFieldType(static_cast<Wire::FieldType>(type));
    if (wire == Wire::WIRETYPE_LENGTH_DELIMITED && field->is_packable()) {
      uint32_t size;
      if (!input->ReadVarint32(&size) || size > INT32_MAX) return false;
      if (type != protobuf::FieldDescriptor::TYPE_ENUM) {
        if (!input->Skip(static_cast<int>(size))) return false;
      } else {
        auto limit = input->PushLimit(static_cast<int>(size));
        while (input->BytesUntilLimit() > 0) if (!KnownEnum(field,input)) return false;
        input->PopLimit(limit);
      }
    } else if (wire != expected) {
      return false;
    } else if (type == protobuf::FieldDescriptor::TYPE_MESSAGE) {
      uint32_t size;
      if (!input->ReadVarint32(&size) || size > INT32_MAX) return false;
      auto limit = input->PushLimit(static_cast<int>(size));
      if (!Recognizes(field->message_type(),input,0,depth+1) ||
          input->BytesUntilLimit() != 0) return false;
      input->PopLimit(limit);
    } else if (type == protobuf::FieldDescriptor::TYPE_GROUP) {
      if (!Recognizes(field->message_type(),input,number,depth+1)) return false;
    } else if (type == protobuf::FieldDescriptor::TYPE_ENUM) {
      if (!KnownEnum(field,input)) return false;
    } else if (!Wire::SkipField(input,tag)) return false;
  }
  return end_group == 0 && input->ConsumedEntireMessage();
}
}  // namespace

extern "C" {
// Locate precisely one ordinary Zstandard frame (RFC 8878, section 3.1).
// The decompressor independently verifies the frame content and declared size.
int adpa_zstd_frame(const uint8_t* bytes, int size) {
  if (size < 5 || bytes[0] != 0x28 || bytes[1] != 0xb5 ||
      bytes[2] != 0x2f || bytes[3] != 0xfd) return 0;
  const uint8_t descriptor = bytes[4];
  if (descriptor & 8) return 0;
  const bool single = (descriptor & 32) != 0;
  const int dictionaries[] = {0, 1, 2, 4};
  const int lengths[] = {single ? 1 : 0, 2, 4, 8};
  int pos = 5 + !single + dictionaries[descriptor & 3] + lengths[descriptor >> 6];
  bool last;
  do {
    if (pos > size - 3) return 0;
    const uint32_t header = bytes[pos] | (bytes[pos+1] << 8) | (bytes[pos+2] << 16);
    pos += 3;
    last = (header & 1) != 0;
    const uint32_t type = (header >> 1) & 3;
    const uint32_t count = type == 1 ? 1 : header >> 3;
    if (type == 3 || count > static_cast<uint32_t>(size-pos)) return 0;
    pos += static_cast<int>(count);
  } while (!last);
  return size - pos == ((descriptor & 4) ? 4 : 0);
}

int adpa_read_chunk(const uint8_t* bytes, int size) {
  spans.clear();
  Input input(bytes,size);
  for (uint32_t tag; (tag = input.ReadTag()) != 0;) {
    if (tag != 10) { if (!Wire::SkipField(&input,tag)) return -1; continue; }
    uint32_t length;
    if (!input.ReadVarint32(&length) || length > INT32_MAX) return -1;
    auto limit = input.PushLimit(static_cast<int>(length));
    Span message;
    if (!Envelope(&input,&message) || input.BytesUntilLimit() != 0) return -1;
    input.PopLimit(limit);
    spans.push_back(message);
  }
  return input.ConsumedEntireMessage() ? static_cast<int>(spans.size()) : -1;
}
const Span* adpa_spans() { return spans.data(); }

void adpa_begin_chunk() { encoded.clear(); }
int adpa_add_message(const char* topic, uint32_t lo, uint32_t hi, const void* data, int size) {
  if (size < 0) return -1;
  std::string message;
  {
    protobuf::io::StringOutputStream output(&message);
    protobuf::io::CodedOutputStream writer(&output);
    Wire::WriteString(1,topic,&writer);
    Wire::WriteUInt64(2,(static_cast<uint64_t>(hi) << 32) | lo,&writer);
    Wire::WriteTag(3,Wire::WIRETYPE_LENGTH_DELIMITED,&writer);
    writer.WriteVarint32(static_cast<uint32_t>(size));
    writer.WriteRaw(data,size);
  }
  protobuf::io::StringOutputStream output(&encoded);
  protobuf::io::CodedOutputStream writer(&output);
  Wire::WriteBytes(1,message,&writer);
  return 0;
}
const char* adpa_chunk_bytes() { return encoded.data(); }
int adpa_chunk_size() { return static_cast<int>(encoded.size()); }

Schema* adpa_schema(const void* bytes, int size, const char* name) {
  protobuf::FileDescriptorSet set;
  if (!set.ParseFromArray(bytes,size)) return nullptr;
  auto schema = std::make_unique<Schema>();
  std::vector<const protobuf::FileDescriptorProto*> pending;
  for (auto& file : *set.mutable_file()) {
    const std::string prefix = file.package().empty() ? "" : "." + file.package();
    for (auto& message : *file.mutable_message_type()) NormalizeMaps(&message,prefix);
    pending.push_back(&file);
  }
  while (!pending.empty()) {
    const auto before = pending.size();
    for (auto it = pending.begin(); it != pending.end();) {
      const auto& fd = **it;
      bool ready = true;
      for (const auto& dependency : fd.dependency()) if (!schema->pool.FindFileByName(dependency)) ready = false;
      if (!ready) { ++it; continue; }
      if (!schema->pool.FindFileByName(fd.name()) && !schema->pool.BuildFile(fd)) return nullptr;
      it = pending.erase(it);
    }
    if (before == pending.size()) return nullptr;
  }
  schema->descriptor = schema->pool.FindMessageTypeByName(name);
  return schema->descriptor ? schema.release() : nullptr;
}
void adpa_free_schema(Schema* schema) { delete schema; }
int adpa_validate(Schema* schema, const uint8_t* bytes, int size, int evidence) {
  if (!schema || size < 0) return 0;
  std::unique_ptr<protobuf::Message> value(schema->factory.GetPrototype(schema->descriptor)->New());
  if (!value->ParsePartialFromArray(bytes,size)) return -1;
  if (!value->IsInitialized()) return -2;
  if (!evidence) return 1;
  Input input(bytes,size);
  return Recognizes(schema->descriptor,&input,0,0) ? 1 : -3;
}
}
