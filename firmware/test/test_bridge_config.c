// The bridge's resource table, parsed from the brain's `configure` without an
// ESP32: a table is a whole permission slip, so one bad entry refuses all of
// it and the error is one fixed sentence the brain logs.

#include <stdio.h>
#include <string.h>
#include "check.h"
#include "bridge_config.h"
#include "bridge_io.h"
#include "proto.h"

/* A configure as the brain sends it; `resources` is spliced in whole. */
static const char *configure_with(const char *resources, char *buf, size_t cap) {
  snprintf(buf, cap,
           "{\"type\":\"configure\",\"capabilities\":[\"hear\"],\"channels\":[],"
           "\"resources\":%s}", resources);
  return buf;
}

static bridge_config_t parse_ok(const char *resources) {
  static char json[8192];
  bridge_config_t cfg = {0};
  const char *error = "unset";
  CHECK(bridge_config_parse(configure_with(resources, json, sizeof json), NULL, 0, &cfg, &error));
  CHECK(error == NULL);
  return cfg;
}

static void refuses_with(const char *resources, const bridge_pin_t *reserved,
                         size_t reserved_count, const char *want) {
  static char json[8192];
  bridge_config_t cfg;
  const char *error = NULL;
  memset(&cfg, 0xa5, sizeof cfg);
  CHECK(!bridge_config_parse(configure_with(resources, json, sizeof json),
                             reserved, reserved_count, &cfg, &error));
  CHECK_EQ_STR(error, want);
  /* A refused table is left empty, never half-built. */
  CHECK_EQ_INT(cfg.pin_count, 0);
  CHECK_EQ_INT(cfg.i2c_count, 0);
  CHECK_EQ_INT(cfg.adc_count, 0);
}

static void refuses(const char *resources, const char *want) {
  refuses_with(resources, NULL, 0, want);
}

static void parses_a_whole_table(void) {
  bridge_config_t cfg = parse_ok(
    "[{\"kind\":\"gpio\",\"name\":\"led\",\"gpio\":5,\"direction\":\"output\",\"safe\":1},"
    " {\"kind\":\"gpio\",\"name\":\"button\",\"gpio\":4,\"direction\":\"input\"},"
    " {\"kind\":\"i2c\",\"name\":\"env\",\"sda\":1,\"scl\":2,\"address\":118,"
    "  \"speed\":100000,\"driver\":\"bme280\",\"part\":\"bme280\"},"
    " {\"kind\":\"adc\",\"name\":\"light\",\"gpio\":34,\"atten\":\"11db\"}]");

  CHECK_EQ_INT(cfg.pin_count, 2);
  CHECK_EQ_STR(cfg.pins[0].name, "led");
  CHECK_EQ_INT(cfg.pins[0].gpio, 5);
  CHECK_EQ_INT(cfg.pins[0].direction, BRIDGE_OUTPUT);
  CHECK_EQ_INT(cfg.pins[0].safe, 1);
  CHECK_EQ_STR(cfg.pins[1].name, "button");
  CHECK_EQ_INT(cfg.pins[1].gpio, 4);
  CHECK_EQ_INT(cfg.pins[1].direction, BRIDGE_INPUT);
  CHECK_EQ_INT(cfg.pins[1].safe, 0);

  CHECK_EQ_INT(cfg.i2c_count, 1);
  CHECK_EQ_STR(cfg.i2c[0].name, "env");
  CHECK_EQ_INT(cfg.i2c[0].sda, 1);
  CHECK_EQ_INT(cfg.i2c[0].scl, 2);
  CHECK_EQ_INT(cfg.i2c[0].address, 118);
  CHECK_EQ_INT(cfg.i2c[0].speed, 100000);

  CHECK_EQ_INT(cfg.adc_count, 1);
  CHECK_EQ_STR(cfg.adc[0].name, "light");
  CHECK_EQ_INT(cfg.adc[0].gpio, 34);
  CHECK_EQ_INT(cfg.adc[0].atten, BRIDGE_ADC_ATTEN_11DB);
}

/* An input has no safe, and the brain does not send one; a stray safe on an
   input is not a promise the bridge can keep, so it is ignored. */
static void an_input_needs_no_safe(void) {
  bridge_config_t cfg = parse_ok(
    "[{\"kind\":\"gpio\",\"name\":\"button\",\"gpio\":4,\"direction\":\"input\",\"safe\":1}]");
  CHECK_EQ_INT(cfg.pin_count, 1);
  CHECK_EQ_INT(cfg.pins[0].direction, BRIDGE_INPUT);
  CHECK_EQ_INT(cfg.pins[0].safe, 0);
}

