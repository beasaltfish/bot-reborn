#include <stdio.h>
#include <string.h>
#include "cJSON.h"
#include "bridge_config.h"

#define PIN_MIN 0
#define PIN_MAX 48
#define I2C_ADDRESS_MAX 127

static const char NOT_JSON[] = "configure is not valid JSON";
static const char NOT_OBJECT[] = "configure is not an object";
static const char NOT_ARRAY[] = "resources must be an array";
static const char NOT_RESOURCE[] = "a resource is not an object";
static const char NO_NAME[] = "a resource has no name";
static const char NAME_TOO_LONG[] = "a resource name is at most 23 bytes";
static const char DUPLICATE_NAME[] = "two resources have the same name";
static const char UNKNOWN_KIND[] = "a resource has no kind";
static const char GPIO_MISSING[] = "a gpio resource has no gpio number";
static const char GPIO_RANGE[] = "a gpio number must be 0..48";
static const char BAD_DIRECTION[] = "a gpio resource is not an input or an output";
static const char BAD_SAFE[] = "an output resource needs a safe of 0 or 1";
static const char I2C_PINS[] = "an i2c resource needs sda and scl numbers";
static const char I2C_ADDRESS_MISSING[] = "an i2c resource needs an address 0..127";
static const char I2C_ADDRESS_RANGE[] = "an i2c address must be 0..127";
static const char I2C_SAME[] = "i2c sda and scl must differ";
static const char I2C_SPEED[] = "an i2c speed must be a positive whole number";
static const char I2C_BUS_SPEED[] = "i2c devices on one bus must share one speed";
static const char I2C_ENDPOINT[] = "two i2c devices have the same bus and address";
static const char ADC_MISSING[] = "an adc resource has no gpio number";
static const char ADC_ATTEN[] = "an adc atten must be 0db, 2.5db, 6db or 11db";
static const char RESERVED[] = "a pin is reserved for this board";
static const char PIN_CLAIMED[] = "two resources use the same gpio";
static const char TOO_MANY_PINS[] = "the table has too many pins";
static const char TOO_MANY_I2C[] = "the table has too many i2c devices";
static const char TOO_MANY_ADC[] = "the table has too many adc inputs";
static const char NO_OUT[] = "no table to fill";

/* One sentence names the kind that was refused. The buffer is static, so a
   later parse overwrites it; the firmware parses a configure one at a time. */
static char unknown_kind_sentence[64];

/* Every sentence here is also in firmware/test/bridge-errors.json, which both
   proto_configured's escaping test and core/protocol.js read. Edit the two
   together. */

static const char *unknown_kind(const cJSON *kind) {
  if (!cJSON_IsString(kind) || kind->valuestring[0] == '\0') return UNKNOWN_KIND;
  snprintf(unknown_kind_sentence, sizeof unknown_kind_sentence,
           "unknown resource kind \"%.*s\"", BRIDGE_CONFIG_NAME_LEN,
           kind->valuestring);
  return unknown_kind_sentence;
}

static bool whole_value(const cJSON *item, int *value) {
  if (!cJSON_IsNumber(item)) return false;
  /* 5.5 is not a pin; cJSON's int is saturated for huge numbers, so compare. */
  if (item->valuedouble != (double)item->valueint) return false;
  *value = item->valueint;
  return true;
}

static bool whole_field(const cJSON *object, const char *key, int *value) {
  return whole_value(cJSON_GetObjectItemCaseSensitive(object, key), value);
}

static bool pin_range(int gpio) {
  return gpio >= PIN_MIN && gpio <= PIN_MAX;
}

static bool name_used(const bridge_config_t *cfg, const char *name) {
  for (size_t i = 0; i < cfg->pin_count; i++) {
    if (strcmp(cfg->pins[i].name, name) == 0) return true;
  }
  for (size_t i = 0; i < cfg->i2c_count; i++) {
    if (strcmp(cfg->i2c[i].name, name) == 0) return true;
  }
  for (size_t i = 0; i < cfg->adc_count; i++) {
    if (strcmp(cfg->adc[i].name, name) == 0) return true;
  }
  return false;
}

static bool pin_reserved(const bridge_pin_t *reserved, size_t count, int gpio) {
  for (size_t i = 0; i < count; i++) {
    if (reserved[i].gpio == gpio) return true;
  }
  return false;
}

/* A gpio or adc pin is claimed once, by any kind. */
static bool pin_claimed(const bridge_config_t *cfg, int gpio) {
  for (size_t i = 0; i < cfg->pin_count; i++) {
    if (cfg->pins[i].gpio == gpio) return true;
  }
  for (size_t i = 0; i < cfg->adc_count; i++) {
    if (cfg->adc[i].gpio == gpio) return true;
  }
  return false;
}

/* An i2c line may be shared by devices on the same bus, and only there: two
   different (sda, scl) pairs may not meet on one pin. */
