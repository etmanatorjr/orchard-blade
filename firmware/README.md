# Orchard Air Mouse firmware

ESP32 + MPU6050 firmware that turns the controller into a Bluetooth LE mouse for Orchard Blade:

- **Hand rotation moves the cursor.** Turning left/right moves it horizontally, and tilting up/down moves it vertically.
- **A fast swing holds the left button down**, so the game slices only while you swing.
- **Pointing it down rests it.** Lower it like a sword at your side and the cursor freezes, so you can relax and re-center your hand. Raise it to play again. See [Ready pose](#ready-pose).

It needs no extra libraries. It uses the ESP32 core's built-in BLE library and talks to the MPU6050 directly over I2C.

## Wiring

| MPU6050 | ESP32 DevKit | Arduino Nano ESP32 |
|---------|--------------|--------------------|
| VCC     | 3V3          | 3V3                |
| GND     | GND          | GND                |
| SDA     | GPIO21       | A4                 |
| SCL     | GPIO22       | A5                 |
| AD0     | GND          | GND                |

Optional: wire a push button from a GPIO to GND and set `CLUTCH_PIN` to that GPIO. Holding the button freezes the cursor so you can re-center your hand. Holding it for 2 seconds recalibrates the gyro. You don't need it for normal play, because the [ready pose](#ready-pose) does the same job. It's mainly useful for the 2-second recalibration.

## Flash it

1. Open `orchard_air_mouse/orchard_air_mouse.ino` in the Arduino IDE.
2. Pick your board:
   - **Nano ESP32:** select *Arduino Nano ESP32* from the *Arduino ESP32 Boards* package, which is already installed.
   - **Generic ESP32 DevKit:** first install *esp32 by Espressif Systems* in Boards Manager, then select *ESP32 Dev Module*.
3. Upload. Keep the controller **still on the table while it boots**. The LED blinks fast while it calibrates, then slowly while it waits to pair.
4. On the Mac, open System Settings → Bluetooth and connect **Orchard Air Mouse**. The LED stays solid once it's connected.

## Ready pose

The MPU6050's accelerometer senses gravity, so the controller knows which way it's pointing. That gives you a rest position with no button:

- **Rest:** point the controller down, like a sword lowered at your side, and hold it there briefly. The cursor freezes and nothing slices. Move your hand wherever you like, for example back to the middle.
- **Go live:** raise it back up toward the screen and play.

It switches to rest only when the controller points more than 45° below level, is turning slowly, and stays there for 0.3 seconds. It goes live again once it's above 30° below level for 0.12 seconds. The tilt is smoothed and has to be steady, so a fast downward slice doesn't accidentally rest it. Resting behaves exactly like holding the clutch button.

**LED:** solid when connected and live, **off while resting**, and a slow blink while waiting to pair.

| Setting | Default | What it does |
|---------|---------|--------------|
| `READY_POSE` | `true` | Set it to `false` to turn the ready pose off, so the controller is always live. |
| `TILT_AXIS` | `0` (X) | Which accelerometer axis points forward. The default matches the board layout described under `YAW_AXIS` below. |
| `INVERT_TILT` | `false` | Flip it if pointing the controller up reads as a negative tilt. |
| `REST_ANGLE` | `-45` | Rest when it points below this angle in degrees (0 = level, -90 = straight down). |
| `REST_MAX_DPS` | `60` | It must be turning slower than this (deg/s) to rest. This stops a swing passing through the rest zone from counting. |
| `REST_HOLD_MS` | `300` | How long it must stay low and slow before it rests. |
| `LIVE_ANGLE` | `-30` | Go live when it's raised above this angle. Keep it above `REST_ANGLE`, so there's a gap between the two that stops it flickering at the border. |
| `LIVE_HOLD_MS` | `120` | How long it must stay raised before it goes live. |
| `TILT_SMOOTH_MS` | `150` | How much the tilt is smoothed. Higher values ignore swings better, but react more slowly. |

**Checking the direction:** set `DEBUG` to `true` and watch the `tilt` value in Serial Monitor. It should be near 0 when the controller is level, rise toward +90 as you point it up, and fall toward -90 as you point it down. If it goes the wrong way, set `INVERT_TILT` to `true`. If it barely changes when you point the controller up and down, `TILT_AXIS` is wrong. Try the other axes until it follows.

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
| `DEBUG` | Set it to `true` and open Serial Monitor at 115200 baud to see live rates, the button state, the tilt angle and `READY`/`REST`. |
| Ready pose settings | See [Ready pose](#ready-pose). |

**Tuning tips**
- If clicks start too late, lower `PRESS_DPS`.
- If the button presses when you don't mean it to, raise `PRESS_DPS`.
- If the cursor drifts away from your hand over time, lower the controller into the ready pose, move your hand back to where the cursor is, and raise it again. You can also sweep the cursor into a screen edge. The game stops it there, which lines your hand and the cursor back up.
- If it rests by accident in the middle of play, lower `REST_ANGLE` (for example to `-60`) or raise `REST_HOLD_MS`.
- If it's slow to wake up when you raise it, lower `LIVE_HOLD_MS` or `TILT_SMOOTH_MS`.

## Troubleshooting

- **The cursor doesn't move, or the Mac won't connect after you changed the firmware.** Remove *Orchard Air Mouse* in Bluetooth settings and pair it again. macOS remembers the old device details.
- **A short flash once a second, forever.** The MPU6050 wasn't found. Check the SDA/SCL wiring and the 3V3 power.
- **Fast blinking never stops.** It's still waiting for the controller to be still. Put it down on the table.
- **Connected, but the LED is off and the cursor won't move.** It's resting in the ready pose. Raise the controller. If it rests even when you hold it level, check the tilt direction with `DEBUG` (see [Ready pose](#ready-pose)).
