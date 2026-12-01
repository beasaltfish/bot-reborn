// The runtime resource table a protocol-3 brain hands the bridge in
// `configure`: the pins, buses and inputs the body promises to own, and the
// whole permission slip for every later `cmd`. The brain resolves a command's
// resource name to a gpio number, so the table is kept by name for the log and
// by pin for the ops.
//
// The table is bounded and checked as a whole: one bad entry refuses all of it,
// because a bridge that starts with half a table would be holding hardware the
// brain does not know about. Parsing uses cJSON but never keeps it; the fixed
// sentences below are the brain's log line.

#pragma once
#include <stdbool.h>
#include <stddef.h>
#include "bridge_io.h"

/* The bridge's whole table: 16 pins shared by gpio and adc, 8 i2c devices and
   8 adc inputs. */
#define BRIDGE_CONFIG_MAX_PINS 16
#define BRIDGE_CONFIG_MAX_I2C 8
#define BRIDGE_CONFIG_MAX_ADC 8
/* A resource name is 23 UTF-8 bytes at most, the same limit
   core/plugin-manifest.js holds a wire resource (gpio/i2c/adc) to; longer
   names are refused, not cut, because a cut name would make two resources look
   like one. `device` resources are local to the brain and are not on the
   bridge, so their names are not held to this buffer. The buffer keeps the
   NUL. */
#define BRIDGE_CONFIG_NAME_LEN 23
#define BRIDGE_CONFIG_NAME_MAX (BRIDGE_CONFIG_NAME_LEN + 1)

/* The manifest's atten strings, in ESP-IDF's adc_atten_t order. Absent is -1,
   which leaves the chip's default. */
#define BRIDGE_ADC_ATTEN_UNSET (-1)
#define BRIDGE_ADC_ATTEN_0DB 0
#define BRIDGE_ADC_ATTEN_2_5DB 1
#define BRIDGE_ADC_ATTEN_6DB 2
#define BRIDGE_ADC_ATTEN_11DB 3

typedef struct {
  char name[BRIDGE_CONFIG_NAME_MAX];
  int gpio;
  int direction;  /* BRIDGE_INPUT or BRIDGE_OUTPUT */
  int safe;       /* outputs: 0 or 1, the level restored on disconnect */
} bridge_config_gpio_t;

typedef struct {
  char name[BRIDGE_CONFIG_NAME_MAX];
  int sda, scl, address;
  int speed;      /* Hz; positive when named, 0 when the manifest did not */
} bridge_config_i2c_t;

typedef struct {
  char name[BRIDGE_CONFIG_NAME_MAX];
  int gpio;
  int atten;      /* BRIDGE_ADC_ATTEN_*, or BRIDGE_ADC_ATTEN_UNSET */
} bridge_config_adc_t;

typedef struct {
  bridge_config_gpio_t pins[BRIDGE_CONFIG_MAX_PINS];
  size_t pin_count;
  bridge_config_i2c_t i2c[BRIDGE_CONFIG_MAX_I2C];
  size_t i2c_count;
  bridge_config_adc_t adc[BRIDGE_CONFIG_MAX_ADC];
  size_t adc_count;
} bridge_config_t;

/* Parse a whole `configure` (its `resources` array; capabilities and channels
   are ignored). `reserved` are pins the board keeps for itself, such as the
   audio codec's. Empty and absent `resources` are a valid empty table. On any
   bad entry the table is refused whole: false, `out` left empty, and `error`
   points at a fixed sentence, never at storage the caller frees (NULL on
   success; an unknown kind's sentence lives in one static buffer).

   TODO(3b-2): spec §5.5 exempts a resource from the reserved set when it
   belongs to the same-named enabled channel and has the matching direction.
   This slice has no channel-to-pin map yet, so it refuses every overlap
   unconditionally; the exemption belongs with the app wiring. */
bool bridge_config_parse(const char *json, const bridge_pin_t *reserved,
                         size_t reserved_count, bridge_config_t *out,
                         const char **error);