static bool i2c_line_free(const bridge_config_t *cfg, int sda, int scl, int gpio) {
  if (pin_claimed(cfg, gpio)) return false;
  for (size_t i = 0; i < cfg->i2c_count; i++) {
    const bridge_config_i2c_t *bus = &cfg->i2c[i];
    if (bus->sda == sda && bus->scl == scl) continue;
    if (bus->sda == gpio || bus->scl == gpio) return false;
  }
  return true;
}

/* The caller has already refused a name longer than BRIDGE_CONFIG_NAME_LEN;
   the copy is bounded here anyway so a later caller cannot overrun the buffer. */
static void copy_name(char dst[BRIDGE_CONFIG_NAME_MAX], const char *src) {
  size_t n = strlen(src);
  if (n > BRIDGE_CONFIG_NAME_LEN) n = BRIDGE_CONFIG_NAME_LEN;
  memcpy(dst, src, n);
  dst[n] = '\0';
}

static bool parse_gpio(const cJSON *item, const char *name,
                       const bridge_pin_t *reserved, size_t reserved_count,
                       bridge_config_t *out, const char **why) {
  bridge_config_gpio_t pin;
  const cJSON *direction;
  int gpio;

  if (out->pin_count + out->adc_count >= BRIDGE_CONFIG_MAX_PINS) {
    *why = TOO_MANY_PINS;
    return false;
  }
  memset(&pin, 0, sizeof pin);
  copy_name(pin.name, name);
  if (!whole_field(item, "gpio", &gpio)) { *why = GPIO_MISSING; return false; }
  if (!pin_range(gpio)) { *why = GPIO_RANGE; return false; }
  direction = cJSON_GetObjectItemCaseSensitive(item, "direction");
  if (!cJSON_IsString(direction)) { *why = BAD_DIRECTION; return false; }
  if (strcmp(direction->valuestring, "input") == 0) {
    pin.direction = BRIDGE_INPUT;
  } else if (strcmp(direction->valuestring, "output") == 0) {
    int safe;
    pin.direction = BRIDGE_OUTPUT;
    if (!whole_field(item, "safe", &safe) || (safe != 0 && safe != 1)) {
      *why = BAD_SAFE;
      return false;
    }
    pin.safe = safe;
  } else {
    *why = BAD_DIRECTION;
    return false;
  }
  if (pin_reserved(reserved, reserved_count, gpio)) { *why = RESERVED; return false; }
  if (pin_claimed(out, gpio) || !i2c_line_free(out, -1, -1, gpio)) {
    *why = PIN_CLAIMED;
    return false;
  }
  pin.gpio = gpio;
  out->pins[out->pin_count++] = pin;
  return true;
}

static bool parse_i2c(const cJSON *item, const char *name,
                      const bridge_pin_t *reserved, size_t reserved_count,
                      bridge_config_t *out, const char **why) {
  bridge_config_i2c_t bus;
  int sda, scl, address;

  if (out->i2c_count >= BRIDGE_CONFIG_MAX_I2C) { *why = TOO_MANY_I2C; return false; }
  memset(&bus, 0, sizeof bus);
  copy_name(bus.name, name);
  if (!whole_field(item, "sda", &sda) || !whole_field(item, "scl", &scl)) {
    *why = I2C_PINS;
    return false;
  }
  if (!pin_range(sda) || !pin_range(scl)) { *why = GPIO_RANGE; return false; }
  if (sda == scl) { *why = I2C_SAME; return false; }
  if (!whole_field(item, "address", &address)) { *why = I2C_ADDRESS_MISSING; return false; }
  if (address < 0 || address > I2C_ADDRESS_MAX) { *why = I2C_ADDRESS_RANGE; return false; }
  if (cJSON_GetObjectItemCaseSensitive(item, "speed") != NULL) {
    int speed;
    if (!whole_field(item, "speed", &speed) || speed <= 0) { *why = I2C_SPEED; return false; }
    bus.speed = speed;
  }
  if (pin_reserved(reserved, reserved_count, sda) ||
      pin_reserved(reserved, reserved_count, scl)) {
    *why = RESERVED;
    return false;
  }
  if (!i2c_line_free(out, sda, scl, sda) || !i2c_line_free(out, sda, scl, scl)) {
    *why = PIN_CLAIMED;
    return false;
  }
  /* One bus, one speed; one endpoint, one device. core/plugin-manifest.js
     refuses the same two before install, so a table cannot pass there and be
     refused here, or the other way round. */
  for (size_t i = 0; i < out->i2c_count; i++) {
    const bridge_config_i2c_t *other = &out->i2c[i];
    if (other->sda != sda || other->scl != scl) continue;
    if (other->speed != bus.speed) { *why = I2C_BUS_SPEED; return false; }
    if (other->address == address) { *why = I2C_ENDPOINT; return false; }
  }
  bus.sda = sda;
  bus.scl = scl;
  bus.address = address;
  out->i2c[out->i2c_count++] = bus;
  return true;
}