static void empty_and_absent_resources_are_valid(void) {
  bridge_config_t cfg = parse_ok("[]");
  CHECK_EQ_INT(cfg.pin_count, 0);
  CHECK_EQ_INT(cfg.i2c_count, 0);
  CHECK_EQ_INT(cfg.adc_count, 0);

  const char *bare = "{\"type\":\"configure\",\"capabilities\":[],\"channels\":[]}";
  const char *error = "unset";
  CHECK(bridge_config_parse(bare, NULL, 0, &cfg, &error));
  CHECK(error == NULL);
  CHECK_EQ_INT(cfg.pin_count, 0);
}

/* One bus, several devices: they share the two pins on purpose. */
static void several_i2c_devices_may_share_a_bus(void) {
  bridge_config_t cfg = parse_ok(
    "[{\"kind\":\"i2c\",\"name\":\"env\",\"sda\":1,\"scl\":2,\"address\":118},"
    " {\"kind\":\"i2c\",\"name\":\"display\",\"sda\":1,\"scl\":2,\"address\":60}]");
  CHECK_EQ_INT(cfg.i2c_count, 2);
  CHECK_EQ_INT(cfg.i2c[1].address, 60);
  CHECK_EQ_INT(cfg.i2c[1].speed, 0);
}

/* The loader refuses these before install; the table must too, or a plugin
   could install and then be refused at pairing. */
static void refuses_one_bus_with_two_speeds_or_endpoints(void) {
  refuses("[{\"kind\":\"i2c\",\"name\":\"env\",\"sda\":1,\"scl\":2,\"address\":118,\"speed\":100000},"
          " {\"kind\":\"i2c\",\"name\":\"other\",\"sda\":1,\"scl\":2,\"address\":119,\"speed\":400000}]",
          "i2c devices on one bus must share one speed");
  /* A speed the manifest named, against one it left to the chip, is two speeds. */
  refuses("[{\"kind\":\"i2c\",\"name\":\"env\",\"sda\":1,\"scl\":2,\"address\":118,\"speed\":100000},"
          " {\"kind\":\"i2c\",\"name\":\"other\",\"sda\":1,\"scl\":2,\"address\":119}]",
          "i2c devices on one bus must share one speed");
  refuses("[{\"kind\":\"i2c\",\"name\":\"env\",\"sda\":1,\"scl\":2,\"address\":118},"
          " {\"kind\":\"i2c\",\"name\":\"other\",\"sda\":1,\"scl\":2,\"address\":118}]",
          "two i2c devices have the same bus and address");
  /* One bus, one speed, two addresses: still two devices. */
  bridge_config_t cfg = parse_ok(
    "[{\"kind\":\"i2c\",\"name\":\"env\",\"sda\":1,\"scl\":2,\"address\":118,\"speed\":100000},"
    " {\"kind\":\"i2c\",\"name\":\"other\",\"sda\":1,\"scl\":2,\"address\":119,\"speed\":100000}]");
  CHECK_EQ_INT(cfg.i2c_count, 2);
}

static void refuses_duplicate_names(void) {
  refuses("[{\"kind\":\"gpio\",\"name\":\"x\",\"gpio\":5,\"direction\":\"input\"},"
          " {\"kind\":\"adc\",\"name\":\"x\",\"gpio\":34}]",
          "two resources have the same name");
}

static void refuses_overlapping_pins(void) {
  refuses("[{\"kind\":\"gpio\",\"name\":\"a\",\"gpio\":5,\"direction\":\"input\"},"
          " {\"kind\":\"gpio\",\"name\":\"b\",\"gpio\":5,\"direction\":\"output\",\"safe\":0}]",
          "two resources use the same gpio");
  refuses("[{\"kind\":\"gpio\",\"name\":\"a\",\"gpio\":4,\"direction\":\"input\"},"
          " {\"kind\":\"adc\",\"name\":\"light\",\"gpio\":4}]",
          "two resources use the same gpio");
  refuses("[{\"kind\":\"gpio\",\"name\":\"a\",\"gpio\":1,\"direction\":\"input\"},"
          " {\"kind\":\"i2c\",\"name\":\"env\",\"sda\":1,\"scl\":2,\"address\":118}]",
          "two resources use the same gpio");
  /* Two buses that share one clock line are not two buses. */
  refuses("[{\"kind\":\"i2c\",\"name\":\"env\",\"sda\":1,\"scl\":2,\"address\":118},"
          " {\"kind\":\"i2c\",\"name\":\"other\",\"sda\":2,\"scl\":3,\"address\":119}]",
          "two resources use the same gpio");
  refuses("[{\"kind\":\"i2c\",\"name\":\"env\",\"sda\":1,\"scl\":1,\"address\":118}]",
          "i2c sda and scl must differ");
}

