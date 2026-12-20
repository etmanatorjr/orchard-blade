/*
  Orchard Air Mouse — ESP32 + MPU6050 gyro air mouse for Orchard Blade.

  Turns hand rotation into Bluetooth LE mouse movement and holds the left
  button down while you swing fast, so the game slices only during a swing.
  Point it down like a lowered sword to rest (cursor frozen, no slicing) and
  raise it to go live again, so no clutch button is needed.

  - Uses only the ESP32 core's built-in BLE library (no extra libraries).
  - Talks to the MPU6050 over raw I2C (no MPU6050 library needed).
  - Works on any ESP32 with BLE (ESP32, S3, C3, Nano ESP32). Not the ESP32-S2,
    which has no Bluetooth.

  Wiring (MPU6050 -> ESP32):
    VCC -> 3V3    GND -> GND
    SDA -> default SDA (GPIO21 on most DevKits, A4 on Nano ESP32)
    SCL -> default SCL (GPIO22 on most DevKits, A5 on Nano ESP32)
    AD0 -> GND (I2C address 0x68)

  First run: lay it still on the table while it boots so it can calibrate.
  Then pair "Orchard Air Mouse" in macOS System Settings -> Bluetooth.
*/

#include <Wire.h>
#include <BLEDevice.h>
#include <BLEServer.h>
#include <BLEHIDDevice.h>
#include <BLESecurity.h>
#include <BLE2902.h>

// ============================================================ settings to tune
static const char *DEVICE_NAME  = "Orchard Air Mouse";
static const char *MANUFACTURER = "DIY";

// Pins. -1 = use the board's default I2C pins.
static const int SDA_PIN = -1;
static const int SCL_PIN = -1;
// Optional push button (to GND) used as a "clutch": while held, the cursor
// stops moving so you can re-center your hand. Hold it 2 s to recalibrate.
// GPIO0 is the BOOT button on most boards. -1 disables it.
static const int CLUTCH_PIN = -1;
#ifdef LED_BUILTIN
static const int LED_PIN = LED_BUILTIN;
#else
static const int LED_PIN = -1;
#endif

// Which gyro axis drives each cursor direction (0 = X, 1 = Y, 2 = Z).
// Defaults assume the board lies flat in your hand, chip facing up, with the
// MPU6050's X arrow pointing forward (away from you).
static const int  YAW_AXIS   = 2;     // turning left/right -> cursor X
static const int  PITCH_AXIS = 1;     // tilting up/down    -> cursor Y
static const bool INVERT_X   = true;  // flip if left/right is backwards
static const bool INVERT_Y   = false; // flip if up/down is backwards

// Cursor speed: mouse counts per degree of rotation. The game's sensitivity
// slider multiplies this again, so this only sets the starting point.
static const float GAIN = 18.0f;
// Rotation slower than this (deg/s) is ignored, so a still hand doesn't drift.
static const float DEADZONE_DPS = 1.5f;

// Swing detection -> left button.
static const float    PRESS_DPS       = 250.0f; // press when the swing is faster than this
static const float    RELEASE_DPS     = 120.0f; // release when it slows below this...
static const uint32_t RELEASE_HOLD_MS = 80;     // ...for this long
static const uint32_t MIN_PRESS_MS    = 60;     // shortest click sent

// Ready pose: point the controller down (a sword lowered at your side) to
// rest. While resting the cursor freezes and nothing slices, just like
// holding the clutch, so you can relax and re-center your hand. Raise it again
// to go live. The angle is the forward tilt measured from gravity:
// 0 = level, +90 = pointing straight up, -90 = pointing straight down.
static const bool     READY_POSE     = true;    // false = always live
static const int      TILT_AXIS      = 0;       // accel axis that points forward (0 = X, 1 = Y, 2 = Z)
static const bool     INVERT_TILT    = false;   // flip if pointing up reads as negative tilt
static const float    REST_ANGLE     = -45.0f;  // rest when pointing below this...
static const float    REST_MAX_DPS   = 60.0f;   // ...while turning slower than this...
static const uint32_t REST_HOLD_MS   = 300;     // ...for this long
static const float    LIVE_ANGLE     = -30.0f;  // go live when raised above this...
static const uint32_t LIVE_HOLD_MS   = 120;     // ...for this long
static const float    TILT_SMOOTH_MS = 150.0f;  // gravity smoothing, so a fast downward slice doesn't count

static const bool DEBUG = false; // print rates on Serial (115200)

// ============================================================ MPU6050 (raw I2C)
static const uint8_t MPU_ADDR = 0x68;
static const float   GYRO_LSB_PER_DPS = 16.4f;  // +/-2000 deg/s range
static const float   ACCEL_LSB_PER_G  = 4096.0f; // +/-8 g range

