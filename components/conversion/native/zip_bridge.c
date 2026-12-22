// Stream libzip sources to and from the browser without a file-sized WASM allocation.
#include <emscripten.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdlib.h>

#include "zip.h"

typedef struct {
  int input;
  zip_uint64_t size;
  zip_uint64_t position;
  zip_error_t error;
} Source;

EM_ASYNC_JS(int, read_input, (int input, void* data, int size), {
  return await Module['zipIO'].read(input, HEAPU8, data, size);
});
EM_JS(void, open_input, (int input), { Module['zipIO'].open(input); });
EM_JS(int, write_output, (double offset, const void* data, int size), {
  return Module['zipIO'].write(offset, HEAPU8.subarray(data, data + size));
});

EM_JS(int, fill_random, (zip_uint8_t* buffer, zip_uint16_t size), {
  globalThis.crypto.getRandomValues(HEAPU8.subarray(buffer, buffer + size));
  return 1;
});

bool __wrap_zip_secure_random(zip_uint8_t* buffer, zip_uint16_t size) {
  return fill_random(buffer, size) != 0;
}

static zip_int64_t access_source(void* userdata, void* data, zip_uint64_t len,
                                 zip_source_cmd_t cmd) {
  Source* source = userdata;
  const int output = source->input < 0;
  switch (cmd) {
    case ZIP_SOURCE_OPEN:
      source->position = 0;
      if (!output) open_input(source->input);
      return 0;
    case ZIP_SOURCE_CLOSE:
    case ZIP_SOURCE_COMMIT_WRITE:
    case ZIP_SOURCE_ROLLBACK_WRITE:
    case ZIP_SOURCE_REMOVE:
      return 0;
    case ZIP_SOURCE_BEGIN_WRITE:
      source->position = source->size = 0;
      return 0;
    case ZIP_SOURCE_SUPPORTS:
      return output ? ZIP_SOURCE_SUPPORTS_WRITABLE : ZIP_SOURCE_SUPPORTS_READABLE;
    case ZIP_SOURCE_ACCEPT_EMPTY:
      return 1;
    case ZIP_SOURCE_STAT: {
      if (len < sizeof(zip_stat_t)) return -1;
      zip_stat_t* stat = data;
      zip_stat_init(stat);
      stat->size = source->size;
      stat->valid = ZIP_STAT_SIZE;
      return sizeof(*stat);
    }
    case ZIP_SOURCE_TELL:
    case ZIP_SOURCE_TELL_WRITE:
      return (zip_int64_t)source->position;
    case ZIP_SOURCE_SEEK:
    case ZIP_SOURCE_SEEK_WRITE: {
      zip_int64_t next = zip_source_seek_compute_offset(source->position,
          source->size, data, len, &source->error);
      if (next < 0) return -1;
      source->position = (zip_uint64_t)next;
      return 0;
    }
    case ZIP_SOURCE_READ: {
      if (output || source->position == source->size) return 0;
      int count = read_input(source->input, data, (int)(len > 65536 ? 65536 : len));
      if (count <= 0) { zip_error_set(&source->error, ZIP_ER_READ, 0); return -1; }
      source->position += (zip_uint64_t)count;
      return count;
    }
    case ZIP_SOURCE_WRITE: {
      if (!output || len > INT32_MAX ||
          write_output((double)source->position, data, (int)len) < 0) {
        zip_error_set(&source->error, ZIP_ER_WRITE, 0);
        return -1;
      }
      source->position += len;
      if (source->position > source->size) source->size = source->position;
      return (zip_int64_t)len;
    }
    case ZIP_SOURCE_ERROR:
      return zip_error_to_data(&source->error, data, len);
    case ZIP_SOURCE_FREE:
      zip_error_fini(&source->error);
      free(source);
      return 0;
    default:
      zip_error_set(&source->error, ZIP_ER_OPNOTSUPP, 0);
      return -1;
  }
}

static zip_source_t* make_source(int input, double size) {
  Source* source = calloc(1, sizeof(*source));
  if (!source) return NULL;
  source->input = input;
  source->size = (zip_uint64_t)size;
  zip_error_init(&source->error);
  zip_source_t* result = zip_source_function_create(access_source, source, NULL);
  if (!result) { zip_error_fini(&source->error); free(source); }
  return result;
}

zip_t* adpa_zip_open(void) {
  zip_source_t* output = make_source(-1, 0);
  if (!output) return NULL;
  zip_error_t error;
  zip_error_init(&error);
  zip_t* archive = zip_open_from_source(output, ZIP_CREATE | ZIP_TRUNCATE, &error);
  if (!archive) emscripten_log(EM_LOG_ERROR, "libzip: %s", zip_error_strerror(&error));
  zip_error_fini(&error);
  if (!archive) zip_source_free(output);
  return archive;
}

int adpa_zip_add(zip_t* archive, int input, const char* name, double size) {
  zip_source_t* source = make_source(input, size);
  if (!source) return -1;
  zip_int64_t index = zip_file_add(archive, name, source, ZIP_FL_ENC_UTF_8);
  if (index < 0) { zip_source_free(source); return -1; }
  return zip_set_file_compression(archive, (zip_uint64_t)index, ZIP_CM_DEFLATE, 6);
}