static void refuses_bad_ranges_and_fields(void) {
  refuses("[{\"kind\":\"gpio\",\"name\":\"x\",\"gpio\":49,\"direction\":\"input\"}]",
          "a gpio number must be 0..48");
  refuses("[{\"kind\":\"gpio\",\"name\":\"x\",\"gpio\":-1,\"direction\":\"input\"}]",
          "a gpio number must be 0..48");
  refuses("[{\"kind\":\"gpio\",\"name\":\"x\",\"gpio\":5.5,\"direction\":\"input\"}]",
          "a gpio resource has no gpio number");
  refuses("[{\"kind\":\"gpio\",\"name\":\"x\",\"direction\":\"input\"}]",
          "a gpio resource has no gpio number");
  refuses("[{\"kind\":\"gpio\",\"name\":\"x\",\"gpio\":5}]",
          "a gpio resource is not an input or an output");
  refuses("[{\"kind\":\"gpio\",\"name\":\"x\",\"gpio\":5,\"direction\":\"both\"}]",
          "a gpio resource is not an input or an output");
  refuses("[{\"kind\":\"gpio\",\"name\":\"x\",\"gpio\":5,\"direction\":\"output\"}]",
          "an output resource needs a safe of 0 or 1");
  refuses("[{\"kind\":\"gpio\",\"name\":\"x\",\"gpio\":5,\"direction\":\"output\",\"safe\":2}]",
          "an output resource needs a safe of 0 or 1");
  refuses("[{\"kind\":\"i2c\",\"name\":\"env\",\"sda\":1,\"address\":118}]",
          "an i2c resource needs sda and scl numbers");
  refuses("[{\"kind\":\"i2c\",\"name\":\"env\",\"sda\":49,\"scl\":2,\"address\":118}]",
          "a gpio number must be 0..48");
  refuses("[{\"kind\":\"i2c\",\"name\":\"env\",\"sda\":1,\"scl\":-1,\"address\":118}]",
          "a gpio number must be 0..48");
  refuses("[{\"kind\":\"i2c\",\"name\":\"env\",\"sda\":1,\"scl\":2,\"address\":128}]",
          "an i2c address must be 0..127");
  refuses("[{\"kind\":\"i2c\",\"name\":\"env\",\"sda\":1,\"scl\":2,\"address\":-1}]",
          "an i2c address must be 0..127");
  refuses("[{\"kind\":\"i2c\",\"name\":\"env\",\"sda\":1,\"scl\":2,\"address\":118.5}]",
          "an i2c resource needs an address 0..127");
  refuses("[{\"kind\":\"i2c\",\"name\":\"env\",\"sda\":1,\"scl\":2,\"address\":118,\"speed\":0}]",
          "an i2c speed must be a positive whole number");
  refuses("[{\"kind\":\"adc\",\"name\":\"light\"}]",
          "an adc resource has no gpio number");
  refuses("[{\"kind\":\"adc\",\"name\":\"light\",\"gpio\":50}]",
          "a gpio number must be 0..48");
  refuses("[{\"kind\":\"adc\",\"name\":\"light\",\"gpio\":34,\"atten\":\"20db\"}]",
          "an adc atten must be 0db, 2.5db, 6db or 11db");
}

static void refuses_a_pin_the_board_keeps(void) {
  static const bridge_pin_t RESERVED[] = {
    { 4, BRIDGE_INPUT, 0 },
    { 21, BRIDGE_OUTPUT, 0 },
  };
  refuses_with("[{\"kind\":\"gpio\",\"name\":\"button\",\"gpio\":4,\"direction\":\"input\"}]",
               RESERVED, 2, "a pin is reserved for this board");
  refuses_with("[{\"kind\":\"i2c\",\"name\":\"env\",\"sda\":1,\"scl\":21,\"address\":118}]",
               RESERVED, 2, "a pin is reserved for this board");
  refuses_with("[{\"kind\":\"adc\",\"name\":\"light\",\"gpio\":4}]",
               RESERVED, 2, "a pin is reserved for this board");
  /* The same table is fine when the board keeps other pins. */
  bridge_config_t cfg = parse_ok("[{\"kind\":\"gpio\",\"name\":\"button\",\"gpio\":4,\"direction\":\"input\"}]");
  CHECK_EQ_INT(cfg.pin_count, 1);
}