static bool atten_value(const cJSON *item, int *atten) {
  static const struct { const char *word; int value; } WORDS[] = {
    { "0db", BRIDGE_ADC_ATTEN_0DB },
    { "2.5db", BRIDGE_ADC_ATTEN_2_5DB },
    { "6db", BRIDGE_ADC_ATTEN_6DB },
    { "11db", BRIDGE_ADC_ATTEN_11DB },
  };
  const cJSON *field = cJSON_GetObjectItemCaseSensitive(item, "atten");
  if (field == NULL) { *atten = BRIDGE_ADC_ATTEN_UNSET; return true; }
  if (!cJSON_IsString(field)) return false;
  for (size_t i = 0; i < sizeof WORDS / sizeof WORDS[0]; i++) {
    if (strcmp(field->valuestring, WORDS[i].word) == 0) {
      *atten = WORDS[i].value;
      return true;
    }
  }
  return false;
}

static bool parse_adc(const cJSON *item, const char *name,
                      const bridge_pin_t *reserved, size_t reserved_count,
                      bridge_config_t *out, const char **why) {
  bridge_config_adc_t adc;
  int gpio;

  if (out->adc_count >= BRIDGE_CONFIG_MAX_ADC) { *why = TOO_MANY_ADC; return false; }
  if (out->pin_count + out->adc_count >= BRIDGE_CONFIG_MAX_PINS) {
    *why = TOO_MANY_PINS;
    return false;
  }
  memset(&adc, 0, sizeof adc);
  copy_name(adc.name, name);
  if (!whole_field(item, "gpio", &gpio)) { *why = ADC_MISSING; return false; }
  if (!pin_range(gpio)) { *why = GPIO_RANGE; return false; }
  if (!atten_value(item, &adc.atten)) { *why = ADC_ATTEN; return false; }
  if (pin_reserved(reserved, reserved_count, gpio)) { *why = RESERVED; return false; }
  if (pin_claimed(out, gpio) || !i2c_line_free(out, -1, -1, gpio)) {
    *why = PIN_CLAIMED;
    return false;
  }
  adc.gpio = gpio;
  out->adc[out->adc_count++] = adc;
  return true;
}

bool bridge_config_parse(const char *json, const bridge_pin_t *reserved,
                         size_t reserved_count, bridge_config_t *out,
                         const char **error) {
  cJSON *root = NULL;
  const cJSON *resources = NULL;
  const cJSON *item = NULL;
  const char *why = NULL;
  bool ok = false;

  if (error) *error = NULL;
  if (out == NULL) {
    if (error) *error = NO_OUT;
    return false;
  }
  memset(out, 0, sizeof *out);
  if (reserved == NULL) reserved_count = 0;
  if (json == NULL) {
    if (error) *error = NOT_JSON;
    return false;
  }

  root = cJSON_Parse(json);
  if (root == NULL) { why = NOT_JSON; goto done; }
  if (!cJSON_IsObject(root)) { why = NOT_OBJECT; goto done; }
  resources = cJSON_GetObjectItemCaseSensitive(root, "resources");
  if (resources == NULL) { ok = true; goto done; }
  if (!cJSON_IsArray(resources)) { why = NOT_ARRAY; goto done; }

  cJSON_ArrayForEach(item, resources) {
    const cJSON *name_item;
    const cJSON *kind;
    const char *name;

    if (!cJSON_IsObject(item)) { why = NOT_RESOURCE; goto done; }
    name_item = cJSON_GetObjectItemCaseSensitive(item, "name");
    if (!cJSON_IsString(name_item) || name_item->valuestring[0] == '\0') {
      why = NO_NAME;
      goto done;
    }
    name = name_item->valuestring;
    if (strlen(name) > BRIDGE_CONFIG_NAME_LEN) { why = NAME_TOO_LONG; goto done; }
    if (name_used(out, name)) { why = DUPLICATE_NAME; goto done; }

    kind = cJSON_GetObjectItemCaseSensitive(item, "kind");
    if (cJSON_IsString(kind) && strcmp(kind->valuestring, "gpio") == 0) {
      if (!parse_gpio(item, name, reserved, reserved_count, out, &why)) goto done;
    } else if (cJSON_IsString(kind) && strcmp(kind->valuestring, "i2c") == 0) {
      if (!parse_i2c(item, name, reserved, reserved_count, out, &why)) goto done;
    } else if (cJSON_IsString(kind) && strcmp(kind->valuestring, "adc") == 0) {
      if (!parse_adc(item, name, reserved, reserved_count, out, &why)) goto done;
    } else {
      why = unknown_kind(kind);
      goto done;
    }
  }
  ok = true;

done:
  cJSON_Delete(root);
  if (!ok) memset(out, 0, sizeof *out);
  if (error) *error = ok ? NULL : why;
  return ok;
}