static void mpuWrite(uint8_t reg, uint8_t val) {
  Wire.beginTransmission(MPU_ADDR);
  Wire.write(reg);
  Wire.write(val);
  Wire.endTransmission();
}

static int mpuReadByte(uint8_t reg) {
  Wire.beginTransmission(MPU_ADDR);
  Wire.write(reg);
  if (Wire.endTransmission(false) != 0) return -1;
  if (Wire.requestFrom((int)MPU_ADDR, 1) != 1) return -1;
  return Wire.read();
}

static bool mpuInit() {
  mpuWrite(0x6B, 0x80); // reset
  delay(100);
  mpuWrite(0x6B, 0x01); // wake up, clock from gyro X PLL
  delay(10);
  mpuWrite(0x1A, 0x02); // DLPF ~94 Hz gyro bandwidth
  mpuWrite(0x19, 0x04); // sample rate 1 kHz / (1 + 4) = 200 Hz
  mpuWrite(0x1B, 0x18); // gyro range +/-2000 deg/s (fast swings exceed 500)
  mpuWrite(0x1C, 0x10); // accel range +/-8 g (swings would max out +/-2 g)
  int who = mpuReadByte(0x75);
  if (who < 0) return false;
  if (who != 0x68 && DEBUG) Serial.printf("WHO_AM_I = 0x%02X (clone chip?), continuing\n", who);
  return true;
}

// Reads accel (in g) and gyro (in deg/s) in one 14-byte burst starting at
// ACCEL_XOUT_H: accel X/Y/Z, temperature, gyro X/Y/Z. Returns false on an
// I2C error.
static bool mpuRead(float a[3], float g[3]) {
  Wire.beginTransmission(MPU_ADDR);
  Wire.write(0x3B); // ACCEL_XOUT_H
  if (Wire.endTransmission(false) != 0) return false;
  if (Wire.requestFrom((int)MPU_ADDR, 14) != 14) return false;
  int16_t raw[7];
  for (int i = 0; i < 7; i++) raw[i] = (int16_t)((Wire.read() << 8) | Wire.read());
  for (int i = 0; i < 3; i++) {
    a[i] = raw[i] / ACCEL_LSB_PER_G;
    g[i] = raw[i + 4] / GYRO_LSB_PER_DPS; // raw[3] is temperature
  }
  return true;
}

// ============================================================ BLE HID mouse
// 3 buttons + X + Y + wheel, report ID 1.
static const uint8_t REPORT_MAP[] = {
  0x05, 0x01,       // Usage Page (Generic Desktop)
  0x09, 0x02,       // Usage (Mouse)
  0xA1, 0x01,       // Collection (Application)
  0x85, 0x01,       //   Report ID (1)
  0x09, 0x01,       //   Usage (Pointer)
  0xA1, 0x00,       //   Collection (Physical)
  0x05, 0x09,       //     Usage Page (Buttons)
  0x19, 0x01,       //     Usage Minimum (1)
  0x29, 0x03,       //     Usage Maximum (3)
  0x15, 0x00,       //     Logical Minimum (0)
  0x25, 0x01,       //     Logical Maximum (1)
  0x95, 0x03,       //     Report Count (3)
  0x75, 0x01,       //     Report Size (1)
  0x81, 0x02,       //     Input (Data, Variable, Absolute)
  0x95, 0x01,       //     Report Count (1)
  0x75, 0x05,       //     Report Size (5)
  0x81, 0x03,       //     Input (Constant) - padding
  0x05, 0x01,       //     Usage Page (Generic Desktop)
  0x09, 0x30,       //     Usage (X)
  0x09, 0x31,       //     Usage (Y)
  0x09, 0x38,       //     Usage (Wheel)
  0x15, 0x81,       //     Logical Minimum (-127)
  0x25, 0x7F,       //     Logical Maximum (127)
  0x75, 0x08,       //     Report Size (8)
  0x95, 0x03,       //     Report Count (3)
  0x81, 0x06,       //     Input (Data, Variable, Relative)
  0xC0,             //   End Collection
  0xC0              // End Collection
};

static BLEHIDDevice     *hid = nullptr;
static BLECharacteristic *input = nullptr;
static volatile bool connected = false;
static volatile bool restartAdvertising = false;

class ServerCallbacks : public BLEServerCallbacks {
  void onConnect(BLEServer *server) override {
    connected = true;
    BLE2902 *cccd = (BLE2902 *)input->getDescriptorByUUID(BLEUUID((uint16_t)0x2902));
    if (cccd) cccd->setNotifications(true);
  }
  void onDisconnect(BLEServer *server) override {
    connected = false;
    restartAdvertising = true;
  }
};

