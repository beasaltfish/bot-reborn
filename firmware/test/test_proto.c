#include <stdlib.h>
#include <cJSON.h>
#include "check.h"
#include "proto.h"

static const char *type_name(msg_type_t t) {
  switch (t) {
    case MSG_WELCOME: return "welcome"; case MSG_REJECT: return "reject";
    case MSG_MOVE: return "move";       case MSG_STOP: return "stop";
    case MSG_HUSH: return "hush";       case MSG_STATE: return "state";
    case MSG_PING: return "ping";       case MSG_PONG: return "pong";
    case MSG_CMD: return "cmd";
    case MSG_CONFIGURE: return "configure";
    default: return "null";
  }
}

static char *read_file(const char *path) {
  FILE *f = fopen(path, "rb");
  if (!f) { perror(path); exit(1); }
  fseek(f, 0, SEEK_END);
  long n = ftell(f);
  rewind(f);
  char *buf = malloc((size_t)n + 1);
  if (fread(buf, 1, (size_t)n, f) != (size_t)n) exit(1);
  buf[n] = '\0';
  fclose(f);
  return buf;
}

/* The shared vectors: core/protocol.js agrees with every one of them
   (test/firmware-vectors.test.js), so this is the C parser agreeing with JS. */
static void agrees_with_the_shared_vectors(void) {
  char *text = read_file(VECTORS);
  cJSON *all = cJSON_Parse(text);
  CHECK(cJSON_IsArray(all));
  int n = 0;
  cJSON *v;
  cJSON_ArrayForEach(v, all) {
    const char *msg = cJSON_GetObjectItem(v, "text")->valuestring;
    cJSON *want = cJSON_GetObjectItem(v, "type");
    const char *want_name = cJSON_IsString(want) ? want->valuestring : "null";
    brain_msg_t m = proto_parse(msg, strlen(msg));
    if (strcmp(type_name(m.type), want_name) != 0) {
      fprintf(stderr, "vector %s: got %s, want %s\n", msg, type_name(m.type), want_name);
      check_failures++;
    }
    n++;
  }
  CHECK(n > 20);
  cJSON_Delete(all);
  free(text);
}

static void reads_a_moves_fields(void) {
  const char *s = "{\"type\":\"move\",\"drive\":\"backward\",\"steer\":\"right\",\"ms\":750}";
  brain_msg_t m = proto_parse(s, strlen(s));
  CHECK_EQ_INT(m.type, MSG_MOVE);
  CHECK_EQ_INT(m.drive, DRIVE_BACKWARD);
  CHECK_EQ_INT(m.steer, STEER_RIGHT);
  CHECK_EQ_INT(m.ms, 750);
}

static void reads_text_fields_and_cuts_them_short(void) {
  const char *r = "{\"type\":\"reject\",\"reason\":\"busy\"}";
  brain_msg_t rm = proto_parse(r, strlen(r));
  CHECK_EQ_STR(rm.text, "busy");
  const char *s = "{\"type\":\"state\",\"state\":\"SPEAKING\"}";
  brain_msg_t sm = proto_parse(s, strlen(s));
  CHECK_EQ_STR(sm.text, "SPEAKING");
  const char *w = "{\"type\":\"welcome\",\"name\":\"A name far longer than twenty-three bytes\"}";
  brain_msg_t m = proto_parse(w, strlen(w));
  CHECK_EQ_INT(m.type, MSG_WELCOME);
  CHECK_EQ_INT(strlen(m.text), sizeof m.text - 1);
}

static void parses_only_len_bytes(void) {
  /* A WebSocket payload is not NUL-terminated. */
  const char *s = "{\"type\":\"stop\"}GARBAGE";
  CHECK_EQ_INT(proto_parse(s, 15).type, MSG_STOP);
}

static void a_fault_is_not_a_message_to_ignore_wrongly(void) {
  /* The brain tells bodies about a failing layer; this firmware has no screen
   * for it yet and must skip it. JS and C deliberately disagree here, so the
   * case lives outside brain-messages.json. */
  const char *s = "{\"type\":\"fault\",\"part\":\"llm\",\"status\":401,\"kind\":\"http\"}";
  CHECK_EQ_INT(proto_parse(s, strlen(s)).type, 0);
}

