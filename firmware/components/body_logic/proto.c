#include <ctype.h>
#include <stdio.h>
#include <string.h>
#include <cJSON.h>
#include "proto.h"

const char PROTO_PING[] = "{\"type\":\"ping\"}";
const char PROTO_SHAKE[] = "{\"type\":\"shake\"}";
const char PROTO_PONG[] = "{\"type\":\"pong\"}";

static const char *string_of(const cJSON *obj, const char *key) {
  const cJSON *v = cJSON_GetObjectItemCaseSensitive(obj, key);
  return cJSON_IsString(v) ? v->valuestring : NULL;
}

static void copy_str(char *dst, size_t cap, const char *s) {
  strncpy(dst, s, cap - 1);
  dst[cap - 1] = '\0';
}

static void copy_text(brain_msg_t *m, const char *s) {
  copy_str(m->text, sizeof m->text, s);
}

/* protocol.js: Number.isInteger(m.ms) && 1 <= ms <= MAX_MOVE_MS */
static bool read_move(const cJSON *j, brain_msg_t *m) {
  const char *drive = string_of(j, "drive");
  const char *steer = string_of(j, "steer");
  const cJSON *ms = cJSON_GetObjectItemCaseSensitive(j, "ms");
  if (!drive || !steer || !cJSON_IsNumber(ms)) return false;
  double v = ms->valuedouble;
  if (v != (double)(int)v || v < 1 || v > PROTO_MAX_MOVE_MS) return false;

  if (strcmp(drive, "forward") == 0) m->drive = DRIVE_FORWARD;
  else if (strcmp(drive, "backward") == 0) m->drive = DRIVE_BACKWARD;
  else return false;

  if (strcmp(steer, "left") == 0) m->steer = STEER_LEFT;
  else if (strcmp(steer, "right") == 0) m->steer = STEER_RIGHT;
  else if (strcmp(steer, "straight") == 0) m->steer = STEER_STRAIGHT;
  else return false;

  m->ms = (int)v;
  return true;
}

/* protocol.js: Number.isInteger(v) && low <= v <= high */
static bool whole_between(const cJSON *v, int low, int high) {
  return cJSON_IsNumber(v) && v->valuedouble == (double)v->valueint
    && v->valueint >= low && v->valueint <= high;
}

/* protocol.js: typeof target === 'string' && target.trim() !== '' */
static bool names_resource(const cJSON *args) {
  const char *target = string_of(args, "target");
  if (!target) return false;
  for (; *target; target++) {
    if (!isspace((unsigned char)*target)) return true;
  }
  return false;
}

/* protocol.js: an i2c/adc op carries no address or pin; the resource names them. */
static bool no_address_or_pin(const cJSON *args) {
  return !cJSON_GetObjectItemCaseSensitive(args, "address")
    && !cJSON_GetObjectItemCaseSensitive(args, "pin");
}

/* protocol.js isByteList: 1..64 whole bytes 0..255. */
static bool byte_list(const cJSON *v) {
  if (!cJSON_IsArray(v)) return false;
  int n = cJSON_GetArraySize(v);
  if (n < 1 || n > 64) return false;
  const cJSON *byte;
  cJSON_ArrayForEach(byte, v) {
    if (!whole_between(byte, 0, 255)) return false;
  }
  return true;
}

/* protocol.js wireOpProblem's known shapes: pin.write/pin.read, pwm, i2c.read,
   i2c.write, adc.read. True when the args fit, or when the name is not one of
   them — only the bridge can refuse a name it does not know. */