static void bleInit() {
  BLEDevice::init(DEVICE_NAME);
  BLEServer *server = BLEDevice::createServer();
  server->setCallbacks(new ServerCallbacks());

  hid = new BLEHIDDevice(server);
  input = hid->inputReport(1);
  hid->manufacturer()->setValue(MANUFACTURER);
  hid->pnp(0x02, 0xe502, 0xa111, 0x0210);
  hid->hidInfo(0x00, 0x02);

  BLESecurity *security = new BLESecurity();
  security->setAuthenticationMode(ESP_LE_AUTH_BOND);

  hid->reportMap((uint8_t *)REPORT_MAP, sizeof(REPORT_MAP));
  hid->startServices();

  BLEAdvertising *adv = server->getAdvertising();
  adv->setAppearance(HID_MOUSE);
  adv->addServiceUUID(hid->hidService()->getUUID());
  adv->start();
  hid->setBatteryLevel(100);
}

static void sendReport(uint8_t buttons, int8_t dx, int8_t dy) {
  if (!connected) return;
  uint8_t report[4] = { buttons, (uint8_t)dx, (uint8_t)dy, 0 };
  input->setValue(report, sizeof(report));
  input->notify();
}

// ============================================================ state
static float bias[3] = { 0, 0, 0 };
static float accX = 0, accY = 0;     // sub-count movement carried between reports
static bool  pressed = false;        // left button state we last decided on
static bool  sentPressed = false;    // left button state the host last saw
static uint32_t pressedAtMs = 0, slowSinceMs = 0;
static uint32_t clutchDownMs = 0;
static float grav[3] = { 0, 0, 0 };  // smoothed accel = gravity direction
static bool  gravReady = false;      // grav has been seeded from a reading
static bool  resting = false;        // in the ready pose (frozen, no slicing)
static uint32_t poseSinceMs = 0;     // when the pose started heading the other way

static void setLed(bool on) { if (LED_PIN >= 0) digitalWrite(LED_PIN, on ? HIGH : LOW); }

// Waits until the sensor is still, then averages the gyro to find its bias.
static void calibrate() {
  const int N = 400; // ~2 s at 200 Hz
  while (true) {
    float sum[3] = { 0, 0, 0 }, mn[3], mx[3];
    for (int a = 0; a < 3; a++) { mn[a] = 1e9f; mx[a] = -1e9f; }
    int got = 0;
    for (int i = 0; i < N; i++) {
      float acc[3], g[3];
      if (mpuRead(acc, g)) {
        for (int a = 0; a < 3; a++) { sum[a] += g[a]; mn[a] = min(mn[a], g[a]); mx[a] = max(mx[a], g[a]); }
        got++;
      }
      setLed((millis() / 80) % 2); // fast blink while calibrating
      delay(5);
    }
    bool still = got > N / 2;
    for (int a = 0; a < 3 && still; a++) if (mx[a] - mn[a] > 8.0f) still = false;
    if (still) {
      for (int a = 0; a < 3; a++) bias[a] = sum[a] / got;
      if (DEBUG) Serial.printf("Calibrated bias: %.2f %.2f %.2f deg/s\n", bias[0], bias[1], bias[2]);
      return;
    }
    if (DEBUG) Serial.println("Moving during calibration, retrying...");
  }
}

// ============================================================ setup / loop
void setup() {
  if (DEBUG) Serial.begin(115200);
  if (LED_PIN >= 0) pinMode(LED_PIN, OUTPUT);
  if (CLUTCH_PIN >= 0) pinMode(CLUTCH_PIN, INPUT_PULLUP);

  if (SDA_PIN >= 0 && SCL_PIN >= 0) Wire.begin(SDA_PIN, SCL_PIN);
  else Wire.begin();
  Wire.setClock(400000);

  while (!mpuInit()) {
    if (DEBUG) Serial.println("MPU6050 not found - check wiring");
    setLed(true); delay(150); setLed(false); delay(850);
  }
  calibrate();
  bleInit();
}