static void writes_a_hello_cjson_reads_back(void) {
  char buf[128];
  int n = proto_hello(buf, sizeof buf, "0123456789abcdef0123456789abcdef");
  CHECK(n > 0);
  CHECK_EQ_INT(n, strlen(buf));
  cJSON *j = cJSON_Parse(buf);
  CHECK_EQ_STR(cJSON_GetObjectItem(j, "type")->valuestring, "hello");
  CHECK_EQ_INT(cJSON_GetObjectItem(j, "protocol")->valueint, 2);
  CHECK_EQ_STR(cJSON_GetObjectItem(j, "token")->valuestring, "0123456789abcdef0123456789abcdef");
  cJSON_Delete(j);
  CHECK_EQ_INT(proto_hello(buf, 10, "0123456789abcdef0123456789abcdef"), -1);
}

static void ping_and_pong_are_what_the_brain_parses(void) {
  CHECK_EQ_STR(PROTO_PING, "{\"type\":\"ping\"}");
  CHECK_EQ_STR(PROTO_PONG, "{\"type\":\"pong\"}");
}

static void textasm_joins_a_frame_sent_in_three_parts(void) {
  textasm_t t = {0};
  const char *msg = "{\"type\":\"state\",\"state\":\"THINKING\"}";
  size_t n = strlen(msg);
  CHECK(!textasm_feed(&t, msg, 10, 0, n));
  CHECK(!textasm_feed(&t, msg + 10, 10, 10, n));
  CHECK(textasm_feed(&t, msg + 20, n - 20, 20, n));
  CHECK_EQ_STR(t.buf, msg);
  CHECK_EQ_INT(proto_parse(t.buf, t.len).type, MSG_STATE);
}

static void textasm_starts_over_at_offset_zero(void) {
  textasm_t t = {0};
  CHECK(!textasm_feed(&t, "{\"type\":", 8, 0, 20));
  CHECK(textasm_feed(&t, "{\"type\":\"hush\"}", 15, 0, 15));
  CHECK_EQ_STR(t.buf, "{\"type\":\"hush\"}");
}

static void textasm_drops_an_overlong_frame(void) {
  textasm_t t = {0};
  static char big[PROTO_TEXT_MAX + 16];
  memset(big, 'x', sizeof big);
  size_t big_n = PROTO_TEXT_MAX + 8;
  CHECK(!textasm_feed(&t, big, 300, 0, big_n));
  CHECK(!textasm_feed(&t, big + 300, big_n - 300, 300, big_n));
  CHECK(textasm_feed(&t, "{\"type\":\"stop\"}", 15, 0, 15));
  CHECK_EQ_STR(t.buf, "{\"type\":\"stop\"}");
}

/* The bridge's pin ops: a pin number, a level and its safe (core/protocol.js). */
static void reads_a_cmd(void) {
  const char *write = "{\"type\":\"cmd\",\"id\":7,\"op\":\"pin.write\",\"args\":{\"pin\":5,\"level\":1},\"safe\":0,\"timeoutMs\":500}";
  brain_msg_t m = proto_parse(write, strlen(write));
  CHECK_EQ_INT(m.type, MSG_CMD);
  CHECK_EQ_INT(m.cmd_id, 7);
  CHECK_EQ_INT(m.cmd_pin, 5);
  CHECK(m.cmd_pin_write);
  CHECK_EQ_INT(m.cmd_level, 1);
  CHECK_EQ_INT(m.cmd_safe, 0);
  CHECK_EQ_STR(m.cmd_op, "pin.write");
  CHECK_EQ_STR(m.raw, "{\"pin\":5,\"level\":1}");

  const char *read = "{\"type\":\"cmd\",\"id\":8,\"op\":\"pin.read\",\"args\":{\"pin\":4}}";
  brain_msg_t r = proto_parse(read, strlen(read));
  CHECK_EQ_INT(r.type, MSG_CMD);
  CHECK(!r.cmd_pin_write);
  CHECK_EQ_INT(r.cmd_pin, 4);
  CHECK_EQ_STR(r.cmd_op, "pin.read");
  CHECK_EQ_STR(r.raw, "{\"pin\":4}");

  const char *bad[] = {
    "{\"type\":\"cmd\",\"id\":0,\"op\":\"pin.read\",\"args\":{\"pin\":4}}",
    "{\"type\":\"cmd\",\"id\":256,\"op\":\"pin.read\",\"args\":{\"pin\":4}}",
    "{\"type\":\"cmd\",\"id\":7,\"op\":\"pin.read\"}",
    "{\"type\":\"cmd\",\"id\":7,\"op\":\"pin.read\",\"args\":[4]}",
    "{\"type\":\"cmd\",\"id\":7,\"op\":\"pin.read\",\"args\":null}",
    "{\"type\":\"cmd\",\"id\":7,\"args\":{\"pin\":4}}",
  };
  for (size_t i = 0; i < sizeof bad / sizeof bad[0]; i++) {
    CHECK_EQ_INT(proto_parse(bad[i], strlen(bad[i])).type, MSG_NONE);
  }
}