static bool known_op_args(const char *op, const cJSON *j, const cJSON *args,
                          brain_msg_t *m) {
  const cJSON *pin = cJSON_GetObjectItemCaseSensitive(args, "pin");

  if (strcmp(op, "pin.write") == 0) {
    const cJSON *level = cJSON_GetObjectItemCaseSensitive(args, "level");
    const cJSON *safe = cJSON_GetObjectItemCaseSensitive(j, "safe");
    if (!whole_between(pin, 0, PROTO_MAX_GPIO) || !whole_between(level, 0, 1)
        || !whole_between(safe, 0, 1)) return false;
    m->cmd_pin_write = true;
    m->cmd_pin = pin->valueint;
    m->cmd_level = level->valueint;
    m->cmd_safe = safe->valueint;
  } else if (strcmp(op, "pin.read") == 0) {
    if (!whole_between(pin, 0, PROTO_MAX_GPIO)) return false;
    m->cmd_pin_write = false;
    m->cmd_pin = pin->valueint;
  } else if (strcmp(op, "pwm") == 0) {
    const cJSON *us = cJSON_GetObjectItemCaseSensitive(args, "us");
    const cJSON *safe = cJSON_GetObjectItemCaseSensitive(j, "safe");
    /* us is a finite number, not only a whole one: the brain's map can land
       between two microseconds (core/io-program.js). */
    if (!whole_between(pin, 0, PROTO_MAX_GPIO) || !cJSON_IsNumber(us)
        || us->valuedouble < 0 || us->valuedouble > PROTO_MAX_PULSE_US
        || !whole_between(safe, 0, 1)) return false;
    m->cmd_pin = pin->valueint;
    m->cmd_safe = safe->valueint;
  } else if (strcmp(op, "i2c.read") == 0) {
    const cJSON *read = cJSON_GetObjectItemCaseSensitive(args, "read");
    if (!no_address_or_pin(args) || !names_resource(args)
        || !whole_between(read, 1, 64)) return false;
  } else if (strcmp(op, "i2c.write") == 0) {
    const cJSON *write = cJSON_GetObjectItemCaseSensitive(args, "write");
    if (!no_address_or_pin(args) || !names_resource(args)
        || !byte_list(write)) return false;
  } else if (strcmp(op, "adc.read") == 0) {
    if (!no_address_or_pin(args) || !names_resource(args)) return false;
  }
  return true;
}

/* One bounded IO op from the brain (core/protocol.js: cmd). The op names a
   gpio number, not a resource name; the bridge's allowlist decides whether
   that number is a pin it may touch. A name the bridge does not know still
   parses — the bridge refuses it — but a known op with a bad shape is not a
   message at all, the same frame core/protocol.js refuses. */
static bool read_cmd(const cJSON *j, brain_msg_t *m) {
  const cJSON *id = cJSON_GetObjectItemCaseSensitive(j, "id");
  const char *op = string_of(j, "op");
  const cJSON *args = cJSON_GetObjectItemCaseSensitive(j, "args");
  if (!cJSON_IsNumber(id) || id->valuedouble != (double)id->valueint
      || id->valueint < 1 || id->valueint > 255) return false;
  if (!op || !cJSON_IsObject(args)) return false;
  if (!known_op_args(op, j, args, m)) return false;

  char *raw = cJSON_PrintUnformatted(args);
  if (!raw) return false;
  size_t n = strlen(raw);
  if (n >= sizeof m->raw) { cJSON_free(raw); return false; }
  memcpy(m->raw, raw, n + 1);
  cJSON_free(raw);

  m->cmd_id = id->valueint;
  copy_str(m->cmd_op, sizeof m->cmd_op, op);
  return true;
}

brain_msg_t proto_parse(const char *json, size_t len) {
  brain_msg_t m = {0};
  cJSON *j = cJSON_ParseWithLength(json, len);
  if (!cJSON_IsObject(j)) goto done;
  const char *type = string_of(j, "type");
  if (!type) goto done;

  if (strcmp(type, "welcome") == 0) {
    const char *name = string_of(j, "name");
    copy_text(&m, name ? name : "");
    m.type = MSG_WELCOME;
  } else if (strcmp(type, "reject") == 0) {
    const char *reason = string_of(j, "reason");
    if (reason) { copy_text(&m, reason); m.type = MSG_REJECT; }
  } else if (strcmp(type, "move") == 0) {
    if (read_move(j, &m)) m.type = MSG_MOVE;
  } else if (strcmp(type, "cmd") == 0) {
    if (read_cmd(j, &m)) m.type = MSG_CMD;
  } else if (strcmp(type, "configure") == 0) {
    /* Whole, for bridge_config: this table does not know a resource's shape. */
    if (len < sizeof m.raw) {
      memcpy(m.raw, json, len);
      m.raw[len] = '\0';
      m.type = MSG_CONFIGURE;
    }
  } else if (strcmp(type, "state") == 0) {
    const char *state = string_of(j, "state");
    if (state) { copy_text(&m, state); m.type = MSG_STATE; }
  } else if (strcmp(type, "stop") == 0) {
    m.type = MSG_STOP;
  } else if (strcmp(type, "hush") == 0) {
    m.type = MSG_HUSH;
  } else if (strcmp(type, "ping") == 0) {
    m.type = MSG_PING;
  } else if (strcmp(type, "pong") == 0) {
    m.type = MSG_PONG;
  }
done:
  cJSON_Delete(j);
  return m;
}

int proto_hello_version(char *buf, size_t cap, const char *token, int version) {
  int n = snprintf(buf, cap, "{\"type\":\"hello\",\"protocol\":%d,\"token\":\"%s\"}", version, token);
  return n < 0 || (size_t)n >= cap ? -1 : n;
}

