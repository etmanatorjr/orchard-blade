# Orchard Air Mouse firmware

ESP32 + MPU6050 firmware that turns the controller into a Bluetooth LE mouse for Orchard Blade:

- **Hand rotation moves the cursor.** Turning left/right moves it horizontally, and tilting up/down moves it vertically.
- **A fast swing holds the left button down**, so the game slices only while you swing.

It needs no extra libraries. It uses the ESP32 core's built-in BLE library and talks to the MPU6050 directly over I2C.

## Wiring

| MPU6050 | ESP32 DevKit | Arduino Nano ESP32 |
|---------|--------------|--------------------|
| VCC     | 3V3          | 3V3                |
| GND     | GND          | GND                |
| SDA     | GPIO21       | A4                 |
| SCL     | GPIO22       | A5                 |
| AD0     | GND          | GND                |

Optional: wire a push button from a GPIO to GND and set `CLUTCH_PIN` to that GPIO. Holding the button freezes the cursor so you can re-center your hand. Holding it for 2 seconds recalibrates the gyro.

## Flash it

1. Open `orchard_air_mouse/orchard_air_mouse.ino` in the Arduino IDE.
2. Pick your board:
   - **Nano ESP32:** select *Arduino Nano ESP32* from the *Arduino ESP32 Boards* package, which is already installed.
   - **Generic ESP32 DevKit:** first install *esp32 by Espressif Systems* in Boards Manager, then select *ESP32 Dev Module*.
3. Upload. Keep the controller **still on the table while it boots**. The LED blinks fast while it calibrates, then slowly while it waits to pair.
4. On the Mac, open System Settings → Bluetooth and connect **Orchard Air Mouse**. The LED stays solid once it's connected.

## Tune it

The settings are at the top of the sketch.

| Setting | What it does |
|---------|--------------|
| `YAW_AXIS`, `PITCH_AXIS` | Which gyro axis drives each direction (0 = X, 1 = Y, 2 = Z). The defaults assume the board lies flat, chip up, with the X arrow pointing forward. |
| `INVERT_X`, `INVERT_Y` | Flip one of these if a direction moves the cursor the wrong way. |
| `GAIN` | Base cursor speed. The game's sensitivity slider multiplies it again. |
| `DEADZONE_DPS` | Turning slower than this is ignored, which stops a still hand from drifting. |
| `PRESS_DPS`, `RELEASE_DPS` | How fast a swing must be to press the button, and how slow it must get to release it. |
| `RELEASE_HOLD_MS` | How long the swing must stay slow before the button releases. This stops the button flickering mid-swing. |
| `DEBUG` | Set it to `true` and open Serial Monitor at 115200 baud to see live rates and the button state. |

**Tuning tips**
- If clicks start too late, lower `PRESS_DPS`.
- If the button presses when you don't mean it to, raise `PRESS_DPS`.
- If the cursor drifts away from your hand over time, sweep it into a screen edge. The game stops the cursor there, which lines your hand and the cursor back up.

## Troubleshooting

- **The cursor doesn't move, or the Mac won't connect after you changed the firmware.** Remove *Orchard Air Mouse* in Bluetooth settings and pair it again. macOS remembers the old device details.
- **A short flash once a second, forever.** The MPU6050 wasn't found. Check the SDA/SCL wiring and the 3V3 power.
- **Fast blinking never stops.** It's still waiting for the controller to be still. Put it down on the table.