/* Every bridge op keeps its name and its args as JSON; the bridge app decides
   what the args mean (body plugins design §6). */
static void reads_each_bridge_op(void) {
  struct { int id; const char *text; const char *op; const char *raw;
           int pin; int level; int safe; } cases[] = {
    { 1, "{\"type\":\"cmd\",\"id\":1,\"op\":\"pin.write\",\"args\":{\"pin\":5,\"level\":1},\"safe\":0,\"timeoutMs\":200}",
      "pin.write", "{\"pin\":5,\"level\":1}", 5, 1, 0 },
    { 2, "{\"type\":\"cmd\",\"id\":2,\"op\":\"pin.read\",\"args\":{\"pin\":4},\"timeoutMs\":200}",
      "pin.read", "{\"pin\":4}", 4, 0, 0 },
    /* pwm's safe is the output's, and reaches the bridge like a write's. */
    { 3, "{\"type\":\"cmd\",\"id\":3,\"op\":\"pwm\",\"args\":{\"pin\":5,\"us\":1450},\"safe\":1,\"timeoutMs\":200}",
      "pwm", "{\"pin\":5,\"us\":1450}", 5, 0, 1 },
    { 4, "{\"type\":\"cmd\",\"id\":4,\"op\":\"i2c.read\",\"args\":{\"target\":\"env\",\"read\":8},\"timeoutMs\":400}",
      "i2c.read", "{\"target\":\"env\",\"read\":8}", 0, 0, 0 },
    { 5, "{\"type\":\"cmd\",\"id\":5,\"op\":\"i2c.write\",\"args\":{\"target\":\"env\",\"write\":[247,1,2]},\"timeoutMs\":400}",
      "i2c.write", "{\"target\":\"env\",\"write\":[247,1,2]}", 0, 0, 0 },
    { 6, "{\"type\":\"cmd\",\"id\":6,\"op\":\"adc.read\",\"args\":{\"target\":\"light\"},\"timeoutMs\":100}",
      "adc.read", "{\"target\":\"light\"}", 0, 0, 0 },
    /* The wire's vocabulary is closed, but the parser only carries the name:
       the bridge refuses what it does not know, by that name. */
    { 9, "{\"type\":\"cmd\",\"id\":9,\"op\":\"device.sample\",\"args\":{\"device\":\"env\"}}",
      "device.sample", "{\"device\":\"env\"}", 0, 0, 0 },
  };
  for (size_t i = 0; i < sizeof cases / sizeof cases[0]; i++) {
    brain_msg_t m = proto_parse(cases[i].text, strlen(cases[i].text));
    if (m.type != MSG_CMD) {
      fprintf(stderr, "cmd case %zu: got %s\n", i, type_name(m.type));
      check_failures++;
      continue;
    }
    CHECK_EQ_INT(m.cmd_id, cases[i].id);
    CHECK_EQ_STR(m.cmd_op, cases[i].op);
    CHECK_EQ_STR(m.raw, cases[i].raw);
    CHECK_EQ_INT(m.cmd_pin, cases[i].pin);
    CHECK_EQ_INT(m.cmd_level, cases[i].level);
    CHECK_EQ_INT(m.cmd_safe, cases[i].safe);
  }
}