static void refuses_unknown_or_missing_kinds(void) {
  refuses("[{\"kind\":\"pwm\",\"name\":\"x\",\"gpio\":5}]",
          "unknown resource kind \"pwm\"");
  refuses("[{\"name\":\"x\",\"gpio\":5}]", "a resource has no kind");
  refuses("[{\"kind\":5,\"name\":\"x\",\"gpio\":5}]", "a resource has no kind");
  refuses("[5]", "a resource is not an object");
  refuses("[{\"kind\":\"gpio\",\"gpio\":5,\"direction\":\"input\"}]",
          "a resource has no name");
  refuses("[{\"kind\":\"gpio\",\"name\":\"\",\"gpio\":5,\"direction\":\"input\"}]",
          "a resource has no name");
}

/* The brain and the bridge use one name limit: 23 UTF-8 bytes, the bridge's
   buffer less the NUL. A 24th byte would load in the brain and fail here,
   so the loader refuses it instead. */
static void name_limit_is_23_bytes(void) {
  bridge_config_t cfg = parse_ok(
    "[{\"kind\":\"gpio\",\"name\":\"abcdefghijklmnopqrstuvw\",\"gpio\":5,\"direction\":\"input\"}]");
  CHECK_EQ_INT(cfg.pin_count, 1);
  CHECK_EQ_INT(strlen(cfg.pins[0].name), 23);
  refuses("[{\"kind\":\"gpio\",\"name\":\"abcdefghijklmnopqrstuvwx\",\"gpio\":5,\"direction\":\"input\"}]",
          "a resource name is at most 23 bytes");
  /* Twelve é are 24 bytes: the brain's limit and the bridge's buffer are both
     byte counts, so the same name is refused on both sides. */
  refuses("[{\"kind\":\"gpio\",\"name\":\"éééééééééééé\",\"gpio\":5,\"direction\":\"input\"}]",
          "a resource name is at most 23 bytes");
}

static void refuses_a_bad_document(void) {
  static char json[256];
  bridge_config_t cfg;
  const char *error = NULL;

  CHECK(!bridge_config_parse("{\"type\":\"configure\",", NULL, 0, &cfg, &error));
  CHECK_EQ_STR(error, "configure is not valid JSON");
  CHECK(!bridge_config_parse(NULL, NULL, 0, &cfg, &error));
  CHECK_EQ_STR(error, "configure is not valid JSON");
  CHECK(!bridge_config_parse("{\"resources\":[]}", NULL, 0, NULL, &error));
  CHECK_EQ_STR(error, "no table to fill");
  CHECK(!bridge_config_parse("[]", NULL, 0, &cfg, &error));
  CHECK_EQ_STR(error, "configure is not an object");
  refuses_with("{}", NULL, 0, "resources must be an array");

  configure_with("{}", json, sizeof json);
  CHECK(!bridge_config_parse(json, NULL, 0, &cfg, &error));
  CHECK_EQ_STR(error, "resources must be an array");
}

/* The pin budget is shared: gpio and adc together may name 16 pins, and the
   table has room for 8 i2c devices and 8 adc inputs. */
static void refuses_a_table_that_is_too_large(void) {
  static char resources[8192];
  size_t n = 0;

  n += (size_t)snprintf(resources + n, sizeof resources - n, "[");
  for (int i = 0; i < BRIDGE_CONFIG_MAX_PINS + 1; i++) {
    n += (size_t)snprintf(resources + n, sizeof resources - n,
      "%s{\"kind\":\"gpio\",\"name\":\"p%d\",\"gpio\":%d,\"direction\":\"input\"}",
      i ? "," : "", i, i);
  }
  n += (size_t)snprintf(resources + n, sizeof resources - n, "]");
  refuses(resources, "the table has too many pins");
  CHECK(n < sizeof resources);

  n = 0;
  n += (size_t)snprintf(resources + n, sizeof resources - n, "[");
  for (int i = 0; i < BRIDGE_CONFIG_MAX_PINS; i++) {
    n += (size_t)snprintf(resources + n, sizeof resources - n,
      "%s{\"kind\":\"gpio\",\"name\":\"p%d\",\"gpio\":%d,\"direction\":\"input\"}",
      i ? "," : "", i, i);
  }
  n += (size_t)snprintf(resources + n, sizeof resources - n,
    ",{\"kind\":\"adc\",\"name\":\"light\",\"gpio\":40}]");
  refuses(resources, "the table has too many pins");

  n = 0;
  n += (size_t)snprintf(resources + n, sizeof resources - n, "[");
  for (int i = 0; i < BRIDGE_CONFIG_MAX_I2C + 1; i++) {
    n += (size_t)snprintf(resources + n, sizeof resources - n,
      "%s{\"kind\":\"i2c\",\"name\":\"dev%d\",\"sda\":1,\"scl\":2,\"address\":%d}",
      i ? "," : "", i, i);
  }
  n += (size_t)snprintf(resources + n, sizeof resources - n, "]");
  refuses(resources, "the table has too many i2c devices");

  n = 0;
  n += (size_t)snprintf(resources + n, sizeof resources - n, "[");
  for (int i = 0; i < BRIDGE_CONFIG_MAX_ADC + 1; i++) {
    n += (size_t)snprintf(resources + n, sizeof resources - n,
      "%s{\"kind\":\"adc\",\"name\":\"a%d\",\"gpio\":%d}", i ? "," : "", i, 30 + i);
  }
  n += (size_t)snprintf(resources + n, sizeof resources - n, "]");
  refuses(resources, "the table has too many adc inputs");
}

