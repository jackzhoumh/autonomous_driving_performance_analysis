#include <emscripten.h>
#include <glog/logging.h>

namespace {
EM_JS(void, deliver, (int level, const char* text, size_t size), {
  Module['deliver'](level, UTF8ToString(text, size));
});

class BrowserSink final : public google::LogSink {
 public:
  void send(google::LogSeverity level, const char*, const char*, int,
            const google::LogMessageTime&, const char* text, size_t size) override {
    deliver(level, text, size);
  }
};
BrowserSink sink;
}

extern "C" {
EMSCRIPTEN_KEEPALIVE void initialize_log() {
  FLAGS_logtostderr = true;
  google::InitGoogleLogging("analysis");
  google::AddLogSink(&sink);
}

EMSCRIPTEN_KEEPALIVE void write_log(int minimum, int severity, const char* text) {
  FLAGS_minloglevel = minimum;
  switch (severity) {
    case google::GLOG_INFO: LOG(INFO) << text; break;
    case google::GLOG_WARNING: LOG(WARNING) << text; break;
    case google::GLOG_ERROR: LOG(ERROR) << text; break;
    case google::GLOG_FATAL: LOG(FATAL) << text; break;
  }
}
}