/* protocol.js wireOpProblem refuses a malformed known op; so does the parser,
   so a frame the brain must never send is never a message. An unknown name
   still parses (the bridge refuses it by name). */
static void refuses_a_malformed_known_op(void) {
  const char *bad[] = {
    "{\"type\":\"cmd\",\"id\":7,\"op\":\"pin.read\",\"args\":{\"pin\":49}}",
    "{\"type\":\"cmd\",\"id\":7,\"op\":\"pin.write\",\"args\":{\"pin\":5,\"level\":2},\"safe\":0}",
    "{\"type\":\"cmd\",\"id\":7,\"op\":\"pin.write\",\"args\":{\"pin\":5,\"level\":1},\"safe\":2}",
    "{\"type\":\"cmd\",\"id\":7,\"op\":\"pin.write\",\"args\":{\"pin\":5}}",
    "{\"type\":\"cmd\",\"id\":7,\"op\":\"pwm\",\"args\":{\"pin\":5},\"safe\":0}",
    "{\"type\":\"cmd\",\"id\":7,\"op\":\"pwm\",\"args\":{\"pin\":5,\"us\":20001},\"safe\":0}",
    "{\"type\":\"cmd\",\"id\":7,\"op\":\"pwm\",\"args\":{\"pin\":5,\"us\":-1},\"safe\":0}",
    "{\"type\":\"cmd\",\"id\":7,\"op\":\"pwm\",\"args\":{\"pin\":5,\"us\":\"fast\"},\"safe\":0}",
    "{\"type\":\"cmd\",\"id\":7,\"op\":\"pwm\",\"args\":{\"pin\":5,\"us\":1450}}",
    "{\"type\":\"cmd\",\"id\":7,\"op\":\"i2c.read\",\"args\":{\"target\":\"\",\"read\":8}}",
    "{\"type\":\"cmd\",\"id\":7,\"op\":\"i2c.read\",\"args\":{\"target\":\"  \",\"read\":8}}",
    "{\"type\":\"cmd\",\"id\":7,\"op\":\"i2c.read\",\"args\":{\"target\":\"env\"}}",
    "{\"type\":\"cmd\",\"id\":7,\"op\":\"i2c.read\",\"args\":{\"target\":\"env\",\"read\":0}}",
    "{\"type\":\"cmd\",\"id\":7,\"op\":\"i2c.read\",\"args\":{\"target\":\"env\",\"read\":65}}",
    "{\"type\":\"cmd\",\"id\":7,\"op\":\"i2c.read\",\"args\":{\"target\":\"env\",\"read\":2.5}}",
    "{\"type\":\"cmd\",\"id\":7,\"op\":\"i2c.read\",\"args\":{\"target\":\"env\",\"read\":8,\"address\":118}}",
    "{\"type\":\"cmd\",\"id\":7,\"op\":\"i2c.write\",\"args\":{\"target\":\"env\"}}",
    "{\"type\":\"cmd\",\"id\":7,\"op\":\"i2c.write\",\"args\":{\"target\":\"env\",\"write\":[]}}",
    "{\"type\":\"cmd\",\"id\":7,\"op\":\"i2c.write\",\"args\":{\"target\":\"env\",\"write\":[256]}}",
    "{\"type\":\"cmd\",\"id\":7,\"op\":\"i2c.write\",\"args\":{\"target\":\"env\",\"write\":[\"1\"]}}",
    "{\"type\":\"cmd\",\"id\":7,\"op\":\"i2c.write\",\"args\":{\"target\":\"env\",\"write\":[1],\"pin\":5}}",
    "{\"type\":\"cmd\",\"id\":7,\"op\":\"adc.read\",\"args\":{\"target\":\"\\t\"}}",
    "{\"type\":\"cmd\",\"id\":7,\"op\":\"adc.read\",\"args\":{\"target\":\"light\",\"pin\":34}}",
  };
  for (size_t i = 0; i < sizeof bad / sizeof bad[0]; i++) {
    CHECK_EQ_INT(proto_parse(bad[i], strlen(bad[i])).type, MSG_NONE);
  }

  /* 65 bytes is one over the bound (core/protocol.js isByteList). */
  char big[256];
  size_t used = (size_t)snprintf(big, sizeof big,
    "{\"type\":\"cmd\",\"id\":7,\"op\":\"i2c.write\",\"args\":{\"target\":\"env\",\"write\":[");
  for (int i = 0; i < 65; i++) {
    used += (size_t)snprintf(big + used, sizeof big - used, i ? ",0" : "0");
  }
  snprintf(big + used, sizeof big - used, "]}}");
  CHECK_EQ_INT(proto_parse(big, strlen(big)).type, MSG_NONE);

  /* us is a finite number, not only a whole one: core/io-program.js's map can
     land between two microseconds, and core/protocol.js accepts that. */
  const char *fractional = "{\"type\":\"cmd\",\"id\":7,\"op\":\"pwm\",\"args\":{\"pin\":5,\"us\":1450.5},\"safe\":0}";
  CHECK_EQ_INT(proto_parse(fractional, strlen(fractional)).type, MSG_CMD);
}