/* The biggest table the plan promises: 16 gpio/adc pins and 8 i2c devices,
   each named to the 23-byte limit. It has to survive the protocol frame the
   bridge buffers and the table parser, not be dropped as MSG_NONE. */
static void long_name(char *dst, char prefix, int i) {
  snprintf(dst, BRIDGE_CONFIG_NAME_MAX, "%c%02dabcdefghijklmnopqrst", prefix, i);
}

static void the_largest_table_fits_the_frame(void) {
  static char resources[PROTO_TEXT_MAX];
  static char json[PROTO_TEXT_MAX];
  size_t n = 0;
  char name[BRIDGE_CONFIG_NAME_MAX];

  n += (size_t)snprintf(resources + n, sizeof resources - n, "[");
  for (int i = 0; i < 8; i++) {
    long_name(name, 'g', i);
    n += (size_t)snprintf(resources + n, sizeof resources - n,
      "%s{\"kind\":\"gpio\",\"name\":\"%s\",\"gpio\":%d,\"direction\":\"input\"}",
      n > 1 ? "," : "", name, 2 + i);
  }
  for (int i = 0; i < 8; i++) {
    long_name(name, 'a', i);
    n += (size_t)snprintf(resources + n, sizeof resources - n,
      "%s{\"kind\":\"adc\",\"name\":\"%s\",\"gpio\":%d,\"atten\":\"11db\"}",
      n > 1 ? "," : "", name, 10 + i);
  }
  for (int i = 0; i < 8; i++) {
    long_name(name, 'i', i);
    n += (size_t)snprintf(resources + n, sizeof resources - n,
      "%s{\"kind\":\"i2c\",\"name\":\"%s\",\"sda\":20,\"scl\":21,\"address\":%d,"
      "\"speed\":100000}", n > 1 ? "," : "", name, 100 + i);
  }
  n += (size_t)snprintf(resources + n, sizeof resources - n, "]");
  CHECK(n < sizeof resources);

  configure_with(resources, json, sizeof json);
  CHECK(strlen(json) < PROTO_TEXT_MAX);
  brain_msg_t m = proto_parse(json, strlen(json));
  CHECK_EQ_INT(m.type, MSG_CONFIGURE);
  CHECK_EQ_STR(m.raw, json);

  bridge_config_t cfg;
  const char *error = NULL;
  CHECK(bridge_config_parse(m.raw, NULL, 0, &cfg, &error));
  CHECK(error == NULL);
  CHECK_EQ_INT(cfg.pin_count, 8);
  CHECK_EQ_INT(cfg.adc_count, 8);
  CHECK_EQ_INT(cfg.i2c_count, 8);
}

int main(void) {
  parses_a_whole_table();
  an_input_needs_no_safe();
  empty_and_absent_resources_are_valid();
  several_i2c_devices_may_share_a_bus();
  refuses_one_bus_with_two_speeds_or_endpoints();
  refuses_duplicate_names();
  refuses_overlapping_pins();
  refuses_bad_ranges_and_fields();
  refuses_a_pin_the_board_keeps();
  refuses_unknown_or_missing_kinds();
  name_limit_is_23_bytes();
  refuses_a_bad_document();
  refuses_a_table_that_is_too_large();
  the_largest_table_fits_the_frame();
  CHECK_DONE();
}