int proto_hello(char *buf, size_t cap, const char *token) {
  return proto_hello_version(buf, cap, token, PROTO_VERSION);
}

int proto_result_value(char *buf, size_t cap, int id, int value) {
  int n = snprintf(buf, cap, "{\"type\":\"result\",\"id\":%d,\"ok\":true,\"value\":%d}", id, value);
  return n < 0 || (size_t)n >= cap ? -1 : n;
}

int proto_result_bytes(char *buf, size_t cap, int id, const int *bytes, size_t n) {
  if (n > PROTO_MAX_BYTES || (bytes == NULL && n > 0)) return -1;
  for (size_t i = 0; i < n; i++) {
    if (bytes[i] < 0 || bytes[i] > 255) return -1;
  }
  int k = snprintf(buf, cap, "{\"type\":\"result\",\"id\":%d,\"ok\":true,\"value\":[", id);
  if (k < 0 || (size_t)k >= cap) return -1;
  size_t used = (size_t)k;
  for (size_t i = 0; i < n; i++) {
    k = snprintf(buf + used, cap - used, i ? ",%d" : "%d", bytes[i]);
    if (k < 0 || (size_t)k >= cap - used) return -1;
    used += (size_t)k;
  }
  k = snprintf(buf + used, cap - used, "]}");
  if (k < 0 || (size_t)k >= cap - used) return -1;
  return (int)(used + (size_t)k);
}

/* `s` written into buf at `*used` as a JSON string body: `"` and `\` are
   escaped, and a control character becomes \u00XX. A phrase may name a
   resource whose kind came off the wire, so it is escaped, not trusted. */
static bool put_json_text(char *buf, size_t cap, size_t *used, const char *s) {
  if (!s) s = "";
  for (; *s; s++) {
    unsigned char c = (unsigned char)*s;
    char piece[8];
    size_t n = 1;
    if (c == '"' || c == '\\') {
      piece[0] = '\\';
      piece[1] = (char)c;
      n = 2;
    } else if (c < 0x20) {
      snprintf(piece, sizeof piece, "\\u%04x", c);
      n = 6;
    } else {
      piece[0] = (char)c;
    }
    if (*used + n >= cap) return false;
    memcpy(buf + *used, piece, n);
    *used += n;
  }
  return true;
}

/* The frame body after the opening quote up to (not including) the closing
   quote and brace. Returns the length, or -1 if it does not fit. */
static int finish_text(char *buf, size_t cap, size_t used) {
  if (used + 2 >= cap) return -1;
  buf[used++] = '"';
  buf[used++] = '}';
  buf[used] = '\0';
  return (int)used;
}

int proto_configured(char *buf, size_t cap, bool ok, const char *error) {
  int n;
  if (ok) n = snprintf(buf, cap, "{\"type\":\"configured\",\"ok\":true}");
  else if (error) {
    n = snprintf(buf, cap, "{\"type\":\"configured\",\"ok\":false,\"error\":\"");
    if (n < 0 || (size_t)n >= cap) return -1;
    size_t used = (size_t)n;
    if (!put_json_text(buf, cap, &used, error)) return -1;
    n = finish_text(buf, cap, used);
    return n;
  } else n = snprintf(buf, cap, "{\"type\":\"configured\",\"ok\":false}");
  return n < 0 || (size_t)n >= cap ? -1 : n;
}

int proto_result_error(char *buf, size_t cap, int id, const char *error) {
  int n = snprintf(buf, cap, "{\"type\":\"result\",\"id\":%d,\"ok\":false,\"error\":\"", id);
  if (n < 0 || (size_t)n >= cap) return -1;
  size_t used = (size_t)n;
  if (!put_json_text(buf, cap, &used, error)) return -1;
  return finish_text(buf, cap, used);
}

int proto_hello_screen(char *buf, size_t cap, const char *token, int w, int h) {
  int n = snprintf(buf, cap, "{\"type\":\"hello\",\"protocol\":%d,\"token\":\"%s\",\"screen\":{\"w\":%d,\"h\":%d}}",
                   PROTO_VERSION, token, w, h);
  return n < 0 || (size_t)n >= cap ? -1 : n;
}

bool textasm_feed(textasm_t *t, const char *data, size_t len, size_t offset, size_t total) {
  if (offset == 0) { t->len = 0; t->overflow = false; }
  if (t->overflow || offset != t->len || t->len + len >= sizeof t->buf) {
    t->overflow = true;
  } else {
    memcpy(t->buf + t->len, data, len);
    t->len += len;
  }
  if (offset + len < total) return false;
  if (t->overflow) { t->len = 0; return false; }
  t->buf[t->len] = '\0';
  return true;
}