/* `configure` is kept whole: the bridge app's resource table parses the JSON
   (bridge_config), not this message table. */
static void keeps_a_configure_whole(void) {
  const char *s = "{ \"type\": \"configure\", \"capabilities\": [\"hear\", \"speak\"], "
                  "\"channels\": [\"audio-in\"], \"resources\": [{\"kind\": \"gpio\", \"name\": \"led\", "
                  "\"gpio\": 5, \"direction\": \"output\", \"safe\": 0}] }";
  brain_msg_t m = proto_parse(s, strlen(s));
  CHECK_EQ_INT(m.type, MSG_CONFIGURE);
  CHECK_EQ_STR(m.raw, s);
  CHECK_EQ_INT(strlen(m.raw), strlen(s));
}

/* A configure of exactly `total` bytes: a long capability pads the JSON. */
static size_t build_configure(char *s, size_t total) {
  const char *prefix = "{\"type\":\"configure\",\"capabilities\":[\"";
  const char *suffix = "\"],\"channels\":[],\"resources\":[]}";
  size_t head = strlen(prefix), tail = strlen(suffix);
  size_t pad = total - head - tail;
  memcpy(s, prefix, head);
  memset(s + head, 'a', pad);
  memcpy(s + head + pad, suffix, tail + 1);
  return total;
}

/* raw[PROTO_TEXT_MAX] holds PROTO_TEXT_MAX - 1 bytes and the NUL. textasm
   already drops a longer frame; proto_parse refuses it even when called
   directly. */
static void refuses_a_configure_over_the_text_budget(void) {
  static char s[PROTO_TEXT_MAX + 16];

  size_t n = build_configure(s, PROTO_TEXT_MAX - 1);
  brain_msg_t m = proto_parse(s, n);
  CHECK_EQ_INT(m.type, MSG_CONFIGURE);
  CHECK_EQ_INT(strlen(m.raw), PROTO_TEXT_MAX - 1);
  CHECK_EQ_STR(m.raw, s);

  n = build_configure(s, PROTO_TEXT_MAX);
  CHECK_EQ_INT(proto_parse(s, n).type, MSG_NONE);
}

static void writes_a_result(void) {
  char buf[128];
  CHECK_EQ_INT(proto_result_value(buf, sizeof buf, 7, 1), (int)strlen("{\"type\":\"result\",\"id\":7,\"ok\":true,\"value\":1}"));
  CHECK_EQ_STR(buf, "{\"type\":\"result\",\"id\":7,\"ok\":true,\"value\":1}");
  CHECK_EQ_INT(proto_result_error(buf, sizeof buf, 8, "pin is not an output"),
               (int)strlen("{\"type\":\"result\",\"id\":8,\"ok\":false,\"error\":\"pin is not an output\"}"));
  CHECK_EQ_STR(buf, "{\"type\":\"result\",\"id\":8,\"ok\":false,\"error\":\"pin is not an output\"}");
  CHECK_EQ_INT(proto_result_value(buf, 10, 7, 1), -1);
}

