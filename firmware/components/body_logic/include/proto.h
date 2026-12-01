// The body's end of core/protocol.js. Only what a body reads from the brain
// and the few lines it writes back; the rules are protocol.js's, pinned by
// the shared vectors in firmware/test/brain-messages.json.

#pragma once
#include <stdbool.h>
#include <stddef.h>

#define PROTO_VERSION 2
/* The bridge build speaks 3: it answers `cmd` with one `result`. */
#define PROTO_BRIDGE_VERSION 3
#define PROTO_MAX_MOVE_MS 1000
#define PROTO_MAX_GPIO 48
/* The longest `pwm` pulse: one 50 Hz period (core/protocol.js MAX_PULSE_US). */
#define PROTO_MAX_PULSE_US 20000
/* The bytes one i2c.read may answer with (core/protocol.js isByteList). */
#define PROTO_MAX_BYTES 64

/* The largest text frame the bridge keeps: a `configure` holding a whole table
   (16 gpio/adc pins, 8 i2c devices, capabilities and channels) is about 2 KB,
   so the frame is given 4 KB and no accepted configure is ever cut into a
   half-table. The cost is that `brain_msg_t` carries this buffer and is
   returned by value, so every parse copies ~4 KB; the bridge parses one text
   frame at a time and has the stack for it (the ESP-IDF link task). A frame
   beyond this is dropped whole, never truncated. */
#define PROTO_TEXT_MAX 4096

typedef enum { DRIVE_STOP, DRIVE_FORWARD, DRIVE_BACKWARD } drive_t;
typedef enum { STEER_STRAIGHT, STEER_LEFT, STEER_RIGHT } steer_t;
typedef enum { MSG_NONE, MSG_WELCOME, MSG_REJECT, MSG_MOVE, MSG_STOP,
               MSG_HUSH, MSG_STATE, MSG_PING, MSG_PONG, MSG_CMD,
               MSG_CONFIGURE } msg_type_t;

typedef struct {
  msg_type_t type;
  drive_t drive; steer_t steer; int ms;   /* MSG_MOVE */
  int cmd_id;                             /* MSG_CMD: 1..255 */
  int cmd_pin;                            /* MSG_CMD pin.write/pin.read/pwm: 0..48 */
  int cmd_level;                          /* MSG_CMD pin.write: 0 or 1 */
  int cmd_safe;                           /* MSG_CMD pin.write/pwm: the output's safe, 0 or 1 */
  bool cmd_pin_write;                     /* MSG_CMD: pin.write vs pin.read */
  char cmd_op[24];                        /* MSG_CMD: the op name, cut short */
  char text[24];                          /* welcome's name, reject's reason, state's state; cut short */
  /* A configure whole, or a cmd's args object as JSON: the bridge app parses
     them with cJSON (bridge_config, bridge_io). Empty for other messages. */
  char raw[PROTO_TEXT_MAX];
} brain_msg_t;

/* MSG_NONE for anything that is not a well-formed message from the brain. */
brain_msg_t proto_parse(const char *json, size_t len);

/* {"type":"hello","protocol":2,"token":"…"}; its length, or -1 if it does not fit. */
int proto_hello(char *buf, size_t cap, const char *token);

/* The same hello with an explicit protocol: the bridge build passes 3. */
int proto_hello_version(char *buf, size_t cap, const char *token, int version);

/* The answer to one `cmd`: {"type":"result","id":n,"ok":true,"value":v}.
   A write answers with its level, a read with the sampled bit. Length, or -1. */
int proto_result_value(char *buf, size_t cap, int id, int value);

/* The same answer for a read of several bytes: value is a JSON array
   ({"type":"result","id":n,"ok":true,"value":[b0,…]}). n is 0..64 and every
   byte 0..255; anything else is refused with -1, as is a NULL list with n. */
int proto_result_bytes(char *buf, size_t cap, int id, const int *bytes, size_t n);

/* {"type":"configured","ok":true}, or ok:false with the phrase the brain logs
   once. Only ok:true opens the gate. The phrase is a JSON string body: quotes,
   backslashes and control characters are escaped here, so a table sentence
   with a quoted name still makes a frame. Length, or -1. */
int proto_configured(char *buf, size_t cap, bool ok, const char *error);

/* {"type":"result","id":n,"ok":false,"error":"…"}. The phrase is escaped the
   same way as configured's. Length, or -1. */
int proto_result_error(char *buf, size_t cap, int id, const char *error);

/* The screen socket's hello (server/screen-link.js): the body's, plus the
   panel's size in landscape. Same return rule. */
int proto_hello_screen(char *buf, size_t cap, const char *token, int w, int h);

extern const char PROTO_PING[];
extern const char PROTO_PONG[];

/* The wand was shaken and is still again (core/shake-detector.js). */
extern const char PROTO_SHAKE[];

/* A text frame can arrive in parts (esp_websocket_client's payload_offset /
   payload_len). Feed each part; true once the whole frame is in buf. A part at
   offset 0 starts over; a frame over PROTO_TEXT_MAX - 1 bytes is dropped
   (false), never truncated. */
typedef struct { char buf[PROTO_TEXT_MAX]; size_t len; bool overflow; } textasm_t;
bool textasm_feed(textasm_t *t, const char *data, size_t len, size_t offset, size_t total);
