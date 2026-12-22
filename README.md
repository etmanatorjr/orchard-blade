# Orchard Blade

A fruit-slicing browser game. No build step, no external assets: everything is drawn on a canvas and every sound is synthesized with the Web Audio API.

## Play

**https://orchard-blade.vercel.app** (needs Google Chrome on a computer)

Choose your controller, connect it by USB or Bluetooth, keep it still for a second while it calibrates, then swing.

| | Switch Pro Controller | DualSense / DualSense Edge | DualShock 4 |
|---|---|---|---|
| Slice | ZR | R2 | R2 |
| Re-center cursor | Y | □ | □ |
| Start / restart, press a button under the cursor | A | ✕ | ✕ |
| Pause / resume | + | Options | Options |

- **Sword grip** (default): hold only the right handle, pointing forward like a sword hilt. Swing left/right and up/down to aim; a fast swing slices (starts above ~220°/s, ends below ~110°/s). The trigger slices too.
- **Normal grip**: hold it with both hands. Turn and tilt to aim, like gyro aiming; hold the trigger to slice.
- Bombs cost one of your 3 lives; the controller rumbles, and PlayStation light bars flash red (they're green while you play).
- **Settings**: grip, gyro sensitivity (saved per grip), invert X / Y, sound.
- The mouse can still click the on-screen buttons. **F** toggles fullscreen, **P** pauses.

Gyro controllers are read with [WebHID](https://developer.mozilla.org/docs/Web/API/WebHID_API), which only Chromium browsers on desktop support. Report formats follow the public reverse-engineering work in dekuNukem's *Nintendo_Switch_Reverse_Engineering*, tomayac's *joy-con-webhid*, nsfm's *dualsense-ts*, TheBITLINK's *WebHID-DS4* and the Linux `hid-playstation` / `hid-sony` drivers.

## Project layout

```
public/            served as the site
  index.html       controller picker + game page
  game.js          shared game (both pages use it)
  gyro-hid.js      WebHID drivers: one interface giving deg/s, accel and buttons
  gyro-main.js     gyro aiming, grips, swing slicing, rumble, light bar, picker
private/
  esp32.html       private dev page (never served as a static file)
api/               Vercel Functions: serve the dev page, log in, log out
lib/esp32-auth.js  signed-cookie sessions and password check
middleware.js      guards every /esp32 URL
firmware/          ESP32 + MPU6050 air-mouse firmware
```

Gameplay lives in `public/game.js`, so a gameplay change updates both pages. Each page keeps its own best score.

## Private ESP32 dev page

`/esp32` is a password-protected page for testing the ESP32 air mouse (it shows up as a normal Bluetooth mouse). It uses pointer lock, a clamped cursor and a mouse-sensitivity slider. **D** toggles a debug overlay with FPS, mouse movement per frame, slice state and slice speed.

Routing Middleware answers every `/esp32` URL with a login page until the browser has a valid session. The password is checked on the server against the `ESP32_ADMIN_PASSWORD` environment variable, which lives only in Vercel (never in this repo). A correct password sets a signed, HttpOnly, Secure cookie for 30 days; a wrong one waits about a second before answering.

To change the password:

```sh
vercel env rm ESP32_ADMIN_PASSWORD production && vercel env add ESP32_ADMIN_PASSWORD production --sensitive
vercel env rm ESP32_ADMIN_PASSWORD preview && vercel env add ESP32_ADMIN_PASSWORD preview --sensitive
```

then redeploy. Changing it logs out every existing session.

## Run locally

```sh
npm install
echo 'ESP32_ADMIN_PASSWORD=some-local-test-password' > .env   # gitignored, local only
vercel dev
```

## Deploy

Pushing to `main` deploys on Vercel. `vercel.json` serves `public/` as the site and rewrites `/esp32` to the function that serves the dev page.