/* The bridge's answer to `configure`: only ok:true opens the gate (body plugins
   design §6). The refused phrase is quoted as is, like result's. */
static void writes_a_configured(void) {
  char buf[128];
  CHECK_EQ_INT(proto_configured(buf, sizeof buf, true, NULL),
               (int)strlen("{\"type\":\"configured\",\"ok\":true}"));
  CHECK_EQ_STR(buf, "{\"type\":\"configured\",\"ok\":true}");
  CHECK_EQ_INT(proto_configured(buf, sizeof buf, false, "i2c sda is reserved"),
               (int)strlen("{\"type\":\"configured\",\"ok\":false,\"error\":\"i2c sda is reserved\"}"));
  CHECK_EQ_STR(buf, "{\"type\":\"configured\",\"ok\":false,\"error\":\"i2c sda is reserved\"}");
  CHECK_EQ_INT(proto_configured(buf, 10, true, NULL), -1);
}

/* i2c.read and adc.read answer with numbers; an i2c.read of many bytes answers
   with an array, which is still `value` (core/protocol.js: result). */
static void writes_a_byte_result(void) {
  char buf[128];
  const int bytes[] = { 0, 127, 255 };
  const char *got = "{\"type\":\"result\",\"id\":9,\"ok\":true,\"value\":[0,127,255]}";
  CHECK_EQ_INT(proto_result_bytes(buf, sizeof buf, 9, bytes, 3), (int)strlen(got));
  CHECK_EQ_STR(buf, got);

  const char *empty = "{\"type\":\"result\",\"id\":2,\"ok\":true,\"value\":[]}";
  CHECK_EQ_INT(proto_result_bytes(buf, sizeof buf, 2, NULL, 0), (int)strlen(empty));
  CHECK_EQ_STR(buf, empty);

  /* 65 is one over the bound, a byte outside 0..255 is not a byte, and a
     NULL list with n > 0 is a caller bug, not a frame. */
  static int too_many[PROTO_MAX_BYTES + 1];
  CHECK_EQ_INT(proto_result_bytes(buf, sizeof buf, 9, too_many, PROTO_MAX_BYTES + 1), -1);
  const int high[] = { 0, 256 };
  const int low[] = { -1, 0 };
  CHECK_EQ_INT(proto_result_bytes(buf, sizeof buf, 9, high, 2), -1);
  CHECK_EQ_INT(proto_result_bytes(buf, sizeof buf, 9, low, 2), -1);
  CHECK_EQ_INT(proto_result_bytes(buf, sizeof buf, 9, NULL, 1), -1);

  CHECK_EQ_INT(proto_result_bytes(buf, 20, 9, bytes, 3), -1);
}

/* A table sentence may name a resource kind that came off the wire, so a
   quote, a backslash or a control character in it must not make a frame the
   brain drops. */
static void escapes_a_configured_phrase(void) {
  char buf[128];
  const char *phrase = "unknown resource kind \"p\\wm\"\n";
  int n = proto_configured(buf, sizeof buf, false, phrase);
  CHECK(n > 0);
  cJSON *j = cJSON_Parse(buf);
  CHECK(cJSON_IsObject(j));
  CHECK_EQ_STR(cJSON_GetObjectItem(j, "error")->valuestring, phrase);
  cJSON_Delete(j);

  n = proto_result_error(buf, sizeof buf, 8, phrase);
  CHECK(n > 0);
  j = cJSON_Parse(buf);
  CHECK(cJSON_IsObject(j));
  CHECK_EQ_STR(cJSON_GetObjectItem(j, "error")->valuestring, phrase);
  cJSON_Delete(j);

  /* The escaped form is longer, so a buffer that held the raw phrase can now
     be too small; that is a refusal, not a cut frame. 42 is one over the
     fixed prefix, so the buffer ends exactly at the escaped body: the failure
     is on the escaping path, not just before it. */
  const size_t escaped_len = strlen(phrase) + 2 + 1 + 5;  /* two quotes, one backslash, one newline */
  CHECK_EQ_INT(proto_configured(buf, 42 + escaped_len - 1, false, phrase), -1);

  /* A phrase pointer can be NULL: it is an empty error, not a crash. */
  CHECK_EQ_INT(proto_result_error(buf, sizeof buf, 8, NULL),
               (int)strlen("{\"type\":\"result\",\"id\":8,\"ok\":false,\"error\":\"\"}"));
  CHECK_EQ_STR(buf, "{\"type\":\"result\",\"id\":8,\"ok\":false,\"error\":\"\"}");
}