void loop() {
  static uint32_t lastUs = micros(), lastSendMs = 0;
  uint32_t nowUs = micros();
  if (nowUs - lastUs < 5000) return; // 200 Hz
  float dt = min((nowUs - lastUs) / 1e6f, 0.02f);
  lastUs = nowUs;
  uint32_t nowMs = millis();

  if (restartAdvertising) {
    restartAdvertising = false;
    pressed = sentPressed = false;
    delay(300);
    BLEDevice::startAdvertising();
  }
  // LED: solid when connected and live, off while resting, slow blink while
  // waiting to pair
  setLed(connected ? !resting : (nowMs / 500) % 2);

  float acc[3], raw[3];
  if (!mpuRead(acc, raw)) return;
  float g[3];
  for (int a = 0; a < 3; a++) g[a] = raw[a] - bias[a];

  // Gravity direction: low-pass the accelerometer so the jolt of a swing
  // barely moves it, then take the forward tilt from it.
  if (!gravReady) {
    for (int a = 0; a < 3; a++) grav[a] = acc[a];
    gravReady = true;
  } else {
    float k = dt / (TILT_SMOOTH_MS / 1000.0f + dt);
    for (int a = 0; a < 3; a++) grav[a] += (acc[a] - grav[a]) * k;
  }
  float gravLen = sqrtf(grav[0] * grav[0] + grav[1] * grav[1] + grav[2] * grav[2]);
  float fwd = grav[TILT_AXIS] * (INVERT_TILT ? -1.0f : 1.0f);
  float tilt = gravLen > 0.2f ? asinf(constrain(fwd / gravLen, -1.0f, 1.0f)) * (180.0f / PI) : 0.0f;

  // Ready pose with hysteresis: rest when held low and slow for a while, go
  // live again once raised for a moment.
  if (READY_POSE) {
    float turnRate = sqrtf(g[0] * g[0] + g[1] * g[1] + g[2] * g[2]);
    bool heading = resting ? tilt > LIVE_ANGLE
                           : (tilt < REST_ANGLE && turnRate < REST_MAX_DPS);
    if (!heading) {
      poseSinceMs = 0;
    } else {
      if (!poseSinceMs) poseSinceMs = nowMs;
      if (nowMs - poseSinceMs >= (resting ? LIVE_HOLD_MS : REST_HOLD_MS)) {
        resting = !resting;
        poseSinceMs = 0;
      }
    }
  }

  // Slowly track bias drift (temperature) while the hand is nearly still.
  if (fabsf(g[0]) < 2.0f && fabsf(g[1]) < 2.0f && fabsf(g[2]) < 2.0f)
    for (int a = 0; a < 3; a++) bias[a] += g[a] * 0.002f;

  float yaw   = g[YAW_AXIS]   * (INVERT_X ? -1.0f : 1.0f);
  float pitch = g[PITCH_AXIS] * (INVERT_Y ? -1.0f : 1.0f);

  // Clutch button: freeze the cursor; hold 2 s to recalibrate.
  bool clutch = CLUTCH_PIN >= 0 && digitalRead(CLUTCH_PIN) == LOW;
  if (clutch) {
    if (!clutchDownMs) clutchDownMs = nowMs;
    if (nowMs - clutchDownMs > 2000) {
      sendReport(0, 0, 0); sentPressed = pressed = false;
      calibrate();
      clutchDownMs = 0; accX = accY = 0;
      lastUs = micros();
      return;
    }
  } else clutchDownMs = 0;

  // Resting in the ready pose acts exactly like holding the clutch.
  bool frozen = clutch || resting;

  // Swing detection with hysteresis -> left button
  float swing = sqrtf(yaw * yaw + pitch * pitch);
  if (frozen) {
    pressed = false;
  } else if (!pressed) {
    if (swing > PRESS_DPS) { pressed = true; pressedAtMs = nowMs; slowSinceMs = 0; }
  } else if (swing < RELEASE_DPS) {
    if (!slowSinceMs) slowSinceMs = nowMs;
    if (nowMs - slowSinceMs >= RELEASE_HOLD_MS && nowMs - pressedAtMs >= MIN_PRESS_MS) pressed = false;
  } else {
    slowSinceMs = 0;
  }

  // Movement: soft dead zone, then accumulate fractional counts
  auto dz = [](float v) { return fabsf(v) < DEADZONE_DPS ? 0.0f : v - copysignf(DEADZONE_DPS, v); };
  if (!frozen) {
    accX += dz(yaw)   * GAIN * dt;
    accY += dz(pitch) * GAIN * dt;
    accX = constrain(accX, -1000.0f, 1000.0f);
    accY = constrain(accY, -1000.0f, 1000.0f);
  } else {
    accX = accY = 0;
  }

  if (DEBUG && nowMs % 100 < 5)
    Serial.printf("yaw %7.1f  pitch %7.1f  swing %7.1f  btn %d  tilt %6.1f  %s\n",
                  yaw, pitch, swing, pressed, tilt, resting ? "REST" : "READY");

  // Send at ~100 Hz, or right away when the button changes
  bool buttonChanged = pressed != sentPressed;
  if (!buttonChanged && nowMs - lastSendMs < 10) return;
  int dx = constrain((int)accX, -127, 127);
  int dy = constrain((int)accY, -127, 127);
  if (dx == 0 && dy == 0 && !buttonChanged) return;
  accX -= dx; accY -= dy;
  sendReport(pressed ? 0x01 : 0x00, (int8_t)dx, (int8_t)dy);
  sentPressed = pressed;
  lastSendMs = nowMs;
}