/* Every sentence the table can emit, fed to proto_configured, parses back.
   The same file is read by test/firmware-vectors.test.js through
   core/protocol.js. */
static void every_table_sentence_is_a_json_frame(void) {
  char *text = read_file(BRIDGE_ERRORS);
  cJSON *all = cJSON_Parse(text);
  CHECK(cJSON_IsArray(all));
  int n = 0;
  cJSON *sentence;
  cJSON_ArrayForEach(sentence, all) {
    CHECK(cJSON_IsString(sentence));
    char buf[256];
    CHECK(proto_configured(buf, sizeof buf, false, sentence->valuestring) > 0);
    cJSON *frame = cJSON_Parse(buf);
    if (!cJSON_IsObject(frame)) {
      fprintf(stderr, "table sentence is not a frame: %s\n", sentence->valuestring);
      check_failures++;
    } else {
      CHECK_EQ_STR(cJSON_GetObjectItem(frame, "error")->valuestring, sentence->valuestring);
    }
    cJSON_Delete(frame);
    n++;
  }
  CHECK(n >= 20);
  cJSON_Delete(all);
  free(text);
}

static void the_bridge_hello_is_protocol_three(void) {
  char buf[96];
  int n = proto_hello_version(buf, sizeof buf, "tok", PROTO_BRIDGE_VERSION);
  CHECK_EQ_INT(n, (int)strlen("{\"type\":\"hello\",\"protocol\":3,\"token\":\"tok\"}"));
  CHECK_EQ_STR(buf, "{\"type\":\"hello\",\"protocol\":3,\"token\":\"tok\"}");
}

/* The screen's hello is the body's, plus the size of the panel (server/screen-link.js). */
static void the_screen_hello_carries_the_panel_size(void) {
  char buf[256];
  int n = proto_hello_screen(buf, sizeof buf, "0123456789abcdef0123456789abcdef", 320, 240);
  const char *want = "{\"type\":\"hello\",\"protocol\":2,\"token\":\"0123456789abcdef0123456789abcdef\",\"screen\":{\"w\":320,\"h\":240}}";
  CHECK_EQ_INT(n, (int)strlen(want));
  CHECK_EQ_STR(buf, want);
  CHECK_EQ_INT(proto_hello_screen(buf, 20, "0123456789abcdef0123456789abcdef", 320, 240), -1);
}

int main(void) {
  reads_a_cmd();
  reads_each_bridge_op();
  refuses_a_malformed_known_op();
  keeps_a_configure_whole();
  refuses_a_configure_over_the_text_budget();
  writes_a_result();
  writes_a_configured();
  writes_a_byte_result();
  escapes_a_configured_phrase();
  every_table_sentence_is_a_json_frame();
  the_bridge_hello_is_protocol_three();
  the_screen_hello_carries_the_panel_size();
  agrees_with_the_shared_vectors();
  reads_a_moves_fields();
  reads_text_fields_and_cuts_them_short();
  parses_only_len_bytes();
  a_fault_is_not_a_message_to_ignore_wrongly();
  writes_a_hello_cjson_reads_back();
  ping_and_pong_are_what_the_brain_parses();
  textasm_joins_a_frame_sent_in_three_parts();
  textasm_starts_over_at_offset_zero();
  textasm_drops_an_overlong_frame();
  CHECK_DONE();
}
